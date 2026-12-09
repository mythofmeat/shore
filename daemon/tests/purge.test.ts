import { afterEach, expect, spyOn, test } from "bun:test";
import { Database, type Changes } from "bun:sqlite";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { keepWakeRecord, wakeRecord } from "../src/autonomy/wake_record.ts";
import { CallStore, ZERO_USAGE } from "../src/call_store.ts";
import { purge, type PurgeContext } from "../src/commands/purge.ts";
import { onPurge } from "../src/commands/purge_listeners.ts";
import type { ConversationEngine } from "../src/engine/conversation.ts";
import { HISTORY_DB_FILE, HistoryStore } from "../src/engine/history_store.ts";
import { setMark } from "../src/engine/marks.ts";
import type { ContentBlock, ImageRef, Message } from "../src/engine/types.ts";
import { bookPathIn, readBook, writeBook } from "../src/llm/providers/agent_sessions.ts";
import { agyTurnFootprint, readAgyStore, writeAgyStore, type AgyThread } from "../src/llm/providers/agy_sessions.ts";
import { footprintsOf, messageFootprint, noteFootprint, wakeTurn } from "../src/storage/footprints.ts";
import { shoreLog } from "../src/log.ts";
import { closeStorageConnections, insertEvent, pack, withStorage } from "../src/storage/store.ts";
import { Texts } from "../src/texts/texts.ts";
import type { TurnCommit } from "../src/tools/turn_commits.ts";
import { workspaceTurnsFor } from "../src/tools/workspace_turns.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(closeStorageConnections);

const minute = (n: number): string => new Date(Date.UTC(2026, 11, 9, 12, n)).toISOString();
const words = (text: string): ContentBlock[] => [{ type: "text", text }];

function said(msg_id: string, at: number, role: Message["role"], blocks: ContentBlock[], extra: Partial<Message> = {}): Message {
  const content = blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join("");
  return { msg_id, role, content, images: [], content_blocks: blocks, timestamp: minute(at), ...extra };
}

const user = (id: string, at: number, text: string): Message => said(id, at, "user", words(text));
const reply = (id: string, at: number, text: string, attempt?: string): Message => said(id, at, "assistant", words(text), attempt === undefined ? {} : { attempt });
const opening = (id: string, at: number, thread = "main"): Message => said(id, at, "user", words("[wake]"), { origin: "autonomous", wake: { at: minute(at), thread } });
const woke = (id: string, at: number, text: string, opened: number, thread = "main"): Message => said(id, at, "assistant", words(text), { origin: "autonomous", wake: { at: minute(opened), thread } });
const asked = (id: string, at: number, tool: string, input: unknown, attempt?: string): Message => said(id, at, "assistant", [{ type: "tool_use", id: `t-${id}`, name: tool, input }], attempt === undefined ? {} : { attempt });
const answered = (id: string, at: number, of: string, text: string): Message => said(id, at, "user", [{ type: "tool_result", tool_use_id: `t-${of}`, content: text }]);

interface Fake { engine: ConversationEngine; removed: string[][] }

function fake(id: string, messages: Message[], dir: string): Fake {
  let shown = messages;
  const removed: string[][] = [];
  const engine = {
    thread: id,
    characterName: "ada",
    conversationDir: join(dir, "threads", id),
    messages: () => shown,
    deleteMessages: async (ids: readonly string[]) => {
      removed.push([...ids]);
      shown = shown.filter((message) => !ids.includes(message.msg_id));
    },
  } as unknown as ConversationEngine;
  return { engine, removed };
}

interface World {
  data: string;
  config: string;
  temp: string;
  captures: CallStore;
  ctx: (here: Fake, all: readonly Fake[], extra?: Partial<PurgeContext>) => PurgeContext;
}

async function world(): Promise<World> {
  const data = await mkdtemp(testTmp("shore-purge-"));
  const config = join(data, "claude");
  const temp = join(data, "tmp");
  const captures = CallStore.openInMemory();
  return {
    data, config, temp, captures,
    ctx: (here, all, extra = {}) => ({
      engine: here.engine,
      data,
      character: "ada",
      characterDir: join(data, "ada"),
      wakes: all.some((each) => each.engine.thread === "wakes") ? "wakes" : undefined,
      threads: all.map((each) => each.engine.thread),
      archived: [],
      engineFor: async (id) => {
        const found = all.find((each) => each.engine.thread === id);
        if (found === undefined) throw new Error(`no thread ${id}`);
        return found.engine;
      },
      texts: new Texts(),
      turns: workspaceTurnsFor({ config: join(data, "config"), cache: join(data, "cache"), workspace: join(data, "nowhere") }, "ada"),
      captures,
      claudeConfigDirs: () => [config],
      zone: "UTC",
      ...extra,
    }),
  };
}

