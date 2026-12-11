import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { dirname, join } from "node:path";

import { decodeEvent } from "../src/autonomy/wake_log.ts";
import { keepWakeRecord, wakeRecord } from "../src/autonomy/wake_record.ts";
import { deleteWake, type WakeDeleteContext } from "../src/commands/delete_wake.ts";
import type { ConversationEngine } from "../src/engine/conversation.ts";
import type { ContentBlock, Message } from "../src/engine/types.ts";
import { shoreLog } from "../src/log.ts";
import { closeStorageConnections, insertEvent, unpack, withStorage } from "../src/storage/store.ts";
import { Texts } from "../src/texts/texts.ts";
import { outcomeOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(closeStorageConnections);

const minute = (n: number): string => new Date(Date.UTC(2026, 9, 30, 12, n)).toISOString();

function said(msg_id: string, at: number, role: Message["role"], blocks: ContentBlock[], autonomous = false): Message {
  const content = blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join("");
  return { msg_id, role, content, images: [], content_blocks: blocks, timestamp: minute(at), ...(autonomous ? { origin: "autonomous" as const } : {}) };
}

const words = (text: string): ContentBlock[] => [{ type: "text", text }];
const user = (id: string, at: number, text: string) => said(id, at, "user", words(text));
const reply = (id: string, at: number, text: string) => said(id, at, "assistant", words(text));
const opening = (id: string, at: number, text = "[wake]") => said(id, at, "user", words(text), true);
const note = (id: string, at: number, text: string) => said(id, at, "system", words(text), true);
const sent = (id: string, at: number, text: string) => said(id, at, "assistant", words(text), true);
const calls = (id: string, at: number) => said(id, at, "assistant", [{ type: "tool_use", id: `tool-${id}`, name: "read", input: {} }]);
const results = (id: string, at: number, of: string) => said(id, at, "user", [{ type: "tool_result", tool_use_id: `tool-${of}`, content: "ok" }]);
const ofWake = (at: number, ranIn = "main") => (message: Message): Message => ({ ...message, wake: { at: minute(at), thread: ranIn } });

interface Fake { engine: ConversationEngine; removed: string[][] }

let dirs = 0;

function thread(id: string, messages: Message[], options: { vanishes?: boolean; fails?: string } = {}): Fake {
  let shown = messages;
  let looks = 0;
  const removed: string[][] = [];
  const engine = {
    thread: id,
    conversationDir: join(testTmp("shore-delete-wake"), String((dirs += 1)), id),
    messages: () => {
      looks += 1;
      return options.vanishes === true && looks > 1 ? [] : shown;
    },
    deleteMessages: async (ids: readonly string[]) => {
      if (options.fails !== undefined) throw new Error(options.fails);
      removed.push([...ids]);
      shown = shown.filter((message) => !ids.includes(message.msg_id));
    },
  } as unknown as ConversationEngine;
  return { engine, removed };
}

async function character(): Promise<string> {
  return join(await mkdtemp(testTmp("shore-delete-wake-")), "ada");
}

function context(here: Fake, all: readonly Fake[], wakes: string | undefined, characterDir: string, threads = all.map((each) => each.engine.thread), opened: string[] = [], archived: readonly string[] = []): WakeDeleteContext {
  return {
    engine: here.engine,
    characterDir,
    wakes,
    threads,
    archived,
    texts: new Texts(),
    engineFor: async (id) => {
      opened.push(id);
      const found = all.find((each) => each.engine.thread === id);
      if (found === undefined) throw new Error(`no thread ${id}`);
      return found.engine;
    },
  };
}

const MAIN = (): Message[] => [
  user("u1", 0, "hello"), reply("r1", 0, "hi"),
  opening("w0", 5), sent("s0", 5, "Morning."),
  opening("w1", 10), note("n1", 11, 'This wake\'s working is in "Wakes": 1 tool call.'), sent("s1", 11, "I found the keeper's log."),
  user("u2", 20, "thanks"), reply("r2", 20, "any time"),
];

const WAKES = (): Message[] => [
  opening("k0", 5, '[wake in "main"]'), reply("f0", 5, "Said good morning."),
  opening("k1", 10, '[wake in "main"]'), calls("c1", 10), results("c1r", 10, "c1"), reply("f1", 11, "Done."),
];

const TAGGED_MAIN = (): Message[] => [
  user("u1", 0, "hello"), reply("r1", 0, "hi"),
  ...[opening("w0", 5), sent("s0", 5, "Morning.")].map(ofWake(5)),
  ...[opening("w1", 10), note("n1", 11, 'This wake\'s working is in "Wakes": 1 tool call.'), sent("s1", 11, "I found the keeper's log.")].map(ofWake(10)),
  sent("x1", 12, "The beans are up."),
  note("x2", 13, "[Shore compacted the garden thread.]"),
  user("u2", 20, "thanks"), reply("r2", 20, "any time"),
];

const TAGGED_WAKES = (): Message[] => [
  ...[opening("k0", 5, '[wake in "main"]'), reply("f0", 5, "Said good morning.")].map(ofWake(5)),
  ...[opening("k1", 10, '[wake in "main"]'), calls("c1", 10), results("c1r", 10, "c1"), reply("f1", 11, "Done.")].map(ofWake(10)),
];

test("a wake picked by any of its messages goes with everything it wrote, here and in the wakes thread, and nothing else that landed in its thread before the user's next message, and its thread's record goes back to the wake before it", async () => {
  const dir = await character();
  keepWakeRecord(dir, "main", { through: Date.parse(minute(10)) });
  const main = thread("main", TAGGED_MAIN());
  const wakes = thread("wakes", TAGGED_WAKES());
  const opened: string[] = [];
  expect(await deleteWake(context(main, [main, wakes], "wakes", dir, ["main", "wakes"], opened), { ref: "x1" })).toStrictEqual({ threads: [
    { thread: "main", deleted: ["w1", "n1", "s1"] },
    { thread: "wakes", deleted: ["k1", "c1", "c1r", "f1"] },
  ] });
  expect([main.removed, wakes.removed, opened]).toEqual([[["w1", "n1", "s1"]], [["k1", "c1", "c1r", "f1"]], ["wakes"]]);
  expect(main.engine.messages().map((message) => message.msg_id)).toEqual(["u1", "r1", "w0", "s0", "x1", "x2", "u2", "r2"]);
  expect(wakeRecord(dir, "main")).toEqual({ through: Date.parse(minute(5)) });
});

test("from the wakes thread a wake is taken out of the thread it says it ran in, without opening any other, and if that thread can't be opened only the wakes thread's part goes", async () => {
  const dir = await character();
  const main = thread("main", TAGGED_MAIN());
  const wakes = thread("wakes", TAGGED_WAKES());
  const opened: string[] = [];
  expect(await deleteWake(context(wakes, [main, wakes], "wakes", dir, ["wakes", "side", "main"], opened), { ref: "c1" })).toStrictEqual({ threads: [
    { thread: "main", deleted: ["w1", "n1", "s1"] },
    { thread: "wakes", deleted: ["k1", "c1", "c1r", "f1"] },
  ] });
  expect(opened).toEqual(["main"]);

  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const left = thread("wakes", TAGGED_WAKES().map(ofWake(5, "gone")));
    expect(await deleteWake(context(left, [left], "wakes", dir, ["wakes", "main"]), { ref: "f0" })).toStrictEqual({ threads: [{ thread: "wakes", deleted: ["k0", "f0", "k1", "c1", "c1r", "f1"] }] });
    expect(warned.mock.calls).toEqual([['shore: a wake being deleted wasn\'t looked for in "gone", which couldn\'t be opened: Error: no thread gone']]);
  } finally {
    warned.mockRestore();
  }
});

