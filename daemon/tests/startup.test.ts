import { expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { parseArgs, resolveExplicitConfigPath, resolveStartup, StartupError } from "../src/daemon/startup.ts";
import { testTmp } from "./support/tmp.ts";

function failure(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("it went ahead");
}

test("the daemon's flags take their value after an equals sign or as the next argument", () => {
  expect(parseArgs(["--config=/etc/shore.toml", "--addr", "127.0.0.1:0", "--instance-id=a=b"])).toEqual({ config: "/etc/shore.toml", addr: "127.0.0.1:0", instanceId: "a=b" });
  expect(parseArgs(["--addr=", "--config", "--odd"])).toEqual({ addr: "", config: "--odd" });
  expect(parseArgs([])).toEqual({});
});

test("a flag with no value, or an argument the daemon doesn't know, is refused", () => {
  expect(failure(() => parseArgs(["--config", "/etc/shore.toml", "--addr"]))).toMatchObject({ message: "--addr requires a value" });
  expect(failure(() => parseArgs(["--verbose"]))).toMatchObject({ message: 'unexpected argument "--verbose"' });
  expect(failure(() => parseArgs(["config.toml"]))).toMatchObject({ message: 'unexpected argument "config.toml"' });
});

test("a config path given on the command line must be a file that is there", async () => {
  const dir = await mkdtemp(testTmp("shore-startup-path-"));
  const file = join(dir, "shore.toml");
  await writeFile(file, "");
  expect(resolveExplicitConfigPath(file)).toBe(file);
  expect(resolveExplicitConfigPath(undefined)).toBeUndefined();
  const missing = failure(() => resolveExplicitConfigPath(join(dir, "gone.toml")));
  expect(missing).toBeInstanceOf(StartupError);
  expect(missing).toMatchObject({ kind: "invalid_config_path", message: `Invalid --config path ${join(dir, "gone.toml")}: file does not exist` });
  expect(failure(() => resolveExplicitConfigPath(dir))).toMatchObject({ kind: "invalid_config_path", message: `Invalid --config path ${dir}: expected a config.toml file, not a directory` });
});

test("with no config path given, the daemon reads config.toml in its config directory, and names it when it can't", async () => {
  const dir = await mkdtemp(testTmp("shore-startup-default-"));
  const env = { XDG_CONFIG_HOME: join(dir, "xdg"), XDG_DATA_HOME: join(dir, "data"), XDG_CACHE_HOME: join(dir, "cache"), XDG_RUNTIME_DIR: join(dir, "run"), HOME: dir };
  const path = join(dir, "xdg", "shore", "config.toml");
  await mkdir(join(dir, "xdg", "shore"), { recursive: true });
  await writeFile(path, "");
  expect(resolveStartup({}, env).configPath).toBe(path);
  await writeFile(path, "[chat\n");
  const { message } = failure(() => resolveStartup({}, env)) as Error;
  expect(message).toStartWith(`Failed to load Shore config from ${path}: `);
  expect(message).toContain("Expected ']' to close a table header");
});

test("with no config file yet, the daemon is asked to write one in its config directory", async () => {
  const dir = await mkdtemp(testTmp("shore-startup-create-"));
  const env = { XDG_CONFIG_HOME: join(dir, "xdg"), XDG_DATA_HOME: join(dir, "data"), XDG_CACHE_HOME: join(dir, "cache"), XDG_RUNTIME_DIR: join(dir, "run"), HOME: dir };
  const asked: string[] = [];
  resolveStartup({}, env, { createDefault: (configDir) => { asked.push(configDir); } });
  expect(asked).toEqual([join(dir, "xdg", "shore")]);
});