const SESSION = (n: number): string => `0000000${String(n)}-0000-4000-8000-000000000000`;

function claudeFiles(w: World, session: string): string[] {
  const files = [join(w.config, "projects", "-workspace-ada", `${session}.jsonl`), join(w.config, "projects", "-workspace-ada", session, "tool-results", "a.txt"), join(w.config, "session-env", session, "env")];
  for (const file of files) {
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "{}");
  }
  return files;
}

function transcript(w: World, session: string, entries: number): void {
  withStorage(w.data, (db) => {
    for (let seq = 0; seq < entries; seq += 1) db.query("INSERT INTO agent_transcripts(character, session_id, subpath, seq, uuid, entry) VALUES ('ada', ?1, '', ?2, NULL, x'00')").run(session, seq);
  });
}

function captured(w: World, call_id: string, at: number, thread: string | null, turn: string | null): void {
  w.captures.recordCall({ call_id, ts: new Date(minute(at)), character: "ada", call_type: "message", thread, turn, usage: ZERO_USAGE, request_body: `{"call":"${call_id}"}` });
  w.captures.recordHttpCall({ call_id, seq: 0, ts: new Date(minute(at)), method: "POST", url: "https://example.test", request_headers: [], request_body: new TextEncoder().encode(call_id), response_headers: null, response_body: null });
}

const callIds = (w: World): string[] => (w.captures.database.query("SELECT call_id FROM capture_calls ORDER BY id").all() as { call_id: string }[]).map((row) => row.call_id);
const httpIds = (w: World): string[] => (w.captures.database.query("SELECT call_id FROM capture_http_calls ORDER BY id").all() as { call_id: string }[]).map((row) => row.call_id);

test("a reply goes with its sessions, their stored transcripts and Claude Code's files, its captures and the captures after it in its thread, and what it posted in other threads", async () => {
  const w = await world();
  const main = fake("main", [user("u1", 0, "hello"), reply("r1", 1, "hi", "at_1"), user("u2", 2, "and?"), asked("r2", 3, "bash", { command: "ls" }, "at_2"), answered("r2t", 3, "r2", "ok"), reply("r2b", 4, "done", "at_2"), user("u3", 6, "later")], w.data);
  const garden = fake("garden", [user("g1", 0, "seeds"), reply("g2", 5, "Sprouted, said the wake.")], w.data);
  noteFootprint(w.data, { character: "ada", thread: "main", turn: "at_2" }, "session", SESSION(2), minute(3));
  noteFootprint(w.data, { character: "ada", thread: "main", turn: "at_2" }, "message", messageFootprint("garden", "g2"), minute(4));
  noteFootprint(w.data, { character: "ada", thread: "main", turn: "at_2" }, "message", messageFootprint("garden", "g9"), minute(4));
  noteFootprint(w.data, { character: "ada", thread: "main", turn: "at_1" }, "session", SESSION(1), minute(1));
  noteFootprint(w.data, { character: "ada", thread: "garden", turn: "at_g" }, "session", SESSION(5), minute(5));
  writeBook(bookPathIn(w.data), {
    "ada\u0000shore.db": { version: 7, sessionId: SESSION(3), entries: [{ hash: "h", uuid: "u", sessionId: SESSION(2) }] },
    "ada\u0000shore.db\u0000garden": { version: 7, sessionId: SESSION(5), entries: [] },
  });
  for (const session of [1, 2, 3, 5]) transcript(w, SESSION(session), 2);
  const gone = [...claudeFiles(w, SESSION(2)), ...claudeFiles(w, SESSION(3))];
  const kept = [...claudeFiles(w, SESSION(1)), ...claudeFiles(w, SESSION(5))];
  captured(w, "before", 1, "main", "at_1");
  captured(w, "own", 3, "main", "at_2");
  captured(w, "later", 6, "main", null);
  captured(w, "elsewhere", 6, "garden", "at_g");
  captured(w, "unthreaded", 7, null, null);
  const told: string[] = [];
  const stop = onPurge((character) => told.push(character));
  const closed = spyOn(HistoryStore.prototype, "close");
  const result = await purge(w.ctx(main, [main, garden]), { refs: "r2b" });
  const closes = closed.mock.calls.length;
  closed.mockRestore();
  stop();
  expect([closes, garden.removed]).toEqual([1, [["g2"]]]);
  expect(result).toStrictEqual({
    threads: [{ thread: "main", deleted: ["r2", "r2t", "r2b"], segment: null }],
    removed: { messages: 4, wake_log: 0, sessions: 2, transcript_entries: 4, claude_code_files: 6, captures: 6, pictures: 0, commits: 0 },
    pushed: [], moved: [], readers: [],
  });
  expect(main.engine.messages().map((message) => message.msg_id)).toEqual(["u1", "r1", "u2", "u3"]);
  expect(garden.engine.messages().map((message) => message.msg_id)).toEqual(["g1"]);
  expect(Object.keys(readBook(bookPathIn(w.data)))).toEqual(["ada\u0000shore.db\u0000garden"]);
  expect(withStorage(w.data, (db) => db.query("SELECT DISTINCT session_id FROM agent_transcripts ORDER BY session_id").values().flat())).toEqual([SESSION(1), SESSION(5)]);
  expect([gone.filter(existsSync), kept.filter(existsSync)]).toEqual([[], kept]);
  expect([callIds(w), httpIds(w)]).toEqual([["before", "elsewhere"], ["before", "elsewhere"]]);
  expect(footprintsOf(w.data, { character: "ada", thread: "main", turns: ["at_1", "at_2"] }).map((each) => each.turn)).toEqual(["at_1"]);
  expect(told).toEqual(["ada"]);
});

