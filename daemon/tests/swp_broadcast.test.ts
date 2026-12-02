import { expect, test } from "bun:test";

import type { ServerMessage } from "../src/protocol/ServerMessage.ts";
import { Broadcast, type RecvResult } from "../src/swp/broadcast.ts";

const chunk = (text: string): ServerMessage => ({ type: "stream_chunk", rid: "r", text, content_type: "text", subagent: null, task_id: null });
const heard = (text: string): RecvResult => ({ kind: "message", msg: chunk(text) });
const everything = (): boolean => true;

async function soon(pending: Promise<RecvResult>): Promise<RecvResult | "still waiting"> {
  return await Promise.race([pending, new Promise<"still waiting">((resolve) => { setImmediate(() => { resolve("still waiting"); }); })]);
}

test("a subscriber hears what is sent after it subscribed, in order, and only what its filter lets through", async () => {
  const broadcast = new Broadcast();
  broadcast.send(chunk("before"));
  const sub = broadcast.subscribe(undefined, (message) => message.type !== "ping");
  broadcast.send(chunk("a"));
  broadcast.send({ type: "ping" });
  broadcast.send(chunk("b"));
  expect([await sub.recv(), await sub.recv(), await soon(sub.recv())]).toEqual([heard("a"), heard("b"), "still waiting"]);
});

test("a subscriber waiting for the next message is woken by it", async () => {
  const broadcast = new Broadcast();
  const sub = broadcast.subscribe(undefined, everything);
  const next = sub.recv();
  broadcast.send(chunk("a"));
  expect(await soon(next)).toEqual(heard("a"));
});

test("a subscriber that falls behind is told how many it missed, one or many, then hears the newest", async () => {
  const broadcast = new Broadcast();
  const sub = broadcast.subscribe({ messages: 2, bytes: Infinity }, everything);
  for (const text of ["1", "2", "3", "4", "5"]) broadcast.send(chunk(text));
  expect([await sub.recv(), await sub.recv(), await sub.recv()]).toEqual([{ kind: "lagged", skipped: 3 }, heard("4"), heard("5")]);
  for (const text of ["6", "7", "8"]) broadcast.send(chunk(text));
  expect([await sub.recv(), await sub.recv(), await sub.recv()]).toEqual([{ kind: "lagged", skipped: 1 }, heard("7"), heard("8")]);
});

test("however many messages it may hold, a subscriber keeps at most 256 unread", async () => {
  const broadcast = new Broadcast();
  const unlimited = broadcast.subscribe(undefined, everything);
  const generous = broadcast.subscribe({ messages: 300, bytes: Infinity }, everything);
  for (let i = 0; i < 257; i += 1) broadcast.send(chunk(String(i)));
  expect([await unlimited.recv(), await unlimited.recv()]).toEqual([{ kind: "lagged", skipped: 1 }, heard("1")]);
  expect(await generous.recv()).toEqual({ kind: "lagged", skipped: 1 });
});

test("a message too big for a subscriber's byte limit is missed without anything being queued", async () => {
  const broadcast = new Broadcast();
  const sub = broadcast.subscribe({ messages: 10, bytes: 150 }, everything);
  broadcast.send(chunk("x".repeat(300)));
  broadcast.send(chunk("small"));
  expect([await sub.recv(), await sub.recv()]).toEqual([{ kind: "lagged", skipped: 1 }, heard("small")]);
});

test("a subscriber that unsubscribes is let go, drops what it hadn't read and what it was owed, hears nothing more, and a wait in progress ends", async () => {
  const broadcast = new Broadcast();
  const sub = broadcast.subscribe({ messages: 2, bytes: Infinity }, everything);
  const waiting = broadcast.subscribe(undefined, everything);
  expect(broadcast.subscriberCount).toBe(2);
  for (const text of ["a", "b", "c"]) broadcast.send(chunk(text));
  sub.unsubscribe();
  expect(broadcast.subscriberCount).toBe(1);
  expect(await soon(sub.recv())).toEqual({ kind: "closed" });
  broadcast.send(chunk("d"));
  expect(await soon(sub.recv())).toEqual({ kind: "closed" });
  for (let i = 0; i < 4; i += 1) await waiting.recv();
  const pending = waiting.recv();
  waiting.unsubscribe();
  expect(await soon(pending)).toEqual({ kind: "closed" });
  expect(broadcast.subscriberCount).toBe(0);
});
