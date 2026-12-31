import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { changeReminders, withNewReminder } from "../src/engine/reminders.ts";
import { isWakeOpener } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import { historyIndexPath } from "../src/memory/history_index.ts";
import type { Purged } from "../src/protocol/operations.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import * as agyConnectionModule from "../src/llm/providers/agy_connection.ts";
import type { AgyConnection } from "../src/llm/providers/agy_connection.ts";
import { agyTurnFootprint, readAgyStore, writeAgyStore } from "../src/llm/providers/agy_sessions.ts";
import { footprintsOf, noteFootprint } from "../src/storage/footprints.ts";
import { workspaceTurnsFor } from "../src/tools/workspace_turns.ts";
import { unpack, withStorage } from "../src/storage/store.ts";
import { required } from "../src/util/required.ts";
import { restoreTestEnv } from "./support/env.ts";
import { MINUTE, T0, at, compactByHand, keepNothing, withCharacter } from "./support/character_world.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

const BEFORE_THE_TEST = "2026-10-01T00:00:00Z";
const IDENTITY = ["-c", "user.name=Ada", "-c", "user.email=ada@shore.local", "-c", "core.hooksPath=/dev/null"];

function git(repo: string, args: readonly string[], when?: string): string {
  const dated = when === undefined ? {} : { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when };
  return execFileSync("git", [...IDENTITY, ...args], { cwd: repo, encoding: "utf8", env: { ...process.env, ...dated } }).trim();
}

function notesRepo(workspace: string): { repo: string; start: string } {
  const repo = join(workspace, "notes");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "--quiet", "-b", "main"]);
  writeFileSync(join(repo, "keeper.md"), "Mara\n");
  git(repo, ["add", "keeper.md"], BEFORE_THE_TEST);
  git(repo, ["commit", "--quiet", "-m", "start"], BEFORE_THE_TEST);
  return { repo, start: git(repo, ["rev-parse", "HEAD"]) };
}

const COMMIT = `cd notes && printf 'Pip' > cat.md && git add cat.md && git ${IDENTITY.join(" ")} commit --quiet -m cat`;

function purged(reply: ServerMessage): Purged {
  if (reply.type !== "command_output") throw new Error(`the purge failed: ${JSON.stringify(reply)}`);
  return reply.data as Purged;
}

type Command = (name: string, args: Record<string, unknown>, thread?: string) => Promise<ServerMessage>;

async function purging(command: Command, args: Record<string, unknown>, thread?: string): Promise<Purged> {
  const foreseen = purged(await command("purge", { ...args, dry_run: true }, thread));
  const done = purged(await command("purge", args, thread));
  const threads = done.threads.map(({ workspace: _files, ...each }) => each);
  expect(foreseen, "a dry run says beforehand what the purge then does").toEqual({ dry_run: true, ...done, threads });
  return done;
}

function blobsWith(data: string, marker: string): Buffer[] {
  return withStorage(data, (db) => [
    ...db.query("SELECT content FROM conversation_lines WHERE character = 'ada'").all() as { content: Uint8Array }[],
    ...db.query("SELECT content FROM events WHERE character = 'ada'").all() as { content: Uint8Array }[],
  ].filter((row) => unpack(row.content).includes(marker)).map((row) => Buffer.from(row.content)));
}

function chatLog(data: string): string[] {
  const db = new Database(historyIndexPath(join(dirname(data), "cache"), "ada"), { readonly: true });
  try {
    return (db.query("SELECT text FROM entries ORDER BY id").all() as { text: string | null }[]).map((row) => row.text ?? "");
  } finally {
    db.close();
  }
}

