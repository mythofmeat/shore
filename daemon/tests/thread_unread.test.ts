import { expect, spyOn, test } from "bun:test";
import { shoreLog } from "../src/log.ts";
import { join } from "node:path";
import { mkdirSync, mkdtempSync } from "node:fs";
import { createThread, firstUnreadReply, markThreadRead, threadReadMark } from "../src/engine/threads.ts";
import { ThreadUnreadTracker } from "../src/handler/thread_unread.ts";
import type { Message } from "../src/engine/types.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { testTmp } from "./support/tmp.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";

const at = (minute: number): string => `2026-11-27T10:${String(minute).padStart(2, "0")}:00.000Z`;

function line(fields: Partial<Message>): Message {
  return { msg_id: crypto.randomUUID(), role: "assistant", content: "", images: [], alternatives: [], content_blocks: [], timestamp: at(0), ...fields };
}

const said = (minute: number, text: string, fields: Partial<Message> = {}) => line({ role: "assistant", timestamp: at(minute), content: text, content_blocks: [{ type: "text", text }], ...fields });
const asked = (minute: number, text: string, fields: Partial<Message> = {}) => line({ role: "user", timestamp: at(minute), content: text, content_blocks: [{ type: "text", text }], ...fields });

async function tracked(lines: Message[], readThrough: number) {
  const data = join(mkdtempSync(testTmp("shore-thread-unread-")), "data");
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  await createThread(data, "ada", "garden", at(0));
  markThreadRead(data, "ada", "garden", Date.parse(at(readThrough)));
  const sent: ServerMessage[] = [];
  const tracker = new ThreadUnreadTracker({ dataDir: data, broadcast: (message) => sent.push(message), now: () => Date.parse(at(59)) });
  const announced = async (message: Message) => {
    const upTo = lines.slice(0, lines.indexOf(message) + 1);
    writeConversation(conversationOf(data, "ada", "garden"), upTo.map((each) => `${JSON.stringify(each)}\n`).join(""));
    sent.length = 0;
    tracker.observe({ type: "new_message", revision: 1, character: "ada", thread: "garden", ...message });
    await Bun.sleep(5);
    return [...sent];
  };
  return { tracker, sent, announced, data };
}

test("a thread's unread count carries the reply that made it unread, and nothing for any other message", async () => {
  const reply = said(2, "the beans are up");
  const mine = asked(3, "lovely");
  const quiet = said(4, "   ");
  const { announced } = await tracked([asked(1, "how is the garden?"), reply, mine, quiet], 1);
  expect(await announced(reply)).toEqual([{ type: "thread_unread", character: "ada", thread: "garden", unread: 1, last_active: at(2), reply: "the beans are up" }]);
  expect(await announced(mine), "the user's own message").toEqual([{ type: "thread_unread", character: "ada", thread: "garden", unread: 0, last_active: at(3) }]);
  expect(await announced(quiet), "a reply with no words").toEqual([{ type: "thread_unread", character: "ada", thread: "garden", unread: 0, last_active: at(4) }]);
});

test("a thread's first reply starts its read mark just before it, so the reply counts as unread", async () => {
  const data = join(mkdtempSync(testTmp("shore-thread-unread-")), "data");
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  await createThread(data, "ada", "garden", at(0));
  const reply = said(2, "first words here");
  writeConversation(conversationOf(data, "ada", "garden"), `${JSON.stringify(reply)}\n`);
  const sent: ServerMessage[] = [];
  const tracker = new ThreadUnreadTracker({ dataDir: data, broadcast: (message) => sent.push(message) });
  tracker.observe({ type: "new_message", revision: 1, character: "ada", thread: "garden", ...reply });
  await Bun.sleep(5);
  expect(sent).toEqual([{ type: "thread_unread", character: "ada", thread: "garden", unread: 1, waiting: true, last_active: at(2), reply: "first words here" }]);
});

test("only a new message with a character, a time and a thread that exists is followed, without a warning for the rest", async () => {
  const data = join(mkdtempSync(testTmp("shore-thread-unread-")), "data");
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  const sent: ServerMessage[] = [];
  const warned = spyOn(shoreLog, "warn");
  try {
    const tracker = new ThreadUnreadTracker({ dataDir: data, broadcast: (message) => sent.push(message) });
    const seen = async (frame: Record<string, unknown>) => {
      sent.length = 0;
      tracker.observe({ type: "new_message", revision: 1, ...said(2, "hello"), character: "ada", ...frame });
      await Bun.sleep(5);
      return sent.map((each) => each.type === "thread_unread" ? each.thread : each.type);
    };
    expect(await seen({ thread: "main" }), "a character with no threads yet has main").toEqual(["main"]);
    expect(await seen({ thread: "garden" })).toEqual([]);
    expect(await seen({ thread: undefined }), "no thread is main").toEqual(["main"]);
    await createThread(data, "ada", "garden", at(0));
    expect(await seen({ thread: "garden" })).toEqual(["garden"]);
    expect(await seen({ thread: "elsewhere" }), "a thread not in the list").toEqual([]);
    expect(await seen({ type: "stream_end", thread: "garden" }), "not a new message").toEqual([]);
    expect(await seen({ character: undefined, thread: "garden" })).toEqual([]);
    expect(await seen({ thread: "garden", timestamp: "not a time" })).toEqual([]);
    expect(warned.mock.calls).toEqual([]);
  } finally {
    warned.mockRestore();
  }
});

