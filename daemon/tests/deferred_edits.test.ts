import { describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { threadDirIn } from "../src/config/dirs.ts";
import {
  applyDeferredEdits,
  changedPromptFiles,
  ensureActivePromptSnapshot,
  forkPromptState,
  loadActivePromptFile,
  pendingDeferredEditPaths,
  queueDeferredEdit,
  resetActivePromptSnapshotIfEmpty,
} from "../src/memory/deferred_edits.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { withStorage } from "../src/storage/store.ts";
import { readPromptSnapshotFile, writePromptSnapshotFile } from "./support/storage.ts";
import { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { conversationIn, writeConversation } from "../src/storage/conversations.ts";

async function character(): Promise<{ dir: string; workspace: string }> {
  const root = testTmp(`deferred-edits-${crypto.randomUUID()}`);
  const data = join(root, "data");
  await mkdir(join(data, "ada"), { recursive: true });
  initializeDatabase(data);
  const workspace = join(root, "workspace");
  await mkdir(join(workspace, "notes"), { recursive: true });
  return { dir: join(data, "ada"), workspace };
}

describe("the edits waiting for a prompt reload", () => {
  test("are each queued path once, sorted, per thread", async () => {
    const { dir } = await character();
    await queueDeferredEdit(dir, "notes/MAP.md", "story");
    await queueDeferredEdit(dir, "SOUL.md", "story");
    await queueDeferredEdit(dir, "notes/MAP.md", "story");
    expect(await pendingDeferredEditPaths(dir, "story")).toEqual(["SOUL.md", "notes/MAP.md"]);
    expect(await pendingDeferredEditPaths(dir)).toEqual([]);
  });
});

describe("the prompt files that changed since the snapshot", () => {
  test("are none before a conversation has a snapshot, and then the listed files that differ from it, under any name", async () => {
    const { dir, workspace } = await character();
    const listed = new CharacterWorkspace(workspace, undefined, ["SOUL.md", "notes/MAP.md"]);
    await writeFile(join(workspace, "SOUL.md"), "Ada.");
    await writeFile(join(workspace, "notes", "MAP.md"), "- places");
    await writeFile(join(workspace, "notes", "other.md"), "not listed");
    expect(await changedPromptFiles(dir, listed)).toEqual([]);

    await ensureActivePromptSnapshot(dir, listed);
    expect(await changedPromptFiles(dir, listed)).toEqual([]);
    await writeFile(join(workspace, "notes", "MAP.md"), "- more places");
    await writeFile(join(workspace, "notes", "other.md"), "changed, but not listed");
    expect(await changedPromptFiles(dir, listed)).toEqual(["notes/MAP.md"]);
  });
});

describe("a forked thread's prompt state", () => {
  test("is the source's prompt files under any name, its pins as it last showed them, its snapshot mark and its queue, without the child's own leftovers", async () => {
    const { dir } = await character();
    writePromptSnapshotFile(dir, "SOUL.md", "soul");
    writePromptSnapshotFile(dir, "notes/MAP.md", "map");
    writePromptSnapshotFile(dir, "thread_pins/plan.md", "the source's pin");
    await queueDeferredEdit(dir, "notes/MAP.md");
    writePromptSnapshotFile(dir, "old.md", "left from before", "spin");
    await queueDeferredEdit(dir, "old.md", "spin");

    await forkPromptState(dir, "main", "spin");

    expect(await loadActivePromptFile(dir, "SOUL.md", "spin")).toBe("soul");
    expect(await loadActivePromptFile(dir, "notes/MAP.md", "spin")).toBe("map");
    expect(await loadActivePromptFile(dir, "old.md", "spin")).toBeUndefined();
    expect(readPromptSnapshotFile(dir, "thread_pins/plan.md", "spin")).toBe("the source's pin");
    expect(readPromptSnapshotFile(dir, ".snapshot", "spin")).toBe("1");
    expect(await pendingDeferredEditPaths(dir, "spin")).toEqual(["notes/MAP.md"]);
    expect(await loadActivePromptFile(dir, "SOUL.md")).toBe("soul");
  });

  test("from a source with no snapshot and no queue is empty, whatever the child had before", async () => {
    const { dir } = await character();
    writePromptSnapshotFile(dir, "old.md", "left from before", "spin");
    await queueDeferredEdit(dir, "old.md", "spin");

    await forkPromptState(dir, "main", "spin");

    expect(await loadActivePromptFile(dir, "old.md", "spin")).toBeUndefined();
    expect(readPromptSnapshotFile(dir, ".snapshot", "spin")).toBeUndefined();
    expect(await pendingDeferredEditPaths(dir, "spin")).toEqual([]);
  });
});

describe("a conversation's prompt snapshot", () => {
  test("is dropped with its queue when the conversation has nothing in it, kept when it has, and kept when the conversation can't be read", async () => {
    const { dir, workspace } = await character();
    const listed = new CharacterWorkspace(workspace, undefined, ["SOUL.md"]);
    await writeFile(join(workspace, "SOUL.md"), "Ada.");
    const conversation = threadDirIn(dir, "main");
    await ensureActivePromptSnapshot(dir, listed);
    await queueDeferredEdit(dir, "SOUL.md");
    writeConversation(conversationIn(conversation), "{}\n");
    expect(await resetActivePromptSnapshotIfEmpty(dir, conversation)).toBe(false);
    expect([await loadActivePromptFile(dir, "SOUL.md"), await pendingDeferredEditPaths(dir)]).toEqual(["Ada.", ["SOUL.md"]]);
    writeConversation(conversationIn(conversation), "");
    expect(await resetActivePromptSnapshotIfEmpty(dir, conversation)).toBe(true);
    expect([await loadActivePromptFile(dir, "SOUL.md"), await pendingDeferredEditPaths(dir)]).toEqual([undefined, []]);

    const broken = testTmp(`deferred-edits-${crypto.randomUUID()}`);
    await mkdir(join(broken, "ada"), { recursive: true });
    await writeFile(join(broken, "shore.db"), "not a database at all, just words that go on long enough to fill a header");
    expect(await resetActivePromptSnapshotIfEmpty(join(broken, "ada"), threadDirIn(join(broken, "ada"), "main"))).toBe(false);
  });

  test("applying the queued edits to a conversation with nothing in it leaves no snapshot, and to one with messages takes the files as they now are", async () => {
    const { dir, workspace } = await character();
    const listed = new CharacterWorkspace(workspace, undefined, ["SOUL.md"]);
    await writeFile(join(workspace, "SOUL.md"), "Ada.");
    await queueDeferredEdit(dir, "SOUL.md", "main");
    await applyDeferredEdits(dir, listed, "main");
    expect([await loadActivePromptFile(dir, "SOUL.md"), await pendingDeferredEditPaths(dir)]).toEqual([undefined, []]);
    writeConversation(conversationIn(threadDirIn(dir, "main")), "{}\n");
    await queueDeferredEdit(dir, "SOUL.md", "main");
    await applyDeferredEdits(dir, listed, "main");
    expect([await loadActivePromptFile(dir, "SOUL.md"), await pendingDeferredEditPaths(dir)]).toEqual(["Ada.", []]);
  });

  test("can't be taken while a prompt file can't be read, and says why", async () => {
    const { dir, workspace } = await character();
    await mkdir(join(workspace, "SOUL.md"));
    const refused = await rejectionOf(ensureActivePromptSnapshot(dir, new CharacterWorkspace(workspace, undefined, ["SOUL.md"])));
    expect(refused).toMatchObject({ code: "EISDIR", message: "EISDIR: illegal operation on a directory, read" });
  });

  test("makes no database writes when the snapshot is already seeded", async () => {
    const { dir, workspace } = await character();
    const listed = new CharacterWorkspace(workspace, undefined, ["SOUL.md"]);
    await writeFile(join(workspace, "SOUL.md"), "Ada.");
    await ensureActivePromptSnapshot(dir, listed);
    const data = join(dir, "..");
    const changesBefore = withStorage(data, (db) => (db.query("SELECT total_changes() AS n").get() as { n: number }).n);
    await ensureActivePromptSnapshot(dir, listed);
    const changesAfter = withStorage(data, (db) => (db.query("SELECT total_changes() AS n").get() as { n: number }).n);
    expect(changesAfter).toBe(changesBefore);
  });
});
