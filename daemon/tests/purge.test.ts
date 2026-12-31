import { afterEach, expect, spyOn, test } from "bun:test";
import { Database, type Changes } from "bun:sqlite";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { CallStore, ZERO_USAGE } from "../src/call_store.ts";
import { purge as purgeNow, type PurgeContext } from "../src/commands/purge.ts";
import { onPurge } from "../src/commands/purge_listeners.ts";
import type { ConversationEngine } from "../src/engine/conversation.ts";
import { HISTORY_DB_FILE, HistoryStore } from "../src/engine/history_store.ts";
import { setMark } from "../src/engine/marks.ts";
import type { ContentBlock, ImageRef, Message } from "../src/engine/types.ts";
import { bookPathIn, readBook, writeBook } from "../src/llm/providers/agent_sessions.ts";
import { agyTurnFootprint, readAgyStore, writeAgyStore, type AgyThread } from "../src/llm/providers/agy_sessions.ts";
import { footprintsOf, messageFootprint, noteFootprint, wakeTurn } from "../src/storage/footprints.ts";
import { shoreLog } from "../src/log.ts";
import { closeStorageConnections, pack, withStorage } from "../src/storage/store.ts";
import { Texts } from "../src/texts/texts.ts";
import type { TurnCommit } from "../src/tools/turn_commits.ts";
import { workspaceTurnsFor } from "../src/tools/workspace_turns.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(closeStorageConnections);

