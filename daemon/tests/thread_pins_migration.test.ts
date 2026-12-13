import { describe, expect, spyOn, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { characterDataDir, characterThreadsIndex } from "../src/config/dirs.ts";
import { ConfigDuration } from "../src/config/duration.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog, type ResolvedModel } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { serializeMessages } from "../src/engine/message_store.ts";
import { NO_PRIOR_CONTEXT } from "../src/engine/segments.ts";
import { moveToProjects } from "../src/engine/move_to_projects.ts";
import { readProjects } from "../src/engine/projects.ts";
import { readThreadsIndex, type ThreadsIndex } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import { buildGenerationRequest } from "../src/handler/setup.ts";
import { systemToText } from "../src/llm/types.ts";
import { applyDeferredEdits } from "../src/memory/deferred_edits.ts";
import { exportUnifiedDatabase, importUnifiedDatabase } from "../src/storage/archive.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { shoreLog } from "../src/log.ts";
import { adoptDocuments } from "../src/storage/documents_migration.ts";
import { adoptPromptSnapshots } from "../src/storage/prompt_snapshot_migration.ts";
import { databasePath, withStorage } from "../src/storage/store.ts";
import { moveThreadFilesToPins } from "../src/storage/thread_pins_migration.ts";
import { readDocument } from "../src/storage/documents.ts";
import { characterWorkspace } from "../src/tools/character_workspace.ts";
import { testTmp } from "./support/tmp.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";
import { legacyRow, readLegacyRow } from "./support/legacy_state.ts";

const NOW = "2026-11-21T10:00:00Z";

const messages: Message[] = [{
  msg_id: "u1",
  role: "user",
  content: "where were we?",
  images: [],
  content_blocks: [{ type: "text", text: "where were we?" }],
  timestamp: NOW,
}];

const resolved = {
  name: "fixture",
  qualifiedName: "chat.fixture",
  category: "chat",
  providerKey: "anthropic",
  sdk: "anthropic",
  modelId: "claude-fixture",
  apiKeyEnv: "SHORE_THREAD_PINS_KEY",
  maxContextTokens: 200_000,
  maxOutputTokens: 4096,
} as unknown as ResolvedModel;

async function setup(options: { files?: Record<string, string>; tools?: string[]; checkLimitMs?: number } = {}) {
  const root = testTmp(`thread-pins-${crypto.randomUUID()}`);
  const dirs = { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "run") };
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
  await mkdir(join(dirs.data, "frank"), { recursive: true });
  initializeDatabase(dirs.data);
  const app = promptedAppConfig();
  app.chat.display_name = "Sam";
  app.tools.enabled = options.tools ?? [];
  if (options.checkLimitMs !== undefined) app.wakes.check_time_limit = ConfigDuration.fromMillis(options.checkLimitMs);
  const config: LoadedConfig = { app, models: emptyCatalog(), providers: ProviderRegistry.empty(), dirs, rawTable: undefined };
  const workspace = characterWorkspace(config, "frank").dir;
  for (const [path, content] of Object.entries({ "SOUL.md": "Frank", ...options.files })) {
    await mkdir(join(workspace, path, ".."), { recursive: true });
    await writeFile(join(workspace, path), content);
  }
  const system = async (thread = "story"): Promise<string> => systemToText((await buildGenerationRequest({
    engine: { thread, messages: () => messages, messagesThroughLastUserTurn: () => messages, priorContext: () => NO_PRIOR_CONTEXT },
    dataDir: dirs.data,
    charName: "frank",
    config,
    resolved,
    regen: false,
    mcpRegistry: { toolDefsFiltered: () => [] },
  })).request.system);
  const talking = (thread = "story") => { writeConversation(conversationOf(dirs.data, "frank", thread), serializeMessages(messages)); };
  const refresh = async (thread = "story") => { await applyDeferredEdits(characterDataDir(dirs.data, "frank"), characterWorkspace(config, "frank"), thread); };
  return { config, dirs, workspace, system, talking, refresh };
}

describe("threads from before pins, and then projects", () => {
  const OLD_INDEX = {
    version: 1, home: "main",
    threads: [
      { id: "main", created_at: NOW, compaction: true },
      { id: "story", created_at: NOW, compaction: false, files: ["notes/plan.md"] },
      { id: "lamp", created_at: NOW, compaction: false, files: ["!odd.md"] },
    ],
  } as unknown as ThreadsIndex;

  test("have their files moved to pins and then to a project of their own, with what their prompts were showing, a file named with a leading ! dropped, and a list that can't be read left alone", async () => {
    const { dirs, system } = await setup({ files: { "notes/plan.md": "Changed since." } });
    legacyRow(dirs.data, "gus/threads.json", "{ not json", "gus");
    legacyRow(dirs.data, "frank/threads.json", `${JSON.stringify(OLD_INDEX, null, 2)}\n`, "frank");
    legacyRow(dirs.data, "frank/threads/story/active_prompt/.snapshot", "1", "frank");
    legacyRow(dirs.data, "frank/threads/story/active_prompt/thread_files/notes/plan.md", "Chapter three next.", "frank");
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    let dropped: string[] = [];
    let said: string[] = [];
    try {
      dropped = withStorage(dirs.data, (db) => {
        const left = moveThreadFilesToPins(db);
        adoptPromptSnapshots(db);
        adoptDocuments(db, dirs.data);
        return left;
      });
    } finally {
      said = warned.mock.calls.map((call) => String(call[0]).replace(/: SyntaxError.*$/, ""));
      warned.mockRestore();
    }

    expect(dropped).toEqual(["!odd.md"]);
    expect(said).toEqual(["shore: gus/threads.json isn't a thread list Shore can read, so its thread files weren't moved to pins"]);
    expect(readDocument(characterThreadsIndex(dirs.data, "gus"))).toBe("{ not json");

    const pinned = JSON.parse(readDocument(characterThreadsIndex(dirs.data, "frank")) ?? "null") as { threads: { id: string; pins?: string[]; files?: unknown }[] };
    expect(pinned.threads.map((thread) => [thread.id, thread.pins, "files" in thread])).toEqual([["main", undefined, false], ["story", ["notes/plan.md"], false], ["lamp", undefined, false]]);
    expect(readLegacyRow(dirs.data, "frank/threads/story/active_prompt/thread_files/notes/plan.md")).toBeUndefined();

    expect(await moveToProjects(dirs.data, "frank", Date.parse(NOW))).toMatchObject({ projects: 1 });
    expect(readProjects(dirs.data, "frank").projects.map((project) => [project.id, project.files])).toEqual([["story", ["notes/plan.md"]]]);
    expect((await readThreadsIndex(dirs.data, "frank"))?.threads.map((thread) => [thread.id, thread.project])).toEqual([["main", undefined], ["story", "story"], ["lamp", undefined]]);
    expect(await system()).toContain("## notes/plan.md\n\nChapter three next.");
  });

  test("in an archive from before pins are imported with pins", async () => {
    const source = await setup();
    const target = await setup();
    legacyRow(source.dirs.data, "frank/threads.json", JSON.stringify(OLD_INDEX), "frank");
    const archive = join(source.dirs.cache, "frank.db");
    exportUnifiedDatabase(databasePath(source.dirs.data), "frank", archive);

    importUnifiedDatabase(databasePath(target.dirs.data), archive, "frank");
    const imported = JSON.parse(readDocument(characterThreadsIndex(target.dirs.data, "frank")) ?? "null") as { threads: { id: string; pins?: string[] }[] };
    expect(imported.threads.find((thread) => thread.id === "story")?.pins).toEqual(["notes/plan.md"]);
  });
});
