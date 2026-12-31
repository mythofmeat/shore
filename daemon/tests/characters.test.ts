import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CharacterConfigError, CharacterError, CharacterRegistry, EngineCharacterNotFound } from "../src/characters.ts";
import { ForkBusy } from "../src/engine/fork.ts";
import { tryBeginCompaction } from "../src/memory/compaction/manager.ts";
import { ConversationEngine } from "../src/engine/conversation.ts";
import { rejectionOf } from "./support/outcome.ts";
import { discoverCharacters } from "../src/config/dirs.ts";
import { CharacterWorkspace, characterWorkspace, workspaceTexts } from "../src/tools/character_workspace.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { readPromptSnapshotFile, writePromptSnapshotFile } from "./support/storage.ts";
import { loadConfig, type LoadedConfig } from "../src/config/loader.ts";
import { writeConversation } from "../src/storage/conversations.ts";
import { asConversation } from "./support/storage.ts";

function makeRoot(): string {
  return mkdtempSync(join(tmpdir(), "shore-characters-"));
}

function writeCharacter(configDir: string, name: string, soul: boolean): void {
  const dir = join(configDir, "characters", name);
  mkdirSync(join(dir, "workspace"), { recursive: true });
  writeFileSync(join(dir, "workspace", "SOUL.md"), `${name} ${soul ? "soul" : "legacy"}`);
}

function loadFrom(path: string): LoadedConfig {
  return loadConfig(path, { onWarn: () => {} });
}

test("concurrent first loads of one character resolve to the same engine", async () => {
  const root = makeRoot();
  const configDir = join(root, "config");
  const dataDir = join(root, "data");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "config.toml"), "\n");
  writeCharacter(configDir, "Alice", true);
  mkdirSync(join(dataDir, "Alice", "threads", "main"), { recursive: true });

  const registry = await CharacterRegistry.create(
    configDir,
    dataDir,
    loadFrom(join(configDir, "config.toml")),
  );

  const engines = await Promise.all([
    registry.getOrCreate("Alice"),
    registry.getOrCreate("Alice"),
    registry.getOrCreate("Alice"),
  ]);

  expect(engines[1]).toBe(engines[0]);
  expect(engines[2]).toBe(engines[0]);
});

test("opening a character that isn't there, or a thread it doesn't have, is refused, and an opening that fails is tried again next time", async () => {
  const root = makeRoot();
  const configDir = join(root, "config");
  const dataDir = join(root, "data");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "config.toml"), "\n");
  writeCharacter(configDir, "Alice", true);
  mkdirSync(join(dataDir, "Alice", "threads", "main"), { recursive: true });
  const registry = await CharacterRegistry.create(configDir, dataDir, loadFrom(join(configDir, "config.toml")));
  expect(await rejectionOf(registry.getOrCreate("Bob"))).toMatchObject({ name: "EngineCharacterNotFound", message: "character not found: Bob" });
  expect(await rejectionOf(registry.getOrCreate("Bob"))).toBeInstanceOf(EngineCharacterNotFound);
  expect(String(await rejectionOf(registry.getOrCreate("Alice", "nowhere")))).toBe('ThreadError: no thread "nowhere" for Alice');
  const broken = new Error("the disk hiccuped");
  const load = spyOn(ConversationEngine, "load").mockRejectedValueOnce(broken);
  try {
    expect(await rejectionOf(registry.getOrCreate("Alice"))).toBe(broken);
    expect(await registry.getOrCreate("Alice")).toBeInstanceOf(ConversationEngine);
  } finally {
    load.mockRestore();
  }
});

test("a workspace elsewhere keeps the character's tools and texts, and the same folder is the same workspace", () => {
  const root = makeRoot();
  writeFileSync(join(root, "mine.md"), "MINE\n");
  const workspace = new CharacterWorkspace(join(root, "workspace"), { user: undefined, passEnv: ["LANG"], noNewPrivs: true, checkLimitMs: 1000 }, [], { app: { texts: { output_cut: "mine.md" } }, dirs: { config: root } });
  expect(workspace.at(workspace.dir)).toBe(workspace);
  const elsewhere = workspace.at(join(root, "elsewhere"));
  expect([elsewhere.dir, elsewhere.tools, elsewhere.texts.render("output_cut")]).toEqual([join(root, "elsewhere"), workspace.tools, "MINE"]);
  expect(workspaceTexts(workspace).render("output_cut")).toBe("MINE");
  expect(workspaceTexts(join(root, "workspace")).render("output_cut")).toBe("[process output truncated]");
});

