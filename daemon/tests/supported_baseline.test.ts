import { extract } from "tar";
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readlinkSync } from "node:fs";
import { mkdir, mkdtemp, readFile, copyFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportCharacter, importCharacter, type ArchiveContext } from "../src/commands/archive.ts";
import { loadConfig } from "../src/config/loader.ts";
import { ConversationEngine } from "../src/engine/conversation.ts";
import { HistoryStore } from "../src/engine/history_store.ts";
import { readThreadsIndex } from "../src/engine/threads.ts";
import { bookPathIn, readBook, sessionKey } from "../src/llm/providers/agent_sessions.ts";
import { databasePath, withStorage } from "../src/storage/store.ts";
import { initializeDatabase, OutdatedDatabaseError } from "../src/storage/database.ts";
import { loadActivePromptFile } from "../src/memory/deferred_edits.ts";
import { attachmentCacheDir } from "../src/storage/image_cache.ts";
import { readEvents } from "./support/old_events.ts";

test("the oldest supported release's archive restores current data through the character flow", async () => {
  const root = await mkdtemp(join(tmpdir(), "shore-supported-baseline-"));
  const dirs = {
    config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"),
    runtime: join(root, "runtime"), workspace: join(root, "workspace"),
  };
  await Promise.all(Object.values(dirs).map(directory => mkdir(directory, { recursive: true })));
  let refreshed = false;
  const context: ArchiveContext = {
    dirs, characters: () => [], hasCharacter: () => false, withSnapshot: async run => await run(),
    refreshDiscovery: async () => { refreshed = true; }, releaseCharacter: async () => {},
  };
  const archive = join(import.meta.dir, "support/supported-baseline/ada.shore.tar.gz");
  expect(await importCharacter(context, { archive })).toMatchObject({ character: "ada", imported: true });
  expect(refreshed).toBe(true);
  expect(await readFile(join(dirs.workspace, "ada", "SOUL.md"), "utf8")).toBe("You are ada.\n");
  expect(await readFile(join(dirs.config, "characters/ada/config.toml"), "utf8"), "the config comes back as it was written").toBe('[chat]\nmodel = "openai:gpt-test"\n[heartbeat]\nenabled = false\n');
  expect(() => loadConfig(join(dirs.config, "characters/ada/config.toml"), {
    env: { SHORE_CONFIG_DIR: dirs.config, SHORE_DATA_DIR: dirs.data, SHORE_CACHE_DIR: dirs.cache },
    onWarn: () => {},
  }), "a section Shore no longer has is named, so it can be deleted by hand").toThrow("unknown field `heartbeat`");
  expect((await readThreadsIndex(dirs.data, "ada"))?.threads.map((thread) => thread.id)).toEqual(["main"]);
  const engine = await ConversationEngine.load("ada", dirs.data, undefined, "main");
  expect(engine.messages()).toHaveLength(1);
  expect(engine.messages()[0]?.content).toBe("saved conversation for ada");
  const image = join(attachmentCacheDir(dirs.cache, "ada"), "pixel.png");
  expect(engine.messages()[0]?.images[0]?.path).toBe(image);
  expect((await readFile(image)).subarray(1, 4).toString()).toBe("PNG");
  expect(existsSync(join(dirs.data, "media/ada/attachments"))).toBe(false);
  const path = databasePath(dirs.data);
  const history = HistoryStore.open(path);
  try {
    expect(history.readSegment("ada", 0)[0]?.content).toBe("saved conversation for ada");
    expect(history.segmentDisplayBounds("ada", 0)).toEqual({ start: 0, end: 1 });
    expect(history.archiveKeys("bea")).toEqual([]);
  } finally { history.close(); }
  withStorage(dirs.data, db => {
    expect(db.query("SELECT character, total_cost FROM calls").all()).toEqual([{ character: "ada", total_cost: 0.01 }]);
    expect(db.query("SELECT name FROM sqlite_master WHERE name GLOB 'capture_*'").all(), "the archive's captured traffic is left behind").toEqual([]);
  });
  expect(readBook(bookPathIn(dirs.data))[sessionKey("ada", path, "main")]?.sessionId).toBe("ada-session");
  const character = join(dirs.data, "ada");
  expect(await loadActivePromptFile(character, "SOUL.md")).toBe("You are ada.\n");
  expect(readEvents(dirs.data, "ada", "wake").map((line) => (JSON.parse(line) as { detail: string }).detail), "the old wake log comes along, for retention to remove").toEqual(["saved heartbeat"]);
  expect(readEvents(dirs.data, "ada", ["subagent", "subagent_result"]).map((run) => (JSON.parse(run) as { result: string }).result), "what a sub-agent left in the old archive comes along, for retention to remove").toEqual(["saved result"]);
  const currentArchive = join(root, "current.shore.tar");
  const staging = (): string[] => readdirSync("/proc/self/fd").flatMap((fd) => {
    try {
      const target = readlinkSync(`/proc/self/fd/${fd}`);
      return target.includes("/shore-export-") ? [target] : [];
    } catch {
      return [];
    }
  });
  const before = staging();
  await exportCharacter({ ...context, hasCharacter: () => true }, { character: "ada", output: currentArchive });
  expect(staging().filter((target) => !before.includes(target)), "the export closes the database it staged its pictures in").toEqual([]);
  const original = join(root, "original");
  await mkdir(original);
  await extract({ file: archive, cwd: original });
  const installedDirs = Object.fromEntries(Object.entries(dirs).map(([key, value]) => [key, `${value}-installed`])) as typeof dirs;
  await Promise.all(Object.values(installedDirs).map(directory => mkdir(directory, { recursive: true })));
  const installedPath = databasePath(installedDirs.data);
  await copyFile(join(original, "shore.db"), installedPath);
  expect(() => { initializeDatabase(installedDirs.data); }, "a database this old is brought up to date by 4.77.1 or carried over by an export, not started in place").toThrow(OutdatedDatabaseError);
  await Promise.all(["", "-wal", "-shm"].map(async (suffix) => await rm(`${installedPath}${suffix}`, { force: true })));
  initializeDatabase(installedDirs.data);
  await importCharacter({ ...context, dirs: installedDirs }, { archive: currentArchive });
  const installed = (await ConversationEngine.load("ada", installedDirs.data)).messages()[0];
  expect(installed?.content).toBe("saved conversation for ada");
  const installedImage = join(attachmentCacheDir(installedDirs.cache, "ada"), "pixel.png");
  expect(installed?.images[0]?.path).toBe(installedImage);
  expect((await readFile(installedImage)).subarray(1, 4).toString()).toBe("PNG");
  withStorage(installedDirs.data, db => {
    expect(db.query("SELECT character, total_cost FROM calls").all()).toEqual([{ character: "ada", total_cost: 0.01 }]);
  });

});
