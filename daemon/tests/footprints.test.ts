import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { bookPathIn, readBook, writeBook } from "../src/llm/providers/agent_sessions.ts";
import { agyFootprintParts, agyTurnFootprint, writeAgyStore, type AgyThread } from "../src/llm/providers/agy_sessions.ts";
import { shoreLog } from "../src/log.ts";
import { claudeCodeTempDir, removeClaudeCodeFiles } from "../src/storage/claude_code_files.ts";
import { footprintParts, footprintsOf, forgetFootprints, messageFootprint, noteFootprint, turnOf, wakeTurn } from "../src/storage/footprints.ts";
import { purgeAgySessions, purgeClaudeSessions } from "../src/storage/purge_sessions.ts";
import { closeStorageConnections, withStorage } from "../src/storage/store.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(closeStorageConnections);

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 9, 12, minute)).toISOString();
const SESSION = (n: number): string => `0000000${String(n)}-0000-4000-8000-000000000000`;

async function folder(): Promise<string> {
  return await mkdtemp(testTmp("shore-footprints-"));
}

test("a wake's turn is named by when it opened, a message footprint splits back into its thread and id, and a call's turn is its own or its attempt", () => {
  expect(wakeTurn(at(1))).toBe(`wake ${at(1)}`);
  expect(footprintParts(messageFootprint("garden\u0000x", "m_12"))).toEqual(["garden\u0000x", "m_12"]);
  expect(footprintParts("m_12")).toEqual(["", "m_12"]);
  expect([turnOf({ turn: "wake 1", attempt: "at_1" }), turnOf({ attempt: "at_1" }), turnOf({}), turnOf(undefined)]).toEqual(["wake 1", "at_1", undefined, undefined]);
});

test("footprints are kept once each, read back by turn or from a time on, of the kinds asked for, oldest first, and forgotten by turn", async () => {
  const data = await folder();
  const main = { character: "ada", thread: "main" };
  noteFootprint(data, { ...main, turn: "at_2" }, "session", "s2", at(5));
  noteFootprint(data, { ...main, turn: "at_1" }, "session", "s1", at(1));
  noteFootprint(data, { ...main, turn: "at_1" }, "session", "s1", at(9));
  noteFootprint(data, { ...main, turn: "at_1" }, "commit", "c1", at(2));
  noteFootprint(data, { ...main, turn: "at_3" }, "agy", "a3", at(8));
  noteFootprint(data, main, "message", "m0", at(0));
  noteFootprint(data, { character: "ada", thread: "garden", turn: "at_1" }, "session", "g1", at(1));
  noteFootprint(data, { character: "bo", thread: "main", turn: "at_1" }, "session", "b1", at(1));
  const values = (query: Partial<Parameters<typeof footprintsOf>[1]>) => footprintsOf(data, { ...main, turns: [], ...query }).map((each) => each.value);
  expect(footprintsOf(data, { ...main, turns: ["at_1"] })).toEqual([
    { thread: "main", turn: "at_1", kind: "session", value: "s1", at: at(1) },
    { thread: "main", turn: "at_1", kind: "commit", value: "c1", at: at(2) },
  ]);
  expect([values({ turns: [""] }), values({ since: at(5) }), values({ turns: ["at_1"], since: at(6) }), values({ turns: ["at_1", "at_2", "at_3"], kinds: ["session", "agy"] }), values({})]).toEqual([
    ["m0"], ["s2", "a3"], ["s1", "c1", "a3"], ["s1", "s2", "a3"], [],
  ]);
  expect(forgetFootprints(data, "ada", "main", ["at_1", "at_3"])).toBe(3);
  expect(values({ since: at(0) })).toEqual(["m0", "s2"]);
});

test("a footprint that can't be kept is only warned about", async () => {
  const data = join(await folder(), "file");
  writeFileSync(data, "");
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  noteFootprint(data, { character: "ada", thread: "main", turn: "at_1" }, "session", "s1");
  const said = warned.mock.calls.map(([line]) => String(line).split(":")[0]);
  warned.mockRestore();
  expect(said).toEqual([`shore`]);
});

function claudeFiles(config: string, temp: string, session: string): string[] {
  const files = [join(config, "projects", "-workspace-ada", `${session}.jsonl`), join(config, "projects", "-other", session, "subagents", "a.jsonl"), join(config, "session-env", session, "env"), join(temp, "-workspace-ada", session, "tasks", "1.output")];
  for (const file of files) {
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "{}");
  }
  return files;
}

test("Claude Code's files for a session go from every config folder and its temp folder, and a name that isn't a session id touches nothing", async () => {
  const root = await folder();
  const [config, other, temp] = ["claude", "claude-2", "tmp"].map((name) => join(root, name));
  const gone = claudeFiles(config ?? "", temp ?? "", SESSION(1));
  const kept = claudeFiles(config ?? "", temp ?? "", SESSION(2));
  writeFileSync(join(config ?? "", "projects", "stray"), "");
  mkdirSync(join(config ?? "", "projects", "-empty"), { recursive: true });
  const odd = join(config ?? "", "projects", "-workspace-ada", "notes");
  mkdirSync(odd, { recursive: true });
  expect([removeClaudeCodeFiles(SESSION(1), [config ?? "", other ?? ""], temp, true), gone.filter(existsSync)]).toEqual([4, gone]);
  expect(removeClaudeCodeFiles(SESSION(1), [config ?? "", other ?? ""], temp)).toBe(4);
  expect([gone.filter(existsSync), kept.filter(existsSync)]).toEqual([[], kept]);
  expect(removeClaudeCodeFiles(SESSION(1), [config ?? ""], temp)).toBe(0);
  expect([removeClaudeCodeFiles("notes", [config ?? ""], join(root, "none")), existsSync(odd)]).toEqual([0, true]);
  expect(claudeCodeTempDir()).toEndWith(`/claude-${String(process.getuid?.() ?? "")}`);
});

