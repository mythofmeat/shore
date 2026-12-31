import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { chosenEditor, editedText, editorCommand, editText } from "../src/cli/editor.ts";
import { alternativeListing, emptyEditRefusal, messageText } from "../src/cli/msg.ts";
import type { AlternativeListing } from "../src/protocol/operations.ts";
import type { Typing } from "./support/cli.ts";
import { output, standIn, type Call, type StandIn } from "./support/cli_stand_in.ts";
import { testRunRoot } from "./support/tmp.ts";

const running: StandIn[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

function answering(data: (call: Call) => unknown): StandIn {
  const daemon = standIn((call) => output(call, data(call)));
  running.push(daemon);
  return daemon;
}

async function asked(data: unknown, args: readonly string[], typing: Typing = {}, env: Record<string, string> = {}): Promise<{ shown: string[]; sent: [string, unknown][]; stdout: string }> {
  const daemon = answering(() => data);
  const ran = await daemon.run(args, typing, env);
  expect([ran.code, ran.stderr]).toEqual([0, ""]);
  return {
    shown: ran.stdout.split("\n").filter((line, index, all) => index < all.length - 1 || line !== "").map((line) => line.split(/\s+/).filter((word) => word !== "").join(" ")),
    sent: daemon.calls.map(({ name, body }) => [name, body]),
    stdout: ran.stdout,
  };
}

describe("changing messages", () => {
  test("editing a message names it as it was asked for", async () => {
    const { shown, sent } = await asked({ ref: "m_42", edited: true }, ["msg", "edit", "last", "two", "words"]);
    expect(shown).toEqual(["Edited message last"]);
    expect(sent).toEqual([["edit", { ref: "last", content: "two words" }]]);
  });

  test("an edit's raw answer is printed as JSON", async () => {
    const { stdout } = await asked({ ref: "m_42", edited: true }, ["msg", "edit", "-1", "x", "--json"]);
    expect(JSON.parse(stdout)).toEqual({ ref: "m_42", edited: true });
  });

  test("an empty replacement, typed or piped, is refused before it reaches the daemon", async () => {
    for (const [args, input] of [[["msg", "edit", "-2", "  "], ""], [["msg", "edit", "-2"], " \n "]] as const) {
      const daemon = answering(() => ({ ref: "m_1", edited: true }));
      const ran = await daemon.run(args, { input });
      expect([ran.code, ran.stderr]).toEqual([1, `error: ${emptyEditRefusal("-2")}\n`]);
      expect(daemon.calls).toEqual([]);
    }
    expect(emptyEditRefusal("-2")).toBe("cannot replace -2 with empty text; use `shore msg delete -2` to delete it");
  });

  test("deleting messages names the one or counts the many", async () => {
    const one = await asked({ deleted: ["m_42"] }, ["msg", "delete", "last"]);
    expect(one.shown).toEqual(["Deleted message last"]);
    expect(one.sent).toEqual([["delete", { refs: ["last"] }]]);
    expect((await asked({ deleted: ["m_41", "m_42"] }, ["msg", "delete", "-1", "-2"])).shown).toEqual(["Deleted 2 messages: -1, -2"]);
    expect(JSON.parse((await asked({ deleted: ["m_42"] }, ["msg", "delete", "last", "--json"])).stdout)).toEqual({ deleted: ["m_42"] });
  });

  test("a reference that looks like an option is refused", async () => {
    const daemon = answering(() => ({}));
    const ran = await daemon.run(["msg", "alt", "--ref", "--json"]);
    expect([ran.code, ran.stderr.split("\n")[0]]).toEqual([2, "error: invalid value '--json' for '--ref <MSG_REF>': '--json' is not a message reference"]);
  });

  test("a system instruction says it was injected", async () => {
    const { shown, sent } = await asked({ injected: true }, ["msg", "send", "--system", "be", "brief"]);
    expect(shown).toEqual(["Added system instruction"]);
    expect(sent).toEqual([["inject_system", { text: "be brief" }]]);
    expect(JSON.parse((await asked({ injected: true }, ["msg", "send", "--system", "--json", "be", "brief"])).stdout)).toEqual({ injected: true });
  });

  test("help asked for in the middle of a message is the command's own, with its options and examples, and nothing is sent", async () => {
    const { shown, sent } = await asked({}, ["msg", "send", "Hello", "--help"]);
    expect(shown).toContain("Usage: shore msg send [OPTIONS] [MESSAGE]...");
    expect(shown.filter((line) => line.startsWith("-a, --attach <FILE> "))).toHaveLength(1);
    const examples = shown.slice(shown.indexOf("Examples:") + 1);
    expect([examples.length > 0, examples.filter((line) => !line.includes("shore msg send"))]).toEqual([true, []]);
    expect(sent).toEqual([]);
  });

  test("nothing typed and nothing attached sends nothing", async () => {
    const { shown, sent } = await asked({}, ["msg", "send"], { input: " \n" });
    expect([shown, sent]).toEqual([[], []]);
  });

  test("attached files are uploaded one after another, each by its own id, and the message names them by it", async () => {
    const folder = mkdtempSync(join(testRunRoot(), "attach-"));
    const [sea, empty] = [join(folder, "sea.png"), join(folder, "empty.txt")];
    writeFileSync(sea, "png-bytes");
    writeFileSync(empty, "");
    const daemon = standIn(() => []);
    running.push(daemon);
    const ran = await daemon.run(["msg", "send", "look", "-a", sea, "-a", empty]);
    expect(ran.stderr).toBe("error: connection to daemon lost\n");
    const ids = daemon.attached.map(({ id }) => id);
    expect([daemon.attached.map(({ text }) => text), new Set(ids).size, ids.every((id) => /^[a-f0-9-]{36}$/.test(id))]).toEqual([["png-bytes", ""], 2, true]);
    expect(daemon.calls.map(({ body }) => body)).toEqual([{ text: "look", stream: true, images: [sea, empty], image_data: [{ filename: "sea.png", upload: ids[0] }, { filename: "empty.txt", upload: ids[1] }] }]);
  });

  test("on a terminal the files' progress counts through all of them, unless it is to be quiet", async () => {
    const folder = mkdtempSync(join(testRunRoot(), "attach-"));
    const paths = ["one.txt", "two.txt"].map((name) => join(folder, name));
    writeFileSync(paths[0] ?? "", "x".repeat(300));
    writeFileSync(paths[1] ?? "", "y".repeat(100));
    const daemon = standIn(() => []);
    running.push(daemon);
    const said = async (more: readonly string[]) => (await daemon.run(["msg", "send", "look", ...paths.flatMap((path) => ["-a", path]), ...more], { errTerminal: true })).stderr;
    expect(await said([])).toBe("\r\u001B[2KUploading 300 B of 400 B (75%)\r\u001B[2KUploading 400 B of 400 B (100%)\n\u001B[38;5;9merror\u001B[0m: connection to daemon lost\n");
    expect(await said(["--quiet"])).toBe("\u001B[38;5;9merror\u001B[0m: connection to daemon lost\n");
    expect(daemon.attached.map(({ text }) => text.length)).toEqual([300, 100, 300, 100]);
  });

  test("a file that can't be read, or one too many, is an error before anything is sent", async () => {
    const folder = mkdtempSync(join(testRunRoot(), "attach-"));
    const good = join(folder, "good.txt");
    writeFileSync(good, "good");
    const daemon = standIn(() => []);
    running.push(daemon);
    const gone = join(folder, "gone.png");
    const missing = await daemon.run(["msg", "send", "-a", good, "--attach", gone]);
    expect([missing.code, missing.stderr.startsWith(`error: failed to read attachment ${gone}: ENOENT`)]).toEqual([1, true]);
    const locked = join(folder, "locked.txt");
    writeFileSync(locked, "locked", { mode: 0o000 });
    const denied = await daemon.run(["msg", "send", "-a", good, "-a", locked]);
    expect([denied.code, denied.stderr.startsWith(`error: failed to read attachment ${locked}: EACCES`)]).toEqual([1, true]);
    expect(await daemon.run(["msg", "send", "-a", folder])).toMatchObject({ code: 1, stderr: `error: failed to read attachment ${folder}: is a directory\n` });
    expect(await daemon.run(["msg", "send", ...Array.from({ length: 17 }, () => ["-a", good]).flat()])).toMatchObject({ code: 1, stderr: "error: maximum 16 attachments allowed\n" });
    expect([daemon.attached, daemon.calls]).toEqual([[], []]);
    await daemon.run(["msg", "send", ...Array.from({ length: 16 }, () => ["-a", good]).flat()]);
    expect([daemon.attached.length, daemon.calls.length]).toEqual([16, 1]);
  });

  test("a file the daemon refuses stops the message and says why, and so does a daemon too old to take any", async () => {
    const path = join(mkdtempSync(join(testRunRoot(), "attach-")), "film.mkv");
    writeFileSync(path, "film");
    const refusals: [Response, string][] = [
      [Response.json({ code: "invalid_request", message: "larger than the image cache can hold" }, { status: 400 }), "larger than the image cache can hold"],
      [Response.json({ code: "not_found", message: "Unknown endpoint" }, { status: 404 }), "invalid response for `message`: incompatible with this CLI version"],
    ];
    for (const [response, reason] of refusals) {
      const daemon = standIn(() => [], { attach: () => response });
      running.push(daemon);
      expect(await daemon.run(["msg", "send", "look", "-a", path])).toMatchObject({ code: 1, stdout: "", stderr: `error: failed to upload attachment ${path}: ${reason}\n` });
      expect([daemon.attached.length, daemon.calls]).toEqual([1, []]);
    }
  });

  test("regenerating sends the reason and tags it was given, or asks for another take", async () => {
    const daemon = standIn(() => []);
    running.push(daemon);
    await daemon.run(["msg", "regen"]);
    await daemon.run(["msg", "regen", "-r", "too long", "--tag", "verbose", "--tag", "flat"]);
    await daemon.run(["msg", "regen", "--another-take"]);
    expect(daemon.calls.map(({ name, body }) => [name, body])).toEqual([
      ["regen", { stream: true, another_take: false, tags: [] }],
      ["regen", { stream: true, another_take: false, tags: ["verbose", "flat"], reason: "too long" }],
      ["regen", { stream: true, another_take: true, tags: [] }],
    ]);
  });
});

function selected(content: string): Record<string, unknown> {
  return { ref: "m_42", alt_index: 1, position: 2, alt_count: 3, content };
}

function alternative(position: number, active: boolean, content: string): Record<string, unknown> {
  return { index: position, position, active, content, images: [], timestamp: "2026-11-20T09:00:00Z" };
}

describe("alternates", () => {
  test("choosing one says which and previews its first line", async () => {
    const chosen = await asked(selected("\n   \n  The lamp is lit.  \nMore."), ["msg", "alt", "2"]);
    expect(chosen.shown).toEqual(["Showing response 2 of 3 to latest reply", "The lamp is lit."]);
    expect(chosen.sent).toEqual([["alt", { position: 2 }]]);
    expect((await asked(selected("word ".repeat(40)), ["msg", "alt", "2"])).shown[1]).toBe(`${Array.from({ length: 32 }, () => "word").join(" ")} …`);
    expect((await asked(selected("é".repeat(160)), ["msg", "alt", "2"])).shown[1]).toBe("é".repeat(160));
    expect((await asked(selected(" \n "), ["msg", "alt", "2"])).shown).toEqual(["Showing response 2 of 3 to latest reply"]);
  });

  test("a direction or a reference is sent as given", async () => {
    expect((await asked(selected("x"), ["msg", "alt", "next", "--ref", "-2"])).sent).toEqual([["alt", { ref: "-2", direction: "next" }]]);
    const none = { ref: "m_1", alt_index: null, position: null, alt_count: 0, alternatives: [] };
    const listed = await asked(none, ["msg", "alt", "list", "--ref", "m_1", "--json"]);
    expect([listed.sent, JSON.parse(listed.stdout)]).toEqual([[["list_alternatives", { ref: "m_1" }]], none]);
    const raw = await asked(selected("x"), ["msg", "alt", "1", "--json"]);
    expect(JSON.parse(raw.stdout)).toEqual(selected("x"));
  });

  test("are listed with the chosen one marked and long ones cut short", async () => {
    const long = "word ".repeat(200);
    const { shown, sent, stdout } = await asked({ ref: "m_42", alt_index: 0, position: 1, alt_count: 2, alternatives: [alternative(1, true, "The lamp\n  is lit."), alternative(2, false, long)] }, ["msg", "alt"]);
    expect(shown[0]).toStartWith("── responses · latest reply ─");
    expect(shown[1]).toBe("* 1/2 The lamp is lit.");
    expect(shown[2]).toStartWith("2/2 word word word");
    expect(stdout.split("\n")[2]).toBe(`    2/2  ${"word ".repeat(12)}word...`);
    expect(shown.slice(3)).toEqual([]);
    expect(sent).toEqual([["list_alternatives", {}]]);
    const none = await asked({ ref: "m_42", alt_index: null, position: null, alt_count: 0, alternatives: [] }, ["msg", "alt"]);
    expect(none.shown).toEqual(["No responses to latest reply"]);
  });

  test("a short one fits whole, and a wide terminal gives the previews more room", async () => {
    const exact = "a".repeat(66);
    const listing = { ref: "m_42", alt_index: 0, position: 1, alt_count: 1, alternatives: [alternative(1, true, exact)] };
    expect((await asked(listing, ["msg", "alt"])).stdout.split("\n")[1]).toBe(`  * 1/1  ${exact}`);
    const longer = { ...listing, alternatives: [alternative(1, true, "b".repeat(67))] };
    expect((await asked(longer, ["msg", "alt"])).stdout.split("\n")[1]).toBe(`  * 1/1  ${"b".repeat(64)}...`);
  });
});

describe("alternate selectors", () => {
  test("a selector is a position when it reads as one that fits in 32 bits, and a direction otherwise", async () => {
    const daemon = answering(() => selected("x"));
    for (const selector of ["+5", "-1", "4294967295", "4294967296", "007"]) await daemon.run(["msg", "alt", selector]);
    expect(daemon.calls.map(({ body }) => body)).toEqual([{ position: 5 }, { direction: "-1" }, { position: 4_294_967_295 }, { direction: "4294967296" }, { position: 7 }]);
  });

  test("a narrow terminal still gives each preview 24 columns", async () => {
    const listing = { ref: "m_42", alt_index: 0, position: 1, alt_count: 1, alternatives: [alternative(1, true, "a".repeat(100))] };
    expect(alternativeListing({ coloured: false, decorated: false, width: 30 }, listing as AlternativeListing, "last").split("\n")[1]).toBe(`  * 1/1  ${"a".repeat(22)}...`);
    expect(alternativeListing({ coloured: false, decorated: false, width: 39 }, listing as AlternativeListing, "last").split("\n")[1]).toBe(`  * 1/1  ${"a".repeat(23)}...`);
  });
});

function changed(marks: unknown[]): Record<string, unknown> {
  return { ref: "m_1", position: 2, attempt: "at_2", phrase: "the sea", changed: true, marks };
}

describe("marks", () => {
  test("liking words sends them with the reason and prints the attempt's marks", async () => {
    const { stdout, sent } = await asked(changed([{ kind: "like", phrase: "the sea", reason: "vivid", tags: ["too long"], at: "now" }]), ["msg", "like", "-1", "--response", "2", "--phrase", "the sea", "--reason", "vivid", "--tag", "too long"]);
    expect(stdout).toBe("Response 2 to -1: liked \"the sea\": too long; vivid\n");
    expect(sent).toEqual([["mark", { ref: "-1", position: 2, kind: "like", phrase: "the sea", reason: "vivid", tags: ["too long"] }]]);
  });

  test("a dislike, an unmark and the listing print what the daemon holds or its raw answer", async () => {
    const disliked = await asked(changed([]), ["msg", "dislike"]);
    expect(disliked.stdout).toBe("Response 2 to latest reply: no marks\n");
    expect(disliked.sent).toEqual([["mark", { kind: "dislike" }]]);
    const raw = await asked(changed([]), ["msg", "unmark", "m_1", "--phrase", "the sea", "--json"]);
    expect(JSON.parse(raw.stdout)).toEqual(changed([]));
    expect(raw.sent).toEqual([["unmark", { ref: "m_1", phrase: "the sea" }]]);
    const unmarked = await asked(changed([]), ["msg", "unmark"]);
    expect([unmarked.stdout, unmarked.sent]).toEqual(["Response 2 to latest reply: no marks\n", [["unmark", {}]]]);
    const liked = await asked(changed([]), ["msg", "like", "--json"]);
    expect(liked.stdout).toBe(`${JSON.stringify(changed([]), null, 2)}\n`);
    const listing = { like_tags: [], dislike_tags: ["too long"], replies: [{ ref: "m_1", attempts: [{ position: 1, shown: true, attempt: "at_1", asked: "with_reason", marks: [] }] }] };
    const listed = await asked(listing, ["msg", "marks", "last"]);
    expect(listed.stdout).toBe("reply m_1\n  response 1 (active, another take with reason): no marks\nNo like tags configured (set marks.like_tags)\nDislike tags: too long\n");
    expect(listed.sent).toEqual([["marks", { refs: ["last"] }]]);
  });

  test("each attempt lists its marks, and the tags of both kinds are named", async () => {
    const mark = (kind: string, phrase: string | null, reason: string | null, tags: string[]): Record<string, unknown> => ({ kind, phrase, reason, tags, at: "now" });
    const listing = {
      like_tags: ["warm"], dislike_tags: [],
      replies: [{ ref: "m_1", attempts: [
        { position: 1, shown: false, attempt: "at_1", asked: null, marks: [mark("dislike", null, null, []), mark("like", "the sea", null, ["warm", "vivid"])] },
        { position: 2, shown: false, attempt: null, asked: "first", marks: [] },
        { position: 3, shown: true, attempt: "at_3", asked: "reroll", marks: [] },
        { position: 4, shown: false, attempt: "at_4", asked: "another_take", marks: [] },
      ] }, { ref: "m_2", attempts: [] }],
    };
    expect((await asked(listing, ["msg", "marks", "--json"])).stdout).toBe(`${JSON.stringify(listing, null, 2)}\n`);
    expect((await asked(listing, ["msg", "marks", "m_1", "-2"])).stdout).toBe([
      "reply m_1",
      "  response 1:",
      "    disliked",
      "    liked \"the sea\": warm; vivid",
      "  response 2 (initial): no marks",
      "  response 3 (active, regenerated): no marks",
      "  response 4 (another take): no marks",
      "reply m_2",
      "Like tags: warm",
      "No dislike tags configured (set marks.dislike_tags)",
      "",
    ].join("\n"));
    expect((await asked(changed([mark("like", null, "kind", []), mark("dislike", "x", null, [])]), ["msg", "like", "--response", "2", "-p", "x"])).stdout).toBe("Response 2 to latest reply: liked: kind; disliked \"x\"\n");
  });
});

describe("editing in a terminal", () => {
  const message = { msg_id: "m_9", role: "assistant", content: "the summary", images: [], timestamp: "2026-11-23T10:00:00Z", content_blocks: [{ type: "text", text: "the old line" }] };

  test("opens the message's text in the editor and sends what was saved", async () => {
    const daemon = answering((call) => (call.name === "get" ? message : { ref: "m_9", edited: true }));
    const ran = await daemon.run(["msg", "edit", "-1"], { inTerminal: true }, { NO_COLOR: "1", EDITOR: "sed -i s/old/new/" });
    expect([ran.code, ran.stdout]).toEqual([0, "Edited message -1\n"]);
    expect(daemon.calls.map(({ name, body }) => [name, body])).toEqual([["get", { ref: "-1" }], ["edit", { ref: "m_9", content: "the new line" }]]);
  });

  test("saving it unchanged leaves the message alone", async () => {
    const daemon = answering(() => message);
    const ran = await daemon.run(["msg", "edit", "-1"], { inTerminal: true }, { VISUAL: "true" });
    expect([ran.code, ran.stdout]).toEqual([0, "Message -1 unchanged\n"]);
    expect(daemon.calls.map(({ name }) => name)).toEqual(["get"]);
  });

  test("a message the daemon gives back without an id is not edited", async () => {
    const daemon = answering(() => ({ ...message, msg_id: "" }));
    const ran = await daemon.run(["msg", "edit", "-1"], { inTerminal: true }, { EDITOR: "true" });
    expect([ran.code, ran.stderr]).toEqual([1, "error: could not read message -1: missing message ID\n"]);
  });

  test("a message written in the editor is sent", async () => {
    const daemon = standIn(() => []);
    running.push(daemon);
    await daemon.run(["msg", "send"], { inTerminal: true }, { EDITOR: "printf ' typed here \\n' >" });
    await daemon.run(["msg", "send"], { inTerminal: true }, { EDITOR: "true" });
    expect(daemon.calls.map(({ body }) => body["text"])).toEqual(["typed here"]);
  });
});

describe("the editor", () => {
  const folder = (): string => mkdtempSync(join(testRunRoot(), "editor-"));

  test("is VISUAL, then EDITOR, then vi, skipping blank ones", () => {
    expect(chosenEditor({ VISUAL: " code -w ", EDITOR: "nano" })).toBe("code -w");
    expect(chosenEditor({ VISUAL: "  ", EDITOR: " nano " })).toBe("nano");
    expect(chosenEditor({})).toBe("vi");
  });

  test("runs through a shell only when its command needs one, with the file as its own argument", () => {
    expect(editorCommand("nano", "/tmp/my d.md")).toEqual(["nano", "/tmp/my d.md"]);
    expect(editorCommand("code -w", "/tmp/my d.md")).toEqual(["sh", "-c", "code -w \"$@\"", "code -w", "/tmp/my d.md"]);
    for (const special of "|&;<>()$`\\\"' \t\n*?[#~=%") expect(editorCommand(`ed${special}`, "f")[0]).toBe("sh");
  });

  test("gives back what was saved, and nothing from an editor that failed", async () => {
    expect(await editText("printf ' a rewrite \\n' >", "the original", folder())).toBe("a rewrite");
    expect(await editText("printf 'half done' > \"$1\"; false", "the original", folder())).toBe("");
    expect(editedText("the original", await editText("false", "the original", folder()))).toBeUndefined();
  });

  test("that leaves the file alone gives back the text it was seeded with, and the file is gone after", async () => {
    const where = folder();
    expect(await editText("true", "the original\n\n", where)).toBe("the original");
    expect(await editText("cat", "", where)).toBe("");
    expect(readdirSync(where)).toEqual([]);
  });

  test("that is not installed is an error and not an empty text", async () => {
    const where = folder();
    expect(await editText("no-such-editor-for-shore", "the original", where).then(() => "ran", (error: unknown) => (error as Error).message)).toBe("failed to launch editor `no-such-editor-for-shore`: Executable not found in $PATH: \"no-such-editor-for-shore\"");
    expect(readdirSync(where)).toEqual([]);
  });

  test("opens a file only you can read, and minds an editor that removed it", async () => {
    const where = folder();
    const record = join(testRunRoot(), `editor-mode-${String(process.pid)}-${String(Date.now())}`);
    expect(await editText(`stat -c %a > ${record}`, "the original", where)).toBe("the original");
    expect(readFileSync(record, "utf8")).toBe("600\n");
    expect(await editText("rm", "the original", where)).toBe("");
    expect(readdirSync(where)).toEqual([]);
  });

  test("closed unchanged or empty leaves the message alone", () => {
    expect(editedText("the original", "the original")).toBeUndefined();
    expect(editedText("the original", "the original\n")).toBeUndefined();
    expect(editedText("the original", "")).toBeUndefined();
    expect(editedText("the original", "   \n ")).toBeUndefined();
    expect(editedText("the original", " a rewrite \n")).toBe("a rewrite");
  });

  test("is seeded with a message's text blocks, or else its content", () => {
    expect(messageText({ content: "the summary", content_blocks: [{ type: "text", text: "one" }, { type: "thinking", thinking: "hm", signature: "" }, { type: "text", text: "two" }] })).toBe("one\ntwo");
    expect(messageText({ content: "the summary", content_blocks: [{ type: "thinking", thinking: "hm", signature: "" }] })).toBe("the summary");
    expect(messageText({ content: "the summary", content_blocks: [] })).toBe("the summary");
    expect(messageText({ content: "", content_blocks: [] })).toBe("");
  });
});

describe("commands that read the chosen thread", () => {
  test("refuse a --thread the daemon doesn't have, before asking anything", async () => {
    for (const argv of [["msg", "send", "hi"], ["msg", "regen"], ["msg", "like"], ["msg", "dislike"], ["msg", "unmark"], ["msg", "marks"], ["msg", "alt"], ["msg", "edit", "-1", "x"], ["msg", "delete", "-1"], ["msg", "purge", "-1"], ["segments", "purge", "1"], ["log"]]) {
      const daemon = answering(() => ({}));
      const ran = await daemon.run(["--thread", "nowhere", ...argv]);
      expect([argv, ran.code, ran.stderr.split("\n")[0]]).toEqual([argv, 1, "error: thread \"nowhere\" not found for ada"]);
      expect(daemon.calls).toEqual([]);
    }
  });
});

describe("streamed reply output flags", () => {
  const META = { model: "opus", tokens: { input: 10, output: 5, cache_read: 0, cache_write: 0 }, timing: { total_ms: 100, ttft_ms: 20 } };
  const replyFrames = (rid: string) => [
    { type: "stream_chunk", rid, content_type: "thinking", text: "pondering" },
    { type: "tool_call", rid, tool_id: "t1", tool_name: "read", input: { path: "notes.md" } },
    { type: "tool_result", rid, tool_id: "t1", tool_name: "read", output: "ok", is_error: false },
    { type: "stream_chunk", rid, content_type: "text", text: "Hello there." },
    { type: "stream_end", rid, content: "Hello there.", finish_reason: "end_turn", is_final: true, msg_id: "m_1", metadata: META },
    { type: "request_finished", rid, outcome: "completed" },
  ];

  test("msg send supports --content, --no-thinking, --no-tools, --quiet, and --json", async () => {
    const daemon = standIn(() => replyFrames("r_1"));
    running.push(daemon);
    const content = await daemon.run(["msg", "send", "--content", "hi"]);
    expect([content.code, content.stdout, content.stderr]).toEqual([0, "Hello there.\n", ""]);
    const noNoise = await daemon.run(["msg", "send", "--quiet", "--no-thinking", "--no-tools", "hi"]);
    expect([noNoise.code, noNoise.stdout, noNoise.stderr]).toEqual([0, "Hello there.\n", ""]);
    const parts = async (option: string) => {
      const { stdout } = await daemon.run(["msg", "send", option, "hi"]);
      return ["pondering", "→ read", "✓ result", "Hello there."].filter((part) => stdout.includes(part));
    };
    expect(await parts("--no-thinking")).toEqual(["→ read", "✓ result", "Hello there."]);
    expect(await parts("--no-tools")).toEqual(["pondering", "Hello there."]);
    const json = await daemon.run(["msg", "send", "--json", "hi"]);
    expect([json.code, json.stderr, JSON.parse(json.stdout)]).toEqual([0, "", { content: "Hello there.", thinking: "pondering", metadata: META, finish_reason: "end_turn", msg_id: "m_1" }]);
  });
});
