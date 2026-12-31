import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { ConversationEngine, type History, type HistoryPageLimit } from "../src/engine/conversation.ts";
import { HISTORY_DB_FILE, HistoryStore } from "../src/engine/history_store.ts";
import { refreshConversation } from "../src/engine/lifecycle.ts";
import type { ContentBlock, Message, Role } from "../src/engine/types.ts";
import { required } from "../src/util/required.ts";
import { testTmp } from "./support/tmp.ts";

const MINUTE = 60_000;
const T0 = Date.UTC(2026, 9, 30, 12);
const at = (minutes: number): string => new Date(T0 + minutes * MINUTE).toISOString();

const text = (value: string): ContentBlock => ({ type: "text", text: value });
const use = (id: string): ContentBlock => ({ type: "tool_use", id, name: "read", input: {} });
const result = (id: string): ContentBlock => ({ type: "tool_result", tool_use_id: id, content: `read ${id}` });

let minute = 0;
function said(id: string, role: Role, words: string | ContentBlock[], extra: Partial<Message> = {}): Message {
  const blocks = typeof words === "string" ? [text(words)] : words;
  minute += 1;
  return { msg_id: id, role, content: typeof words === "string" ? words : "", images: [], content_blocks: blocks, timestamp: at(minute), ...extra };
}

const ids = (messages: readonly Message[]): string[] => messages.map((message) => message.msg_id);
const deltas = (histories: readonly History[]): [string[], History["delta"]][] => histories.map((history) => [ids(history.messages), history.delta]);

async function dataDir(): Promise<string> {
  return await mkdtemp(testTmp("shore-conversation-history-"));
}

async function engineWith(messages: Message[], data?: string): Promise<{ engine: ConversationEngine; histories: History[]; data: string }> {
  const dir = data ?? (await dataDir());
  const histories: History[] = [];
  const engine = await ConversationEngine.load("ada", dir, (history) => histories.push(history));
  for (const message of messages) await engine.appendMessage(message);
  histories.length = 0;
  return { engine, histories, data: dir };
}

async function reopened(messages: Message[]): Promise<{ engine: ConversationEngine; histories: History[] }> {
  const { engine: writer, data } = await engineWith(messages);
  writer.close();
  const histories: History[] = [];
  const engine = await ConversationEngine.load("ada", data, (history) => histories.push(history));
  return { engine, histories };
}