async function purge(ctx: PurgeContext, args: Parameters<typeof purgeNow>[1]): ReturnType<typeof purgeNow> {
  const foreseen = await purgeNow(ctx, { ...args, dry_run: true });
  const result = await purgeNow(ctx, args);
  expect(foreseen, "a dry run says beforehand what the purge then does").toStrictEqual({ dry_run: true, ...result });
  return result;
}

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
    replaceMessages: async (replacements: readonly Message[]) => {
      shown = shown.map((message) => replacements.find((each) => each.msg_id === message.msg_id) ?? message);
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
  const closes = closed.mock.calls.length / 2;
  closed.mockRestore();
  stop();
  expect([closes, garden.removed]).toEqual([1, [["g2"]]]);
  expect(result).toStrictEqual({
    threads: [{ thread: "main", deleted: ["r2", "r2t", "r2b"], segment: null }],
    removed: { messages: 4, sessions: 2, transcript_entries: 4, claude_code_files: 6, captures: 6, pictures: 0, commits: 0, outputs: 0 },
    pushed: [], moved: [], readers: [], handovers: [],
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

test("a wake kept from before reminders goes whole when its opening is picked, with its agy sessions and the copies made after it began, and what read it is listed", async () => {
  const w = await world();
  const main = fake("main", [
    user("u1", 0, "hello"), reply("r1", 1, "hi"),
    opening("w1", 10), woke("s1", 11, "I wrote the new rule into NOTES.md and pushed it.", 10),
    user("u2", 20, "what did you do?"),
    asked("q1", 21, "bash", { command: "grep rule NOTES.md" }), answered("q1r", 21, "q1", "I wrote the new rule into NOTES.md and pushed it."),
    reply("r2", 23, "That."),
  ], w.data);
  const agyPath = join(w.data, "agy.json");
  const copy = (sessionId: string, count: number): AgyThread => ({ sessionId, agent: "a", count, chain: `c${String(count)}` });
  const key = "ada\u0000shore.db\u0000main\u0000wake";
  writeAgyStore(agyPath, { threads: { [key]: copy("after", 4), other: copy("elsewhere", 9) }, snapshots: { [key]: [copy("before", 1), copy("later", 3)] } });
  noteFootprint(w.data, { character: "ada", thread: "main", turn: wakeTurn(minute(10)) }, "agy", agyTurnFootprint(key, 1), minute(10));
  const ended: string[] = [];
  const result = await purge(w.ctx(main, [main], { agy: { path: agyPath, end: (id) => ended.push(id) } }), { refs: "w1" });
  expect(result.threads).toEqual([{ thread: "main", deleted: ["w1", "s1"], segment: null }]);
  expect(result.removed.sessions).toBe(2);
  expect(ended.toSorted()).toEqual(["after", "later"]);
  expect(readAgyStore(agyPath)).toEqual({ threads: { other: copy("elsewhere", 9) }, snapshots: { [key]: [copy("before", 1)] } });
  expect(result.readers).toEqual([{ thread: "main", msg_id: "q1", at: minute(21), tool: "bash", matched: "text" }]);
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

test("a rollback takes what was said since in an archived thread too, and leaves what it said before", async () => {
  const w = await world();
  const store = HistoryStore.open(join(w.data, HISTORY_DB_FILE));
  store.putSegment("ada/taxes", 0, { file: "0", compacted_at: minute(50) }, [user("t1", 10, "receipts"), reply("t2", 11, "filed"), user("t3", 30, "and these"), reply("t4", 31, "filed too")]);
  store.close();
  const main = fake("main", [user("u1", 20, "hello"), reply("r1", 21, "hi")], w.data);
  const rolled = await purge(w.ctx(main, [main], { archived: ["taxes"] }), { since: minute(30) });
  expect(rolled.threads).toEqual([{ thread: "taxes", deleted: ["t3", "t4"], segment: 0 }]);
  const read = HistoryStore.open(join(w.data, HISTORY_DB_FILE));
  expect(read.readSegment("ada/taxes", 0).map((message) => message.msg_id)).toEqual(["t1", "t2"]);
  read.close();
});

test("a purge names the handovers written since the earliest it took in each thread, a segment it thins keeps its own, and one it empties loses it", async () => {
  const w = await world();
  const store = HistoryStore.open(join(w.data, HISTORY_DB_FILE));
  const handed = (at: number) => ({ file: "0", compacted_at: minute(at), handover: `as of ${String(at)}` });
  store.putSegment("ada", 0, handed(10), [user("o1", 0, "old"), reply("o2", 1, "older")]);
  store.putSegment("ada", 1, handed(20), [user("o3", 12, "new"), reply("o4", 13, "newer"), user("o5", 14, "newest"), reply("o6", 15, "last")]);
  store.putSegment("ada", 2, { file: "0", compacted_at: minute(22) }, [user("o7", 21, "bare")]);
  store.putSegment("ada/side", 0, handed(40), []);
  store.putSegment("ada/garden", 0, handed(60), [user("p1", 50, "plant"), reply("p2", 51, "planted")]);
  try {
    const main = fake("main", [user("u1", 30, "hello"), reply("r1", 31, "hi")], w.data);
    const garden = fake("garden", [user("g1", 70, "rain"), reply("g2", 71, "wet")], w.data);
    const side = fake("side", [user("s1", 40, "then"), reply("s2", 80, "after")], w.data);
    expect((await purge(w.ctx(side, [side]), { refs: ["s1"] })).handovers, "one written at that very time may tell of it").toEqual([{ thread: "side", segment: 0 }]);
    const handovers = async (args: Parameters<typeof purge>[1]) => (await purge(w.ctx(main, [main, garden]), args)).handovers;
    expect(await handovers({ refs: ["r1"] })).toEqual([]);
    expect(await handovers({ since: minute(14) })).toEqual([{ thread: "main", segment: 1 }]);
    expect(store.entries("ada").map((entry) => entry.handover)).toEqual(["as of 10", "as of 20", undefined]);
    expect(store.readSegment("ada/garden", 0)).toEqual([]);
    expect(store.entry("ada/garden", 0)?.handover).toBeUndefined();
    expect(await handovers({ segment: 0 })).toEqual([{ thread: "main", segment: 1 }]);
    expect(store.entry("ada", 0)?.handover).toBeUndefined();
  } finally {
    store.close();
  }
});

test("a purge needs exactly one of references, a segment or a time, and something there to purge", async () => {
  const w = await world();
  const main = fake("main", [user("u1", 0, "hello")], w.data);
  const refused = async (args: Parameters<typeof purge>[1]): Promise<string> => String(await rejectionOf(purge(w.ctx(main, [main]), args)));
  expect(await refused({})).toContain("Specify exactly one of refs, segment, or since");
  expect(await refused({ refs: "u1", since: minute(0) })).toContain("Specify exactly one of refs, segment, or since");
  expect(await refused({ since: "yesterday" })).toContain("Invalid since timestamp");
  expect(await refused({ since: minute(5) })).toContain("No matching messages to purge");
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
  withStorage(w.data, (db) => {
    const line = db.query("INSERT INTO conversation_lines VALUES ('ada', 'garden', ?1, ?2)");
    line.run(0, pack(JSON.stringify({ images: [inThread] })));
    line.run(1, pack(JSON.stringify({ msg_id: "g2", images: [only] })));
  });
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

test("what a reply posted in another thread is counted once when both are taken, and one posted in a thread that is gone is passed over", async () => {
  const w = await world();
  const main = fake("main", [user("u1", 0, "hello"), reply("r1", 1, "hi", "at_1")], w.data);
  const garden = fake("garden", [user("g1", 0, "seeds"), reply("g2", 2, "posted by the reply")], w.data);
  for (const [thread, posted] of [["garden", "g2"], ["shed", "s1"]] as const) noteFootprint(w.data, { character: "ada", thread: "main", turn: "at_1" }, "message", messageFootprint(thread, posted), minute(2));
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  const result = await purge(w.ctx(main, [main, garden]), { since: minute(0) });
  warned.mockRestore();
  expect([result.removed.messages, result.threads.map((each) => each.deleted)]).toEqual([4, [["u1", "r1"], ["g1", "g2"]]]);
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
  expect([...new Set(told.filter((line) => line.includes('"broken"')))]).toEqual(['shore: purge skipped thread "broken" (failed to open): Error: no thread broken']);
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
    expect(warned.mock.calls.map((call) => String(call[0]))).toEqual(["shore: failed to vacuum shore.db after purge; freed pages may remain until next checkpoint: Error: disk I/O error"]);
  } finally {
    refused.mockRestore();
    warned.mockRestore();
  }
});

test("a dry run says all that would go, what would be left and what read it, and takes nothing", async () => {
  const w = await world();
  const sent = join(w.data, "pictures", "sent", `${"a".repeat(64)}.png`);
  mkdirSync(join(sent, ".."), { recursive: true });
  writeFileSync(sent, "png");
  const copy = user("u1", 0, "the spare key is under the third step");
  const answer = { ...reply("r1", 1, "noted", "at_1"), images: [{ path: sent }] };
  const main = fake("main", [copy, answer, user("u2", 5, "later"), asked("r2", 6, "log", { ref: "u1" }), answered("r2t", 6, "r2", "under the third step")], w.data);
  const garden = fake("garden", [{ ...copy }, user("g1", 2, "seeds"), reply("g2", 3, "posted by the reply")], w.data);
  withStorage(w.data, (db) => db.query("INSERT INTO conversation_lines VALUES ('ada', 'main', 0, ?1)").run(pack(JSON.stringify(answer))));
  const store = HistoryStore.open(join(w.data, HISTORY_DB_FILE));
  store.putSegment("ada", 0, { file: "0.jsonl", compacted_at: minute(3), handover: "The key." }, [{ ...copy }, user("o1", 0, "older"), { ...answer }]);
  store.putSegment("ada/garden", 0, { file: "0.jsonl", compacted_at: minute(4), handover: "Only the key." }, [{ ...copy }]);
  store.putSegment("ada/garden", 1, { file: "1.jsonl", compacted_at: minute(9) }, [asked("o2", 8, "log", { ref: "u1" }), answered("o2t", 8, "o2", "under the third step")]);
  const scope = { character: "ada", thread: "main", turn: "at_1" };
  const pushed: TurnCommit = { repo: join(w.data, "nowhere"), ref: "refs/remotes/origin/main", from: "1".repeat(40), to: "2".repeat(40) };
  const agyPath = join(w.data, "agy.json");
  writeAgyStore(agyPath, { threads: { key: { sessionId: "agy", agent: "a", count: 3, chain: "c" } }, snapshots: {} });
  noteFootprint(w.data, scope, "session", SESSION(2), minute(1));
  noteFootprint(w.data, scope, "agy", agyTurnFootprint("key", 1), minute(1));
  noteFootprint(w.data, scope, "message", messageFootprint("garden", "g2"), minute(3));
  noteFootprint(w.data, scope, "commit", JSON.stringify(pushed), minute(1));
  noteFootprint(w.data, scope, "commit", JSON.stringify({ ...pushed, ref: "refs/heads/main" }), minute(1));
  writeBook(bookPathIn(w.data), { "ada\u0000shore.db": { version: 7, sessionId: SESSION(2), entries: [] } });
  transcript(w, SESSION(2), 3);
  const files = claudeFiles(w, SESSION(2));
  captured(w, "own", 1, "main", "at_1");
  captured(w, "loose", 2, null, null);
  const told: unknown[] = [];
  const stop = onPurge((character) => told.push(character));
  const ctx = w.ctx(main, [main, garden], { agy: { path: agyPath, end: (id) => told.push(id) }, refreshIndex: async (rewritten) => { told.push(rewritten); } });
  const kept = () => [
    [main, garden].map((each) => each.engine.messages()), [store.readSegment("ada", 0), store.readSegment("ada/garden", 0), store.readSegment("ada/garden", 1)],
    readBook(bookPathIn(w.data)), withStorage(w.data, (db) => db.query("SELECT count(*) FROM agent_transcripts").values()), readAgyStore(agyPath), [...files, sent].filter(existsSync),
    callIds(w), httpIds(w), footprintsOf(w.data, { ...scope, turns: ["at_1"] }), told,
  ];
  const before = structuredClone(kept());
  const result = await purgeNow(ctx, { refs: "u1", dry_run: true });
  expect(result).toStrictEqual({
    dry_run: true,
    threads: [
      { thread: "main", deleted: ["u1", "r1"], segment: null }, { thread: "garden", deleted: ["u1"], segment: null },
      { thread: "main", deleted: ["u1", "r1"], segment: 0 }, { thread: "garden", deleted: ["u1"], segment: 0 },
    ],
    removed: { messages: 7, sessions: 2, transcript_entries: 3, claude_code_files: 3, captures: 4, pictures: 1, commits: 0, outputs: 2 },
    pushed: [pushed], moved: [{ ...pushed, ref: "refs/heads/main" }],
    readers: [expect.objectContaining({ thread: "main", msg_id: "r2" }) as never], handovers: [{ thread: "main", segment: 0 }],
  });
  expect(kept()).toEqual(before);
  withStorage(w.data, (db) => db.query("DELETE FROM conversation_lines").run());
  expect(await purge(ctx, { refs: "u1" })).toEqual({ ...result, dry_run: undefined } as never);
  stop();
  expect(told).toEqual(["agy", ["main"], "ada"]);
  expect([main.engine.messages().map((message) => message.msg_id), garden.engine.messages().map((message) => message.msg_id), existsSync(sent), files.filter(existsSync)]).toEqual([["u2", "r2", "r2t"], ["g1"], false, []]);
  store.close();
});

test("what later lookups showed of it is emptied, and nothing else in those messages, the threads without one or the segments without one", async () => {
  const w = await world();
  const secret = "the lighthouse keeper hides the spare key under the third step";
  const looked = (n: number, id: string): Message[] => [
    said(`${id}-call`, n, "assistant", [{ type: "tool_use", id: `${id}-found`, name: "bash", input: { command: `grep "${secret}" notes` } }, { type: "tool_use", id: `${id}-other`, name: "bash", input: { command: "ls" } }]),
    said(`${id}-results`, n, "user", [{ type: "tool_result", tool_use_id: `${id}-found`, content: secret }, { type: "tool_result", tool_use_id: `${id}-other`, content: "notes" }]),
    said(`${id}-more`, n, "user", [{ type: "tool_result", tool_use_id: `${id}-other`, content: "notes" }]),
  ];
  const emptied = (id: string) => ({
    msg_id: `${id}-results`, content: "[output removed]\nnotes",
    content_blocks: [{ type: "tool_result", tool_use_id: `${id}-found`, content: "[output removed]" }, { type: "tool_result", tool_use_id: `${id}-other`, content: "notes" }],
  });
  const main = fake("main", [user("u1", 0, secret), reply("r1", 1, "noted"), user("u2", 2, "find it"), ...looked(3, "main")], w.data);
  const garden = fake("garden", [user("g1", 4, "seeds")], w.data);
  const replaced: Record<string, unknown[]> = {};
  for (const each of [main, garden]) {
    const replace = each.engine.replaceMessages.bind(each.engine);
    each.engine.replaceMessages = async (messages) => { replaced[each.engine.thread] = [...messages]; await replace(messages); };
  }
  const store = HistoryStore.open(join(w.data, HISTORY_DB_FILE));
  store.putSegment("ada/side", 0, { file: "0.jsonl", compacted_at: minute(9) }, [user("s1", 5, "look again"), ...looked(6, "side")]);
  store.putSegment("ada/side", 1, { file: "1.jsonl", compacted_at: minute(9) }, [user("s2", 7, "nothing here")]);
  const rewrites = spyOn(HistoryStore.prototype, "replaceSegmentMessages");
  const refreshed: unknown[] = [];
  const result = await purge(w.ctx(main, [main, garden], { refreshIndex: async (rewritten) => { refreshed.push(rewritten); } }), { refs: "u1" });
  const segments = rewrites.mock.calls.map(([key, idx]) => [key, idx]);
  rewrites.mockRestore();
  expect(result.removed.outputs).toBe(2);
  expect(replaced).toMatchObject({ main: [emptied("main")] });
  expect(replaced["main"]).toHaveLength(1);
  expect([refreshed, segments]).toEqual([[["main"]], [["ada/side", 0]]]);
  expect(store.readSegment("ada/side", 0)[2]).toMatchObject(emptied("side"));
  store.close();
});
