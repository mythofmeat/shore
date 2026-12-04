import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

import { CallStore, capturesPath, ZERO_USAGE } from "../src/call_store.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { closeStorageConnections, databasePath, insertEvent, pack, withStorage } from "../src/storage/store.ts";
import { HistoryStore } from "../src/engine/history_store.ts";
import { Ledger } from "../src/ledger/store.ts";
import type { Message } from "../src/engine/types.ts";
import { appendSubagentTrace, readSubagentTraces } from "../src/tools/subagent_trace.ts";
import { exportUnifiedDatabase, importUnifiedDatabase, removeStoredCharacter } from "../src/storage/archive.ts";
import { handlesUnder } from "./support/handles.ts";
import { loadActivePromptFile, pendingDeferredEditPaths, queueDeferredEdit } from "../src/memory/deferred_edits.ts";
import { readPromptSnapshotFile, writePromptSnapshotFile } from "./support/storage.ts";
import { retireSession } from "../src/llm/providers/agent_session_retention.ts";
import { bookPathIn, readBook, SESSION_BOOK_VERSION, sessionKey, writeBook } from "../src/llm/providers/agent_sessions.ts";
import { nativeHistoryStore } from "../src/llm/providers/claude_agent_history.ts";
import { appendConversationLine, conversationOf, readConversation, writeConversation } from "../src/storage/conversations.ts";
import { createLegacyTables, leftover, legacyLines, legacyPaths, legacyRow } from "./support/legacy_state.ts";

function dirs() {
  const root = mkdtempSync(join(tmpdir(), "shore-storage-"));
  const data = join(root, "data");
  const cache = join(root, "cache");
  mkdirSync(data); mkdirSync(cache);
  return { root, data, cache };
}
function capture(path: string, ...ids: string[]) {
  const store = CallStore.open(path);
  for (const id of ids) store.recordCall({ call_id: id, ts: new Date("2020-01-01"), character: "ada", usage: ZERO_USAGE, request_body: JSON.stringify({ id, content: "a long repeated prompt ".repeat(1000) }) });
  store.close();
}

test("unified exports include a character's diagnostics and state, never another character's, and leave captured traffic behind", async () => {
  const source = dirs();
  initializeDatabase(source.data);
  for (const character of ["ada", "adam"]) {
    await appendSubagentTrace(join(source.data, character), { subagent: "helper", parent_tool_use_id: character, model: "model", messages: [] });
  }
  capture(capturesPath(source.cache), "ada-call");
  withStorage(source.data, db => {
    db.query("INSERT INTO pricing_catalog_checks (url, fetched_at) VALUES (?1, ?2)")
      .run("https://openrouter.ai/api/v1/models", Date.now());
  });
  const archive = join(source.root, "export.db");
  exportUnifiedDatabase(databasePath(source.data), "ada", archive);
  const exported = new Database(archive, { readonly: true });
  expect(exported.query("SELECT * FROM pricing_catalog_checks").all()).toEqual([]);
  expect(exported.query("SELECT name FROM sqlite_master WHERE name GLOB 'capture_*'").all()).toEqual([]);
  exported.close();
  const target = dirs();
  importUnifiedDatabase(databasePath(target.data), archive, "ada", source.data, target.data);
  expect(await readSubagentTraces(join(target.data, "ada"))).toHaveLength(1);
  expect(await readSubagentTraces(join(target.data, "adam"))).toEqual([]);
  const db = new Database(databasePath(target.data), { readonly: true });
  expect(db.query("SELECT name FROM sqlite_master WHERE name GLOB 'capture_*'").all()).toEqual([]);
  db.close();
});