describe("updates sent as a conversation grows", () => {
  test("a conversation's first message is sent with nothing before it", async () => {
    const { engine, histories } = await engineWith([]);
    await engine.appendMessage(said("u1", "user", "hello"));
    expect(deltas(histories)).toEqual([[["u1"], { base_revision: 0, after: null }]]);
    expect([histories[0]?.revision, histories[0]?.selected_character, histories[0]?.selected_thread]).toEqual([1, "ada", "main"]);
  });

  test("an open conversation told its file changed elsewhere reads it again and sends it whole", async () => {
    const { engine, histories, data } = await engineWith([said("u1", "user", "hello")]);
    const other = await ConversationEngine.load("ada", data);
    await other.appendMessage(said("a1", "assistant", "hi"));
    other.close();
    await refreshConversation(engine.conversationDir);
    expect(ids(engine.messages())).toEqual(["u1", "a1"]);
    expect(histories.map((history) => [history.delta, history.revision, ids(history.messages)])).toEqual([[undefined, 2, ["u1", "a1"]]]);
  });

  test("the first update after a conversation is opened resends its last turn, after the turn before it", async () => {
    const plain = await reopened([said("u1", "user", "hello"), said("a1", "assistant", "hi"), said("u2", "user", "again"), said("a2", "assistant", "yes")]);
    await plain.engine.appendMessage(said("u3", "user", "and?"));
    expect(deltas(plain.histories)).toEqual([[["a2", "u3"], { base_revision: 0, after: "u2" }]]);

    const looped = await reopened([said("u1", "user", "hello"), said("a1", "assistant", [use("t1")]), said("r1", "user", [result("t1")]), said("a2", "assistant", "found")]);
    await looped.engine.appendMessage(said("u2", "user", "thanks"));
    expect(deltas(looped.histories)).toEqual([[["a2", "u2"], { base_revision: 0, after: "u1" }]]);
    expect(looped.histories[0]?.messages[0]?.content_blocks).toEqual([use("t1"), result("t1"), text("found")]);
  });

  test("each update resends the turn it changed, merged with the tool calls before it, after the turn before that", async () => {
    const { engine, histories } = await engineWith([said("u1", "user", "hello"), said("a1", "assistant", "hi")]);
    for (const message of [
      said("u2", "user", "look"),
      said("a2", "assistant", [use("t1")]),
      said("r2", "user", [result("t1")]),
      said("a3", "assistant", "found it"),
      said("u3", "user", "thanks"),
      said("a4", "assistant", "welcome"),
    ]) await engine.appendMessage(message);
    expect(deltas(histories)).toEqual([
      [["a1", "u2"], { base_revision: 2, after: "u1" }],
      [["u2", "a2"], { base_revision: 3, after: "a1" }],
      [["a2"], { base_revision: 4, after: "u2" }],
      [["a3"], { base_revision: 5, after: "u2" }],
      [["a3", "u3"], { base_revision: 6, after: "u2" }],
      [["u3", "a4"], { base_revision: 7, after: "a3" }],
    ]);
  });

  test("a regenerated reply is sent from the last user turn, after that turn, and how many messages it replaced is returned", async () => {
    const awaiting = await reopened([said("u1", "user", "hello"), said("a1", "assistant", "hi"), said("u2", "user", "again")]);
    expect(await awaiting.engine.replaceAfterLastUserTurn([said("b1", "assistant", "first try")])).toBe(0);
    expect(deltas(awaiting.histories)).toEqual([[["b1"], { base_revision: 0, after: "u2" }]]);
    expect(awaiting.engine.currentRevision()).toBe(1);

    const answered = await reopened([said("u1", "user", "hello"), said("a1", "assistant", "hi")]);
    expect(await answered.engine.replaceAfterLastUserTurn([said("b2", "assistant", "better")])).toBe(1);
    expect(deltas(answered.histories)).toEqual([[["b2"], { base_revision: 0, after: "u1" }]]);

    const instructed = await reopened([said("u1", "user", "hello"), said("a1", "assistant", "hi"), said("s1", "system", "Speak softly.")]);
    expect(await instructed.engine.replaceAfterLastUserTurn([said("b3", "assistant", "better")])).toBe(1);
    expect(deltas(instructed.histories)).toEqual([[["b3", "s1"], { base_revision: 0, after: "u1" }]]);
    await instructed.engine.appendMessage(said("u2", "user", "again"));
    expect(deltas(instructed.histories).at(-1)).toEqual([["s1", "u2"], { base_revision: 1, after: "b3" }]);
  });

  test("a reply that goes on from an earlier part is sent from its own first message, after that part", async () => {
    const { engine, histories } = await reopened([said("u1", "user", "hello"), said("a1", "assistant", [use("t1")]), said("r1", "user", [result("t1")]), said("n1", "system", "cut off"), said("a2", "assistant", [use("t2")]), said("r2", "user", [result("t2")])]);
    const kept = engine.messages().slice(4);
    await engine.replaceFrom("a2", [...kept, said("a3", "assistant", "done")]);
    expect(ids(engine.messages())).toEqual(["u1", "a1", "r1", "n1", "a2", "r2", "a3"]);
    expect(deltas(histories)).toEqual([[["a3"], { base_revision: 0, after: "n1" }]]);
    expect(histories[0]?.messages[0]?.content_blocks).toEqual([use("t2"), result("t2"), text("done")]);
    expect(engine.currentRevision()).toBe(1);

    const told = await reopened([said("u1", "user", "hello"), said("a1", "assistant", "hi"), said("s1", "system", "Speak softly.")]);
    await told.engine.replaceFrom("a1", [said("b1", "assistant", "hi there"), said("s2", "system", "Speak softly.")]);
    expect(deltas(told.histories)).toEqual([[["b1", "s2"], { base_revision: 0, after: "u1" }]]);
  });
});

