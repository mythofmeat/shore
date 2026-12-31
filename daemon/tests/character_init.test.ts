import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { loadConfig } from "../src/config/loader.ts";
import type { Logger } from "../src/swp/handshake.ts";
import { characterInits } from "../src/tools/character_init.ts";
import { CharacterWorkspace, characterWorkspace, closeWorkspaceHelpers } from "../src/tools/character_workspace.ts";
import { restoreTestEnv } from "./support/env.ts";
import { CAN_SWITCH_USERS, daemonCapabilities, ownUserAs, standInSetpriv, type Setpriv } from "./support/stand_in_user.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

afterEach(() => {
  closeWorkspaceHelpers();
  mock.restore();
  restoreTestEnv();
});

interface Logged {
  level: "info" | "warn";
  msg: string;
  fields: Record<string, unknown> | undefined;
}

function tmp(name: string): string {
  mkdirSync(testTmp(""), { recursive: true });
  return mkdtempSync(testTmp(`character-init-${name}-`));
}

function daemon(characters: Record<string, string | undefined>): { config: ReturnType<typeof loadConfig>; log: Logger; logged: Logged[]; setpriv: Setpriv } {
  daemonCapabilities(CAN_SWITCH_USERS);
  const setpriv = standInSetpriv(tmp("bin"));
  const root = tmp("config");
  writeFileSync(join(root, "config.toml"), "\n");
  for (const [name, user] of Object.entries(characters)) {
    mkdirSync(join(root, "characters", name), { recursive: true });
    if (user !== undefined) writeFileSync(join(root, "characters", name, "config.toml"), `[tools]\nuser = "${user}"\n`);
  }
  const config = loadConfig(join(root, "config.toml"), {
    env: { SHORE_CONFIG_DIR: root, SHORE_DATA_DIR: join(root, "data"), SHORE_CACHE_DIR: join(root, "cache"), SHORE_WORKSPACE_DIR: join(root, "workspaces") },
    onWarn: () => {},
  });
  const logged: Logged[] = [];
  const log: Logger = {
    info: (msg, fields) => logged.push({ level: "info", msg, fields }),
    warn: (msg, fields) => logged.push({ level: "warn", msg, fields }),
  };
  return { config, log, logged, setpriv };
}

function homeWithScript(script: string): string {
  const home = tmp("home");
  writeFileSync(join(home, ".init.sh"), script);
  return home;
}

function running(pid: number): boolean {
  const state = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)]).stdout.toString().trim();
  return state !== "" && !state.startsWith("Z");
}

async function settled(): Promise<void> {
  for (let turn = 0; turn < 3; turn++) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
}

test("each user's init script runs once, for the first of its characters, in its home, and is logged as started", async () => {
  const { config, log, logged, setpriv } = daemon({ ada: "ada", bea: "ada", cyd: undefined });
  const home = homeWithScript("printf '%s\\n' \"$SHORE_WORKSPACE_DIR\" \"$PWD\" > ran\necho done\n");
  ownUserAs("ada", home);
  const looked = spyOn(CharacterWorkspace.prototype, "user");
  const start = characterInits(log);
  start(config, ["ada", "bea", "cyd"]);
  start(config, ["bea"]);
  expect(looked).toHaveBeenCalledTimes(1);
  await until(() => existsSync(join(home, "ran")), "the init script to run");
  const init = setpriv.runs().find((run) => run.args.includes("bash"));
  await until(() => init !== undefined && !running(init.pid), "the init script to exit");
  expect(readFileSync(join(home, "ran"), "utf8")).toBe(`${characterWorkspace(config, "ada").dir}\n${home}\n`);
  expect(readFileSync(join(home, ".init.log"), "utf8")).toBe("done\n");
  expect(logged).toEqual([{ level: "info", msg: "Started a character's init script", fields: { user: "ada", script: join(home, ".init.sh"), output: join(home, ".init.log") } }]);
});

test("an init script that fails, or is killed, is logged with its exit code or the signal", async () => {
  const fields = (home: string): Record<string, unknown> => ({ user: "ada", script: join(home, ".init.sh"), output: join(home, ".init.log") });
  for (const [script, outcome] of [["exit 3\n", { exit_code: 3 }], ["kill -TERM $$\n", { signal: "SIGTERM" }]] as const) {
    const { config, log, logged } = daemon({ ada: "ada" });
    const home = homeWithScript(script);
    ownUserAs("ada", home);
    characterInits(log)(config, ["ada"]);
    await until(() => logged.length === 2, "the init script to end");
    expect(logged[1]).toEqual({ level: "warn", msg: "A character's init script failed", fields: { ...fields(home), ...outcome } });
    closeWorkspaceHelpers();
    mock.restore();
  }
});

test("an init script that can't be started is logged, and nothing more", async () => {
  const { config, log, logged, setpriv } = daemon({ ada: "ada" });
  const home = homeWithScript("touch ran\n");
  ownUserAs("ada", home);
  await new CharacterWorkspace(home, characterWorkspace(config, "ada").tools).call("exists", { paths: [home] });
  setpriv.breaks();
  characterInits(log)(config, ["ada"]);
  await until(() => logged.length > 0, "the failure to be logged");
  expect(logged).toEqual([{ level: "warn", msg: "Could not start a character's init script", fields: { user: "ada", error: `Error: ENOENT: no such file or directory, posix_spawn '${setpriv.path}'` } }]);
  expect(existsSync(join(home, "ran"))).toBe(false);
});

test("a user with no home, or no init script in it, starts nothing", async () => {
  const { config, log, logged } = daemon({ ada: "ada" });
  const lookups = spyOn(CharacterWorkspace.prototype, "user");
  ownUserAs("ada", undefined);
  characterInits(log)(config, ["ada"]);
  await until(() => lookups.mock.calls.length > 0, "the user to be looked up");
  await settled();
  expect(logged).toEqual([]);

  const home = tmp("home");
  ownUserAs("ada", home);
  const calls = spyOn(CharacterWorkspace.prototype, "call");
  characterInits(log)(config, ["ada"]);
  await until(() => calls.mock.calls.length > 0, "the init script to be looked for");
  await calls.mock.results[0]?.value;
  await settled();
  expect(logged).toEqual([]);
  expect(existsSync(join(home, ".init.log"))).toBe(false);
});
