import { expect, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { shoreLog } from "../src/log.ts";
import { loadActivePromptFile, pendingDeferredEditPaths, queueDeferredEdit } from "../src/memory/deferred_edits.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { databasePath } from "../src/storage/store.ts";
import { readPromptSnapshotFile, writePromptSnapshotFile } from "./support/storage.ts";
import { testTmp } from "./support/tmp.ts";
import { forgetThreadState } from "../src/storage/conversations.ts";
import { leftover, legacyRow, readLegacyRow } from "./support/legacy_state.ts";

function install(): string {
  const data = testTmp(`prompt-snapshots-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  return data;
}

function logged(run: () => void): string[] {
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  const warn = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    run();
    return [...info.mock.calls, ...warn.mock.calls].map((call) => String(call[0])).filter((line) => !line.includes("used to imitate"));
  } finally {
    info.mockRestore();
    warn.mockRestore();
  }
}

test("starting moves the prompt snapshots and edit queues older versions kept as files into their tables, for the home thread and the others, and leaves other rows", async () => {
  const data = install();
  const ada = join(data, "ada");
  legacyRow(data, "ada/active_prompt/SOUL.md", "soul", "ada");
  legacyRow(data, "ada/active_prompt/.snapshot", "1", "ada");
  legacyRow(data, "ada/threads/side/active_prompt/thread_pins/notes/plan.md", "the plan", "ada");
  legacyRow(data, "ada/deferred_edits.jsonl", ['{"path":"USER.md"}', "", "null", "5", '{"path":3}', '{"other":"x"}', '{"path":"USER.md"}', ""].join("\n"), "ada");
  legacyRow(data, "ada/threads/side/deferred_edits.jsonl", '{"path":"notes/MAP.md"}\n', "ada");
  const kept = ["ada/notes/active_prompt/x", "ada/notes.json"];
  for (const path of kept) legacyRow(data, path, "untouched", "ada");
  legacyRow(data, "bea/active_prompt/SOUL.md", "untouched", "ada");

  expect(logged(() => initializeDatabase(data))).toEqual([`shore: moved 5 prompt snapshot files and edit queues in ${databasePath(data)} into tables of their own`]);

  expect(await loadActivePromptFile(ada, "SOUL.md")).toBe("soul");
  expect(readPromptSnapshotFile(ada, ".snapshot")).toBe("1");
  expect(readPromptSnapshotFile(ada, "thread_pins/notes/plan.md", "side")).toBe("the plan");
  expect([await pendingDeferredEditPaths(ada), await pendingDeferredEditPaths(ada, "side")]).toEqual([["USER.md"], ["notes/MAP.md"]]);
  expect(["ada/active_prompt/SOUL.md", "ada/deferred_edits.jsonl", "ada/threads/side/deferred_edits.jsonl"].map((path) => readLegacyRow(data, path))).toEqual([undefined, undefined, undefined]);
  expect([...kept, "bea/active_prompt/SOUL.md"].map((path) => leftover(data, path))).toEqual(["untouched", "untouched", "untouched"]);

  expect(logged(() => initializeDatabase(data))).toEqual([]);
  legacyRow(data, "ada/threads/other/active_prompt/SOUL.md", "other soul", "ada");
  expect(logged(() => initializeDatabase(data))).toEqual([`shore: moved 1 prompt snapshot files and edit queues in ${databasePath(data)} into tables of their own`]);
});

test("a start that can't read an edit queue moves none of the snapshots, says so, and keeps them for a later start", () => {
  const data = install();
  legacyRow(data, "ada/active_prompt/SOUL.md", "soul", "ada");
  legacyRow(data, "ada/deferred_edits.jsonl", '{"path":"USER.md"}\nnot json\n', "ada");

  const said = logged(() => initializeDatabase(data));

  expect(said).toHaveLength(1);
  expect(said[0]).toStartWith(`shore: could not move the prompt snapshots in ${databasePath(data)} into their tables, so they are kept as they were until a later start succeeds: SyntaxError`);
  expect([readLegacyRow(data, "ada/active_prompt/SOUL.md"), readPromptSnapshotFile(join(data, "ada"), "SOUL.md")]).toEqual(["soul", undefined]);
});

test("a thread's prompt snapshot and edit queue go with its state, and other threads' stay", async () => {
  const data = install();
  const ada = join(data, "ada");
  for (const thread of ["side", "main"]) {
    writePromptSnapshotFile(ada, "SOUL.md", `${thread} soul`, thread);
    await queueDeferredEdit(ada, "SOUL.md", thread);
  }
  forgetThreadState(data, "ada", "side");
  expect([readPromptSnapshotFile(ada, "SOUL.md", "side"), readPromptSnapshotFile(ada, ".snapshot", "side"), readPromptSnapshotFile(ada, "SOUL.md")]).toEqual([undefined, undefined, "main soul"]);
  expect([await pendingDeferredEditPaths(ada, "side"), await pendingDeferredEditPaths(ada)]).toEqual([[], ["SOUL.md"]]);
});