test("a reply marked unread counts with every reply after it until the thread is read past it, and the thread opens on it", async () => {
  const older = said(2, "the beans are up");
  const later = said(4, "and the peas");
  const lines = [asked(1, "how is the garden?"), older, asked(3, "lovely"), later, asked(5, "thanks")];
  const { tracker, sent, announced, data } = await tracked(lines, 5);
  await announced(lines[4] ?? older);
  sent.length = 0;
  expect(tracker.markUnread("ada", "garden", Date.parse(at(2)))).toEqual({ character: "ada", thread: "garden", unread: 2, last_active: at(5) });
  expect(sent, "every client hears, with no reply to notify about").toEqual([{ type: "thread_unread", character: "ada", thread: "garden", unread: 2, last_active: at(5) }]);
  expect(firstUnreadReply(data, "ada", "garden", lines), "the thread opens at the marked reply").toBe(lines.indexOf(older));
  expect(threadReadMark(data, "ada", "garden"), "the mark sits just before the reply").toBe(Date.parse(at(2)) - 1);
  expect(tracker.markRead("ada", "garden", Date.parse(at(1))).unread, "a read from before the mark leaves it").toBe(2);
  expect(tracker.markUnread("ada", "garden", Date.parse(at(4))).unread, "a later reply moves the mark to it").toBe(1);
  expect(tracker.markRead("ada", "garden", Date.parse(at(4))).unread, "reading past it ends it, and a reply the user answered counts as read again").toBe(0);
  expect(tracker.markUnread("ada", "garden", Date.parse(at(4))).unread).toBe(1);
  expect(tracker.markRead("ada", "garden", Date.parse(at(3))).unread, "a read before the marked reply leaves it unread").toBe(1);
});

test("a reply already read or a mark of reading carries no reply, and what the character writes in a wake does", async () => {
  const read = said(2, "seen already");
  const opener = asked(5, "a wake", { origin: "autonomous" });
  const spoken = said(7, "the frost is coming");
  const { announced, tracker, sent } = await tracked([asked(1, "hi"), read, opener, spoken], 3);
  const replies = (frames: ServerMessage[]) => frames.map((frame) => frame.type === "thread_unread" ? frame.reply ?? null : frame.type);
  expect(replies(await announced(read))).toEqual([null]);
  expect(replies(await announced(opener))).toEqual([null]);
  expect(replies(await announced(spoken))).toEqual(["the frost is coming"]);
  sent.length = 0;
  const left = { character: "ada", thread: "garden", unread: 0, last_active: at(7) };
  expect(tracker.markRead("ada", "garden", Date.parse(at(7))), "reading what the character wrote unasked doesn't answer it").toEqual({ ...left, waiting: true });
  expect(sent).toEqual([{ type: "thread_unread", ...left, waiting: true }]);
  sent.length = 0;
  expect(tracker.markRead("ada", "garden", Infinity, true)).toEqual(left);
  expect(sent).toEqual([{ type: "thread_unread", ...left }]);
});

test("a thread a reminder started is unread once the character writes in it, and stays read when the wake wrote nothing", async () => {
  const opener = asked(1, "[Reminder #1] water the beans", { origin: "autonomous" });
  const looked = said(2, "", { content_blocks: [{ type: "tool_use", id: "c1", name: "read", input: {} }] });
  const found = line({ role: "user", timestamp: at(3), content_blocks: [{ type: "tool_result", tool_use_id: "c1", content: "dry" }] });
  const told = said(4, "the beans were dry, so I watered them");
  const silent = said(4, "");
  const counts = async (last: Message) => {
    const data = join(mkdtempSync(testTmp("shore-thread-unread-")), "data");
    mkdirSync(data, { recursive: true });
    initializeDatabase(data);
    await createThread(data, "ada", "beans", at(0));
    const sent: ServerMessage[] = [];
    const tracker = new ThreadUnreadTracker({ dataDir: data, broadcast: (message) => sent.push(message), now: () => Date.parse(at(59)) });
    const lines = [opener, looked, found, last];
    for (const message of lines) {
      writeConversation(conversationOf(data, "ada", "beans"), lines.slice(0, lines.indexOf(message) + 1).map((each) => `${JSON.stringify(each)}\n`).join(""));
      tracker.observe({ type: "new_message", revision: 1, character: "ada", thread: "beans", ...message });
      await Bun.sleep(5);
    }
    return sent.map((frame) => frame.type === "thread_unread" ? frame.unread : frame.type);
  };
  expect(await counts(told)).toEqual([0, 0, 0, 1]);
  expect(await counts(silent)).toEqual([0, 0, 0, 0]);
});