test("a copy of a wake in a thread forked from the one it ran in goes from there alone, and a wakes thread that can't be opened doesn't stop a wake going from the thread it ran in", async () => {
  const dir = await character();
  const fork = thread("side", TAGGED_MAIN());
  const wakes = thread("wakes", TAGGED_WAKES());
  const opened: string[] = [];
  expect(await deleteWake(context(fork, [fork, wakes], "wakes", dir, ["main", "side", "wakes"], opened), { ref: "w1" })).toStrictEqual({ threads: [{ thread: "side", deleted: ["w1", "n1", "s1"] }] });
  expect([wakes.removed, opened]).toEqual([[], []]);

  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const main = thread("main", TAGGED_MAIN());
    expect(await deleteWake(context(main, [main], "wakes", dir, ["main", "wakes"]), { ref: "s1" })).toStrictEqual({ threads: [{ thread: "main", deleted: ["w1", "n1", "s1"] }] });
    expect(warned.mock.calls).toEqual([['shore: a wake being deleted wasn\'t looked for in "wakes", which couldn\'t be opened: Error: no thread wakes']]);
  } finally {
    warned.mockRestore();
  }
});

test("from the wakes thread a wake that ran in a thread archived since goes from the wakes thread alone, and the thread it ran in is named, whether the wake was marked or its opening names it", async () => {
  const dir = await character();
  const main = thread("main", TAGGED_MAIN());
  const marked = thread("wakes", TAGGED_WAKES());
  const opened: string[] = [];
  expect(await deleteWake(context(marked, [main, marked], "wakes", dir, ["wakes"], opened, ["main"]), { ref: "k1" })).toStrictEqual({
    threads: [{ thread: "wakes", deleted: ["k1", "c1", "c1r", "f1"] }],
    archived: "main",
  });
  const named = thread("wakes", WAKES());
  expect(await deleteWake(context(named, [main, named], "wakes", dir, ["wakes", "side"], opened, ["old", "main"]), { ref: "f1" })).toStrictEqual({
    threads: [{ thread: "wakes", deleted: ["k1", "c1", "c1r", "f1"] }],
    archived: "main",
  });
  expect([main.removed, opened]).toEqual([[], []]);
});