test("your message goes with the replies to it, up to your next message", async () => {
  const w = await world();
  const main = fake("main", [user("u1", 0, "hello"), reply("r1", 1, "hi"), user("u2", 2, "and?"), asked("r2", 3, "read", {}), answered("r2t", 3, "r2", "ok"), reply("r2b", 4, "done"), user("u3", 6, "later"), reply("r3", 7, "yes")], w.data);
  const result = await purge(w.ctx(main, [main]), { refs: ["u2"] });
  expect(result.threads).toEqual([{ thread: "main", deleted: ["u2", "r2", "r2t", "r2b"], segment: null }]);
  expect(main.engine.messages().map((message) => message.msg_id)).toEqual(["u1", "r1", "u3", "r3"]);
});

test("a wake picked by any of its messages goes from the thread it ran in and the wakes thread, with its wake log lines, its agy sessions and copies made after it began, and what reads it is listed", async () => {
  const w = await world();
  const main = fake("main", [
    user("u1", 0, "hello"), reply("r1", 1, "hi"),
    opening("w1", 10), woke("s1", 11, "I wrote the new rule into NOTES.md and pushed it.", 10),
    user("u2", 20, "when is the next wake?"),
    asked("q1", 21, "bash", { command: "sqlite3 chat_logs.db 'select * from wake_events'" }), answered("q1r", 21, "q1", "12:11 message_sent I wrote the new rule into NOTES.md and pushed it."),
    asked("q2", 22, "bash", { command: "date" }), answered("q2r", 22, "q2", "Wed Dec 9 12:22:00 UTC 2026"),
    reply("r2", 23, "Soon."),
  ], w.data);
  const wakes = fake("wakes", [opening("k1", 10), asked("c1", 10, "bash", { command: "git push" }), answered("c1r", 10, "c1", "pushed"), woke("f1", 11, "Done.", 10)].map((message) => ({ ...message, wake: { at: minute(10), thread: "main" } })), w.data);
  const turn = wakeTurn(minute(10));
  withStorage(w.data, (db) => {
    insertEvent(db, { character: "ada", kind: "wake", key: `main ${minute(10)}`, timestamp: minute(10), content: JSON.stringify({ timestamp: minute(10), kind: "tick_fired", detail: 'Woken in "main" by notes' }) });
    insertEvent(db, { character: "ada", kind: "wake", key: `main ${minute(10)}`, timestamp: minute(11), content: JSON.stringify({ timestamp: minute(11), kind: "message_sent", detail: "Autonomous message sent: I wrote" }) });
  });
  const agyPath = join(w.data, "agy.json");
  const copy = (sessionId: string, count: number): AgyThread => ({ sessionId, agent: "a", count, chain: `c${String(count)}` });
  const key = "ada\u0000shore.db\u0000main\u0000wake";
  writeAgyStore(agyPath, { threads: { [key]: copy("after", 4), other: copy("elsewhere", 9) }, snapshots: { [key]: [copy("before", 1), copy("later", 3)] } });
  noteFootprint(w.data, { character: "ada", thread: "main", turn }, "agy", agyTurnFootprint(key, 1), minute(10));
  for (const thread of ["main", "wakes"]) keepWakeRecord(join(w.data, "ada"), thread, { through: Date.parse(minute(11)) });
  const ended: string[] = [];
  const result = await purge(w.ctx(wakes, [main, wakes], { agy: { path: agyPath, end: (id) => ended.push(id) } }), { refs: "c1r" });
  expect(result.threads).toEqual([
    { thread: "main", deleted: ["w1", "s1"], segment: null },
    { thread: "wakes", deleted: ["k1", "c1", "c1r", "f1"], segment: null },
  ]);
  expect([result.removed.wake_log, result.removed.sessions]).toEqual([2, 2]);
  expect(ended.toSorted()).toEqual(["after", "later"]);
  expect(readAgyStore(agyPath)).toEqual({ threads: { other: copy("elsewhere", 9) }, snapshots: { [key]: [copy("before", 1)] } });
  expect(result.readers).toEqual([{ thread: "main", msg_id: "q1", at: minute(21), tool: "bash", matched: "text" }]);
  expect(withStorage(w.data, (db) => db.query("SELECT count(*) AS n FROM events").get())).toEqual({ n: 0 });
  expect([wakeRecord(join(w.data, "ada"), "main"), wakeRecord(join(w.data, "ada"), "wakes")]).toEqual([{}, { through: Date.parse(minute(11)) }]);
});

