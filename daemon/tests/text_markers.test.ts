import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { changePresence } from "../src/autonomy/presence.ts";
import type { Message } from "../src/engine/types.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { sizedImage } from "./support/sized_image.ts";
import { restoreTestEnv } from "./support/env.ts";
import { required } from "../src/util/required.ts";
import { Texts } from "../src/texts/texts.ts";
import { parameterText, TEXT_SPECS, TEXTS, toolText, type TextSpec } from "../src/texts/registry.ts";
import { seenWordings } from "../src/texts/seen.ts";
import { writeDocument } from "../src/storage/documents.ts";
import { ALL_TOOLS } from "../src/tools/registry.ts";
import { MINUTE, SHOW, SOUL_READ, T0, at, fires, hold, withCharacter, withTriggers } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

const MARKED = TEXTS;

function declared(spec: TextSpec): string[] {
  return Object.keys(spec.values).filter((value) => value !== "<tool>");
}

function marker(spec: TextSpec): string {
  return `⟦${spec.name}${declared(spec).map((value) => `{{#if ${value}}}|${value}={{${value}}}{{/if}}`).join("")}⟧`;
}

function leftOver(text: string, theirs: readonly string[]): string {
  let left = text;
  for (let before = ""; before !== left;) {
    before = left;
    left = left.replace(/⟦[^⟦⟧]*⟧/g, "");
  }
  for (const words of theirs) left = left.split(words).join("");
  return left.trim();
}

function requestTexts(request: SidecarRequest): string[] {
  const inner = (content: unknown): string[] => typeof content === "string" ? [content]
    : Array.isArray(content) ? content.flatMap((block: { type: string; text?: string }) => block.type === "text" ? [block.text ?? ""] : []) : [];
  const described = (schema: unknown): string[] => {
    if (typeof schema !== "object" || schema === null) return [];
    return Object.entries(schema).flatMap(([key, value]) => key === "description" && typeof value === "string" ? [value] : described(value));
  };
  return [
    ...(request.system ?? []).map((block) => block.text),
    ...request.messages.flatMap((message) => message.content.flatMap((block) => block.type === "text" ? [block.text] : block.type === "tool_result" ? inner(block.content) : [])),
    ...(request.tools ?? []).flatMap((tool) => [tool.description, ...described(tool.input_schema)]),
  ];
}

test("with every text Shore writes pointed at a marker, a reply carrying every kind of note and a wake hold nothing of Shore's but the markers, and each text is given the values the list names", async () => {
  const watching = spyOn(Texts.prototype, "render");
  const rendered: Parameters<Texts["render"]>[] = [];
  const enabled = ALL_TOOLS.map((tool) => tool.name);
  try {
    await withCharacter(async ({ runtime, script, data, workspace, say, thread }) => {
      const config = join(dirname(data), "config");
      await mkdir(join(config, "texts"), { recursive: true });
      for (const spec of MARKED) await writeFile(join(config, "texts", `${spec.name}.md`), `${marker(spec)}\n`);
      await writeFile(join(workspace, "notes.md"), "The fox is called Rue.");
      await writeFile(join(workspace, "lamp.png"), await sizedImage(8, 8));
      await writeFile(join(workspace, "show.md"), SHOW);
      await runtime.registry.createThread("ada", "ring", { label: "The ring", purpose: "A story in parts", pins: ["notes.md"] });
      const engine = await runtime.registry.getOrCreate("ada", "main");
      const message = (id: string, role: Message["role"], text: string, minutes: number, extra: Partial<Message> = {}): Message => ({
        msg_id: id, role, content: text, images: [], content_blocks: text === "" ? [] : [{ type: "text", text }], alternatives: [], timestamp: new Date(T0 + minutes * MINUTE).toISOString(), ...extra,
      });
      for (const each of [
        message("a0", "assistant", "I was waiting for you.", 0),
        message("u1", "user", "here is the lamp", 1, { images: [{ path: join(workspace, "lamp.png") }, { path: join(workspace, "gone.png") }], presence: { statuses: [{ status: "home", set_at: new Date(T0).toISOString() }], changed_at: new Date(T0).toISOString() } }),
        message("a1", "assistant", "It glows: ![[nowhere.png]]", 2, { images: [{ path: "", embed: "![[nowhere.png]]", problem: "no picture matches" }, { path: join(workspace, "drawn.png"), caption: "a drawing" }] }),
        message("w1", "assistant", "I lit it while you were away.", 50, { origin: "autonomous" }),
        message("u2", "user", "thank you", 120, { wake_running: { started_at: new Date(T0 + 110 * MINUTE).toISOString(), thread: "ring" }, last_elsewhere: { thread: "garden", at: new Date(T0 + 100 * MINUTE).toISOString() }, presence: { statuses: [], changed_at: new Date(T0 + 115 * MINUTE).toISOString() } }),
        message("a2", "assistant", "You're welcome.", 121),
        message("u3", "user", "one from before", 122, { wake_running: { started_at: new Date(T0 + 110 * MINUTE).toISOString() } }),
        message("a3", "assistant", "I remember.", 123),
      ]) await engine.appendMessage(each);
      at(124);
      await say("tell me a story in parts", "ring");
      await runtime.triggers.tick();
      await say("go on");
      script.again = 1;
      script.aside = "Let me look.";
      script.sends = "Part one.";
      changePresence(data, { on: ["reading"] }, T0 + 130 * MINUTE);
      const held = hold();
      script.beatHeld = held;
      const waking = fires(runtime, 135);
      await held.started.promise;
      at(136);
      await say("wait, what is the fox called?", "ring");
      held.release.resolve();
      await waking;
      at(150);
      const part = (await thread("show")).find((each) => each.origin === "autonomous" && each.role === "assistant");
      await say("and then?", "ring", { thread: "show", msg_id: part?.msg_id ?? "" });
      await fires(runtime, 200);
      await runtime.historyIndex.bringUpToDate("ada", 60_000);

      const theirs = [
        "here is the lamp", "thank you", "one from before", "tell me a story in parts", "go on", "wait, what is the fox called?", "and then?",
        "I was waiting for you.", "It glows: ![[nowhere.png]]", "I lit it while you were away.", "You're welcome.", "I remember.",
        "reply to: tell me a story in parts", "reply to: go on", "reply to: wait, what is the fox called?", "reply to: thank you", "reply to: one from before",
        "Let me look.", "Part one.", "Done.", "1\tAda", SOUL_READ, "Ada",
      ].sort((a, b) => b.length - a.length);
      const requests = [...script.replies, ...script.wakes];
      expect(script.wakes.length).toBeGreaterThanOrEqual(3);
      expect(requests.flatMap((request) => requestTexts(request).filter((text) => leftOver(text, theirs) !== ""))).toEqual([]);
      expect((await thread("show")).flatMap((each) => each.role === "user" && each.origin === "autonomous" ? [leftOver(each.content, theirs)] : [])).toEqual(["", ""]);
      expect((await thread("show")).flatMap((each) => each.role === "assistant" && each.origin === "autonomous" ? [each.content] : [])).toEqual(["Part one.", "Part one."]);
    }, (app) => {
      withTriggers(app);
      app.tools.enabled = enabled;
      app.chat.user_timestamps = "always";
      app.texts = Object.fromEntries(MARKED.map((spec) => [spec.name, `texts/${spec.name}.md`]));
    });
  } finally {
    rendered.push(...watching.mock.calls);
    watching.mockRestore();
  }
  const given = new Map<string, Set<string>[]>();
  for (const [name, values = {}] of rendered) given.set(name, [...given.get(name) ?? [], new Set(Object.keys(values))]);

  const toolTexts = ALL_TOOLS.flatMap((tool) => [toolText(tool.name), ...Object.keys((tool.parameters as { properties: Record<string, unknown> }).properties).map((parameter) => parameterText(tool.name, parameter))]);
  expect([...given.keys()].filter((name) => !toolTexts.includes(name)).sort()).toEqual([
    "embed_not_sent", "exact_length", "feed_replies", "feed_reply", "fired_schedule", "last_wrote_home", "last_wrote_side", "length",
    "opened_by_you", "output_bash", "output_cut", "picture", "picture_gone", "picture_send_problem", "pictures_not_sent", "pinned_file", "read_end", "read_line_cut", "read_lines",
    "responds_to", "schedule_does_every", "schedule_does_posts", "schedule_file_slow", "schedule_file_unanswered", "schedule_status_next", "schedule_text", "send_queued", "sent_picture", "shell", "status", "status_cleared", "status_item",
    "thread", "thread_pins", "time", "time_later", "user_wrote", "wake", "wake_opener", "wake_running", "wake_running_own_time",
    "told_read", "wake_status", "wake_turn", "weekday",
  ].sort());
  expect(toolTexts.filter((name) => !given.has(name))).toEqual([]);
  const mismatched = [...given].flatMap(([name, calls]) => {
    const spec = required(TEXT_SPECS.get(name));
    return calls.flatMap((keys) => {
      const extra = [...keys].filter((key) => !declared(spec).includes(key) && !(name.startsWith("tool_") && enabled.includes(key)));
      const missing = declared(spec).filter((key) => !keys.has(key));
      return extra.length === 0 && missing.length === 0 ? [] : [`${name}: given ${extra.join(", ") || "nothing extra"}, not given ${missing.join(", ") || "nothing"}`];
    });
  });
  expect([...new Set(mismatched)]).toEqual([]);
});

test("a wake whose text the user pointed at a file that can't be read is skipped before anything is sent or written, and the log says which and why", async () => {
  await withCharacter(async ({ runtime, script, say, wakeNow, thread, data, reload }) => {
    await say("hello");
    const before = await thread("main");
    runtime.config.app.texts = { wake: "texts/gone.md" };
    await reload();
    at(10);
    await wakeNow();
    expect(script.wakes).toHaveLength(0);
    expect(await thread("main")).toEqual(before);
    const missing = join(dirname(data), "config", "texts", "gone.md");
    expect(runtime.autonomy.log("ada", 10).map((event) => [event.kind, event.detail]).at(-1)).toEqual([
      "call_failed", `Wake skipped: text "wake" could not be read at ${missing}: ENOENT: no such file or directory, open '${missing}'`,
    ]);
  });
});

test("a runtime keeps the wording it first runs with, the list shows Shore's texts an update reworded until they are marked seen, and marking them seen answers with the list as it is now", async () => {
  await withCharacter(async ({ data, command }) => {
    expect(seenWordings(data)).toEqual(Object.fromEntries(TEXTS.map((spec) => [spec.name, spec.shipped])));
    writeDocument(join(data, "texts_seen.json"), JSON.stringify({ ...seenWordings(data), wake: "Wake up." }));
    const listed = async (name: string) => (await command(name, {}) as unknown as { data: { texts: { name: string; changed: boolean; previous: string | null }[] } }).data.texts;
    expect((await listed("texts")).filter((text) => text.changed).map((text) => [text.name, text.previous])).toEqual([["wake", "Wake up."]]);
    expect((await listed("texts_seen")).filter((text) => text.changed)).toEqual([]);
    expect((await listed("texts")).filter((text) => text.changed)).toEqual([]);
    expect(seenWordings(data)?.["wake"]).toBe(required(TEXT_SPECS.get("wake")).shipped);
  });
});