test("a wake from before wakes were marked goes from its opening up to the next message from the user, and from the wakes thread is looked for in the thread its opening names", async () => {
  const dir = await character();
  keepWakeRecord(dir, "main", { through: Date.parse(minute(10)) });
  const main = thread("main", MAIN());
  const wakes = thread("wakes", [...WAKES().slice(0, 2), { ...opening("k1", 10, '[wake in "main"]\n\n[It is noon.]'), content: '[wake in "main"]\n\n[It is noon.]' }, ...WAKES().slice(3)]);
  const opened: string[] = [];
  expect(await deleteWake(context(wakes, [main, wakes], "wakes", dir, ["wakes", "side", "main"], opened), { ref: "c1" })).toStrictEqual({ threads: [
    { thread: "main", deleted: ["w1", "n1", "s1"] },
    { thread: "wakes", deleted: ["k1", "c1", "c1r", "f1"] },
  ] });
  expect([main.removed, wakes.removed, opened]).toEqual([[["w1", "n1", "s1"]], [["k1", "c1", "c1r", "f1"]], ["main"]]);
  expect(wakeRecord(dir, "main")).toEqual({ through: Date.parse(minute(5)) });

  const alone = thread("wakes", WAKES());
  const bare = thread("main", [user("u1", 0, "hello")]);
  expect(await deleteWake(context(alone, [alone, bare], "wakes", dir), { ref: "k0" }), "its other half is gone").toStrictEqual({ threads: [{ thread: "wakes", deleted: ["k0", "f0"] }] });
  expect(bare.removed).toEqual([]);
});

test("a wake from before wakes were marked, whose opening names no thread there is, is looked for in every other thread, past those without it or that can't be opened", async () => {
  const dir = await character();
  const side = thread("side", [user("u9", 1, "a side matter"), opening("w9", 7), sent("s9", 7, "Side note.")]);
  const main = thread("main", MAIN());
  const wakes = thread("wakes", WAKES().map((message) => message.msg_id === "k1" ? { ...message, content: "[woken for main]", content_blocks: words("[woken for main]") } : message));
  const opened: string[] = [];
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    expect(await deleteWake(context(wakes, [main, side, wakes], "wakes", dir, ["wakes", "broken", "side", "main"], opened), { ref: "f1" })).toStrictEqual({ threads: [
      { thread: "main", deleted: ["w1", "n1", "s1"] },
      { thread: "wakes", deleted: ["k1", "c1", "c1r", "f1"] },
    ] });
    expect(warned.mock.calls).toEqual([['shore: a wake being deleted wasn\'t looked for in "broken", which couldn\'t be opened: Error: no thread broken']]);
  } finally {
    warned.mockRestore();
  }
  expect([side.removed, opened]).toEqual([[], ["broken", "side", "main"]]);
});

