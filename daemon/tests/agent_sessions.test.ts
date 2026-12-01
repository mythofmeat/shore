import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { shoreLog } from "../src/log.ts";
import {
  bookPath,
  bookPathIn,
  forgetThreadSessions,
  readBook,
  sessionKey,
  sessionKeyOwner,
  sessionKeyThread,
  withoutThread,
  writeBook,
  writeSession,
  type SessionRecord,
} from "../src/llm/providers/agent_sessions.ts";
import { nextEntries, planTurn } from "../src/llm/providers/claude_agent.ts";
import { withStorage } from "../src/storage/store.ts";
import type { WireMessage } from "../src/llm/types.ts";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(() => {
  restoreTestEnv();
});

function record(sessionId: string): SessionRecord {
  return { version: 7, sessionId, entries: [] };
}

function dataDir(name: string): string {
  const dir = testTmp(`agent-sessions-${name}-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function retired(data: string): string[] {
  return withStorage(data, db => (db.query("SELECT path FROM state_files WHERE path GLOB 'sdk_retired/*'").all() as { path: string }[])
    .map(row => Buffer.from(row.path.slice("sdk_retired/".length), "base64url").toString()));
}

test("a session key names its character and thread, and a key of any other shape has neither", () => {
  const main = sessionKey("ada", "ledger", "main");
  const side = sessionKey("ada", "ledger", "side");
  const scoped = sessionKey("ada", "ledger", "main", "keepalive");
  expect([main, side, scoped]).toEqual(["ada\u0000ledger", "ada\u0000ledger\u0000side", "ada\u0000ledger\u0000main\u0000keepalive"]);
  expect([main, side, scoped].map(key => [sessionKeyOwner(key), sessionKeyThread(key)])).toEqual([["ada", "main"], ["ada", "side"], ["ada", "main"]]);
  for (const key of ["ada", "a\u0000b\u0000c\u0000d\u0000e"]) expect([sessionKeyOwner(key), sessionKeyThread(key)]).toEqual([undefined, undefined]);
});

test("the session book lives in the data folder", () => {
  const data = dataDir("book");
  setTestEnv("SHORE_DATA_DIR", data);
  expect(bookPath()).toBe(join(data, "claude_agent_sessions.json"));
  expect(bookPathIn(data)).toBe(join(data, "claude_agent_sessions.json"));
});

test("a session recorded at this release's book version, 7, is picked up again", () => {
  const hello: WireMessage = { role: "user", content: [{ type: "text", text: "hello" }] };
  const next: WireMessage = { role: "user", content: [{ type: "text", text: "and then?" }] };
  const entries = nextEntries({ fork: false, keptEntries: [], delivered: [hello] }, undefined);
  expect(planTurn({ version: 7, sessionId: "s1", entries }, [hello, next])).toEqual({ resume: "s1", fork: false, keptEntries: entries, delivered: [next] });
});

test("a session is written unless the book changed since it was read, in which case the new session is retired instead", () => {
  const data = dataDir("write");
  const path = bookPathIn(data);
  const key = sessionKey("ada", "", "main");
  writeSession(path, key, record("first"));
  writeSession(path, key, record("raced"), { record: undefined });
  expect(readBook(path)).toEqual({ [key]: record("first") });
  expect(retired(data)).toEqual(["raced"]);
  writeSession(path, key, record("second"), { record: record("first") });
  expect(readBook(path)).toEqual({ [key]: record("second") });
  expect(retired(data).sort()).toEqual(["first", "raced"]);
});

test("forgetting a thread drops every session of that character's thread, says how many, and leaves the rest", () => {
  const data = dataDir("forget");
  const path = bookPathIn(data);
  const book = {
    [sessionKey("ada", "", "side")]: record("a"),
    [sessionKey("ada", "", "side", "keepalive")]: record("b"),
    [sessionKey("ada", "", "main")]: record("c"),
    [sessionKey("bo", "", "side")]: record("d"),
  };
  writeBook(path, book);
  expect(withoutThread(book, "ada", "elsewhere")).toBeUndefined();
  expect(withoutThread(book, "cy", "side")).toBeUndefined();
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  try {
    expect(forgetThreadSessions(data, "ada", "elsewhere")).toBe(0);
    expect(forgetThreadSessions(data, "ada", "side")).toBe(2);
    expect(info.mock.calls.map(call => String(call[0]))).toEqual(["shore: forgot 2 Agent SDK session(s) for ada thread side"]);
  } finally {
    info.mockRestore();
  }
  expect(readBook(path)).toEqual({ [sessionKey("ada", "", "main")]: record("c"), [sessionKey("bo", "", "side")]: record("d") });
});
