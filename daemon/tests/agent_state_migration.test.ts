import { expect, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";

import { bookPathIn, readBook, sessionKey } from "../src/llm/providers/agent_sessions.ts";
import { nativeHistoryStore } from "../src/llm/providers/claude_agent_history.ts";
import { shoreLog } from "../src/log.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { appendCollection, databasePath, ensureCollection, pack, readState, withStorage, writeState } from "../src/storage/store.ts";
import { testTmp } from "./support/tmp.ts";

const encoded = (text: string): string => Buffer.from(text).toString("base64url");
const transcriptPath = (character: string, sessionId: string, subpath = ""): string =>
  `sdk_transcripts/claude_agent_sessions.json/${encoded(character)}/${encoded(sessionId)}/${encoded(subpath)}`;

function install(): string {
  const data = testTmp(`agent-state-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  return data;
}

function logged(run: () => void): string[] {
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  const warn = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    run();
    return [...info.mock.calls, ...warn.mock.calls].map((call) => String(call[0]));
  } finally {
    info.mockRestore();
    warn.mockRestore();
  }
}

const sdkRows = (data: string): string[] => withStorage(data, (db) => (db.query("SELECT path FROM state_files WHERE path GLOB 'sdk_*' ORDER BY path").all() as { path: string }[]).map((row) => row.path));

test("starting moves the Agent SDK's sessions, retired sessions and transcripts, in either form older versions kept them, into their tables, leaves other rows, and says so once", async () => {
  const data = install();
  const key = sessionKey("ada", databasePath(data), "main");
  const record = { version: 7, sessionId: "s1", entries: [{ hash: "h" }] };
  writeState(data, `sdk_sessions/claude_agent_sessions.json/${encoded(key)}`, JSON.stringify(record), "ada");
  writeState(data, `sdk_retired/${encoded("gone")}`, JSON.stringify({ sessionId: "gone", retiredAt: 1234 }), "bea");
  writeState(data, transcriptPath("ada", "s1"), JSON.stringify([{ type: "user", uuid: "u1", n: 1 }, { type: "note", n: 2 }]), "ada");
  withStorage(data, (db) => db.transaction(() => {
    const path = transcriptPath("ada", "s1", "subagents/a");
    ensureCollection(db, path, "ada", "array");
    appendCollection(db, path, [{ text: JSON.stringify({ type: "user", uuid: "u2", n: 3 }), key: "u2" }, { text: JSON.stringify({ type: "note", n: 4 }) }]);
  })());
  writeState(data, "ada/notes.json", "untouched", "ada");

  const said = logged(() => initializeDatabase(data));

  expect(said).toEqual([`shore: moved 3 Agent SDK sessions and transcripts in ${databasePath(data)} into tables of their own`]);
  expect(readBook(bookPathIn(data))).toEqual({ [key]: record });
  expect(withStorage(data, (db) => db.query("SELECT session_id, character, retired_at FROM agent_retired_sessions").all())).toEqual([{ session_id: "gone", character: "bea", retired_at: 1234 }]);
  const store = nativeHistoryStore(bookPathIn(data), key);
  expect(await store.load({ projectKey: "", sessionId: "s1" })).toEqual([{ type: "user", uuid: "u1", n: 1 }, { type: "note", n: 2 }]);
  expect(await store.load({ projectKey: "", sessionId: "s1", subpath: "subagents/a" })).toEqual([{ type: "user", uuid: "u2", n: 3 }, { type: "note", n: 4 }]);
  await store.append({ projectKey: "", sessionId: "s1", subpath: "subagents/a" }, [{ type: "user", uuid: "u2", n: 5 }]);
  expect(await store.load({ projectKey: "", sessionId: "s1", subpath: "subagents/a" })).toEqual([{ type: "user", uuid: "u2", n: 5 }, { type: "note", n: 4 }]);
  expect(sdkRows(data)).toEqual([]);
  expect(readState(data, "ada/notes.json")).toBe("untouched");

  expect(logged(() => initializeDatabase(data))).toEqual([]);
  writeState(data, transcriptPath("bea", "s9"), "[]", "bea");
  expect(logged(() => initializeDatabase(data))).toEqual([`shore: moved 1 Agent SDK sessions and transcripts in ${databasePath(data)} into tables of their own`]);
});

test("a start that can't make sense of the Agent SDK's stored sessions moves none of them, says so, and keeps them for a later start", () => {
  const data = install();
  const key = sessionKey("ada", databasePath(data), "main");
  writeState(data, `sdk_sessions/claude_agent_sessions.json/${encoded(key)}`, JSON.stringify({ version: 7, sessionId: "s1", entries: [] }), "ada");
  withStorage(data, (db) => db.query("INSERT INTO state_files(path, character, content) VALUES (?1, 'ada', ?2)").run(`sdk_retired/${encoded("x")}`, pack("{not json")));

  const said = logged(() => initializeDatabase(data));

  expect(said).toHaveLength(1);
  expect(said[0]).toStartWith(`shore: could not move the Agent SDK's sessions in ${databasePath(data)} into their tables, so they are kept as they were until a later start succeeds: SyntaxError`);
  expect(readBook(bookPathIn(data))).toEqual({});
  expect(sdkRows(data)).toHaveLength(2);
});