test("opening a character seals tool calls interrupted by a daemon restart", async () => {
  const root = makeRoot();
  const configDir = join(root, "config");
  const dataDir = join(root, "data");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "config.toml"), "\n");
  writeCharacter(configDir, "Alice", true);
  mkdirSync(join(dataDir, "Alice", "threads", "main"), { recursive: true });
  writeConversation(asConversation(join(dataDir, "Alice", "threads", "main", "active.jsonl")), [
      {
        msg_id: "u1",
        role: "user",
        content_blocks: [{ type: "text", text: "go" }],
        timestamp: "2026-08-28T00:00:00Z",
      },
      {
        msg_id: "a1",
        role: "assistant",
        content_blocks: [{ type: "tool_use", id: "t1", name: "read_file", input: {} }],
        timestamp: "2026-08-28T00:01:00Z",
      },
    ].map((message) => JSON.stringify(message)).join("\n") + "\n");

  const registry = await CharacterRegistry.create(
    configDir,
    dataDir,
    loadFrom(join(configDir, "config.toml")),
  );
  const engine = await registry.getOrCreate("Alice");
  expect(engine.messages()).toHaveLength(3);
  expect(engine.messages()[2]?.content_blocks).toEqual([{
    type: "tool_result",
    tool_use_id: "t1",
    content: "Tool execution was interrupted by a Shore daemon restart before it returned a result.",
    is_error: true,
  }]);
});

test("an invalid character overlay fails closed with the rejected field", async () => {
  const root = makeRoot();
  const configDir = join(root, "config");
  const dataDir = join(root, "data");
  mkdirSync(join(configDir, "characters", "Alice", "workspace"), { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(configDir, "config.toml"), "[chat]\ndisplay_name = \"GLOBAL\"\n");
  writeFileSync(join(configDir, "characters", "Alice", "workspace", "SOUL.md"), "Alice");
  writeFileSync(
    join(configDir, "characters", "Alice", "config.toml"),
    '[wakes]\ninvalid_setting = true\n',
  );

  const registry = await CharacterRegistry.create(
    configDir,
    dataDir,
    loadFrom(join(configDir, "config.toml")),
  );

  expect(() => registry.effectiveConfig("Alice")).toThrow(CharacterConfigError);
  expect(() => registry.effectiveConfig("Alice")).toThrow(expect.objectContaining({ name: "CharacterConfigError" }));
  expect(() => registry.effectiveConfig("Alice")).toThrow(
    `${join(configDir, "characters", "Alice", "config.toml")}: unknown field \`wakes.invalid_setting\``,
  );
  expect(registry.configProblem("Alice")).toBeInstanceOf(CharacterConfigError);
});

test("a character's config that loaded is the one in use until the next reload, whatever becomes of its file", async () => {
  const root = makeRoot();
  const configDir = join(root, "config");
  mkdirSync(join(configDir, "characters", "ada"), { recursive: true });
  writeFileSync(join(configDir, "config.toml"), "");
  const own = join(configDir, "characters", "ada", "config.toml");
  writeFileSync(own, "[wakes]\nenabled = true\n");
  const main = loadFrom(join(configDir, "config.toml"));
  const registry = await CharacterRegistry.create(configDir, join(root, "data"), main);
  const enabled = (): boolean => registry.effectiveConfig("ada").app.wakes.enabled;
  expect(enabled()).toBe(true);
  writeFileSync(own, "[wakes]\nenabled = false\n");
  expect(enabled()).toBe(true);
  registry.setGlobalConfig(main);
  expect(enabled()).toBe(false);
});

test("the characters whose config loads are told apart from those with a mistake in it, until it is corrected", async () => {
  const root = makeRoot();
  const configDir = join(root, "config");
  for (const name of ["ada", "bo"]) mkdirSync(join(configDir, "characters", name, "workspace"), { recursive: true });
  writeFileSync(join(configDir, "config.toml"), "");
  const own = join(configDir, "characters", "ada", "config.toml");
  writeFileSync(own, "[wakes]\nenabled = \n");
  const registry = await CharacterRegistry.create(configDir, join(root, "data"), loadFrom(join(configDir, "config.toml")));
  expect([registry.availableCharacters(), registry.configuredCharacters(), registry.configProblem("bo")]).toEqual([["ada", "bo"], ["bo"], undefined]);
  expect(registry.configProblem("ada")?.character).toBe("ada");
  writeFileSync(own, "[wakes]\nenabled = false\n");
  expect([registry.configuredCharacters(), registry.configProblem("ada")]).toEqual([["ada", "bo"], undefined]);
});

test("every folder in the config directory's characters folder is a character, whatever it holds, and nothing else is", () => {
  const root = makeRoot();
  const configDir = join(root, "config");
  for (const dir of ["characters/ada", "characters/bo/workspace", "characters/.git", "workspace/cy"]) mkdirSync(join(configDir, dir), { recursive: true });
  writeFileSync(join(configDir, "characters", "notes.md"), "not a character");
  writeFileSync(join(configDir, "workspace", "cy", "SOUL.md"), "Cy");

  symlinkSync(join(root, "gone"), join(configDir, "characters", "dangling"));
  symlinkSync(join(configDir, "characters", "ada"), join(configDir, "characters", "ada-link"));
  expect(discoverCharacters(configDir)).toEqual(["ada", "ada-link", "bo"]);
  expect(discoverCharacters(join(root, "nowhere"))).toEqual([]);
});

test("with no characters, picking one says where a character's folder goes", async () => {
  const root = makeRoot();
  const configDir = join(root, "config");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "config.toml"), "\n");
  const registry = await CharacterRegistry.create(configDir, join(root, "data"), loadFrom(join(configDir, "config.toml")));

  expect(() => registry.resolveCharacter(undefined)).toThrow(
    `no characters available — create a folder for one at ${join(configDir, "characters", "<name>")}, or run: shore character new <name>`,
  );
});