test("purging a wake takes what it wrote in its thread, with the commit it made and its place in the chat log, and lists the later reply that looked at its time", async () => {
  await withCharacter(async ({ runtime, script, workspace, data, say, ring, thread, command }) => {
    const { repo, start } = notesRepo(workspace);
    await say("the keeper's name is Mara");
    await changeReminders(data, "ada", (index) => ({ index: withNewReminder(index, { at: T0 + 10 * MINUTE, note: "Look in on the notes", by: "character" }, T0).index, value: undefined }));
    script.beatTool = { name: "bash", input: { command: COMMIT } };
    script.closing = `The cat is called Pip. ${randomBytes(12_000).toString("base64")}`;
    await ring(10);
    const woken = required(runtime.registry.listThreads("ada").find((record) => record.wake !== undefined)).id;
    const attempt = required((await thread(woken)).find((message) => message.attempt !== undefined)?.attempt);
    expect([git(repo, ["show", "HEAD:cat.md"]), footprintsOf(data, { character: "ada", thread: woken, turns: [attempt], kinds: ["commit"] }).length]).toEqual(["Pip", 1]);
    at(20);
    script.replyTool = { name: "bash", input: { command: "grep -r cat notes # what changed at 2026-10-30 12:10" } };
    await say("what did you find?");
    await runtime.historyIndex.reconcileAll();
    const marker = script.closing.slice(-200, -100);
    expect(chatLog(data).filter((text) => text.includes("Pip")).length).toBeGreaterThan(0);
    expect(readFileSync(historyIndexPath(join(dirname(data), "cache"), "ada")).includes(marker)).toBe(true);
    const blobs = blobsWith(data, "Pip");
    expect(blobs.length).toBeGreaterThan(0);
    const before = { main: (await thread("main")).length, woken: (await thread(woken)).length };
    const calls = async () => {
      const { data: listed } = await command("call_log", { count: 0 }) as unknown as { data: { entries: { call_type: string }[] } };
      return listed.entries.map((call) => call.call_type).filter((type) => type !== "label");
    };
    expect(await calls()).toEqual(["message", "wake", "message"]);

    const opening = required((await thread(woken)).find(isWakeOpener));
    const result = await purging(command, { refs: opening.msg_id }, woken);
    expect(result.threads.map((each) => [each.thread, each.deleted.length, each.segment])).toEqual([[woken, before.woken, null]]);
    expect(result.removed).toMatchObject({ messages: before.woken, commits: 1 });
    expect([result.pushed, result.moved]).toEqual([[], []]);
    expect(await calls(), "the thread's calls leave the history, and the other's stay").toEqual(["message", "message"]);
    expect(result.readers.map((reader) => [reader.thread, reader.tool, reader.matched])).toEqual([["main", "bash", "time"]]);
    expect([(await thread("main")).length, (await thread(woken)).length]).toEqual([before.main, 0]);
    expect([git(repo, ["rev-parse", "main"]), existsSync(join(repo, "cat.md"))]).toEqual([start, false]);
    expect(chatLog(data).filter((text) => text.includes("Pip"))).toEqual([]);
    const index = historyIndexPath(join(dirname(data), "cache"), "ada");
    expect([index, `${index}-wal`].filter(existsSync).filter((file) => readFileSync(file).includes(marker))).toEqual([]);
    expect(footprintsOf(data, { character: "ada", thread: woken, turns: [attempt] })).toEqual([]);
    const files = [join(data, "shore.db"), join(data, "shore.db-wal")].filter(existsSync);
    expect(files.map((file) => file.endsWith("-wal") ? statSync(file).size : 0)).toEqual(files.map(() => 0));
    const bytes = files.map((file) => readFileSync(file));
    expect(blobs.filter((blob) => bytes.some((each) => each.includes(blob.subarray(blob.length >> 1, (blob.length >> 1) + 64))))).toEqual([]);
  });
});