test("a whole segment is emptied and kept out of search, and a rollback takes every turn from a time on in every thread, segments too", async () => {
  const w = await world();
  const store = HistoryStore.open(join(w.data, HISTORY_DB_FILE));
  store.putSegment("ada", 0, { file: "0", compacted_at: minute(0), label: "first days", note: "kept" }, [user("o1", 0, "old"), reply("o2", 1, "older", "at_o2")]);
  store.putSegment("ada/garden", 0, { file: "0", compacted_at: minute(0) }, [user("p1", 2, "plant"), reply("p2", 3, "planted", "at_p2"), user("p3", 30, "water"), reply("p4", 31, "watered", "at_p4")]);
  store.close();
  setMark({ data: w.data, character: "ada", thread: "main" }, "at_o2", { kind: "like", phrase: "older" }, minute(2));
  setMark({ data: w.data, character: "ada", thread: "garden" }, "at_p2", { kind: "like" }, minute(4));
  setMark({ data: w.data, character: "ada", thread: "garden" }, "at_p4", { kind: "dislike", phrase: "watered" }, minute(32));
  const main = fake("main", [user("u1", 20, "hello"), reply("r1", 21, "hi"), user("u2", 40, "late"), reply("r2", 41, "very")], w.data);
  const garden = fake("garden", [user("g1", 25, "rain"), reply("g2", 45, "wet")], w.data);
  expect((await purge(w.ctx(main, [main, garden]), { segment: 0 })).threads).toEqual([{ thread: "main", deleted: ["o1", "o2"], segment: 0 }]);
  const after = await purge(w.ctx(main, [main, garden]), { since: minute(30) });
  expect(after.threads).toEqual([
    { thread: "main", deleted: ["u2", "r2"], segment: null },
    { thread: "garden", deleted: ["p3", "p4"], segment: 0 },
  ]);
  const read = HistoryStore.open(join(w.data, HISTORY_DB_FILE));
  expect([read.readSegment("ada", 0), read.entry("ada", 0)?.excluded, read.entry("ada", 0)?.label, read.readSegment("ada/garden", 0).map((message) => message.msg_id)]).toEqual([[], true, undefined, ["p1", "p2"]]);
  read.close();
  expect(garden.engine.messages().map((message) => message.msg_id)).toEqual(["g1", "g2"]);
  expect(withStorage(w.data, (db) => db.query("SELECT thread, attempt FROM reply_marks ORDER BY id").all())).toEqual([{ thread: "garden", attempt: "at_p2" }]);
});