describe("changes that resend the whole conversation", () => {
  test("an edit, a deletion, a chosen alternative or messages put in place of others moves the revision on and sends everything, and the next update starts from the new last turn", async () => {
    const alternatives = [said("x", "assistant", "first"), said("y", "assistant", "second")].map(({ content, images, content_blocks, timestamp }) => ({ content, images, content_blocks, timestamp }));
    const { engine, histories } = await engineWith([
      said("u1", "user", "hello"),
      said("a1", "assistant", "first", { alternatives, alt_index: 0, alt_count: 2 }),
      said("u2", "user", "again"),
      said("a2", "assistant", "yes"),
    ]);
    const revision = engine.currentRevision();

    await engine.editMessage("u2", "again, please");
    expect(engine.currentRevision()).toBe(revision + 1);
    expect(histories.map((history) => [history.delta, history.revision, history.messages.map((message) => message.content)])).toEqual([
      [undefined, revision + 1, ["hello", "first", "again, please", "yes"]],
    ]);

    expect(await engine.selectAlt("a1", 1)).toEqual({ msg_id: "a1", alt_index: 1, alt_count: 2, content: "second" });
    expect(engine.currentRevision()).toBe(revision + 2);
    expect(histories[1]?.messages.map((message) => message.content)).toEqual(["hello", "second", "again, please", "yes"]);

    await engine.deleteMessages(["u2", "a2"]);
    expect(engine.currentRevision()).toBe(revision + 3);
    expect([histories[2]?.delta, ids(histories[2]?.messages ?? [])]).toEqual([undefined, ["u1", "a1"]]);

    await engine.replaceMessages([said("u1", "user", "hi")]);
    expect(engine.currentRevision()).toBe(revision + 4);
    expect([histories[3]?.delta, histories[3]?.messages.map((message) => message.content)]).toEqual([undefined, ["hi", "second"]]);

    await engine.appendMessage(said("u3", "user", "and?"));
    expect(deltas(histories.slice(4))).toEqual([[["a1", "u3"], { base_revision: revision + 4, after: "u1" }]]);
  });

  test("recovering an interrupted tool loop sends everything once something was recovered, and nothing otherwise", async () => {
    const { engine, histories } = await engineWith([said("u1", "user", "hello"), said("a1", "assistant", [use("t1")])]);
    const revision = engine.currentRevision();
    expect(await engine.recoverInterruptedToolLoop("cut off")).toBe(1);
    expect(engine.currentRevision()).toBe(revision + 1);
    expect(histories.map((history) => [history.delta, ids(history.messages)])).toEqual([[undefined, ["u1", "a1"]]]);
    expect(histories[0]?.messages[1]?.content_blocks).toEqual([use("t1"), { type: "tool_result", tool_use_id: "t1", content: "cut off", is_error: true }]);

    expect(await engine.recoverInterruptedToolLoop("cut off")).toBe(0);
    expect(engine.currentRevision()).toBe(revision + 1);
    expect(histories).toHaveLength(1);
  });
});