test("purging a reply takes the commit it made, the files it wrote with their kept copies, and the agy sessions it began, and a rollback takes every turn from a time on", async () => {
  await withCharacter(async ({ script, workspace, data, say, thread, command }) => {
    const { repo, start } = notesRepo(workspace);
    at(5);
    await say("hello");
    at(10);
    script.replyTool = { name: "bash", input: { command: `printf 'Pip the cat' > cat.md && ${COMMIT}` } };
    await say("write the cat down");
    const reply = required((await thread("main")).findLast((message) => message.role === "assistant"));
    const attempt = required(reply.attempt);
    expect(footprintsOf(data, { character: "ada", thread: "main", turns: [attempt], kinds: ["commit"] }).length).toBe(1);
    const turns = workspaceTurnsFor({ config: join(dirname(data), "config"), cache: join(dirname(data), "cache") }, "ada").repo;
    const blob = execFileSync("git", ["hash-object", "--stdin"], { input: "Pip the cat", encoding: "utf8" }).trim();
    const kept = (): boolean => {
      try {
        execFileSync("git", ["-C", turns, "cat-file", "-e", blob], { stdio: "ignore" });
        return true;
      } catch {
        return false;
      }
    };
    expect(kept()).toBe(true);
    const sessions = join(dirname(data), "agy-sessions.json");
    writeAgyStore(sessions, { threads: { "agy-main": { sessionId: "agy-after", agent: "a", count: 3, chain: "c" } }, snapshots: {} });
    noteFootprint(data, { character: "ada", thread: "main", turn: attempt }, "agy", agyTurnFootprint("agy-main", 1), reply.timestamp);
    const ended: string[] = [];
    const agy = spyOn(agyConnectionModule, "sharedAgyConnection").mockReturnValue({ paths: { sessions }, end: (id: string) => { ended.push(id); } } as unknown as AgyConnection);
    const result = await purging(command, { refs: reply.msg_id });
    agy.mockRestore();
    expect([result.removed.commits, result.removed.sessions, git(repo, ["rev-parse", "main"])]).toEqual([1, 1, start]);
    expect([ended, readAgyStore(sessions).threads, existsSync(join(workspace, "cat.md")), kept()]).toEqual([["agy-after"], {}, false, false]);
    expect((await thread("main")).map((message) => message.content).filter((text) => text !== "")).toEqual(["hello", "reply to: hello", "write the cat down"]);
    at(20);
    await say("one more");
    for (const name of ["roof", "taxes"]) {
      await command("create_thread", { name });
      await say("one more here", name);
    }
    await command("archive_thread", { name: "taxes" });
    const rolled = await purging(command, { since: new Date(T0 + 15 * MINUTE).toISOString() });
    expect(rolled.threads.map((each) => [each.thread, each.deleted.length, each.segment])).toEqual([["main", 2, null], ["roof", 2, null], ["taxes", 2, 0]]);
    expect((await thread("main")).map((message) => message.content)).toEqual(["hello", "reply to: hello", "write the cat down"]);
  });
});

const committing = (file: string, then = ""): { name: string; input: { command: string } } => ({
  name: "bash", input: { command: `printf 'about ${file}' > ${file} && git add ${file} && git ${IDENTITY.join(" ")} commit --quiet -m 'Add ${file}'${then}` },
});

