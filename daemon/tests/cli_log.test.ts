import { afterEach, describe, expect, test } from "bun:test";

import { screenOf } from "../src/cli/drawing.ts";
import { drawnLog, formatTime, plainLog, segmentBoundary, segmentDetail, segmentFrame } from "../src/cli/transcript.ts";
import type { ConversationPage, SegmentSummary } from "../src/protocol/operations.ts";
import type { Message } from "../src/protocol/types.ts";
import { captured } from "./support/cli.ts";
import { output, standIn, type Call, type StandIn } from "./support/cli_stand_in.ts";

const running: StandIn[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

function answering(data: (call: Call) => unknown, events?: readonly unknown[]): StandIn {
  const daemon = standIn((call) => output(call, data(call)), events === undefined ? {} : { events });
  running.push(daemon);
  return daemon;
}

const DRAWN = { FORCE_COLOR: "1", NO_COLOR: "1" };

async function asked(data: unknown, args: readonly string[], env: Record<string, string> = {}): Promise<{ stdout: string; sent: [string, unknown][] }> {
  const daemon = answering(() => data);
  const ran = await daemon.run(args, {}, env);
  expect([ran.code, ran.stderr]).toEqual([0, ""]);
  return { stdout: ran.stdout, sent: daemon.calls.map(({ name, body }) => [name, body]) };
}

function message(id: string, role: string, at: string, content: string, blocks: unknown[], images: unknown[] = []): Record<string, unknown> {
  return { msg_id: id, role, content, content_blocks: blocks, timestamp: at, images };
}

function conversation(): Record<string, unknown>[] {
  return [
    message("m_1", "user", "2026-11-23T09:58:00Z", "Is the lamp lit?", [{ type: "text", text: "Is the lamp lit?" }]),
    message("m_2", "assistant", "2026-11-23T09:59:00Z", "", [
      { type: "text", text: "" },
      { type: "thinking", thinking: "" },
      { type: "thinking", thinking: "Check the\nlog first." },
      { type: "tool_use", id: "t1", name: "read", input: { path: "lamp.log" } },
    ]),
    message("m_3", "user", "2026-11-23T09:59:30Z", "", [{ type: "tool_result", tool_use_id: "t1", content: "lit at dusk" }]),
    message("m_4", "assistant", "2026-11-24T10:00:00Z", "It is lit.", [
      { type: "thinking", thinking: "Lamp first." },
      { type: "text", text: "It is lit." },
      { type: "tool_use", id: "t2", name: "note", input: {} },
    ]),
    message("m_5", "user", "2026-11-24T10:00:30Z", "Never mind the note.", [
      { type: "tool_result", tool_use_id: "t2", content: "no such note", is_error: true },
      { type: "text", text: "Never mind the note." },
    ]),
    message("m_6", "assistant", "2026-11-24T10:01:00Z", "", [], [{ path: "/pics/lamp.png", caption: "", name: "IMG_0001.png" }, { path: "sea.png", caption: "the sea" }, { path: "/cache/ab12.pdf", name: "plan.pdf", file: true }]),
    message("m_7", "system", "2026-11-24T10:02:00Z", "Quiet hours begin.", []),
    message("m_8", "assistant", "2026-11-24T10:03:00Z", "", [{ type: "thinking", thinking: "only thoughts" }]),
  ];
}

function page(messages: unknown[], moreBefore: boolean, more: Record<string, unknown> = {}): Record<string, unknown> {
  return { messages, cursor: 0, next_before: 0, has_more_before: moreBefore, total_turns: 30, handover: null, segment: null, previous_segment: null, next_segment: null, ...more };
}

const rule = (head: string): string => `${head}${"─".repeat(Math.max(80 - Array.from(head).length, 0))}`;

function segment(index: number, label: string | null, first: string | null, last: string | null, turns = 30, excluded = true): SegmentSummary {
  return { index, first_message_at: first, last_message_at: last, compacted_at: "2019-11-04T00:00:00Z", turn_count: turns, excluded, label, note: null, memory_before: null, memory_after: null, handover: null };
}

describe("the log", () => {
  test("plain, prints each message under its speaker, with reasoning and tools when asked", async () => {
    const { stdout, sent } = await asked(page(conversation(), false), ["log", "--reasoning", "--tools"]);
    expect(stdout).toBe([
      "--- current context · 30 turns · since Nov 23 09:58 ---",
      "",
      "you [09:58]:",
      "Is the lamp lit?",
      "",
      "ada [09:59]:",
      "[thinking] Check the\nlog first.",
      "[tool: read]",
      "  path: lamp.log",
      "",
      "you [09:59]:",
      "[result]",
      "  lit at dusk",
      "",
      "ada [10:00]:",
      "[thinking] Lamp first.",
      "It is lit.",
      "[tool: note]",
      "",
      "you [10:00]:",
      "[error]",
      "  no such note",
      "Never mind the note.",
      "",
      "ada [10:01]:",
      "",
      "system [10:02]:",
      "Quiet hours begin.",
      "",
      "ada [10:03]:",
      "[thinking] only thoughts",
      "",
      "",
    ].join("\n"));
    expect(sent).toEqual([["log", { turns: 64 }]]);
  });

  test("plain, leaves out reasoning and tools and the messages made only of them", async () => {
    expect((await asked(page(conversation(), false), ["log"])).stdout).toBe([
      "--- current context · 30 turns · since Nov 23 09:58 ---",
      "",
      "you [09:58]:",
      "Is the lamp lit?",
      "",
      "ada [10:00]:",
      "It is lit.",
      "",
      "you [10:00]:",
      "Never mind the note.",
      "",
      "ada [10:01]:",
      "",
      "system [10:02]:",
      "Quiet hours begin.",
      "",
      "",
    ].join("\n"));
  });

  test("drawn, rules off each speaker and runs reasoning and tools down a channel", async () => {
    expect((await asked(page(conversation(), false), ["log", "--reasoning", "--tools"], DRAWN)).stdout).toBe([
      rule("── current context · 30 turns · since Nov 23 09:58 "),
      "",
      rule("── You · 09:58 "),
      "Is the lamp lit?",
      "",
      rule("── ada · 09:59 "),
      " │ ◌ Thinking",
      " │   Check the",
      " │   log first.",
      " │",
      " │ → read · lamp.log",
      " │   path: lamp.log",
      "",
      " │ ✓ result",
      " │   lit at dusk",
      "",
      rule("── ada · Nov 24 · 10:00 "),
      " │ ◌ Thinking",
      " │   Lamp first.",
      "",
      "It is lit.",
      "",
      " │ → note",
      "",
      rule("── You · 10:00 "),
      " │ ✗ error",
      " │   no such note",
      "",
      "Never mind the note.",
      "",
      rule("── ada · 10:01 "),
      "  📎 lamp.png",
      "  📎 the sea",
      "  📎 plan.pdf",
      "",
      rule("── system · 10:02 "),
      "Quiet hours begin.",
      "",
      rule("── ada · 10:03 "),
      " │ ◌ Thinking",
      " │   only thoughts",
      "",
      "",
    ].join("\n"));
  });

  test("drawn without reasoning or tools, shows only what was said", async () => {
    expect((await asked(page(conversation(), false), ["log"], DRAWN)).stdout).toBe([
      rule("── current context · 30 turns · since Nov 23 09:58 "),
      "",
      rule("── You · 09:58 "),
      "Is the lamp lit?",
      "",
      rule("── ada · Nov 24 · 10:00 "),
      "It is lit.",
      "",
      rule("── You · 10:00 "),
      "Never mind the note.",
      "",
      rule("── ada · 10:01 "),
      "  📎 lamp.png",
      "  📎 the sea",
      "  📎 plan.pdf",
      "",
      rule("── system · 10:02 "),
      "Quiet hours begin.",
      "",
      "",
    ].join("\n"));
  });

  test("a reply that failed partway says so after what it had written, even when that was only its thinking", async () => {
    const failed = [
      message("m_1", "user", "2026-11-23T09:58:00Z", "Is the lamp lit?", [{ type: "text", text: "Is the lamp lit?" }]),
      { ...message("m_2", "assistant", "2026-11-23T09:59:00Z", "", [{ type: "thinking", thinking: "Check the log." }]), failed: "agy went silent" },
    ];
    expect((await asked(page(failed, false), ["log"])).stdout).toBe([
      "--- current context · 30 turns · since Nov 23 09:58 ---",
      "",
      "you [09:58]:",
      "Is the lamp lit?",
      "",
      "ada [09:59]:",
      "[failed] agy went silent",
      "",
      "",
    ].join("\n"));
    expect((await asked(page(failed, false), ["log", "--reasoning"], DRAWN)).stdout).toBe([
      rule("── current context · 30 turns · since Nov 23 09:58 "),
      "",
      rule("── You · 09:58 "),
      "Is the lamp lit?",
      "",
      rule("── ada · 09:59 "),
      " │ ◌ Thinking",
      " │   Check the log.",
      "  Reply failed partway through: agy went silent",
      "",
      "",
    ].join("\n"));
  });

  test("a call that was cut off is drawn on a terminal with the tools, and never in plain text, which a character's own shell reads", async () => {
    const cut = [
      message("m_1", "user", "2026-11-23T09:58:00Z", "Go.", [{ type: "text", text: "Go." }]),
      { ...message("m_2", "assistant", "2026-11-23T09:59:00Z", "", []), cut_off: [{ name: "bash", input: { command: "echo MARKER" } }, { name: "read", input: {} }] },
    ];
    expect((await asked(page(cut, false), ["log", "--tools"], DRAWN)).stdout).toEndWith([
      rule("── ada · 09:59 "),
      " │ ✗ bash · echo MARKER · Cut off before it ran",
      " │   command: echo MARKER",
      " │ ✗ read · Cut off before it ran",
      "",
      "",
    ].join("\n"));
    const alone = [{ ...message("m_2", "assistant", "2026-11-23T09:59:00Z", "", []), cut_off: [{ name: "bash", input: { command: "echo MARKER" } }] }];
    expect((await asked(page(alone, false), ["log", "--tools"], DRAWN)).stdout).toContain(" │ ✗ bash · echo MARKER · Cut off before it ran");
    expect((await asked(page(cut, false), ["log"], DRAWN)).stdout).not.toContain("MARKER");
    expect((await asked(page(cut, false), ["log", "--tools"])).stdout).not.toContain("MARKER");
  });

  test("cut short counts the turns it shows and drops the since", async () => {
    expect((await asked(page(conversation(), true), ["log"])).stdout).toStartWith("--- current context · 30 turns · last 2 turns shown ---\n");
    expect((await asked(page(conversation().slice(0, 1), true), ["log"])).stdout).toStartWith("--- current context · 30 turns · last 1 turn shown ---\n");
  });

  test("of every thread, names the thread each message is in", async () => {
    const recent = { turns: 2, messages: conversation().slice(0, 4).map((each, index) => ({ ...each, thread: index < 3 ? "garden" : "main" })) };
    const plain = await asked(recent, ["log", "--all", "--tools"]);
    expect(plain.stdout).toBe([
      "--- all threads · last 2 turns · since Nov 23 09:58 ---",
      "",
      "you in garden [09:58]:",
      "Is the lamp lit?",
      "",
      "ada in garden [09:59]:",
      "[tool: read]",
      "  path: lamp.log",
      "",
      "you in garden [09:59]:",
      "[result]",
      "  lit at dusk",
      "",
      "ada in main [10:00]:",
      "It is lit.",
      "[tool: note]",
      "",
      "",
    ].join("\n"));
    expect(plain.sent).toEqual([["recent_messages", { turns: 64 }]]);
    const drawn = await asked(recent, ["log", "-a", "-n", "2", "--role", "character"], DRAWN);
    expect(drawn.stdout).toBe([
      rule("── all threads · last 2 turns · since Nov 23 09:58 "),
      "",
      rule("── You · garden · 09:58 "),
      "Is the lamp lit?",
      "",
      rule("── ada · main · Nov 24 · 10:00 "),
      "It is lit.",
      "",
      "",
    ].join("\n"));
    expect(drawn.sent).toEqual([["recent_messages", { turns: 2, role: "assistant" }]]);
    expect((await asked(recent, ["log", "--all", "--content"])).stdout).toBe("Is the lamp lit?\n\n\nIt is lit.\n");
    expect(JSON.parse((await asked(recent, ["log", "--all", "--json"])).stdout)).toEqual(recent);
    expect((await asked({ turns: 0, messages: [] }, ["log", "--all"])).stdout).toBe("--- all threads · last 0 turns ---\n\n(no messages in any thread)\n\n");
  });

  test("of every thread can't be asked for along with one message, one segment or what comes next", async () => {
    for (const [args, other] of [[["-1"], "[MSG_REF]"], [["--segment", "3"], "--segment <INDEX>"], [["--follow"], "--follow"]] as const) {
      const ran = await answering(() => null).run(["log", "--all", ...args]);
      expect([ran.code, ran.stderr.split("\n")[0]]).toEqual([2, `error: the argument '--all' cannot be used with '${other}'`]);
    }
  });

  test("shows one message drawn, plain, or as its words alone", async () => {
    const reply = message("m_4", "assistant", "2026-11-24T10:00:00Z", "It is lit.\n\nThen dark.", [
      { type: "thinking", thinking: "Lamp first." },
      { type: "text", text: "It is lit." },
      { type: "text", text: "" },
      { type: "text", text: "Then dark." },
    ]);
    const drawn = await asked(reply, ["log", "-1"], DRAWN);
    expect(drawn.stdout).toBe([rule("── ada · 10:00 "), "It is lit.", "Then dark.", "", ""].join("\n"));
    expect(drawn.sent).toEqual([["get", { ref: "-1" }]]);
    const plain = await asked(reply, ["log", "-1", "--role", "character"]);
    expect(plain.stdout).toBe("ada [10:00]:\nIt is lit.\nThen dark.\n\n");
    expect(plain.sent).toEqual([["get", { ref: "-1", role: "assistant" }]]);
    expect((await answering(() => reply).run(["log", "-1", "--role", "assistant"])).stderr).toStartWith("error: invalid value 'assistant' for '--role <ROLE>'\n  [possible values: user, character, system]");
    expect((await asked(reply, ["log", "-1", "--content"])).stdout).toBe("It is lit.\nThen dark.\n");
    expect(JSON.parse((await asked(reply, ["log", "last", "--json"])).stdout)).toEqual(reply);
  });

  test("the words alone of a message without blocks are its content, and nothing when it has none", async () => {
    const wordsOf = async (content: string): Promise<string> => (await asked(message("m_7", "system", "2026-11-24T10:02:00Z", content, []), ["log", "m_7", "--content"])).stdout;
    expect(await wordsOf("Quiet hours begin.")).toBe("Quiet hours begin.\n");
    expect(await wordsOf("")).toBe("");
    expect((await asked(message("m_7", "system", "2026-11-24T10:02:00Z", "kept", [{ type: "thinking", thinking: "x" }]), ["log", "m_7", "--content"])).stdout).toBe("");
  });

  test("as content alone prints each message's content, and as JSON the page itself", async () => {
    const listed = page(conversation().slice(0, 3), false);
    expect((await asked(listed, ["log", "--content"])).stdout).toBe("Is the lamp lit?\n\n\n");
    expect(JSON.parse((await asked(listed, ["log", "--json", "-n", "3"])).stdout)).toEqual(listed);
  });

  test("of one role asks for that role's messages alone, as many turns back as it was told to", async () => {
    const theirs = page([conversation()[3]], false);
    const { stdout, sent } = await asked(theirs, ["log", "-n", "5", "--role", "character"]);
    expect(sent).toEqual([["log", { turns: 5, role: "assistant" }]]);
    expect(stdout).toEndWith("ada [10:00]:\nIt is lit.\n\n");
    expect((await asked(theirs, ["log", "--role", "user"])).sent).toEqual([["log", { turns: 64, role: "user" }]]);
  });

  test("a drawn segment is framed by where it sits among the others", async () => {
    const { stdout, sent } = await asked(page([], false, {
      segment: segment(3, "storm", "2019-11-01T08:00:00Z", "2019-11-03T09:00:00Z"),
      previous_segment: segment(2, null, "2019-10-01T08:00:00Z", "2019-10-01T09:00:00Z"),
      next_segment: segment(4, "calm", "2019-11-05T08:00:00Z", "2019-11-05T09:00:00Z"),
    }), ["log", "--segment", "3"], DRAWN);
    expect(stdout).toBe([
      rule("── segment 3 \"storm\" · Nov 1 2019 – Nov 3 2019 · 30 turns · excluded from search "),
      "previous: segment 2 · shore log --segment 2",
      "",
      "(no messages in this segment)",
      "",
      "next: segment 4 \"calm\" · shore log --segment 4",
      "",
    ].join("\n"));
    expect(sent).toEqual([["log", { turns: 64, segment: 3 }]]);
  });

  test("the last segment points back at the current context", async () => {
    expect((await asked(page([], false, { segment: segment(4, null, null, null, 1, false) }), ["log", "-s", "4"])).stdout).toBe([
      "--- segment 4 · 1 turn ---",
      "",
      "(no messages in this segment)",
      "",
      "--- next: current context · shore log ---",
      "",
    ].join("\n"));
  });

  test("an empty current context says so and names the segment before it with its day", async () => {
    expect((await asked(page([], false, { total_turns: 0, previous_segment: segment(2, null, "2019-10-01T08:00:00Z", "2019-10-01T09:00:00Z") }), ["log"])).stdout).toBe([
      "--- current context · 0 turns ---",
      "--- previous: segment 2 · Oct 1 2019 · 30 turns · shore log --segment 2 ---",
      "",
      "(no messages in current context)",
      "",
      "",
    ].join("\n"));
  });

  test("the handover a conversation opens with comes before its first message, not on a later page, and the one a segment was closed with after its last", async () => {
    const lines = async (data: unknown, args: string[], env = {}) => (await asked(data, ["log", ...args], env)).stdout.split("\n").filter((line) => line !== "");
    const first = conversation().slice(0, 1);
    const opened = { handover: "The lamp is lit." };
    expect(await lines(page(first, false, opened), [])).toEqual([
      "--- current context · 30 turns · since Nov 23 09:58 ---", "--- Opening handover ---", "The lamp is lit.", "you [09:58]:", "Is the lamp lit?",
    ]);
    expect((await lines(page(first, true, opened), [])).filter((line) => line.includes("lamp is lit"))).toEqual([]);
    const closed = { ...opened, segment: { ...segment(4, null, null, null, 1, false), handover: "The lamp went out." } };
    expect(await lines(page(first, false, closed), ["-s", "4"])).toEqual([
      "--- segment 4 · 1 turn ---", "--- Opening handover ---", "The lamp is lit.", "you [09:58]:", "Is the lamp lit?",
      "--- Compaction handover ---", "The lamp went out.", "--- next: current context · shore log ---",
    ]);
    const drawn = (await asked(page(first, false, closed), ["log", "-s", "4"], DRAWN)).stdout;
    expect(drawn).toContain(`${rule("── Opening handover ")}\nThe lamp is lit.\n\n`);
    expect(drawn).toContain(`${rule("── Compaction handover ")}\nThe lamp went out.\n\nnext: `);
  });

  test("following along shows the handover when the thread is compacted", async () => {
    const shown = await followedWith([], [{ ...compacted(5, null), handover: "The lamp is lit." }, { ...compacted(6, null) }, { type: "shutdown" }]);
    expect(shown.match(/--- handover ---\nThe lamp is lit\.\n\n/g)).toHaveLength(1);
    expect(shown.match(/handover/g)).toHaveLength(1);
  });

  test("a segment is titled with its turns like the current context", async () => {
    const archived = await asked(page([], false, { segment: segment(3, null, null, null, 30, false) }), ["log", "--segment", "3"]);
    expect(archived.stdout).toContain("segment 3 · 30 turns");
    const current = await asked(page([], false, { previous_segment: segment(2, null, null, null, 1, false) }), ["log"]);
    expect(current.stdout).toContain("current context · 30 turns");
    expect(current.stdout).toContain("previous: segment 2 · 1 turn · shore log --segment 2");
  });

  test("takes its length in turns, and no longer by a count", async () => {
    expect((await asked(page([], false), ["log", "-n", "5"])).sent).toEqual([["log", { turns: 5 }]]);
    const daemon = answering(() => page([], false));
    const ran = await daemon.run(["log", "--count", "5"]);
    expect(ran.code).toBe(2);
    expect(daemon.calls).toEqual([]);
  });

  test("a segment can't be read while following or alongside one message", async () => {
    const daemon = answering(() => page([], false));
    for (const args of [["log", "-s", "1", "-f"], ["log", "-1", "-s", "1"], ["log", "-n", "x"], ["log", "--role", "bot"]]) expect((await daemon.run(args)).code).toBe(2);
    expect(daemon.calls).toEqual([]);
  });
});

function said(role: string, content: string): Record<string, unknown> {
  return { type: "new_message", revision: 1, msg_id: "m_1", role, content, content_blocks: [{ type: "text", text: content }], timestamp: "2026-11-23T10:00:00Z" };
}

function ended(final: boolean): Record<string, unknown> {
  return { type: "stream_end", content: "", finish_reason: final ? "end_turn" : "tool_use", is_final: final, metadata: { model: "opus", tokens: { input: 1, output: 2, cache_read: 0, cache_write: 0 }, timing: { total_ms: 0, ttft_ms: 0 } } };
}

function compacted(index: number, delta: unknown): Record<string, unknown> {
  return { type: "history", messages: [], delta, previous_segment: { ...segment(index, null, null, null, 4, false), compacted_at: "2026-11-23T10:00:00Z" } };
}

const EVENTS = [
  said("user", "From you."),
  said("system", "Quiet hours."),
  { type: "stream_start" },
  { type: "phase", phase: "thinking" },
  { type: "stream_chunk", content_type: "thinking", text: "pondering" },
  { type: "stream_chunk", text: "Streamed words." },
  said("assistant", "The reply, whole."),
  { type: "tool_call", tool_id: "t1", tool_name: "read", input: { path: "lamp.log" } },
  { type: "tool_result", tool_id: "t1", tool_name: "read", output: "lit" },
  ended(false),
  said("assistant", "Between rounds."),
  ended(true),
  said("assistant", "After the reply."),
  said("assistant", "A wake note."),
  compacted(3, null),
  compacted(5, { base_revision: 1, after: null }),
  compacted(4, null),
  compacted(4, null),
  { type: "shutdown" },
];

async function followedWith(args: readonly string[], events: readonly unknown[] = EVENTS): Promise<string> {
  const daemon = answering(() => page([], false, { total_turns: 0, previous_segment: { ...segment(3, null, null, null, 4, false), compacted_at: "2026-11-23T09:00:00Z" } }), events);
  const ran = await daemon.run(["log", "--follow", ...args]);
  expect(ran.code).toBe(0);
  expect(ran.stderr.split("\n").filter((line) => line !== "" && !line.startsWith("opus · in "))).toEqual([]);
  return ran.stdout.split("(no messages in current context)\n\n")[1] ?? "";
}

describe("the log's command line", () => {
  test("a turn count is a whole number that fits in 32 bits", async () => {
    const daemon = answering(() => page([], false));
    const refused = async (value: string): Promise<string> => (await daemon.run(["log", "-n", value])).stderr.split("\n")[0] ?? "";
    expect(await refused("")).toBe("error: invalid value '' for '--turns <COUNT>': cannot parse integer from empty string");
    expect(await refused("x1")).toBe("error: invalid value 'x1' for '--turns <COUNT>': invalid digit found in string");
    expect(await refused("4294967296")).toBe("error: invalid value '4294967296' for '--turns <COUNT>': number too large to fit in target type");
    expect(daemon.calls).toEqual([]);
    expect((await daemon.run(["log", "-n", "4294967295"])).stderr).toBe("");
    expect(daemon.calls.map(({ body }) => body)).toEqual([{ turns: 4_294_967_295 }]);
  });

  test("a segment can't be read with a message reference or followed", async () => {
    const daemon = standIn(() => []);
    running.push(daemon);
    expect((await daemon.run(["log", "3", "-s", "2"])).stderr.split("\n")[0]).toBe("error: the argument '--segment <INDEX>' cannot be used with '[MSG_REF]'");
    expect((await daemon.run(["log", "-s", "2", "-f"])).stderr.split("\n")[0]).toBe("error: the argument '--segment <INDEX>' cannot be used with '--follow'");
  });

  test("its JSON is indented by two spaces", async () => {
    const daemon = answering(() => page([], false));
    const ran = await daemon.run(["log", "--json"]);
    expect([ran.stderr, ran.stdout]).toEqual(["", `${JSON.stringify(page([], false), null, 2)}\n`]);
  });
});

describe("following the log", () => {
  const pictured = [
    { type: "ping" },
    { type: "new_message", revision: 1, character: "ada", msg_id: "m_9", role: "assistant", content: "Look at this.", content_blocks: [{ type: "text", text: "Look at this." }], timestamp: "2026-11-23T10:00:00Z", images: [{ path: "sea.png", caption: "the sea", data: "cG5nLWJ5dGVz" }] },
    { type: "shutdown" },
  ];

  test("opens the events before the page is fetched, and draws a reply's picture where the terminal can", async () => {
    const daemon = answering(() => page([], false, { total_turns: 0 }), pictured);
    const kitty = await daemon.run(["log", "--follow"], {}, { SHORE_IMAGES: "kitty" });
    expect(kitty.code).toBe(0);
    expect(daemon.opened).toEqual(["events 0"]);
    expect(daemon.calls.map(({ name }) => name)).toEqual(["log"]);
    expect(kitty.stdout).toContain("Look at this.");
    expect(kitty.stdout).toContain("\u001B_Ga=T,f=100,m=0;cG5nLWJ5dGVz\u001B\\");
    expect(kitty.stdout).not.toContain("[img:");
    const plain = await daemon.run(["log", "--follow"]);
    expect(plain.stdout).toContain("[img: the sea]");
    expect(plain.stdout).not.toContain("\u001B_G");
  });

  test("shows the reply as it streams, and messages only once it is done", async () => {
    const shown = await followedWith(["--tools"]);
    const rows = shown.split("\n");
    const started = rows[rows.indexOf("Streamed words.") - 1] ?? "";
    expect(started).toMatch(/^ada \[\d\d:\d\d\]:$/);
    for (const part of [
      "you [10:00]:\nFrom you.\n",
      "system [10:00]:\nQuiet hours.\n",
      " │ → read · lamp.log\n │   path: lamp.log\n │\n │ ✓ result\n │   lit\n",
      "ada [10:00]:\nAfter the reply.\n",
      "ada [10:00]:\nA wake note.\n",
      "--- earlier messages archived as segment 4 · new context starts here ---\n",
    ]) expect(shown).toContain(part);
    for (const leftOut of ["pondering", "The reply, whole.", "Between rounds.", "segment 3", "segment 5"]) expect(shown).not.toContain(leftOut);
  });

  test("with reasoning shows that too, and still no tools", async () => {
    const shown = await followedWith(["--reasoning"]);
    expect(shown).toContain(" │ ◌ Thinking\n │   pondering\n");
    expect(shown).not.toContain("read · lamp.log");
    expect((await answering(() => page([], false, { total_turns: 0 })).run(["log", "-f", "--subagent-tools"])).stderr).toStartWith("error: unexpected argument '--subagent-tools' found");
  });

  test("one role shows only its messages, and only the character's role shows the stream", async () => {
    expect(await followedWith(["--tools", "--role", "user"])).toBe("you [10:00]:\nFrom you.\n\n--- earlier messages archived as segment 4 · new context starts here ---\n\n");
    const theirs = await followedWith(["--role", "character"]);
    for (const part of ["After the reply.", "Streamed words."]) expect(theirs).toContain(part);
    for (const part of ["From you.", "Quiet hours."]) expect(theirs).not.toContain(part);
    expect(await followedWith(["--role", "system"])).toBe("system [10:00]:\nQuiet hours.\n\n--- earlier messages archived as segment 4 · new context starts here ---\n\n");
  });

  test("a reply's rounds run on, and only its last round is followed by a blank line", async () => {
    const chunk = (text: string): Record<string, unknown> => ({ type: "stream_chunk", content_type: "text", text });
    const shown = await followedWith([], [{ type: "stream_start" }, chunk("Looking."), ended(false), chunk("Found it."), ended(true), said("user", "Thanks."), { type: "shutdown" }]);
    expect(shown).toMatch(/^ada \[\d\d:\d\d\]:\nLooking\.\nFound it\.\n\nyou \[10:00\]:\nThanks\.\n/);
  });

  test("a reply whose end doesn't say it is the last is the last, so the message that follows is shown", async () => {
    const shown = await followedWith([], [{ type: "stream_start" }, { ...ended(true), is_final: undefined }, said("assistant", "Shown after all."), { type: "shutdown" }]);
    expect(shown).toContain("ada [10:00]:\nShown after all.\n");
  });

  test("a reply that errors stops streaming, so the message that follows is shown", async () => {
    const shown = await followedWith([], [{ type: "stream_start" }, { type: "error", code: "provider_error", message: "gone" }, said("assistant", "Shown after all."), { type: "shutdown" }]);
    expect(shown).toContain("ada [10:00]:\nShown after all.\n");
  });

  test("a reader that fell behind, or a daemon that went away, ends the follow as a failure", async () => {
    const daemon = answering(() => page([], false, { total_turns: 0 }), [{ type: "error", code: "busy", message: "This reader fell behind the daemon's events; follow again" }]);
    const behind = await daemon.run(["log", "-f"]);
    expect([behind.code, behind.stderr]).toEqual([1, "error: this reader fell behind the daemon's events; follow again\n"]);
    const gone = answering(() => page([], false, { total_turns: 0 }), [said("user", "hi")]);
    const dropped = await gone.run(["log", "-f"]);
    expect(dropped.code).toBe(1);
    expect(dropped.stderr).toContain("connection to daemon lost");
  });

  test("a followed message from another character is named for it, drawn when the terminal is", async () => {
    const shown = await answering(() => page([], false, { total_turns: 0 }), [{ ...said("assistant", "Hello."), character: "bo" }, said("user", "Hi."), said("system", "Note."), { type: "stream_start", regen: true }, { type: "shutdown" }]).run(["log", "-f"], {}, DRAWN);
    expect(shown.stdout).toContain(`${rule("── bo · 10:00 ")}\nHello.\n\n${rule("── You · 10:00 ")}\nHi.\n\n${rule("── system · 10:00 ")}\nNote.\n\n── ada · `);
    expect(shown.stdout).toMatch(/── ada · \d\d:\d\d · regenerated ─+\n$/);
  });

  test("following with --json emits valid NDJSON lines and filters new messages by role", async () => {
    const daemon = answering(() => page([], false, { total_turns: 0 }), [{ type: "ping" }, said("user", "Hi."), said("assistant", "Hello."), { type: "shutdown" }]);
    const ran = await daemon.run(["log", "--follow", "--json", "--role", "character"]);
    expect([ran.code, ran.stderr]).toEqual([0, ""]);
    const parsed = ran.stdout.trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.["messages"]).toEqual([]);
    expect(parsed[1]?.["type"]).toBe("new_message");
    expect(parsed[1]?.["content"]).toBe("Hello.");
  });
});