describe("pictures in updates", () => {
  test("a picture keeps the data it was first sent with while its turn is resent, and is read afresh once it comes back", async () => {
    const dir = await dataDir();
    const lamp = join(dir, "lamp.png");
    await writeFile(lamp, "first");
    const { engine, histories } = await engineWith([], dir);
    const pictureData = (history: History | undefined): (string | undefined)[] =>
      (history?.messages ?? []).flatMap((message) => message.images.map((image) => image.data));
    const encoded = (value: string): string => Buffer.from(value).toString("base64");

    await engine.appendMessage(said("u1", "user", "look", { images: [{ path: lamp }] }));
    await writeFile(lamp, "second");
    await engine.appendMessage(said("a1", "assistant", "nice"));
    expect([pictureData(histories[0]), pictureData(histories[1])]).toEqual([[encoded("first")], [encoded("first")]]);

    await engine.appendMessage(said("u2", "user", "and this?"));
    await engine.saveNotes([{ msg_id: "u1", notes: [{ place: "start", text: "[earlier]" }] }]);
    expect(ids(histories[3]?.messages ?? [])).toEqual(["u1", "a1", "u2"]);
    expect(pictureData(histories[3])).toEqual([encoded("second")]);
  });

  test("a whole resend carries each picture's data, and a picture resent after it is read again rather than taken from before", async () => {
    const dir = await dataDir();
    const lamp = join(dir, "lamp.png");
    await writeFile(lamp, "first");
    const { engine, histories } = await engineWith([], dir);
    await engine.appendMessage(said("u1", "user", "look", { images: [{ path: lamp }] }));
    await writeFile(lamp, "second");
    engine.broadcastHistory();
    await engine.appendMessage(said("a1", "assistant", "nice"));
    const second = Buffer.from("second").toString("base64");
    expect(histories.map((history) => [history.delta === undefined, history.messages[0]?.images[0]?.data])).toEqual([
      [false, Buffer.from("first").toString("base64")],
      [true, second],
      [false, second],
    ]);
  });
});

describe("a page of the current conversation", () => {
  const conversation = (): Message[] => [
    said("u1", "user", "hello"),
    said("a1", "assistant", "hi"),
    said("u2", "user", "look"),
    said("a2", "assistant", [use("t1")]),
    said("r2", "user", [result("t1")]),
    said("a3", "assistant", "found it"),
    said("u3", "user", "thanks"),
    said("a4", "assistant", "welcome"),
  ];
  const page = (engine: ConversationEngine, before: number | undefined, limit: HistoryPageLimit) =>
    required(engine.displayHistoryPage("current", before, limit));

  test("a page of a count of messages ends at the cursor, shows tool loops merged, and says whether more came before", async () => {
    const { engine } = await engineWith(conversation());
    const last = page(engine, undefined, { kind: "count", value: 2 });
    expect([ids(last.messages), last.cursor, last.hasMoreBefore, last.totalTurns, last.segment, last.nextSegment]).toEqual([["u3", "a4"], 4, true, 3, undefined, undefined]);
    expect(last.metrics).toEqual({ segments_read: 0, rows_read: 0, decoded_body_bytes: 0, page_bytes: Buffer.byteLength(JSON.stringify(last.messages)) });
    expect([page(engine, undefined, { kind: "count", value: 5 }).cursor, page(engine, undefined, { kind: "count", value: 5 }).hasMoreBefore]).toEqual([1, true]);
    const all = page(engine, undefined, { kind: "count", value: 10 });
    expect([ids(all.messages), all.cursor, all.hasMoreBefore]).toEqual([["u1", "a1", "u2", "a3", "u3", "a4"], 0, false]);
    const asking = await engineWith([said("u1", "user", "hello"), said("a1", "assistant", "hi"), said("u2", "user", "and?")]);
    expect(page(asking.engine, undefined, { kind: "count", value: 1 }).totalTurns).toBe(2);
  });

  test("a page of a number of turns starts at that many user turns back from the cursor, or at the start when there are fewer", async () => {
    const { engine } = await engineWith(conversation());
    expect(ids(page(engine, undefined, { kind: "turns", value: 2 }).messages)).toEqual(["u2", "a3", "u3", "a4"]);
    expect(ids(page(engine, 4, { kind: "turns", value: 1 }).messages)).toEqual(["u2", "a3"]);
    const none = page(engine, undefined, { kind: "turns", value: 0 });
    expect([none.messages, none.cursor, none.hasMoreBefore]).toEqual([[], 6, true]);
    const more = page(engine, undefined, { kind: "turns", value: 5 });
    expect([more.cursor, more.hasMoreBefore]).toEqual([0, false]);
  });

  test("a conversation started when its first message was sent", async () => {
    const { engine } = await engineWith([said("u1", "user", "hello", { timestamp: "2026-10-30T14:00:00+02:00" }), said("a1", "assistant", "hi")]);
    expect(engine.startedAt()).toBe("2026-10-30T12:00:00.000Z");
  });
});

