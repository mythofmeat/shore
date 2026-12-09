import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { decodeEvent } from "../src/autonomy/wake_log.ts";
import { isWakeOpener } from "../src/engine/threads.ts";
import { historyIndexPath } from "../src/memory/history_index.ts";
import type { Purged } from "../src/protocol/operations.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { footprintsOf, wakeTurn } from "../src/storage/footprints.ts";
import { unpack, withStorage } from "../src/storage/store.ts";
import { required } from "../src/util/required.ts";
import { restoreTestEnv } from "./support/env.ts";
import { MINUTE, T0, at, withCharacter } from "./support/wakes.ts";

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

function wakeLines(data: string): string[] {
  return withStorage(data, (db) => (db.query("SELECT content FROM events WHERE character = 'ada' AND kind = 'wake' ORDER BY id").all() as { content: Uint8Array }[])
    .map((row) => required(decodeEvent(unpack(row.content))).detail));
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

test("purging a wake takes it out of both threads with the commit it made, its wake log lines and its place in the chat log, and lists the later reply that looked at its time", async () => {
  await withCharacter(async ({ runtime, script, workspace, data, say, wakeNow, thread, command }) => {
    const { repo, start } = notesRepo(workspace);
    await say("the keeper's name is Mara");
    script.beatTool = { name: "bash", input: { command: COMMIT } };
    script.sends = `The cat is called Pip. ${randomBytes(12_000).toString("base64")}`;
    at(10);
    await wakeNow();
    const wakeAt = new Date(T0 + 10 * MINUTE).toISOString();
    expect([git(repo, ["show", "HEAD:cat.md"]), footprintsOf(data, { character: "ada", thread: "main", turns: [wakeTurn(wakeAt)], kinds: ["commit"] }).length]).toEqual(["Pip", 1]);
    at(20);
    script.replyTool = { name: "bash", input: { command: "grep -r cat notes # what changed at 2026-10-30 12:10" } };
    await say("what did you find?");
    await runtime.historyIndex.reconcileAll();
    expect(chatLog(data).filter((text) => text.includes("Pip")).length).toBeGreaterThan(0);
    const blobs = blobsWith(data, "Pip");
    expect(blobs.length).toBeGreaterThan(1);
    const before = { main: (await thread("main")).length, wakes: (await thread("wakes")).length };

    const opening = required((await thread("wakes")).find(isWakeOpener));
    const result = purged(await command("purge", { refs: opening.msg_id }, "wakes"));
    expect(result.threads.map((each) => [each.thread, each.deleted.length, each.segment])).toEqual([["main", 3, null], ["wakes", 4, null]]);
    expect(result.removed).toMatchObject({ messages: 7, commits: 1 });
    expect(result.removed.wake_log).toBeGreaterThan(0);
    expect([result.pushed, result.moved]).toEqual([[], []]);
    expect(result.readers.map((reader) => [reader.thread, reader.tool, reader.matched])).toEqual([["main", "bash", "time"]]);
    expect([(await thread("main")).length, (await thread("wakes")).length]).toEqual([before.main - 3, before.wakes - 4]);
    expect([git(repo, ["rev-parse", "main"]), existsSync(join(repo, "cat.md"))]).toEqual([start, false]);
    expect(wakeLines(data).filter((line) => line.includes("Pip"))).toEqual([]);
    expect(chatLog(data).filter((text) => text.includes("Pip"))).toEqual([]);
    expect(footprintsOf(data, { character: "ada", thread: "main", turns: [wakeTurn(wakeAt)] })).toEqual([]);
    const files = [join(data, "shore.db"), join(data, "shore.db-wal")].filter(existsSync);
    expect(files.map((file) => file.endsWith("-wal") ? statSync(file).size : 0)).toEqual(files.map(() => 0));
    const bytes = files.map((file) => readFileSync(file));
    expect(blobs.filter((blob) => bytes.some((each) => each.includes(blob.subarray(blob.length >> 1, (blob.length >> 1) + 64))))).toEqual([]);
  });
});

test("purging a reply takes the commit it made, and a rollback takes every turn from a time on", async () => {
  await withCharacter(async ({ script, workspace, data, say, thread, command }) => {
    const { repo, start } = notesRepo(workspace);
    at(5);
    await say("hello");
    at(10);
    script.replyTool = { name: "bash", input: { command: COMMIT } };
    await say("write the cat down");
    const reply = required((await thread("main")).findLast((message) => message.role === "assistant"));
    expect(footprintsOf(data, { character: "ada", thread: "main", turns: [required(reply.attempt)], kinds: ["commit"] }).length).toBe(1);
    const result = purged(await command("purge", { refs: reply.msg_id }));
    expect([result.removed.commits, git(repo, ["rev-parse", "main"])]).toEqual([1, start]);
    expect((await thread("main")).map((message) => message.content).filter((text) => text !== "")).toEqual(["hello", "reply to: hello", "write the cat down"]);
    at(20);
    await say("one more");
    const rolled = purged(await command("purge", { since: new Date(T0 + 15 * MINUTE).toISOString() }));
    expect(rolled.threads.map((each) => [each.thread, each.deleted.length])).toEqual([["main", 2]]);
    expect((await thread("main")).map((message) => message.content)).toEqual(["hello", "reply to: hello", "write the cat down"]);
  });
});