test("a purge needs exactly one of references, a segment or a time, and something there to purge", async () => {
  const w = await world();
  const main = fake("main", [user("u1", 0, "hello")], w.data);
  const refused = async (args: Parameters<typeof purge>[1]): Promise<string> => String(await rejectionOf(purge(w.ctx(main, [main]), args)));
  expect(await refused({})).toContain("give exactly one of refs, segment or since");
  expect(await refused({ refs: "u1", since: minute(0) })).toContain("give exactly one of refs, segment or since");
  expect(await refused({ since: "yesterday" })).toContain("since must be a local time");
  expect(await refused({ since: minute(5) })).toContain("nothing to purge there");
  expect(await refused({ segment: 3 })).toContain('segment 3 not found in "main"');
  expect(await refused({ refs: "nope" })).toContain("message not found: nope");
});

test("several references to one turn take it once, a reply before any message goes alone, and another thread can be named", async () => {
  const w = await world();
  const turns = (): Message[] => [reply("g0", 0, "Welcome."), user("u1", 1, "hello"), reply("r1", 2, "hi"), user("u2", 3, "and?"), asked("r2", 4, "read", {}), answered("r2t", 4, "r2", "ok"), reply("r2b", 5, "done")];
  const one = fake("main", turns(), w.data);
  expect((await purge(w.ctx(one, [one]), { refs: ["u2", "r2b", "u2"] })).threads).toEqual([{ thread: "main", deleted: ["u2", "r2", "r2t", "r2b"], segment: null }]);
  const two = fake("main", turns(), w.data);
  expect((await purge(w.ctx(two, [two]), { refs: ["r2b", "u2"] })).threads).toEqual([
    { thread: "main", deleted: ["r2", "r2t", "r2b"], segment: null },
    { thread: "main", deleted: ["u2"], segment: null },
  ]);
  expect((await purge(w.ctx(two, [two]), { refs: "g0", thread: null })).threads).toEqual([{ thread: "main", deleted: ["g0"], segment: null }]);
  const garden = fake("garden", [user("g1", 0, "seeds"), reply("g2", 1, "sprouts")], w.data);
  expect((await purge(w.ctx(two, [two, garden]), { refs: "g2", thread: "garden" })).threads).toEqual([{ thread: "garden", deleted: ["g2"], segment: null }]);
  expect([two.engine.messages().map((message) => message.msg_id), garden.removed]).toEqual([["u1", "r1"], [["g2"]]]);
});

test("a local time is read in the given zone, and a time with an offset as written", async () => {
  const w = await world();
  const ids = async (since: string): Promise<string[][]> => {
    const main = fake("main", [user("u1", 0, "hello"), reply("r1", 1, "hi"), user("u2", 30, "late"), reply("r2", 31, "very")], w.data);
    const result = await purge(w.ctx(main, [main], { zone: "Europe/Paris", captures: undefined }), { since });
    expect(result.removed.captures).toBe(0);
    return result.threads.map((each) => each.deleted);
  };
  expect(await ids("2026-12-09 13:30")).toEqual([["u2", "r2"]]);
  expect(await ids("2026-12-09T13:30")).toEqual([["u2", "r2"]]);
  expect(await ids("2026-12-09T12:30:00+00:00")).toEqual([["u2", "r2"]]);
  expect(await ids("2026-12-09T13:00:00+01:00")).toEqual([["u1", "r1", "u2", "r2"]]);
});