test("a character's prompt files come from its own config, read once per loaded config unless asked for fresh", () => {
  const root = makeRoot();
  const configDir = join(root, "config");
  mkdirSync(join(configDir, "characters", "ada"), { recursive: true });
  writeFileSync(join(configDir, "config.toml"), '[[prompt]]\nworkspace = "SOUL.md"\n');
  const overlay = join(configDir, "characters", "ada", "config.toml");
  writeFileSync(overlay, '[[prompt]]\nworkspace = "MAP.md"\n[[prompt]]\nworkspace = "MAP.md"\n[[prompt]]\nshore = "thread"\n');
  const config = loadFrom(join(configDir, "config.toml"));

  expect(characterWorkspace(config, "ada").promptFiles).toEqual(["MAP.md"]);
  expect(characterWorkspace(config, "bo").promptFiles).toEqual(["SOUL.md"]);
  writeFileSync(overlay, '[[prompt]]\nworkspace = "notes/INDEX.md"\n');
  expect(characterWorkspace(config, "ada").promptFiles).toEqual(["MAP.md"]);
  expect(characterWorkspace(config, "ada", { fresh: true }).promptFiles).toEqual(["notes/INDEX.md"]);
  expect(characterWorkspace(config, "ada", { fresh: false }).promptFiles).toEqual(["MAP.md"]);
  expect(characterWorkspace(loadFrom(join(configDir, "config.toml")), "ada").promptFiles).toEqual(["notes/INDEX.md"]);
});

test("picking a character takes the one asked for and holds it, or the only one, or the one held, and refuses an unknown or unchosen one", async () => {
  const root = makeRoot();
  const configDir = join(root, "config");
  mkdirSync(join(configDir, "characters", "ada"), { recursive: true });
  mkdirSync(join(configDir, "characters", "bo"), { recursive: true });
  writeFileSync(join(configDir, "config.toml"), "\n");
  const config = loadFrom(join(configDir, "config.toml"));
  const pair = await CharacterRegistry.create(configDir, join(root, "data"), config);

  expect(() => pair.resolveCharacter("cy")).toThrow('character "cy" not found (available: ["ada", "bo"])');
  expect(() => pair.resolveCharacter("cy")).toThrow(expect.objectContaining({ name: "CharacterError", kind: "not_found" }));
  expect(() => pair.resolveCharacter("cy")).toThrow(CharacterError);
  expect(() => pair.resolveCharacter(undefined)).toThrow('multiple characters available (["ada", "bo"]) — specify one with --character or SHORE_CHARACTER');
  expect(pair.resolveCharacter("bo")).toBe("bo");
  expect(pair.selectedCharacter()).toBe("bo");
  expect(pair.resolveCharacter(undefined)).toBe("bo");

  const lone = join(root, "lone");
  mkdirSync(join(lone, "characters", "ada"), { recursive: true });
  const single = await CharacterRegistry.create(lone, join(root, "lone-data"), config);
  expect(single.selectedCharacter()).toBeUndefined();
  expect(single.resolveCharacter(undefined)).toBe("ada");
  expect(single.selectedCharacter()).toBe("ada");
});

test("starting drops a prompt snapshot left by a home conversation with nothing in it, and makes no workspace", async () => {
  const root = makeRoot();
  const configDir = join(root, "config");
  const dataDir = join(root, "data");
  mkdirSync(join(configDir, "characters", "ada"), { recursive: true });
  writeFileSync(join(configDir, "config.toml"), "\n");
  const config = loadFrom(join(configDir, "config.toml"));
  mkdirSync(join(dataDir, "ada"), { recursive: true });
  initializeDatabase(dataDir);
  writePromptSnapshotFile(join(dataDir, "ada"), "SOUL.md", "left over");

  await CharacterRegistry.create(configDir, dataDir, config);

  expect(existsSync(join(configDir, "characters", "ada", "workspace"))).toBe(false);
  expect(readPromptSnapshotFile(join(dataDir, "ada"), ".snapshot")).toBeUndefined();
  expect(readPromptSnapshotFile(join(dataDir, "ada"), "SOUL.md")).toBeUndefined();
});