test("a wake whose working stayed in its own thread, or that the wakes thread doesn't hold, is deleted there alone", async () => {
  const dir = await character();
  const kept = (): Message[] => [user("u1", 0, "hello"), opening("w1", 10), calls("c1", 10), results("c1r", 10, "c1"), reply("f1", 11, "Done."), sent("s1", 11, "Found it.")];
  const own = thread("main", kept());
  expect(await deleteWake(context(own, [own], undefined, dir), { ref: "w1" })).toStrictEqual({ threads: [{ thread: "main", deleted: ["w1", "c1", "c1r", "f1", "s1"] }] });

  const older = thread("main", kept());
  const wakes = thread("wakes", WAKES().slice(0, 2));
  expect(await deleteWake(context(older, [older, wakes], "wakes", dir), { ref: "-1" })).toStrictEqual({ threads: [{ thread: "main", deleted: ["w1", "c1", "c1r", "f1", "s1"] }] });
  expect(wakes.removed).toEqual([]);
});

test("a message that isn't part of a wake can't be deleted as one, nor one that isn't there", async () => {
  const dir = await character();
  const main = thread("main", MAIN());
  const ask = async (ref: string) => await deleteWake(context(main, [main], "wakes", dir), { ref }).then(() => "deleted", (error: unknown) => (error as Error).message);
  expect([await ask("u1"), await ask("r1"), await ask("r2"), await ask("u2"), await ask("nope")]).toEqual([
    "message u1 is not part of a wake",
    "message r1 is not part of a wake",
    "message r2 is not part of a wake",
    "message u2 is not part of a wake",
    "message not found: nope",
  ]);
  const opened = thread("main", [note("n0", 0, "Compacted."), user("u1", 1, "hello")]);
  expect(await deleteWake(context(opened, [opened], undefined, dir), { ref: "n0" }).catch((error: unknown) => (error as Error).message)).toBe("message n0 is not part of a wake");
  expect(main.removed).toEqual([]);
});

test("a wake already gone from a thread by the time it is deleted there is left as it is, and a delete that fails says why", async () => {
  const dir = await character();
  const main = thread("main", MAIN());
  const wakes = thread("wakes", WAKES(), { vanishes: true });
  expect(await deleteWake(context(main, [main, wakes], "wakes", dir), { ref: "w1" })).toStrictEqual({ threads: [
    { thread: "main", deleted: ["w1", "n1", "s1"] },
    { thread: "wakes", deleted: [] },
  ] });
  expect(wakes.removed).toEqual([]);

  const failing = thread("main", MAIN(), { fails: "the disk is full" });
  expect(await deleteWake(context(failing, [failing], undefined, dir), { ref: "w1" }).catch((error: unknown) => (error as Error).message)).toBe("the disk is full");
});

const stamp = (n: number, seconds = 0): string => new Date(Date.UTC(2026, 9, 30, 12, n, seconds)).toISOString().replace(/\.\d{3}Z$/, "+00:00");

function logged(dir: string, events: readonly [string, string, string, string?][]): void {
  withStorage(dirname(dir), (db) => {
    for (const [timestamp, kind, detail, key] of events) insertEvent(db, { character: "ada", kind: "wake", key, timestamp, content: JSON.stringify({ timestamp, kind, detail }) });
  });
}

function logLeft(dir: string): string[] {
  return withStorage(dirname(dir), (db) => (db.query("SELECT content FROM events ORDER BY id").all() as { content: Uint8Array }[])
    .map((row) => decodeEvent(unpack(row.content))?.detail ?? ""));
}