const holds = (repo: string, sha: string): boolean => {
  try {
    execFileSync("git", ["-C", repo, "cat-file", "-e", sha], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

test("purging the last replies wipes the commits they made in the workspace's own repository, and one that was pushed is off its branch and listed as pushed only", async () => {
  await withCharacter(async ({ script, workspace, data, say, thread, command }) => {
    git(workspace, ["init", "--quiet", "-b", "main"]);
    writeFileSync(join(workspace, "keeper.md"), "Mara\n");
    git(workspace, ["add", "keeper.md"], BEFORE_THE_TEST);
    git(workspace, ["commit", "--quiet", "-m", "start"], BEFORE_THE_TEST);
    const start = git(workspace, ["rev-parse", "HEAD"]);
    const head = (): string => git(workspace, ["rev-parse", "HEAD"]);
    const lastReply = async (): Promise<string> => required((await thread("main")).findLast((message) => message.role === "assistant")).msg_id;

    at(5);
    script.replyTool = committing("cat.md");
    await say("write the cat down");
    const cat = head();
    const one = await purging(command, { refs: await lastReply() });
    expect([one.removed.commits, one.pushed, one.moved, head(), existsSync(join(workspace, "cat.md")), holds(workspace, cat)]).toEqual([1, [], [], start, false, false]);

    at(10);
    script.replyTool = committing("dog.md");
    await say("and the dog");
    const dog = head();
    at(15);
    script.replyTool = committing("bird.md");
    await say("and the bird");
    const bird = head();
    const both = await purging(command, { since: new Date(T0 + 9 * MINUTE).toISOString() });
    expect([both.removed.commits, both.pushed, both.moved, head(), [dog, bird].map((sha) => holds(workspace, sha))]).toEqual([2, [], [], start, [false, false]]);

    at(17);
    script.replyTool = committing("keeper.md");
    await say("and the keeper");
    writeFileSync(join(workspace, "keeper.md"), "Mara and Pip\n");
    const changed = await purging(command, { refs: await lastReply() });
    expect([changed.removed.commits, changed.moved, head(), readFileSync(join(workspace, "keeper.md"), "utf8")], "a file changed since stays as it is, and its commit goes").toEqual([1, [], start, "Mara and Pip\n"]);
    writeFileSync(join(workspace, "keeper.md"), "Mara\n");

    at(18);
    script.replyTool = committing("keeper.md");
    await say("the keeper once more");
    const [earlier, kept] = [await lastReply(), head()];
    script.replyTool = undefined;
    await say("thanks");
    writeFileSync(join(workspace, "keeper.md"), "Mara and Pip\n");
    const left = await purging(command, { refs: earlier });
    expect([left.removed.commits, left.moved.map((each) => each.to), head(), readFileSync(join(workspace, "keeper.md"), "utf8")], "one from before the last reply stays while a file it wrote is changed").toEqual([0, [kept], kept, "Mara and Pip\n"]);
    git(workspace, ["reset", "--quiet", "--hard", start]);

    const remote = join(dirname(data), "remote.git");
    execFileSync("git", ["init", "--quiet", "--bare", remote]);
    git(workspace, ["remote", "add", "origin", remote]);
    git(workspace, ["push", "--quiet", "origin", "main"], BEFORE_THE_TEST);
    at(20);
    script.replyTool = committing("fish.md", " && git push --quiet origin main");
    await say("and the fish");
    const fish = head();
    const out = await purging(command, { refs: await lastReply() });
    expect([out.removed.commits, out.pushed.map((each) => [each.ref, each.to]), out.moved, head(), existsSync(join(workspace, "fish.md"))]).toEqual([1, [["refs/remotes/origin/main", fish]], [], start, false]);
  });
});

function chatLogRows(data: string, text: string): string[] {
  const db = new Database(historyIndexPath(join(dirname(data), "cache"), "ada"), { readonly: true });
  try {
    return (db.query("SELECT thread, kind, conversation FROM entries WHERE instr(coalesce(text, '') || coalesce(input, '') || coalesce(result, ''), ?1) > 0 ORDER BY id").all(text) as { thread: string; kind: string; conversation: number | null }[])
      .map((row) => `${row.thread} ${row.kind}${row.conversation === null ? "" : ` in segment ${String(row.conversation)}`}`);
  } finally {
    db.close();
  }
}

function toolResults(messages: readonly Message[]): unknown[] {
  return messages.flatMap((message) => message.content_blocks.flatMap((block) => block.type === "tool_result" ? [block.content] : []));
}

test("purging a message takes its copies in other threads and their segments, and empties what later lookups showed of it, so nothing the character can read still has it", async () => {
  await withCharacter(async ({ runtime, script, data, say, thread, command }) => {
    const secret = "the lighthouse keeper hides the spare key under the third step";
    const lookup = { name: "bash", input: { command: `python3 -c "import os, sqlite3; print(sqlite3.connect(os.environ['SHORE_CHAT_LOGS']).execute(\\"SELECT text FROM messages WHERE text LIKE '%lighthouse%'\\").fetchall())"` } };
    await say(secret);
    await command("fork_thread", { name: "copy", from: "main" });
    await compactByHand(runtime, "copy");
    for (const name of ["other", "later"]) {
      await command("create_thread", { name });
      script.replyTool = lookup;
      await say("where is the key?", name);
    }
    script.replyTool = undefined;
    await compactByHand(runtime, "other");
    await runtime.historyIndex.reconcileAll();
    expect(chatLogRows(data, "spare key")).toEqual([
      "main message", "main message", "copy message in segment 0", "copy message in segment 0", "other tool_call in segment 0", "later tool_call",
    ]);

    const said = required((await thread("main")).find((message) => message.content === secret));
    const result = await purging(command, { refs: said.msg_id });
    expect(result.threads.map((each) => [each.thread, each.deleted.length, each.segment])).toEqual([["main", 2, null], ["copy", 2, 0]]);
    expect(result.removed.outputs).toBe(2);
    expect([...await thread("main"), ...await thread("copy")]).toEqual([]);
    expect(toolResults(await thread("later"))).toEqual(["[output removed]"]);
    expect(chatLogRows(data, "spare key")).toEqual([]);
    const index = historyIndexPath(join(dirname(data), "cache"), "ada");
    expect([index, `${index}-wal`].filter(existsSync).filter((file) => readFileSync(file).includes("spare key"))).toEqual([]);
  }, keepNothing);
});