describe("one character's slice of the database", () => {
  const NOW = "2026-09-01T00:00:00.000Z";
  const openHandles = (...roots: string[]): number => {
    closeStorageConnections();
    return roots.reduce((count, root) => count + handlesUnder(root), 0);
  };
  const message = (character: string): Message => ({
    msg_id: `m_${character}`,
    role: "assistant",
    content: `reply for ${character}`,
    content_blocks: [{ type: "text", text: `reply for ${character}` }],
    images: [],
    timestamp: NOW,
    alternatives: [{ content: `other reply for ${character}`, content_blocks: [{ type: "text", text: `other reply for ${character}` }], images: [], timestamp: NOW }],
  });
  const call = { provider: "openai", model: "gpt-test", call_type: "chat" };

  function seed(data: string, character: string): void {
    const path = databasePath(data);
    const history = HistoryStore.open(path);
    history.putSegment(character, 0, { file: "segment-0.jsonl", compacted_at: NOW }, [message(character)]);
    history.close();
    const ledger = Ledger.create(path, undefined, false);
    ledger.record({ ...call, character, usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 }, finish_reason: "end_turn", thinking_enabled: false });
    ledger.beginAttempt({ ...call, character });
    ledger.close();
    writeConversation(conversationOf(data, character, "main"), `{"for":"${character}"}`);
    appendConversationLine(conversationOf(data, character, "side"), `{"line":"${character}"}`);
    withStorage(data, (db) => {
      insertEvent(db, { character, kind: "test", timestamp: NOW, content: `event for ${character}` });
    });
  }

  function rows(path: string, sql: string): unknown[] {
    const db = new Database(path, { readonly: true });
    try {
      return db.query(sql).values().map((row) => row.length === 1 ? row[0] : row);
    } finally {
      db.close();
    }
  }

  function takenAlone(path: string): string {
    const db = new Database(path);
    try {
      return (db.query("PRAGMA journal_mode = DELETE").get() as { journal_mode: string }).journal_mode;
    } finally {
      db.close();
    }
  }

  function seeded(): ReturnType<typeof dirs> {
    const source = dirs();
    initializeDatabase(source.data);
    seed(source.data, "ada");
    seed(source.data, "bea");
    withStorage(source.data, (db) => {
      db.query("INSERT INTO pricing_catalog_checks (url, fetched_at) VALUES (?1, ?2)").run("https://example.test/models", 1);
    });
    return source;
  }

  function exported(name: string): { source: ReturnType<typeof dirs>; archive: string } {
    const source = seeded();
    const archive = join(source.root, `${name}.db`);
    exportUnifiedDatabase(databasePath(source.data), "ada", archive);
    return { source, archive };
  }

  test("an export carries only that character, keeps attempts in flight pending, and leaves nothing open or behind", () => {
    const source = seeded();
    const archive = join(source.root, "only-ada.db");
    const before = openHandles(source.root);
    exportUnifiedDatabase(databasePath(source.data), "ada", archive);
    expect([before, openHandles(source.root)]).toEqual([0, 0]);
    expect(readdirSync(source.root).filter((name) => name.includes(".draft"))).toEqual([]);
    expect(rows(archive, "SELECT DISTINCT character FROM history_messages")).toEqual(["ada"]);
    expect(rows(archive, "SELECT count(*) FROM history_alternatives")).toEqual([1]);
    expect(rows(archive, "SELECT count(*) FROM history_blobs")).toEqual([2]);
    expect(rows(archive, "SELECT character FROM calls")).toEqual(["ada"]);
    expect(rows(archive, "SELECT character, status FROM call_attempts")).toEqual([["ada", "pending"]]);
    expect(rows(archive, "SELECT DISTINCT character FROM conversations")).toEqual(["ada"]);
    expect(rows(archive, "SELECT count(*) FROM conversation_lines")).toEqual([2]);
    expect(rows(archive, "SELECT character FROM events")).toEqual(["ada"]);
    expect(rows(archive, "SELECT count(*) FROM pricing_catalog_checks")).toEqual([0]);
  });

  test("an export keeps attempts in flight pending, takes its draft away, and lets go of the database", () => {
    const source = seeded();
    const archive = join(source.root, "settled.db");
    exportUnifiedDatabase(databasePath(source.data), "ada", archive);
    expect(rows(archive, "SELECT character, status FROM call_attempts")).toEqual([["ada", "pending"]]);
    expect(readdirSync(source.root).filter((name) => name.includes(".draft"))).toEqual([]);
    closeStorageConnections();
    expect(takenAlone(databasePath(source.data))).toBe("delete");
  });

  test("a character with no database yet exports an empty one, and one made by the ledger alone gains the other tables", () => {
    const fresh = dirs();
    const empty = join(fresh.root, "empty.db");
    exportUnifiedDatabase(databasePath(fresh.data), "ada", empty);
    expect(rows(empty, "SELECT count(*) FROM conversations")).toEqual([0]);
    const ledgerOnly = dirs();
    Ledger.create(databasePath(ledgerOnly.data)).close();
    const archive = join(ledgerOnly.root, "ledger-only.db");
    exportUnifiedDatabase(databasePath(ledgerOnly.data), "ada", archive);
    expect(rows(archive, "SELECT count(*) FROM history_messages")).toEqual([0]);
  });

  test("an export exactly at the size limit passes, and one byte over it is refused", () => {
    const { source, archive } = exported("sized");
    const size = statSync(archive).size;
    exportUnifiedDatabase(databasePath(source.data), "ada", join(source.root, "at-limit.db"), size);
    expect(() => exportUnifiedDatabase(databasePath(source.data), "ada", join(source.root, "over-limit.db"), size - 1)).toThrow("The character's database is too big to export through the browser");
  });

  test("an import refuses another character's rows, and data the destination already holds for the character", () => {
    const { archive } = exported("refusals");
    const crowded = dirs();
    initializeDatabase(crowded.data);
    const mixed = join(crowded.root, "mixed.db");
    copyFileSync(archive, mixed);
    const db = new Database(mixed);
    db.query("UPDATE calls SET character = 'bea'").run();
    db.close();
    expect(() => importUnifiedDatabase(databasePath(crowded.data), mixed, "ada")).toThrow("the export's database holds another character");
    const otherHistory = join(crowded.root, "other-history.db");
    copyFileSync(archive, otherHistory);
    const history = new Database(otherHistory);
    history.query("UPDATE history_segments SET character = 'bea'").run();
    history.close();
    expect(() => importUnifiedDatabase(databasePath(crowded.data), otherHistory, "ada")).toThrow("the export's database holds another character");
    const withHistory = dirs();
    initializeDatabase(withHistory.data);
    const store = HistoryStore.open(databasePath(withHistory.data));
    store.putSegment("ada", 0, { file: "segment-0.jsonl", compacted_at: NOW }, [message("ada")]);
    store.close();
    expect(() => importUnifiedDatabase(databasePath(withHistory.data), archive, "ada")).toThrow("history already exists for ada");
    const withState = dirs();
    initializeDatabase(withState.data);
    writeConversation(conversationOf(withState.data, "ada", "left"), "{}");
    expect(() => importUnifiedDatabase(databasePath(withState.data), archive, "ada")).toThrow("stored data already exists for ada");
  });

  test("an import refuses a collection or line nothing of the character's owns", () => {
    const { archive } = exported("orphans");
    const target = dirs();
    initializeDatabase(target.data);
    const before = rows(databasePath(target.data), "SELECT count(*) FROM conversations");
    const orphanCollection = join(target.root, "orphan-collection.db");
    copyFileSync(archive, orphanCollection);
    const collections = new Database(orphanCollection);
    createLegacyTables(collections);
    collections.query("INSERT INTO state_collections VALUES ('nobody/list.jsonl', 'jsonl')").run();
    collections.close();
    expect(() => importUnifiedDatabase(databasePath(target.data), orphanCollection, "ada")).toThrow("the export has a collection with no state file of its own");
    const orphanLine = join(target.root, "orphan-line.db");
    copyFileSync(archive, orphanLine);
    const lines = new Database(orphanLine);
    createLegacyTables(lines);
    lines.query("INSERT INTO state_lines VALUES ('nobody/list.jsonl', 0, NULL, ?1)").run(new Uint8Array([1]));
    lines.close();
    expect(() => importUnifiedDatabase(databasePath(target.data), orphanLine, "ada")).toThrow("the export has a row with no collection of its own");
    expect(rows(databasePath(target.data), "SELECT count(*) FROM conversations")).toEqual(before);
  });

  test("an import brings the character's lines, keeps others' attempts pending, leaves nothing open, and moves media paths only between two known folders", () => {
    const { source, archive } = exported("round-trip");
    const target = dirs();
    initializeDatabase(target.data);
    seed(target.data, "bea");
    const before = openHandles(target.root, source.root);
    importUnifiedDatabase(databasePath(target.data), archive, "ada", source.data);
    expect([before, openHandles(target.root, source.root)]).toEqual([0, 0]);
    expect(readConversation(conversationOf(target.data, "ada", "side"))).toBe('{"line":"ada"}');
    expect(rows(databasePath(target.data), "SELECT character, status FROM call_attempts ORDER BY character")).toEqual([["ada", "pending"], ["bea", "pending"]]);
    const moved = dirs();
    initializeDatabase(moved.data);
    const pointing = join(moved.root, "pointing.db");
    copyFileSync(archive, pointing);
    const db = new Database(pointing);
    db.query("UPDATE conversation_lines SET content = ?1 WHERE thread = 'main'").run(pack(JSON.stringify({ picture: `${source.data}/media/ada/a.png` })));
    db.close();
    importUnifiedDatabase(databasePath(moved.data), pointing, "ada", source.data);
    expect(readConversation(conversationOf(moved.data, "ada", "main"))).toBe(JSON.stringify({ picture: `${source.data}/media/ada/a.png` }));
  });

  test("an import keeps the attempts already in flight pending, leaves media paths alone when it isn't told where they move to, and lets go of the database", () => {
    const { source, archive } = exported("settled-import");
    const target = dirs();
    initializeDatabase(target.data);
    seed(target.data, "bea");
    const db = new Database(archive);
    db.query("UPDATE conversation_lines SET content = ?1 WHERE thread = 'main'").run(pack(JSON.stringify({ picture: `${source.data}/media/ada/a.png` })));
    db.close();
    importUnifiedDatabase(databasePath(target.data), archive, "ada", source.data);
    expect(rows(databasePath(target.data), "SELECT character, status FROM call_attempts ORDER BY character")).toEqual([["ada", "pending"], ["bea", "pending"]]);
    expect(readConversation(conversationOf(target.data, "ada", "main"))).toBe(JSON.stringify({ picture: `${source.data}/media/ada/a.png` }));
    closeStorageConnections();
    expect(takenAlone(databasePath(target.data))).toBe("delete");
  });

  test("an archive from when wakes were called heartbeats is imported with its calls and events under wake", () => {
    const source = seeded();
    const old = new Database(databasePath(source.data));
    old.run("UPDATE calls SET call_type = 'heartbeat_tool_loop' WHERE character = 'ada'");
    old.run("UPDATE call_attempts SET call_type = 'heartbeat' WHERE character = 'ada'");
    old.run("UPDATE events SET kind = 'heartbeat' WHERE character = 'ada'");
    old.close();
    const archive = join(source.root, "old-ada.db");
    exportUnifiedDatabase(databasePath(source.data), "ada", archive);
    const target = dirs();
    initializeDatabase(target.data);
    seed(target.data, "bea");
    importUnifiedDatabase(databasePath(target.data), archive, "ada", source.data, target.data);
    expect(rows(databasePath(target.data), "SELECT character, call_type FROM calls ORDER BY character")).toEqual([["ada", "wake_tool_loop"], ["bea", "chat"]]);
    expect(rows(databasePath(target.data), "SELECT character, call_type FROM call_attempts ORDER BY character")).toEqual([["ada", "wake"], ["bea", "chat"]]);
    expect(rows(databasePath(target.data), "SELECT character, kind FROM events ORDER BY character")).toEqual([["ada", "wake"], ["bea", "test"]]);
  });

  function edited(archive: string, name: string, sql: string, ...values: (string | number | Uint8Array)[]): string {
    const copy = join(dirname(archive), `${name}.db`);
    copyFileSync(archive, copy);
    const db = new Database(copy);
    try {
      db.query(sql).run(...values);
    } finally {
      db.close();
    }
    return copy;
  }

  function importer(): ReturnType<typeof dirs> {
    const target = dirs();
    initializeDatabase(target.data);
    seed(target.data, "bea");
    return target;
  }

  test("an import points each attempt at its own call, though the destination numbers them differently", () => {
    const { archive } = exported("linked");
    const linked = edited(archive, "linked-attempt", "INSERT INTO call_attempts (id, started_at, status, character, provider, model, call_type, call_id) SELECT 'attempt-done', ?1, 'done', 'ada', 'openai', 'gpt-test', 'chat', id FROM calls", NOW);
    const target = importer();

    importUnifiedDatabase(databasePath(target.data), linked, "ada");

    expect(rows(databasePath(target.data), "SELECT a.id, c.character FROM call_attempts a JOIN calls c ON c.id = a.call_id")).toEqual([["attempt-done", "ada"]]);
    expect(rows(databasePath(target.data), "SELECT character FROM calls ORDER BY id")).toEqual(["bea", "ada"]);
  });

  test("an archive from when captured traffic was kept in the database is imported without it, whoever it was for", () => {
    const { archive } = exported("with-captures");
    const old = join(dirname(archive), "old-with-captures.db");
    copyFileSync(archive, old);
    const captures = CallStore.open(old);
    captures.recordCall({ call_id: "ada-call", ts: new Date(NOW), character: "ada", usage: ZERO_USAGE, request_body: "ada asked" });
    captures.recordCall({ call_id: "bea-call", ts: new Date(NOW), character: "bea", usage: ZERO_USAGE, request_body: "bea asked" });
    captures.close();
    const target = importer();

    importUnifiedDatabase(databasePath(target.data), old, "ada");

    expect(rows(databasePath(target.data), "SELECT name FROM sqlite_master WHERE name GLOB 'capture_*'")).toEqual([]);
    expect(readConversation(conversationOf(target.data, "ada", "main"))).toBe('{"for":"ada"}');
  });

  test("an import keeps the archive's history revision, or the destination's when it already counts a higher one for the character", () => {
    const { archive } = exported("revision");
    const counted = edited(archive, "counted", "INSERT OR REPLACE INTO history_archive_revision (character, revision) VALUES ('ada', 100)");
    const fresh = importer();
    importUnifiedDatabase(databasePath(fresh.data), counted, "ada");
    expect(rows(databasePath(fresh.data), "SELECT revision FROM history_archive_revision WHERE character = 'ada'")).toEqual([100]);

    const ahead = importer();
    withStorage(ahead.data, (db) => db.run("INSERT INTO history_archive_revision (character, revision) VALUES ('ada', 1000)"));
    importUnifiedDatabase(databasePath(ahead.data), counted, "ada");
    expect(Number(rows(databasePath(ahead.data), "SELECT revision FROM history_archive_revision WHERE character = 'ada'")[0])).toBeGreaterThanOrEqual(1000);
  });

  test("an import passes over a reply attempt the destination already holds the same, and refuses one it holds differently", () => {
    const { archive } = exported("attempts");
    const attempted = edited(archive, "attempted", "INSERT INTO reply_attempts (character, thread, attempt, asked, replaces, created_at) VALUES ('ada', 'main', 'a1', 'first', NULL, ?1)", NOW);
    const holding = (asked: string) => {
      const target = importer();
      withStorage(target.data, (db) => db.query("INSERT INTO reply_attempts (character, thread, attempt, asked, replaces, created_at) VALUES ('ada', 'main', 'a1', ?1, NULL, ?2)").run(asked, NOW));
      return databasePath(target.data);
    };

    const same = holding("first");
    importUnifiedDatabase(same, attempted, "ada");
    expect(rows(same, "SELECT asked FROM reply_attempts")).toEqual(["first"]);
    expect(() => importUnifiedDatabase(holding("reroll"), attempted, "ada")).toThrow("Conflicting archive row in reply_attempts");
  });

  test("an import refuses rows that point at nothing, naming the history one before the ledger one", () => {
    const { archive } = exported("orphaned");
    const orphanedCall = edited(archive, "orphaned-call", "INSERT INTO call_attempts (id, started_at, status, character, provider, model, call_type, call_id) VALUES ('lost', ?1, 'done', 'ada', 'openai', 'gpt-test', 'chat', 999)", NOW);
    expect(() => importUnifiedDatabase(databasePath(importer().data), orphanedCall, "ada")).toThrow("Orphaned archive reference: call_attempts.call_id");

    const orphanedBoth = edited(orphanedCall, "orphaned-both", "UPDATE history_alternatives SET message_id = 999");
    expect(() => importUnifiedDatabase(databasePath(importer().data), orphanedBoth, "ada")).toThrow("Orphaned archive reference: history_alternatives.message_id");
  });

  test("an import moves media paths in a character's lines between the two folders, leaving lines without them alone", () => {
    const { source, archive } = exported("lines");
    const pointing = edited(archive, "pointing-lines", "UPDATE conversation_lines SET content = ?1 WHERE thread = 'side'", pack(JSON.stringify({ picture: `${source.data}/media/ada/a.png` })));
    const target = importer();

    importUnifiedDatabase(databasePath(target.data), pointing, "ada", source.data, target.data);

    expect(readConversation(conversationOf(target.data, "ada", "side"))).toBe(JSON.stringify({ picture: `${target.data}/media/ada/a.png` }));
    expect(readConversation(conversationOf(target.data, "ada", "main"))).toBe('{"for":"ada"}');
  });

  test("removing a character takes its rows, alternatives, blobs and attempts, keeps the others', leaves nothing open, and works on a database the history store made alone", () => {
    const shared = dirs();
    initializeDatabase(shared.data);
    seed(shared.data, "ada");
    seed(shared.data, "bea");
    const path = databasePath(shared.data);
    const before = openHandles(shared.root);
    removeStoredCharacter(path, "ada");
    expect([before, openHandles(shared.root)]).toEqual([0, 0]);
    expect(rows(path, "SELECT DISTINCT character FROM history_messages")).toEqual(["bea"]);
    expect(rows(path, "SELECT count(*) FROM history_alternatives")).toEqual([1]);
    expect(rows(path, "SELECT count(*) FROM history_blobs")).toEqual([2]);
    expect(rows(path, "SELECT character, status FROM call_attempts")).toEqual([["bea", "pending"]]);
    expect(rows(path, "SELECT character FROM calls")).toEqual(["bea"]);
    const historyOnly = dirs();
    HistoryStore.open(databasePath(historyOnly.data)).close();
    removeStoredCharacter(databasePath(historyOnly.data), "ada");
    expect(rows(databasePath(historyOnly.data), "SELECT count(*) FROM call_attempts")).toEqual([0]);
  });
});