const KEYED = (ranIn = "main"): [string, string, string, string?][] => [
  [stamp(5), "tick_fired", `Woken in "${ranIn}" by trigger "dawn"`, `${ranIn} ${minute(5)}`],
  [stamp(6), "message_sent", "Autonomous message sent: Morning.", `${ranIn} ${minute(5)}`],
  [stamp(10), "tick_fired", `Woken in "${ranIn}" by trigger "noon"`, `${ranIn} ${minute(10)}`],
  [stamp(11), "wake", "User returned — idle counter reset"],
  [stamp(12), "tool_use", "Tool: read → the keeper's log", `${ranIn} ${minute(10)}`],
  [stamp(12), "message_sent", "Autonomous message sent: I found the keeper's log.", `${ranIn} ${minute(10)}`],
];

test("a deleted wake's lines go from the wake log, from the thread it ran in or from the wakes thread, even when the thread it ran in can't be opened or is archived, and the other wakes' lines stay", async () => {
  const left = ["Woken in \"main\" by trigger \"dawn\"", "Autonomous message sent: Morning.", "User returned — idle counter reset"];
  const ranIn = await character();
  logged(ranIn, KEYED());
  const main = thread("main", TAGGED_MAIN());
  await deleteWake(context(main, [main, thread("wakes", TAGGED_WAKES())], "wakes", ranIn), { ref: "s1" });
  expect(logLeft(ranIn)).toEqual(left);

  const fromWakes = await character();
  logged(fromWakes, KEYED());
  const wakes = thread("wakes", TAGGED_WAKES());
  await deleteWake(context(wakes, [thread("main", TAGGED_MAIN()), wakes], "wakes", fromWakes), { ref: "f1" });
  expect(logLeft(fromWakes)).toEqual(left);

  const unopened = await character();
  logged(unopened, KEYED("gone"));
  const alone = thread("wakes", TAGGED_WAKES().map((message) => ({ ...message, wake: { at: message.wake?.at ?? "", thread: "gone" } })));
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    await deleteWake(context(alone, [alone], "wakes", unopened, ["wakes", "main"]), { ref: "c1" });
  } finally {
    warned.mockRestore();
  }
  expect(logLeft(unopened)).toEqual(left.map((line) => line.replace('"main"', '"gone"')));

  const archived = await character();
  logged(archived, KEYED());
  const kept = thread("wakes", TAGGED_WAKES());
  await deleteWake(context(kept, [kept], "wakes", archived, ["wakes"], [], ["main"]), { ref: "k1" });
  expect(logLeft(archived)).toEqual(left);
});

test("a copy of a wake deleted from a thread forked from the one it ran in leaves the wake's lines in the wake log, since the wake itself is still there", async () => {
  const dir = await character();
  logged(dir, KEYED());
  const fork = thread("side", TAGGED_MAIN());
  await deleteWake(context(fork, [fork, thread("wakes", TAGGED_WAKES())], "wakes", dir, ["main", "side", "wakes"]), { ref: "w1" });
  expect(logLeft(dir)).toEqual(KEYED().map(([, , detail]) => detail));
});

test("a wake from before its lines were kept with it loses the firing that started it and what it wrote after, found in the thread it ran in, or the archived one its opening names", async () => {
  const unkeyed = (): [string, string, string][] => [
    [stamp(5), "tick_fired", 'Woken in "main" by trigger "dawn"'],
    [stamp(6), "message_sent", "Autonomous message sent: Morning."],
    [stamp(10), "tick_fired", 'Woken in "main" by trigger "noon"'],
    [stamp(10, 30), "wake", "User returned — idle counter reset"],
    [stamp(12), "message_sent", "Autonomous message sent: I found the keeper's log."],
  ];
  const left = ['Woken in "main" by trigger "dawn"', "Autonomous message sent: Morning.", "User returned — idle counter reset"];
  const own = await character();
  logged(own, unkeyed());
  const main = thread("main", MAIN());
  await deleteWake(context(main, [main], undefined, own), { ref: "s1" });
  expect(logLeft(own)).toEqual(left);

  const named = await character();
  logged(named, unkeyed());
  const wakes = thread("wakes", WAKES());
  await deleteWake(context(wakes, [wakes], "wakes", named, ["wakes"], [], ["main"]), { ref: "f1" });
  expect(logLeft(named)).toEqual(left);

  const nowhere = await character();
  const elsewhere = unkeyed().map(([at, kind, detail]): [string, string, string] => [at, kind, detail.replace('"main"', '"undefined"')]);
  logged(nowhere, elsewhere);
  const lost = thread("wakes", WAKES().map((message) => message.msg_id === "k1" ? { ...message, content: "[woken for main]", content_blocks: words("[woken for main]") } : message));
  await deleteWake(context(lost, [lost], "wakes", nowhere, ["wakes"]), { ref: "f1" });
  expect(logLeft(nowhere), "the thread it ran in can't be told, so a thread that happens to be called undefined keeps its lines").toEqual(elsewhere.map(([, , detail]) => detail));
});