test("a character that is gone after a reload is no longer the one picked, and the reload says the characters changed", async () => {
  const root = makeRoot();
  const configDir = join(root, "config");
  mkdirSync(join(configDir, "characters", "ada"), { recursive: true });
  writeFileSync(join(configDir, "config.toml"), "\n");
  const config = loadFrom(join(configDir, "config.toml"));
  const registry = await CharacterRegistry.create(configDir, join(root, "data"), config);
  expect(registry.resolveCharacter(undefined)).toBe("ada");
  mkdirSync(join(configDir, "characters", "bo"), { recursive: true });
  expect((await registry.reloadRuntimeState(config)).characterDiscoveryChanged).toBe(true);
  expect((await registry.reloadRuntimeState(config)).characterDiscoveryChanged).toBe(false);
  rmSync(join(configDir, "characters", "ada"), { recursive: true });
  await registry.reloadRuntimeState(config);
  expect(registry.selectedCharacter()).toBeUndefined();
});

test("a character let go of is read again the next time it is opened, and the others stay open", async () => {
  const root = makeRoot();
  const configDir = join(root, "config");
  for (const name of ["ada", "bo"]) writeCharacter(configDir, name, true);
  writeFileSync(join(configDir, "config.toml"), "\n");
  const registry = await CharacterRegistry.create(configDir, join(root, "data"), loadFrom(join(configDir, "config.toml")));
  await registry.createThread("ada", "side");
  const open = async () => await Promise.all([registry.getOrCreate("ada"), registry.getOrCreate("ada", "side"), registry.getOrCreate("bo")]);
  const before = await open();
  registry.release("ada");
  const after = await open();
  expect(after.map((engine, index) => engine === before[index])).toEqual([false, false, true]);
});

test("a new global config is what every character's config is built on from then on", async () => {
  const root = makeRoot();
  const configDir = join(root, "config");
  mkdirSync(join(configDir, "characters", "ada"), { recursive: true });
  writeFileSync(join(configDir, "characters", "ada", "config.toml"), "\n");
  writeFileSync(join(configDir, "config.toml"), '[chat]\ndisplay_name = "Before"\n');
  const registry = await CharacterRegistry.create(configDir, join(root, "data"), loadFrom(join(configDir, "config.toml")));
  expect(registry.effectiveConfig("ada").app.chat.display_name).toBe("Before");
  writeFileSync(join(configDir, "config.toml"), '[chat]\ndisplay_name = "After"\n');
  registry.setGlobalConfig(loadFrom(join(configDir, "config.toml")));
  expect(registry.effectiveConfig("ada").app.chat.display_name).toBe("After");
});

test("forking the only thread a character has had makes the new thread known at once and lets the next fork go ahead, but waits out a compaction", async () => {
  const root = makeRoot();
  const configDir = join(root, "config");
  const dataDir = join(root, "data");
  mkdirSync(join(configDir, "characters", "ada"), { recursive: true });
  writeFileSync(join(configDir, "config.toml"), "\n");
  const at = "2026-12-02T09:00:00.000Z";
  const registry = await CharacterRegistry.create(configDir, dataDir, loadFrom(join(configDir, "config.toml")));
  const engine = await registry.getOrCreate("ada");
  await engine.appendMessage({ msg_id: "m1", role: "user", content: "hi", images: [], content_blocks: [{ type: "text", text: "hi" }], timestamp: at });
  await engine.appendMessage({ msg_id: "m2", role: "assistant", content: "hello", images: [], content_blocks: [{ type: "text", text: "hello" }], timestamp: at });
  const forked = await registry.forkThread("ada", "main", "spin");
  expect(forked.index.threads.map((thread) => thread.id)).toContain("spin");
  expect(registry.threads("ada")?.threads.map((thread) => thread.id)).toContain("spin");
  await registry.forkThread("ada", "main", "again");
  const compaction = tryBeginCompaction(dataDir, "ada");
  try {
    expect(await rejectionOf(registry.forkThread("ada", "main", "busy"))).toBeInstanceOf(ForkBusy);
  } finally {
    compaction?.release();
  }
  const changed = await registry.changeThreads("ada", (index) => index);
  expect(changed.threads.map((thread) => thread.id)).toEqual(registry.threads("ada")?.threads.map((thread) => thread.id) ?? []);
});