test("purging a thread's Claude Code sessions drops every book entry of the thread and any that reach a noted session, with their transcripts, retired rows and files, and nothing of other threads or characters", async () => {
  const data = await folder();
  const config = join(data, "claude");
  const temp = join(data, "tmp");
  writeBook(bookPathIn(data), {
    "ada\u0000shore.db": { version: 7, sessionId: SESSION(1), entries: [{ hash: "h", uuid: "u", sessionId: SESSION(2) }] },
    "ada\u0000shore.db\u0000side\u0000helper": { version: 7, sessionId: SESSION(3), entries: [{ hash: "h", uuid: "u", sessionId: SESSION(5) }] },
    "ada\u0000shore.db\u0000garden": { version: 7, sessionId: SESSION(4), entries: [] },
    "bo\u0000shore.db": { version: 7, sessionId: SESSION(6), entries: [] },
  });
  withStorage(data, (db) => {
    for (const [character, session] of [["ada", 1], ["ada", 2], ["ada", 3], ["ada", 4], ["ada", 5], ["bo", 6], ["bo", 7]] as const) {
      db.query("INSERT INTO agent_transcripts(character, session_id, subpath, seq, uuid, entry) VALUES (?1, ?2, '', 0, NULL, x'00')").run(character, SESSION(session));
    }
    db.query("INSERT INTO agent_retired_sessions(session_id, character, retired_at) VALUES (?1, 'ada', 1), (?2, 'bo', 1)").run(SESSION(7), SESSION(4));
  });
  const files = claudeFiles(config, temp, SESSION(5));
  const purging = (thread: string, ids: string[], dryRun?: boolean) => purgeClaudeSessions(data, { character: "ada", noted: new Map([[thread, ids]]), configDirs: [config], temp }, dryRun);
  const kept = () => [readBook(bookPathIn(data)), withStorage(data, (db) => [db.query("SELECT * FROM agent_transcripts").values(), db.query("SELECT * FROM agent_retired_sessions").values()]), files.filter(existsSync)];
  const before = kept();
  expect(purging("main", [SESSION(5), SESSION(7)], true)).toEqual({ sessions: 5, entries: 4, files: 4 });
  expect(kept()).toEqual(before);
  expect(purging("main", [SESSION(5), SESSION(7)])).toEqual({ sessions: 5, entries: 4, files: 4 });
  expect(Object.keys(readBook(bookPathIn(data)))).toEqual(["ada\u0000shore.db\u0000garden", "bo\u0000shore.db"]);
  expect(withStorage(data, (db) => [db.query("SELECT session_id FROM agent_transcripts ORDER BY session_id").values().flat(), db.query("SELECT session_id FROM agent_retired_sessions").values().flat()])).toEqual([[SESSION(4), SESSION(6), SESSION(7)], [SESSION(4)]]);
  expect(files.filter(existsSync)).toEqual([]);
  expect(purging("nowhere", [])).toEqual({ sessions: 0, entries: 0, files: 0 });
});

test("purging agy sessions ends each one holding the turn, kept copies too, from the earliest point noted for it, and leaves the store alone when nothing goes", async () => {
  const root = await folder();
  const path = join(root, "agy.json");
  const copy = (sessionId: string, count: number): AgyThread => ({ sessionId, agent: "a", count, chain: `c${String(count)}` });
  writeAgyStore(path, {
    threads: { one: copy("live", 4), two: copy("two-live", 2), three: copy("three", 9) },
    snapshots: { one: [copy("at-two", 2), copy("at-three", 3), copy("at-four", 4)], two: [copy("two-old", 1)] },
  });
  const ended: string[] = [];
  const holder = { path, end: (id: string) => { ended.push(id); } };
  const noted = [agyTurnFootprint("one", 3), agyTurnFootprint("one", 2), agyTurnFootprint("two", 2), agyTurnFootprint("four", 0), "broken"];
  const whole = readFileSync(path, "utf8");
  expect([purgeAgySessions(holder, noted, true), ended, readFileSync(path, "utf8") === whole]).toEqual([3, [], true]);
  expect(purgeAgySessions(holder, noted)).toBe(3);
  expect(ended).toEqual(["live", "at-three", "at-four"]);
  expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
    threads: { two: copy("two-live", 2), three: copy("three", 9) },
    snapshots: { one: [copy("at-two", 2)], two: [copy("two-old", 1)], four: [] },
  });
  const before = readFileSync(path, "utf8");
  expect([purgeAgySessions(holder, [agyTurnFootprint("two", 5), agyTurnFootprint("five", 0)]), readFileSync(path, "utf8") === before]).toEqual([0, true]);
  const untouched = { get path(): string { throw new Error("read the agy store"); }, end: () => {} };
  expect(purgeAgySessions(untouched, ["broken"])).toBe(0);
});

test("an agy footprint names the session key and how many messages came before the turn", () => {
  expect(agyFootprintParts(agyTurnFootprint("ada\u0001x\u0000main", 12))).toEqual({ key: "ada\u0001x\u0000main", before: 12 });
  expect([agyFootprintParts("12"), agyFootprintParts("key\u00011.5"), agyFootprintParts("key\u0001")]).toEqual([undefined, undefined, { key: "key", before: 0 }]);
});