const APART_MAIN = (): Message[] => [
  user("u1", 0, "hello"), reply("r1", 0, "hi"),
  ofWake(5)(sent("s0", 6, "Morning.")),
  ofWake(10)(sent("s1", 11, "I found the keeper's log.")),
  user("u2", 20, "thanks"), reply("r2", 20, "any time"),
];

const APART_WAKES = (): Message[] => [
  ...[opening("k0", 5, '[wake for "main"]'), reply("f0", 6, "Said good morning.")].map(ofWake(5)),
  ...[opening("k1", 10, '[wake for "main"]'), calls("c1", 10), results("c1r", 10, "c1"), reply("f1", 11, "Done.")].map(ofWake(10)),
];

test("a wake that ran apart is picked by the message it left in its thread, goes from there and from the wakes thread, and its thread's record goes back to the wake before it, while a message of the user's there is no wake", async () => {
  const dir = await character();
  keepWakeRecord(dir, "main", { through: Date.parse(minute(10)) });
  const main = thread("main", APART_MAIN());
  const wakes = thread("wakes", APART_WAKES());
  const opened: string[] = [];
  expect(await outcomeOf(deleteWake(context(main, [main, wakes], "wakes", dir, ["main", "wakes"], opened), { ref: "u2" }))).toThrow("message u2 is not part of a wake");
  expect(await deleteWake(context(main, [main, wakes], "wakes", dir, ["main", "wakes"], opened), { ref: "s1" })).toStrictEqual({ threads: [
    { thread: "main", deleted: ["s1"] },
    { thread: "wakes", deleted: ["k1", "c1", "c1r", "f1"] },
  ] });
  expect(main.engine.messages().map((message) => message.msg_id)).toEqual(["u1", "r1", "s0", "u2", "r2"]);
  expect(wakeRecord(dir, "main")).toEqual({ through: Date.parse(minute(5)) });
});

test("without a wakes thread a message a wake left in its thread is no wake to delete", async () => {
  const dir = await character();
  const main = thread("main", APART_MAIN());
  expect(await outcomeOf(deleteWake(context(main, [main], undefined, dir), { ref: "s1" }))).toThrow("message s1 is not part of a wake");
});

test("deleting a wake that ran apart leaves its thread's record alone once a later wake for that thread has run, and one that sent nothing is still forgotten there", async () => {
  const dir = await character();
  keepWakeRecord(dir, "main", { through: Date.parse(minute(10)) });
  const later = [opening("k2", 15, '[wake for "main"]'), reply("f2", 16, "Nothing new.")].map(ofWake(15));
  const main = thread("main", APART_MAIN());
  const wakes = thread("wakes", [...APART_WAKES(), ...later]);
  expect(await deleteWake(context(wakes, [main, wakes], "wakes", dir), { ref: "c1" })).toStrictEqual({ threads: [
    { thread: "main", deleted: ["s1"] },
    { thread: "wakes", deleted: ["k1", "c1", "c1r", "f1"] },
  ] });
  expect(wakeRecord(dir, "main")).toEqual({ through: Date.parse(minute(10)) });

  const silent = thread("main", [user("u1", 0, "hello"), reply("r1", 0, "hi")]);
  const kept = thread("wakes", APART_WAKES());
  keepWakeRecord(dir, "main", { through: Date.parse(minute(10)) });
  expect(await deleteWake(context(kept, [silent, kept], "wakes", dir), { ref: "f1" })).toStrictEqual({ threads: [{ thread: "wakes", deleted: ["k1", "c1", "c1r", "f1"] }] });
  expect(wakeRecord(dir, "main")).toEqual({ through: Date.parse(minute(5)) });
});