test("a wake in a thread since archived goes from that thread's segment and the wakes thread", async () => {
  const w = await world();
  const store = HistoryStore.open(join(w.data, HISTORY_DB_FILE));
  store.putSegment("ada/old", 0, { file: "0", compacted_at: minute(40) }, [user("o1", 0, "hi"), opening("ow", 10, "old"), woke("os", 11, "Found it.", 10, "old")]);
  store.putSegment("ada/old", 1, { file: "1", compacted_at: minute(40) }, [user("o3", 30, "later"), reply("o4", 31, "yes")]);
  store.close();
  const tagged = { wake: { at: minute(10), thread: "old" } };
  const wakes = fake("wakes", [opening("k1", 10, "old"), { ...asked("c1", 10, "bash", { command: "ls" }), ...tagged }, { ...answered("c1r", 10, "c1", "ok"), ...tagged }, woke("f1", 11, "Done.", 10, "old")], w.data);
  withStorage(w.data, (db) => {
    insertEvent(db, { character: "ada", kind: "wake", key: `old ${minute(10)}`, timestamp: minute(10), content: JSON.stringify({ timestamp: minute(10), kind: "tick_fired", detail: 'Woken in "old"' }) });
  });
  const result = await purge(w.ctx(wakes, [wakes], { archived: ["old"] }), { refs: "f1" });
  expect(result.threads).toEqual([
    { thread: "old", deleted: ["ow", "os"], segment: 0 },
    { thread: "wakes", deleted: ["k1", "c1", "c1r", "f1"], segment: null },
  ]);
  expect(result.removed.wake_log).toBe(1);
  const read = HistoryStore.open(join(w.data, HISTORY_DB_FILE));
  expect([0, 1].map((idx) => read.readSegment("ada/old", idx).map((message) => message.msg_id))).toEqual([["o1"], ["o3", "o4"]]);
  read.close();
});

test("a wake kept before wakes were tagged is found by the line it was kept under, from either thread", async () => {
  const w = await world();
  const texts = new Texts();
  const untagged = (id: string, at: number): Message => said(id, at, "user", words("[wake]"), { origin: "autonomous" });
  const kept = (id: string, at: number, thread: string): Message => said(id, at, "user", words(`${texts.always("wake_opener_kept", { thread })}\n\n[wake]`), { origin: "autonomous" });
  const main = fake("main", [user("u1", 0, "hello"), untagged("w1", 10), reply("s1", 11, "Morning."), user("u2", 20, "hi"), untagged("w3", 30), reply("s3", 31, "Evening.")], w.data);
  const wakes = fake("wakes", [kept("k1", 10, "main"), reply("k2", 10, "working"), kept("k3", 30, "main"), reply("k4", 30, "again"), kept("k5", 35, "garden"), reply("k6", 35, "elsewhere")], w.data);
  withStorage(w.data, (db) => {
    for (const at of [10, 30]) insertEvent(db, { character: "ada", kind: "wake", key: `main ${minute(at)}`, timestamp: minute(at), content: JSON.stringify({ timestamp: minute(at), kind: "tick_fired", detail: "Woken" }) });
  });
  const fromMain = await purge(w.ctx(main, [main, wakes]), { refs: "s3" });
  expect([fromMain.threads.map((each) => [each.thread, each.deleted]), fromMain.removed.wake_log]).toEqual([[["main", ["w3", "s3"]], ["wakes", ["k3", "k4"]]], 1]);
  const fromWakes = await purge(w.ctx(wakes, [main, wakes]), { refs: "k2" });
  expect([fromWakes.threads.map((each) => [each.thread, each.deleted]), fromWakes.removed.wake_log]).toEqual([[["main", ["w1", "s1"]], ["wakes", ["k1", "k2"]]], 1]);
  expect(wakes.engine.messages().map((message) => message.msg_id)).toEqual(["k5", "k6"]);
});

test("a sent picture goes with a purged reply or its other takes unless something kept still shows it, and its other takes' turns are swept too", async () => {
  const w = await world();
  const sent = join(w.data, "pictures", "sent");
  mkdirSync(join(sent, "display"), { recursive: true });
  const picture = (letter: string): ImageRef => {
    const path = join(sent, `${letter.repeat(64)}.png`);
    writeFileSync(path, "png");
    writeFileSync(join(sent, "display", `${letter.repeat(64)}.webp`), "webp");
    return { path };
  };
  const [only, inSegment, inThread, otherTake, noCopy] = [picture("a"), picture("b"), picture("c"), picture("d"), picture("f")];
  rmSync(join(sent, "display", `${"f".repeat(64)}.webp`));
  const gone = { path: join(sent, `${"e".repeat(64)}.png`) };
  const elsewhere = join(w.data, "pictures", "mine.png");
  writeFileSync(elsewhere, "png");
  const store = HistoryStore.open(join(w.data, HISTORY_DB_FILE));
  store.putSegment("ada", 0, { file: "0", compacted_at: minute(0) }, [user("o1", 0, "old"), { ...reply("o2", 1, "older"), images: [inSegment] }]);
  store.close();
  withStorage(w.data, (db) => db.query("INSERT INTO conversation_lines VALUES ('ada', 'garden', 0, ?1)").run(pack(JSON.stringify({ images: [inThread] }))));
  const take = { content: "other", images: [otherTake], content_blocks: words("other"), timestamp: minute(3), attempt: "at_alt" };
  const main = fake("main", [user("u1", 2, "draw"), { ...reply("r1", 3, "here", "at_1"), images: [only, inSegment, inThread, { path: elsewhere }, noCopy, gone], alternatives: [take] }], w.data);
  const garden = fake("garden", [user("g1", 0, "seeds"), reply("g2", 4, "posted by the other take")], w.data);
  noteFootprint(w.data, { character: "ada", thread: "main", turn: "at_alt" }, "message", messageFootprint("garden", "g2"), minute(3));
  const result = await purge(w.ctx(main, [main, garden]), { refs: "r1" });
  expect([result.removed.pictures, result.removed.messages]).toEqual([3, 2]);
  const files = (ref: ImageRef): boolean[] => [existsSync(ref.path), existsSync(join(sent, "display", `${ref.path.slice(-68, -4)}.webp`))];
  expect([only, inSegment, inThread, otherTake, noCopy].map(files)).toEqual([[false, false], [true, true], [true, true], [false, false], [false, false]]);
  expect([existsSync(elsewhere), garden.engine.messages().map((message) => message.msg_id)]).toEqual([true, ["g1"]]);
});