describe("the Agent SDK's sessions in an archive", () => {
  const record = (sessionId: string, note = "") => ({ version: SESSION_BOOK_VERSION, sessionId, entries: [], ...(note === "" ? {} : { systemNotes: [{ anchor: "a", text: note }] }) });
  const agentRows = (data: string, table: string): unknown[] => withStorage(data, (db) => db.query(`SELECT * FROM ${table} ORDER BY 1, 2`).all());

  test("a character's sessions, retired sessions and transcripts go with it into an export, come back pointing at the new data folder, and go when it is removed", async () => {
    const source = dirs();
    initializeDatabase(source.data);
    const sourceBook = bookPathIn(source.data);
    const picture = (data: string) => `${data}/media/ada/sent/pic.png`;
    writeBook(sourceBook, {
      [sessionKey("ada", databasePath(source.data), "main")]: record("s1", picture(source.data)),
      [sessionKey("bea", databasePath(source.data), "main")]: record("s2"),
    });
    withStorage(source.data, (db) => { retireSession(db, "old-ada", "ada", 1); retireSession(db, "old-bea", "bea", 2); });
    await nativeHistoryStore(sourceBook, sessionKey("ada", "", "main")).append({ projectKey: "", sessionId: "s1" }, [{ type: "user", uuid: "u1", path: picture(source.data) }]);
    await nativeHistoryStore(sourceBook, sessionKey("bea", "", "main")).append({ projectKey: "", sessionId: "s2" }, [{ type: "user", uuid: "u2" }]);

    const archive = join(source.root, "export.db");
    exportUnifiedDatabase(databasePath(source.data), "ada", archive);
    const exported = new Database(archive, { readonly: true });
    expect(["agent_sessions", "agent_retired_sessions", "agent_transcripts"].map((table) => exported.query(`SELECT DISTINCT character FROM ${table}`).all())).toEqual([[{ character: "ada" }], [{ character: "ada" }], [{ character: "ada" }]]);
    exported.close();

    const target = dirs();
    importUnifiedDatabase(databasePath(target.data), archive, "ada", source.data, target.data);
    const targetBook = bookPathIn(target.data);
    expect(readBook(targetBook)).toEqual({ [sessionKey("ada", databasePath(target.data), "main")]: record("s1", picture(target.data)) });
    expect(agentRows(target.data, "agent_retired_sessions")).toEqual([{ session_id: "old-ada", character: "ada", retired_at: 1 }]);
    expect(await nativeHistoryStore(targetBook, sessionKey("ada", "", "main")).load({ projectKey: "", sessionId: "s1" })).toEqual([{ type: "user", uuid: "u1", path: picture(target.data) }]);
    expect(() => { importUnifiedDatabase(databasePath(target.data), archive, "ada", source.data, target.data); }).toThrow("stored data already exists for ada");

    removeStoredCharacter(databasePath(target.data), "ada");
    expect(["agent_sessions", "agent_retired_sessions", "agent_transcripts"].map((table) => agentRows(target.data, table))).toEqual([[], [], []]);
  });

  test("an archive from when the sessions were kept as files is imported into the tables", async () => {
    const source = dirs();
    initializeDatabase(source.data);
    const key = sessionKey("ada", databasePath(source.data), "main");
    const encoded = (text: string) => Buffer.from(text).toString("base64url");
    legacyRow(source.data, `sdk_sessions/claude_agent_sessions.json/${encoded(key)}`, JSON.stringify(record("s1")), "ada");
    legacyRow(source.data, `sdk_transcripts/claude_agent_sessions.json/${encoded("ada")}/${encoded("s1")}/`, JSON.stringify([{ type: "user", uuid: "u1" }]), "ada");
    legacyRow(source.data, "ada/notes.json", "nothing reads this", "ada");
    legacyRow(source.data, "bea/notes.json", "bea's", "bea");
    const archive = join(source.root, "export.db");
    exportUnifiedDatabase(databasePath(source.data), "ada", archive);
    const exported = new Database(archive, { readonly: true });
    expect(exported.query("SELECT DISTINCT character FROM state_files").all()).toEqual([{ character: "ada" }]);
    exported.close();

    const target = dirs();
    importUnifiedDatabase(databasePath(target.data), archive, "ada", source.data, target.data);
    const targetBook = bookPathIn(target.data);
    expect(readBook(targetBook)).toEqual({ [sessionKey("ada", databasePath(target.data), "main")]: record("s1") });
    expect(await nativeHistoryStore(targetBook, sessionKey("ada", "", "main")).load({ projectKey: "", sessionId: "s1" })).toEqual([{ type: "user", uuid: "u1" }]);
    expect(legacyPaths(target.data)).toEqual([]);
    expect([leftover(target.data, "ada/notes.json"), leftover(target.data, "bea/notes.json")]).toEqual(["nothing reads this", undefined]);
  });
});

