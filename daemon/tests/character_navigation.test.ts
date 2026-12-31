import { describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { CommandError } from "../src/commands/errors.ts";
import { characterInfo, characterPrompt, characterMetadata, listCharacters, switchCharacter } from "../src/commands/navigation.ts";
import { queueDeferredEdit } from "../src/memory/deferred_edits.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import { outcomeOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

async function place(): Promise<{ config: string; data: string; workspaces: string }> {
  const root = await mkdtemp(testTmp("shore-navigation-"));
  const config = join(root, "config");
  const data = join(root, "data");
  await mkdir(join(config, "characters", "ada"), { recursive: true });
  await mkdir(join(config, "characters", "bo"), { recursive: true });
  await writeFile(join(config, "characters", "bo", "config.toml"), "");
  await mkdir(data, { recursive: true });
  initializeDatabase(data);
  return { config, data, workspaces: join(root, "workspaces") };
}

describe("character info", () => {
  test("describes the named character, or the active one when none is named, with the listed prompt files its workspace has and the edits that wait in its threads", async () => {
    const { config, data, workspaces } = await place();
    await mkdir(join(workspaces, "bo", "notes"), { recursive: true });
    await writeFile(join(workspaces, "bo", "notes", "MAP.md"), "- places");
    await mkdir(join(data, "bo"), { recursive: true });
    for (const [thread, path] of [["garden", "notes/MAP.md"], ["roof", "notes/MAP.md"], ["roof", "SOUL.md"], ["left", "OLD.md"]] as const) await queueDeferredEdit(join(data, "bo"), path, thread);
    await queueDeferredEdit(join(data, "ada"), "SOUL.md", "garden");
    const ctx = {
      configDir: config, dataDir: data, active: "ada", threadsOf: (name: string) => name === "bo" ? ["main", "garden", "roof"] : [],
      workspaceFor: (name: string) => new CharacterWorkspace(join(workspaces, name), undefined, ["SOUL.md", "notes/MAP.md"]),
    };

    expect(await characterInfo(ctx, { name: "bo" })).toEqual({
      name: "bo", active: false, config_dir: join(config, "characters", "bo"), workspace_dir: join(workspaces, "bo"),
      prompt_files: ["notes/MAP.md"], has_config_override: true, pending_deferred_edits: ["SOUL.md", "notes/MAP.md"],
      data_dir: join(data, "bo"), has_data: true,
    });
    for (const args of [{}, { name: "" }]) {
      expect(await characterInfo(ctx, args)).toEqual({
        name: "ada", active: true, config_dir: join(config, "characters", "ada"), workspace_dir: join(workspaces, "ada"),
        prompt_files: [], has_config_override: false, pending_deferred_edits: [], data_dir: join(data, "ada"), has_data: false,
      });
    }
  });

  test("refuses a name that isn't usable or a character, but describes the active one even without its folder", async () => {
    const { config, data, workspaces } = await place();
    const ctx = { configDir: config, dataDir: data, active: "cy", workspaceFor: (name: string) => new CharacterWorkspace(join(workspaces, name)), threadsOf: () => [] };
    expect(await outcomeOf(characterInfo(ctx, { name: "../ada" }))).toThrow("Invalid character name: ../ada");
    expect(await outcomeOf(characterInfo(ctx, { name: "dee" }))).toThrow("Character not found: dee");
    expect((await characterInfo(ctx, {})).name).toBe("cy");
  });
});

describe("a character's prompt", () => {
  const over = async (active: string, files: string[] = ["SOUL.md", "notes/MAP.md"]) => {
    const { config, data, workspaces } = await place();
    return { workspaces, ctx: { configDir: config, dataDir: data, active, workspaceFor: (name: string) => new CharacterWorkspace(join(workspaces, name), undefined, files), threadsOf: () => [] } };
  };

  test("is the first of its prompt files, the active character's when none is named, and empty until there is one", async () => {
    const { ctx, workspaces } = await over("ada");
    expect(await characterPrompt(ctx, { name: "bo" })).toEqual({ character: "bo", file: "SOUL.md", content: "", exists: false });
    for (const [args, name] of [[{}, "ada"], [{ name: "" }, "ada"], [{ name: "bo" }, "bo"]] as const) {
      const written = { character: name, file: "SOUL.md", content: `You are ${name}.`, exists: true };
      expect(await characterPrompt(ctx, { ...args, content: written.content })).toEqual(written);
      expect(await Bun.file(join(workspaces, name, "SOUL.md")).text()).toBe(written.content);
      expect(await characterPrompt(ctx, args)).toEqual(written);
    }
    expect(await characterPrompt(ctx, { content: "" })).toEqual({ character: "ada", file: "SOUL.md", content: "", exists: true });
    expect(await characterPrompt((await over("ada", ["WHO.md"])).ctx, {})).toMatchObject({ file: "WHO.md" });
  });

  test("is refused for a name that isn't usable or a character, but not for the active one without a folder", async () => {
    const { ctx } = await over("cy");
    expect(await outcomeOf(characterPrompt(ctx, { name: "../ada" }))).toThrow("Invalid character name: ../ada");
    expect(await outcomeOf(characterPrompt(ctx, { name: "dee" }))).toThrow("Character not found: dee");
    expect(await characterPrompt(ctx, { content: "You are Cy." })).toMatchObject({ character: "cy", exists: true });
  });
});

describe("switching character", () => {
  test("to the active one changes nothing, to another one found changes it, and anything else is refused", async () => {
    const { config } = await place();
    expect(switchCharacter(config, "ada", { name: "ada" })).toEqual({ character: "ada", changed: false });
    expect(switchCharacter(config, "ada", { name: "bo" })).toEqual({ character: "bo", changed: true });
    expect(switchCharacter(config, undefined, { name: "bo" })).toEqual({ character: "bo", changed: true });
    expect(() => switchCharacter(config, "ada", {})).toThrow("Missing required argument: name");
    expect(() => switchCharacter(config, "..", { name: ".." })).toThrow("Invalid character name: ..");
    expect(() => switchCharacter(config, "ada", { name: "dee" })).toThrow(CommandError);
    expect(() => switchCharacter(config, "ada", { name: "dee" })).toThrow("Character not found: dee");
  });
});

describe("listing characters", () => {
  test("lists the active one first, each with the first avatar file that has something in it", async () => {
    const { config } = await place();
    await writeFile(join(config, "characters", "bo", "avatar.png"), "");
    await writeFile(join(config, "characters", "bo", "avatar.jpg"), "J");
    await writeFile(join(config, "characters", "bo", "avatar.webp"), "W");
    await writeFile(join(config, "characters", "ada", "avatar.gif"), "G");
    expect(listCharacters(config, "bo")).toEqual({ characters: [{ name: "bo", avatar: { mime_type: "image/jpeg", data: "Sg==" } }, { name: "ada" }] });
    await writeFile(join(config, "characters", "bo", "avatar.png"), "P");
    expect(characterMetadata(config, "bo").avatar, "a PNG comes before the others").toEqual({ mime_type: "image/png", data: "UA==" });
  });

  test("passes over an avatar it can't read, and never opens one that isn't a regular file", async () => {
    const { config } = await place();
    const bo = join(config, "characters", "bo");
    await writeFile(join(bo, "avatar.jpg"), "J");
    await chmod(join(bo, "avatar.jpg"), 0o000);
    await writeFile(join(bo, "avatar.webp"), "W");
    expect(characterMetadata(config, "bo")).toEqual({ name: "bo", avatar: { mime_type: "image/webp", data: "Vw==" } });

    const pipe = join(bo, "avatar.png");
    expect(Bun.spawnSync(["mkfifo", pipe]).exitCode).toBe(0);
    const writer = Bun.spawn(["sh", "-c", 'printf P > "$0"', pipe], { stdout: "ignore", stderr: "ignore" });
    try {
      expect(characterMetadata(config, "bo")).toEqual({ name: "bo", avatar: { mime_type: "image/webp", data: "Vw==" } });
    } finally {
      writer.kill();
      await writer.exited;
    }
  });
});