test("a commit already pushed or changed since is left and listed, newest first, and a thread that can't be opened is passed over", async () => {
  const w = await world();
  const main = fake("main", [user("u1", 0, "hello"), reply("r1", 1, "hi", "at_1")], w.data);
  const scope = { character: "ada", thread: "main", turn: "at_1" };
  const commit = (ref: string, n: number): TurnCommit => ({ repo: join(w.data, "nowhere"), ref, from: String(n).repeat(40), to: String(n + 1).repeat(40) });
  noteFootprint(w.data, scope, "commit", JSON.stringify(commit("refs/remotes/origin/dev", 3)), minute(1));
  noteFootprint(w.data, scope, "commit", JSON.stringify(commit("refs/remotes/origin/main", 1)), minute(0));
  noteFootprint(w.data, scope, "commit", JSON.stringify(commit("refs/heads/main", 5)), minute(1));
  noteFootprint(w.data, scope, "commit", "not a commit", minute(1));
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  const result = await purge(w.ctx(main, [main], { threads: ["main", "broken"] }), { since: minute(0) });
  const told = warned.mock.calls.map((call) => String(call[0]));
  warned.mockRestore();
  expect([result.pushed, result.moved, result.removed.commits]).toEqual([[commit("refs/remotes/origin/dev", 3), commit("refs/remotes/origin/main", 1)], [commit("refs/heads/main", 5)], 0]);
  expect(told.filter((line) => line.includes('"broken"'))).toEqual(['shore: a purge couldn\'t look in "broken", which couldn\'t be opened: Error: no thread broken', 'shore: a purge couldn\'t look in "broken", which couldn\'t be opened: Error: no thread broken']);
});

test("a thread that fails to delete fails the purge, and shore.db failing to compact afterwards only warns", async () => {
  const w = await world();
  const stuck = fake("main", [user("u1", 0, "hello"), reply("r1", 1, "hi")], w.data);
  stuck.engine.deleteMessages = async () => { throw new Error("disk full"); };
  expect(String(await rejectionOf(purge(w.ctx(stuck, [stuck]), { refs: "r1" })))).toContain("disk full");
  const main = fake("main", [user("u1", 0, "hello"), reply("r1", 1, "hi")], w.data);
  const run = Object.getOwnPropertyDescriptor(Database.prototype, "run")?.value as (this: Database, sql: string) => Changes;
  const refused = spyOn(Database.prototype, "run").mockImplementation(function (this: Database, sql: string) {
    if (sql === "PRAGMA incremental_vacuum") throw new Error("disk I/O error");
    return run.call(this, sql);
  });
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    expect((await purge(w.ctx(main, [main]), { refs: "r1" })).threads).toEqual([{ thread: "main", deleted: ["r1"], segment: null }]);
    expect(warned.mock.calls.map((call) => String(call[0]))).toEqual(["shore: after a purge, shore.db couldn't be compacted, so freed pages may still hold what was purged until the next checkpoint: Error: disk I/O error"]);
  } finally {
    refused.mockRestore();
    warned.mockRestore();
  }
});
