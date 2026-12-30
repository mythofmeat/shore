import { expect, spyOn, test } from "bun:test";
import { shoreLog } from "../src/log.ts";
import { join } from "node:path";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { threadDataDir } from "../src/config/dirs.ts";
import { archiveThread, createThread, markThreadRead } from "../src/engine/threads.ts";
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

test("a thread's unread count goes out after each message: up for a reply, back to nothing for the user's own words, and the same for a reply without words", async () => {
  const reply = said(2, "the beans are up");
  const mine = asked(3, "lovely");
  const quiet = said(4, "   ");
  const { announced } = await tracked([asked(1, "how is the garden?"), reply, mine, quiet], 1);
  expect(await announced(reply)).toEqual([{ type: "thread_unread", character: "ada", thread: "garden", unread: 1, last_active: at(2) }]);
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
  expect(sent).toEqual([{ type: "thread_unread", character: "ada", thread: "garden", unread: 1, last_active: at(2) }]);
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

test("a message heard of once its thread is archived brings nothing back of the thread's folder", async () => {
  const last = said(2, "the beans are up");
  const { announced, tracker, data } = await tracked([last], 1);
  await announced(last);
  const folder = threadDataDir(data, "ada", "garden");
  expect(existsSync(folder)).toBe(true);
  await archiveThread(data, "ada", "garden");
  tracker.observe({ type: "new_message", revision: 2, character: "ada", thread: "garden", ...last });
  await Bun.sleep(5);
  expect(existsSync(folder)).toBe(false);
});

test("a reply already read stays read, what the character writes in a wake is unread, and marking it read tells every client", async () => {
  const read = said(2, "seen already");
  const opener = asked(5, "a wake", { origin: "autonomous" });
  const spoken = said(7, "the frost is coming");
  const { announced, tracker, sent } = await tracked([asked(1, "hi"), read, opener, spoken], 3);
  const unread = (frames: ServerMessage[]) => frames.map((frame) => frame.type === "thread_unread" ? frame.unread : frame.type);
  expect([unread(await announced(read)), unread(await announced(opener)), unread(await announced(spoken))]).toEqual([[0], [0], [1]]);
  sent.length = 0;
  const left = { character: "ada", thread: "garden", unread: 0, last_active: at(7) };
  expect(tracker.markRead("ada", "garden", Date.parse(at(7)))).toEqual(left);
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

test("a reply that failed leaves its thread unread for every client until it is opened or written in", async () => {
  const mine = asked(1, "how is the garden?");
  const again = asked(59, "hello?", { timestamp: "2026-11-27T10:59:30.000Z" });
  const { announced, tracker, sent } = await tracked([mine, again], 0);
  await announced(mine);
  const failed = { type: "thread_unread" as const, character: "ada", thread: "garden", unread: 1, last_active: at(1) };
  sent.length = 0;
  tracker.replyFailed("ada", "garden");
  expect(sent).toEqual([failed]);
  expect(tracker.markRead("ada", "garden", Date.parse(at(1))).unread, "opening it shows up to the user's own message").toBe(0);
  sent.length = 0;
  tracker.replyFailed("ada", "garden");
  expect(sent, "another failure is unread again").toEqual([failed]);
  expect(await announced(again)).toEqual([{ ...failed, unread: 0, last_active: again.timestamp }]);
});
