import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";

import { bookPathIn, readBook, sessionKey } from "../src/llm/providers/agent_sessions.ts";
import { nativeHistoryStore } from "../src/llm/providers/claude_agent_history.ts";
import { adoptAgentState } from "../src/storage/agent_state_migration.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { databasePath, withStorage } from "../src/storage/store.ts";
import { testTmp } from "./support/tmp.ts";
import { legacyLines, legacyPaths, legacyRow, readLegacyRow } from "./support/legacy_state.ts";

const encoded = (text: string): string => Buffer.from(text).toString("base64url");
const transcriptPath = (character: string, sessionId: string, subpath = ""): string =>
  `sdk_transcripts/claude_agent_sessions.json/${encoded(character)}/${encoded(sessionId)}/${encoded(subpath)}`;

function install(): string {
  const data = testTmp(`agent-state-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  return data;
}

const adopt = (data: string): void => withStorage(data, adoptAgentState);

const sdkRows = (data: string): string[] => legacyPaths(data, "sdk_*");

test("an older release's Agent SDK sessions, retired sessions and transcripts, in either form it kept them, move into their tables once, and other rows stay", async () => {
  const data = install();
  const key = sessionKey("ada", databasePath(data), "main");
  const record = { version: 7, sessionId: "s1", entries: [{ hash: "h" }] };
  legacyRow(data, `sdk_sessions/claude_agent_sessions.json/${encoded(key)}`, JSON.stringify(record), "ada");
  legacyRow(data, `sdk_retired/${encoded("gone")}`, JSON.stringify({ sessionId: "gone", retiredAt: 1234 }), "bea");
  legacyRow(data, transcriptPath("ada", "s1"), JSON.stringify([{ type: "user", uuid: "u1", n: 1 }, { type: "note", n: 2 }]), "ada");
  legacyLines(data, transcriptPath("ada", "s1", "subagents/a"), "ada", [{ text: JSON.stringify({ type: "user", uuid: "u2", n: 3 }), key: "u2" }, { text: JSON.stringify({ type: "note", n: 4 }) }], "array");
  legacyRow(data, "ada/notes.json", "untouched", "ada");

  adopt(data);
  expect(readBook(bookPathIn(data))).toEqual({ [key]: record });
  expect(withStorage(data, (db) => db.query("SELECT session_id, character, retired_at FROM agent_retired_sessions").all())).toEqual([{ session_id: "gone", character: "bea", retired_at: 1234 }]);
  const store = nativeHistoryStore(bookPathIn(data), key);
  expect(await store.load({ projectKey: "", sessionId: "s1" })).toEqual([{ type: "user", uuid: "u1", n: 1 }, { type: "note", n: 2 }]);
  expect(await store.load({ projectKey: "", sessionId: "s1", subpath: "subagents/a" })).toEqual([{ type: "user", uuid: "u2", n: 3 }, { type: "note", n: 4 }]);
  await store.append({ projectKey: "", sessionId: "s1", subpath: "subagents/a" }, [{ type: "user", uuid: "u2", n: 5 }]);
  expect(await store.load({ projectKey: "", sessionId: "s1", subpath: "subagents/a" })).toEqual([{ type: "user", uuid: "u2", n: 5 }, { type: "note", n: 4 }]);
  expect(sdkRows(data)).toEqual([]);
  expect(readLegacyRow(data, "ada/notes.json")).toBe("untouched");

  legacyRow(data, transcriptPath("bea", "s9"), "[]", "bea");
  adopt(data);
  expect(sdkRows(data)).toEqual([]);
  expect(readBook(bookPathIn(data))).toEqual({ [key]: record });
  expect(readLegacyRow(data, "ada/notes.json")).toBe("untouched");
});

test("Agent SDK sessions that can't all be made sense of move none of them", () => {
  const data = install();
  const key = sessionKey("ada", databasePath(data), "main");
  legacyRow(data, `sdk_sessions/claude_agent_sessions.json/${encoded(key)}`, JSON.stringify({ version: 7, sessionId: "s1", entries: [] }), "ada");
  legacyRow(data, `sdk_retired/${encoded("x")}`, "{not json", "ada");

  expect(() => adopt(data)).toThrow(SyntaxError);
  expect(readBook(bookPathIn(data))).toEqual({});
  expect(sdkRows(data)).toHaveLength(2);
});
