import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDefaultConfig, loadConfig } from "../src/config/loader.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "shore-default-config-"));
}

describe("loadConfig", () => {

  test("an existing config.toml is never overwritten", () => {
    const root = tempDir();
    const configPath = join(root, "config.toml");
    writeFileSync(configPath, "[chat]\ndisplay_name = \"eve\"\n");

    loadConfig(configPath, {
      env: { SHORE_CONFIG_DIR: root },
      createDefault: () => {
        throw new Error("createDefault must not fire when config.toml exists");
      },
      onWarn: () => {},
    });
    expect(readFileSync(configPath, "utf8")).toBe("[chat]\ndisplay_name = \"eve\"\n");
  });

  test("a first run writes a starter config that loads without a warning, with the shell and the reader on", () => {
    const root = tempDir();
    const configPath = join(root, "config.toml");
    const warned: unknown[] = [];
    const loaded = loadConfig(configPath, {
      env: { SHORE_CONFIG_DIR: root },
      createDefault: (configDir) => {
        createDefaultConfig(configDir, () => {});
      },
      onWarn: (...said) => { warned.push(said); },
    });
    const comments = readFileSync(configPath, "utf8").split("\n\n")[0];
    expect(comments).toStartWith("# Shore configuration. Set ANTHROPIC_API_KEY in the environment or .env.\n");
    for (const listing of ["`shore config --all` lists every optional setting", "`shore config keys` the type each one takes"]) expect(comments).toContain(listing);
    expect(loaded.app.chat.model).toBe("anthropic:claude-opus-4-8");
    expect(loaded.app.tools.enabled).toEqual(["bash", "read"]);
    expect(warned).toEqual([]);
    expect(loaded.files).toEqual([configPath]);
  });

  test("a first run that writes no starter config loads the defaults from no file", () => {
    const root = tempDir();
    const loaded = loadConfig(join(root, "config.toml"), { env: { SHORE_CONFIG_DIR: root }, createDefault: () => {}, onWarn: () => {} });
    expect([loaded.files, loaded.app.chat.model]).toEqual([[], undefined]);
  });
});

describe("createDefaultConfig", () => {
  const written = (configDir: string): [string | undefined, string[]] => {
    const warned: string[] = [];
    const path = createDefaultConfig(configDir, (message, fields) => warned.push(`${message}: ${fields.map(([key]) => key).join(",")}`));
    return [path, warned];
  };

  test("writes config.toml into the folder, making it, and says where", () => {
    const root = tempDir();
    expect(written(join(root, "new"))).toEqual([join(root, "new", "config.toml"), []]);
  });

  test("a folder it can't make or a file it can't write is warned about once, and nothing is written", () => {
    const root = tempDir();
    writeFileSync(join(root, "file"), "");
    mkdirSync(join(root, "taken", "config.toml"), { recursive: true });
    expect([written(join(root, "file", "config")), written(join(root, "taken"))]).toEqual([
      [undefined, ["Could not create config directory: error"]],
      [undefined, ["Could not write default config.toml: error"]],
    ]);
  });
});