describe("a page of an archived segment", () => {
  async function archived(): Promise<ConversationEngine> {
    const data = await dataDir();
    const history = HistoryStore.open(join(data, HISTORY_DB_FILE));
    history.putSegment("ada", 0, { file: HISTORY_DB_FILE, compacted_at: at(100) }, [said("u1", "user", "hello"), said("a1", "assistant", "hi")]);
    history.putSegment("ada", 1, { file: HISTORY_DB_FILE, compacted_at: at(200) }, [
      said("u2", "user", "look"),
      said("a2", "assistant", [use("t1")]),
      said("r2", "user", [result("t1")]),
      said("a3", "assistant", "found it"),
      said("u3", "user", "thanks"),
      said("a4", "assistant", "welcome"),
    ]);
    history.putSegment("ada", 2, { file: HISTORY_DB_FILE, compacted_at: at(300) }, []);
    history.close();
    return (await engineWith([], data)).engine;
  }
  const page = (engine: ConversationEngine, segment: number, before: number | undefined, limit: HistoryPageLimit) =>
    required(engine.displayHistoryPage(segment, before, limit));

  test("a page ends at the cursor within the segment, counts messages or turns, and names the segments either side", async () => {
    const engine = await archived();
    const last = page(engine, 1, undefined, { kind: "count", value: 2 });
    expect([ids(last.messages), last.cursor, last.hasMoreBefore, last.totalTurns]).toEqual([["u3", "a4"], 4, true, 2]);
    expect([last.segment?.idx, last.previousSegment?.idx, last.nextSegment?.idx]).toEqual([1, 0, 2]);
    expect(ids(page(engine, 1, undefined, { kind: "count", value: 1 }).messages)).toEqual(["a4"]);
    expect(ids(page(engine, 1, undefined, { kind: "turns", value: 1 }).messages)).toEqual(["u3", "a4"]);
    const first = page(engine, 1, 4, { kind: "count", value: 10 });
    expect([ids(first.messages), first.cursor, first.hasMoreBefore]).toEqual([["u2", "a3"], 2, false]);
  });

  test("a segment with nothing to show gives an empty page at its start, and a segment that isn't there gives none", async () => {
    const engine = await archived();
    const empty = page(engine, 2, undefined, { kind: "count", value: 0 });
    expect([empty.messages, empty.cursor, empty.hasMoreBefore, empty.previousSegment?.idx, empty.nextSegment]).toEqual([[], 0, false, 1, undefined]);
    expect(engine.displayHistoryPage(7, undefined, { kind: "count", value: 10 })).toBeUndefined();
  });
});

describe("the handover a conversation opens with", () => {
  test("comes with the conversation going on now, on its pages and whenever it is sent whole, and each segment's page has the one before it", async () => {
    const data = await dataDir();
    const store = HistoryStore.open(join(data, HISTORY_DB_FILE));
    const keep = { kind: "count", value: 10 } as const;
    const { engine, histories } = await engineWith([said("u1", "user", "hello")], data);
    try {
      const pages = () => (["current", 0, 1] as const).map((scope) => engine.displayHistoryPage(scope, undefined, keep)?.handover);
      expect([engine.displayHistoryPage("current", undefined, keep)?.handover, engine.displayHistoryPage("current", undefined, keep)?.messages.length]).toEqual([undefined, 1]);
      store.putSegment("ada", 0, { file: "0", compacted_at: at(0), handover: "They lit the lamp." }, [said("o1", "user", "light it")]);
      store.putSegment("ada", 1, { file: "1", compacted_at: at(1), handover: "They put it out." }, [said("o2", "user", "put it out")]);
      expect(pages()).toEqual(["They put it out.", undefined, "They lit the lamp."]);
      engine.broadcastHistory();
      store.setHandover("ada", 1, null);
      engine.broadcastHistory();
      expect([histories.length, histories[0]?.handover, histories[1]]).toMatchObject([2, "They put it out.", { messages: [{ msg_id: "u1" }] }]);
      expect(histories[1]).not.toHaveProperty("handover");
    } finally {
      engine.close();
      store.close();
    }
  });
});
