import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

import { CommandError } from "../src/commands/errors.ts";
import { createCharacter } from "../src/commands/navigation.ts";
import { discoverCharacters } from "../src/config/dirs.ts";
import { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import { outcomeOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const tempRoot = () => mkdtemp(testTmp("shore-create-char-"));

const workspaceUnder = (root: string) => (name: string) => new CharacterWorkspace(join(root, name));

describe("where a new character lands", () => {
  test("a name that would climb out of the characters dir is refused", async () => {
    const config = await tempRoot();
    for (const name of ["../elsewhere", "a/b", "..", ""]) {
      expect(await outcomeOf(createCharacter(config, { name }, workspaceUnder(join(config, "w"))))).toThrow(CommandError);
    }
    expect(await readdir(config)).toEqual([]);
  });

  test("a name that is missing or empty is refused as missing", async () => {
    const config = await tempRoot();
    for (const args of [{}, { name: "" }]) {
      expect(await outcomeOf(createCharacter(config, args, workspaceUnder(join(config, "w"))))).toThrow(new CommandError("invalid_request", "Missing required argument: name"));
    }
  });

  test("its config folder and workspace are created, and an optional prompt writes SOUL.md", async () => {
    const config = await tempRoot();
    const workspaces = join(config, "workspaces");

    const out = await createCharacter(config, { name: "ada", prompt: "You are Ada." }, workspaceUnder(workspaces));

    expect(out).toEqual({ character: "ada", config_dir: join(config, "characters", "ada"), workspace_dir: join(workspaces, "ada") });
    expect((await stat(out.config_dir)).isDirectory()).toBe(true);
    expect(await readdir(out.config_dir)).toEqual([]);
    expect((await stat(out.workspace_dir)).isDirectory()).toBe(true);
    expect(await Bun.file(join(out.workspace_dir, "SOUL.md")).text()).toBe("You are Ada.");
    expect(discoverCharacters(config)).toEqual(["ada"]);
    await createCharacter(config, { name: "bo", prompt: "You are Bo." }, (name) => new CharacterWorkspace(join(workspaces, name), undefined, ["WHO.md", "NOTES.md"]));
    expect(await readdir(join(workspaces, "bo"))).toEqual(["WHO.md"]);
    for (const [name, args] of [["cy", {}], ["dee", { prompt: " \n" }]] as const) {
      const bare = await createCharacter(config, { name, ...args }, workspaceUnder(workspaces));
      expect([name, await readdir(bare.config_dir), await readdir(bare.workspace_dir)]).toEqual([name, [], []]);
    }
  });
});

describe("refusing to make a character over someone", () => {
  test("an existing character folder is not taken over", async () => {
    const config = await tempRoot();
    await mkdir(join(config, "characters", "ada"), { recursive: true });

    expect(await outcomeOf(createCharacter(config, { name: "ada" }, workspaceUnder(join(config, "w"))))).toThrow(/already exists/);
    expect(await readdir(config)).toEqual(["characters"]);
  });
});
