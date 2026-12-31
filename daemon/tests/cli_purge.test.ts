import { afterEach, expect, test } from "bun:test";

import type { Purged } from "../src/protocol/operations.ts";
import { output, standIn, type StandIn } from "./support/cli_stand_in.ts";

const running: StandIn[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

const NOTHING_ELSE = { sessions: 0, transcript_entries: 0, claude_code_files: 0, captures: 0, pictures: 0, commits: 0, outputs: 0 };

async function asked(data: Purged, args: readonly string[]): Promise<{ shown: string[]; sent: [string, unknown][]; stdout: string }> {
  const daemon = standIn((call) => output(call, data));
  running.push(daemon);
  const ran = await daemon.run(args, {});
  expect([ran.code, ran.stderr]).toEqual([0, ""]);
  return {
    shown: ran.stdout.split("\n").filter((line) => line !== "").map((line) => line.split(/\s+/).filter((word) => word !== "").join(" ")),
    sent: daemon.calls.map(({ name, body }) => [name, body]),
    stdout: ran.stdout,
  };
}

test("a purge says what went from each thread, what else went, what it left, which later turns read it and which handovers were written since", async () => {
  const data: Purged = {
    threads: [{ thread: "main", deleted: ["w1", "s1"], segment: null }, { thread: "wakes", deleted: ["k1", "c1", "f1"], segment: null }, { thread: "garden", deleted: ["p1"], segment: 2 }],
    removed: { ...NOTHING_ELSE, messages: 7, sessions: 1, captures: 12, commits: 1, outputs: 1 },
    pushed: [{ repo: "/workspace/ada/notes", ref: "refs/remotes/origin/main", from: "a".repeat(40), to: "b".repeat(40) }],
    moved: [],
    readers: [{ thread: "main", msg_id: "m_9", at: new Date(2026, 11, 9, 12, 21).toISOString(), tool: "bash", matched: "text" }],
    handovers: [{ thread: "main", segment: 3 }],
  };
  const { shown, sent } = await asked(data, ["msg", "purge", "-y", "-1"]);
  expect(sent).toEqual([["purge", { refs: ["-1"] }]]);
  expect(shown.map((line) => line.replace(/^─+ (.+?) ─*$/, "$1"))).toEqual([
    'Purged 2 messages from "main"',
    'Purged 3 messages from "wakes"',
    'Purged 1 message from segment 2 of "garden"',
    "Purged 1 message cross-posted in other threads",
    "Also removed 1 model session, 12 captured calls, 1 commit, 1 tool output",
    "Pushed commits left in place · run the command under each to revert on remote",
    `/workspace/ada/notes refs/remotes/origin/main ${"a".repeat(12)}..${"b".repeat(12)}`,
    `git -C /workspace/ada/notes push --force-with-lease=refs/heads/main:${"b".repeat(40)} origin ${"a".repeat(40)}:refs/heads/main`,
    "Subsequent turns referencing purged messages",
    "main 12:21 m_9 bash, quotes purged text",
    "Subsequent handovers · may still reference purged messages",
    "main shore -t main handover --segment 3 --edit",
  ]);
});

test("a purge that took only what was asked says just that, and a branch that moved on since is listed without a command", async () => {
  const only: Purged = { threads: [{ thread: "main", deleted: ["u1", "r1"], segment: null }, { thread: "garden", deleted: [], segment: null }], removed: { ...NOTHING_ELSE, messages: 2 }, pushed: [], moved: [], readers: [], handovers: [] };
  expect((await asked(only, ["msg", "purge", "-y", "-1"])).shown).toEqual(['Purged 2 messages from "main"']);
  const moved: Purged = { ...only, removed: { ...NOTHING_ELSE, messages: 2, sessions: 1 }, moved: [{ repo: "/workspace/ada/notes", ref: "refs/heads/dev", from: "c".repeat(40), to: "d".repeat(40) }] };
  expect((await asked(moved, ["msg", "purge", "-y", "-1"])).shown.map((line) => line.replace(/^─+ (.+?) ─*$/, "$1"))).toEqual([
    'Purged 2 messages from "main"',
    "Also removed 1 model session",
    "Modified commits left in place",
    `/workspace/ada/notes refs/heads/dev ${"c".repeat(12)}..${"d".repeat(12)}`,
  ]);
});

test("a rollback sends its time as written, a segment purge its index, and either prints raw JSON when asked", async () => {
  const data: Purged = { threads: [{ thread: "main", deleted: ["u1"], segment: null }], removed: { ...NOTHING_ELSE, messages: 1 }, pushed: [], moved: [], readers: [], handovers: [] };
  expect((await asked(data, ["msg", "rollback", "-y", "2026-12-09 14:30"])).sent).toEqual([["purge", { since: "2026-12-09 14:30" }]]);
  const segment = await asked(data, ["segments", "purge", "-y", "3", "--json"]);
  expect([segment.sent, JSON.parse(segment.stdout)]).toEqual([[["purge", { segment: 3 }]], data]);
});

test("purge requires confirmation or --yes unless --dry-run is used", async () => {
  const preview: Purged = { dry_run: true, threads: [{ thread: "main", deleted: ["u1"], segment: null }], removed: { ...NOTHING_ELSE, messages: 1, sessions: 1, pictures: 2 }, pushed: [], moved: [], readers: [], handovers: [] };
  const daemon = standIn((call) => output(call, preview));
  running.push(daemon);
  const refused = await daemon.run(["msg", "purge", "-1"], {});
  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain("pass --yes to confirm (or --dry-run to preview)");
  expect(daemon.calls).toEqual([]);
  const cancelled = await daemon.run(["msg", "purge", "-1"], { inTerminal: true, input: "n\n" });
  expect([cancelled.code, cancelled.stderr.includes("Cancelled; nothing purged"), daemon.calls]).toEqual([0, true, []]);
  expect(cancelled.stderr).toStartWith("Permanently purge -1 and all associated artifacts? [y/N]\n");
  for (const [command, prompt] of [
    [["msg", "rollback", "2026-12-09 14:30"], "Permanently roll back and purge all turns across all threads since 2026-12-09 14:30? [y/N]\n"],
    [["segments", "purge", "3"], "Permanently purge all messages in segment 3 and all associated artifacts? [y/N]\n"],
  ] as const) {
    expect((await daemon.run(command, { inTerminal: true, input: "\n" })).stderr).toStartWith(prompt);
    expect(daemon.calls).toEqual([]);
    for (const input of ["y\n", " YES \n"]) expect([(await daemon.run(command, { inTerminal: true, input })).stderr, daemon.calls.splice(0).length]).toEqual([prompt, 1]);
  }
  const dry = await daemon.run(["msg", "purge", "--dry-run", "-1"], {});
  expect([dry.code, dry.stdout, daemon.calls.map(({ body }) => body)]).toEqual([0, 'Would purge 1 message from "main"\nWould also remove 1 model session, 2 sent pictures\n', [{ refs: ["-1"], dry_run: true }]]);
});