test("an archive from when conversations were kept as lines is imported into the conversation tables, its pictures pointed at the new data folder", () => {
  const source = dirs();
  initializeDatabase(source.data);
  const picture = (data: string) => `${data}/media/ada/sent/pic.png`;
  legacyLines(source.data, "ada/threads/main/active.jsonl", "ada", [{ text: `${JSON.stringify({ msg_id: "a", picture: picture(source.data) })}\n` }, { text: '{"msg_id":"b"}\n' }]);
  const archive = join(source.root, "export.db");
  exportUnifiedDatabase(databasePath(source.data), "ada", archive);

  const target = dirs();
  importUnifiedDatabase(databasePath(target.data), archive, "ada", source.data, target.data);

  expect(readConversation(conversationOf(target.data, "ada", "main"))).toBe(`${JSON.stringify({ msg_id: "a", picture: picture(target.data) })}\n{"msg_id":"b"}\n`);
});

describe("prompt snapshots and edit queues in an archive", () => {
  test("go with their character into an export, come back pointing at the new data folder, and go when it is removed", async () => {
    const source = dirs();
    initializeDatabase(source.data);
    const picture = (data: string) => `${data}/media/ada/sent/pic.png`;
    writePromptSnapshotFile(join(source.data, "ada"), "SOUL.md", `soul with ${picture(source.data)}`, "side");
    await queueDeferredEdit(join(source.data, "ada"), "SOUL.md", "side");
    writePromptSnapshotFile(join(source.data, "bea"), "SOUL.md", "bea's soul");
    const archive = join(source.root, "export.db");
    exportUnifiedDatabase(databasePath(source.data), "ada", archive);

    const target = dirs();
    importUnifiedDatabase(databasePath(target.data), archive, "ada", source.data, target.data);
    const ada = join(target.data, "ada");
    expect(await loadActivePromptFile(ada, "SOUL.md", "side")).toBe(`soul with ${picture(target.data)}`);
    expect(await pendingDeferredEditPaths(ada, "side")).toEqual(["SOUL.md"]);
    expect(readPromptSnapshotFile(join(target.data, "bea"), "SOUL.md")).toBeUndefined();

    removeStoredCharacter(databasePath(target.data), "ada");
    expect([await loadActivePromptFile(ada, "SOUL.md", "side"), await pendingDeferredEditPaths(ada, "side")]).toEqual([undefined, []]);
  });

  test("an archive from when they were kept as files is imported into the tables, its pins under their current name", async () => {
    const source = dirs();
    initializeDatabase(source.data);
    for (const [path, content] of [["ada/active_prompt/SOUL.md", "soul"], ["ada/active_prompt/.snapshot", "1"], ["ada/active_prompt/thread_files/notes/plan.md", "the plan"], ["ada/deferred_edits.jsonl", '{"path":"SOUL.md"}\n']]) {
      legacyRow(source.data, path ?? "", content ?? "", "ada");
    }
    const archive = join(source.root, "export.db");
    exportUnifiedDatabase(databasePath(source.data), "ada", archive);

    const target = dirs();
    importUnifiedDatabase(databasePath(target.data), archive, "ada", source.data, target.data);
    const ada = join(target.data, "ada");
    expect(await loadActivePromptFile(ada, "SOUL.md")).toBe("soul");
    expect(readPromptSnapshotFile(ada, "thread_pins/notes/plan.md")).toBe("the plan");
    expect(await pendingDeferredEditPaths(ada)).toEqual(["SOUL.md"]);
    expect(legacyPaths(target.data)).toEqual([]);
  });
});