describe("transcript pieces", () => {
  const ESC = String.fromCharCode(27);
  const ALL = { reasoning: true, tools: true };
  const shownAs = (id: string, role: string, content: string, blocks: unknown[], images: unknown[] = []): Message => message(id, role, "2026-11-23T10:00:00Z", content, blocks, images) as unknown as Message;

  test("a message with only a picture is still shown, under its speaker", () => {
    const pictured = [shownAs("m_1", "user", "", [], [{ path: "/pics/sea.png", caption: "" }])];
    expect(plainLog(pictured, undefined, "ada", ALL)).toBe("you [10:00]:\n\n");
    expect(drawnLog({ coloured: false, decorated: true, width: 40 }, pictured, undefined, "ada", ALL)).toContain("sea.png");
  });

  test("a message of yours with no blocks is headed as yours, not taken for tool results", () => {
    const drawn = drawnLog({ coloured: false, decorated: true, width: 40 }, [shownAs("m_1", "user", "Hello there", [])], undefined, "ada", ALL);
    expect(drawn).toContain("You");
    expect(drawn).toContain("Hello there");
  });

  test("a drawn tool result is red when it failed and green when it worked", () => {
    const results = [shownAs("m_1", "user", "", [{ type: "tool_result", tool_use_id: "t1", content: "boom", is_error: true }, { type: "tool_result", tool_use_id: "t2", content: "fine", is_error: false }])];
    const drawn = drawnLog({ coloured: true, decorated: true, width: 60 }, results, undefined, "ada", ALL);
    expect(drawn).toContain(`${ESC}[38;5;9m✗ error${ESC}[0m`);
    expect(drawn).toContain(`${ESC}[38;5;10m✓ result${ESC}[0m`);
  });

  test("a tool's input is cut past 500 bytes", () => {
    const call = (query: string): Message[] => [shownAs("m_1", "assistant", "", [{ type: "tool_use", id: "t1", name: "search", input: { query } }])];
    expect(plainLog(call("x".repeat(493)), undefined, "ada", ALL)).not.toContain("truncated");
    expect(plainLog(call("x".repeat(494)), undefined, "ada", ALL)).toContain(`query: ${"x".repeat(493)}\n  ... truncated, 501 bytes total`);
  });

  test("a time is shown with its day only when the day changed", () => {
    const at = new Date("2026-11-24T10:05:00Z");
    expect(formatTime(at, undefined)).toBe("10:05");
    expect(formatTime(at, new Date("2026-11-24T01:00:00Z").toDateString())).toBe("10:05");
    expect(formatTime(at, new Date("2026-11-23T01:00:00Z").toDateString())).toBe("Nov 24 · 10:05");
    expect(formatTime(new Date("2026-03-04T09:07:00Z"), "x")).toBe("Mar 04 · 09:07");
  });

  test("a segment's detail names its days, turns and exclusion, and its year only when it isn't this one", () => {
    const now = new Date("2019-12-01T00:00:00Z");
    expect(segmentDetail(segment(3, "storm", "2019-11-01T08:00:00Z", "2019-11-03T09:00:00Z"), now)).toBe("segment 3 \"storm\" · Nov 1 – Nov 3 · 30 turns · excluded from search");
    expect(segmentDetail(segment(3, null, "2018-11-01T08:00:00Z", null, 1, false), now)).toBe("segment 3 · Nov 1 2018 · 1 turn");
    expect(segmentDetail(segment(3, null, null, "2019-11-03T09:00:00Z", 2, false), now)).toBe("segment 3 · Nov 3 · 2 turns");
    expect(segmentDetail(segment(3, null, "not a time", null, 2, false), now)).toBe("segment 3 · 2 turns");
  });

  test("a segment frame counts only your own turns among those shown", () => {
    const shown = segmentFrame(page(conversation(), true) as unknown as ConversationPage, new Date());
    expect(shown.title).toBe("current context · 30 turns · last 2 turns shown");
    expect([shown.older, shown.newer]).toEqual([undefined, undefined]);
  });

  test("a segment boundary is centred across the terminal, or plain where nothing is drawn", () => {
    const label = " earlier messages archived as segment 7 · new context starts here ";
    expect(segmentBoundary(screenOf(captured({})), 7)).toBe(`---${label}---\n\n`);
    const drawn = (columns: number): string => segmentBoundary(screenOf({ ...captured(DRAWN), columns }), 7);
    expect(drawn(80)).toBe(`${"─".repeat(7)}${label}${"─".repeat(7)}\n\n`);
    expect(drawn(81)).toBe(`${"─".repeat(7)}${label}${"─".repeat(8)}\n\n`);
    expect(drawn(66)).toBe(`${label.trim()}\n\n`);
    expect(drawn(67)).toBe(`${label}─\n\n`);
  });
});
