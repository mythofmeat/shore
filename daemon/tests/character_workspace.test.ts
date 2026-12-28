import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { runtimeDir } from "../src/config/dirs.ts";

import { shoreLog } from "../src/log.ts";
import * as users from "../src/tools/character_user.ts";
import { CharacterWorkspace, closeWorkspaceHelpers, SHELL_LINE_KILL_AFTER_SECS, type CharacterTools, type ShellLine, type ShellLineOptions } from "../src/tools/character_workspace.ts";
import { required } from "../src/util/required.ts";
import { restoreTestEnv, setTestEnv, unsetTestEnv } from "./support/env.ts";
import {
  CAN_SWITCH_USERS, CANNOT_KILL, daemonCapabilities, NO_CAPABILITIES, ownUserAs, standInSetpriv, WITH_AMBIENT,
} from "./support/stand_in_user.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

afterEach(() => {
  closeWorkspaceHelpers();
  mock.restore();
  restoreTestEnv();
});

async function tmp(name: string): Promise<string> {
  return await mkdtemp(testTmp(`character-workspace-${name}-`));
}

function toolsAs(user: string | undefined, noNewPrivs = true): CharacterTools {
  return { user, passEnv: [], noNewPrivs, checkLimitMs: 60_000 };
}

function fewSettings(): string {
  for (const name of Object.keys(process.env)) if (/^(?:HOME|USER|LOGNAME|SHELL|LANG|LANGUAGE|TZ|LC_\w+)$/.test(name)) unsetTestEnv(name);
  setTestEnv("PATH", "/usr/bin:/bin");
  return `XDG_RUNTIME_DIR=${process.env["XDG_RUNTIME_DIR"] ?? ""}`;
}

function launcherOf(line: string): string {
  const file = required(line.split(" ")[1]);
  expect(line.startsWith(`/bin/sh ${file} `)).toBe(true);
  expect(dirname(file)).toBe(join(runtimeDir(), "shell-lines"));
  return file;
}

async function launched(shell: ShellLine | undefined): Promise<string> {
  const { line } = required(shell);
  const [removal, run = "", rest] = (await readFile(launcherOf(line), "utf8")).split("\n");
  expect([removal, rest]).toEqual(['rm -f -- "$0"', ""]);
  expect(run.startsWith("exec ") && run.endsWith(' "$@"')).toBe(true);
  return `${run.slice("exec ".length, -' "$@"'.length)} ${line.split(" ").slice(2).join(" ")}`;
}

function running(pid: number): boolean {
  const state = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)]).stdout.toString().trim();
  return state !== "" && !state.startsWith("Z");
}

function groupOf(pid: number): number {
  return Number(Bun.spawnSync(["ps", "-o", "pgid=", "-p", String(pid)]).stdout.toString().trim());
}

describe("a character's workspace without a user of its own", () => {
  test("runs commands directly, with the changes asked for made to their environment", async () => {
    daemonCapabilities(NO_CAPABILITIES);
    const setpriv = standInSetpriv(await tmp("bin"));
    setTestEnv("SHORE_PROBE", "inherited");
    const workspace = new CharacterWorkspace(await tmp("dir"));
    const output = await workspace.run("sh", ["-c", "printf '%s|%s' \"${SHORE_PROBE-unset}\" \"${SHORE_EXTRA-unset}\""], { env: { SHORE_PROBE: undefined, SHORE_EXTRA: "added" } });
    expect(output.stdout).toBe("unset|added");
    expect(setpriv.runs()).toEqual([]);
  });

  test("gives a command who and where the daemon's user is, the locale and what its config names, and nothing else the daemon holds", async () => {
    daemonCapabilities(NO_CAPABILITIES);
    const held = { PATH: "/usr/bin:/bin", HOME: "/home/peggy", USER: "peggy", LOGNAME: "peggy", SHELL: "/bin/zsh", XDG_RUNTIME_DIR: "/run/user/1000", LANG: "de_DE.UTF-8", LANGUAGE: "de", LC_TIME: "C", TZ: "UTC", SHORE_NAMED_PROBE: "named" };
    for (const [name, value] of Object.entries({ ...held, OPENROUTER_API_KEY: "sk-980", GIT_DIR: "/outer/.git" })) setTestEnv(name, value);
    const workspace = new CharacterWorkspace(await tmp("dir"), { ...toolsAs(undefined), passEnv: ["SHORE_NAMED_PROBE", "SHORE_ABSENT_PROBE"] });
    const settings = (text: string): Record<string, string> => Object.fromEntries(text.trim().split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)] as const).filter(([name]) => !["PWD", "SHLVL"].includes(name)));
    expect(settings((await workspace.run("env", [])).stdout)).toEqual(held);
    const wrapped = async (options: ShellLineOptions) => settings(Bun.spawnSync(["bash", "-c", `exec env -i ${required(await workspace.shellLine("env", [], options)).line}`]).stdout.toString());
    expect(await wrapped({ carried: true, env: { SHORE_EXTRA: "added" } })).toEqual({ ...held, SHORE_EXTRA: "added" });
    expect(await wrapped({ env: { SHORE_EXTRA: "added" } })).toEqual({ SHORE_NAMED_PROBE: "named" });
  });

  test("puts a folder first on the PATH, or makes it the whole PATH when there is none", async () => {
    daemonCapabilities(NO_CAPABILITIES);
    standInSetpriv(await tmp("bin"));
    const workspace = new CharacterWorkspace(await tmp("dir"));
    const path = async (env: Record<string, string | undefined>) => (await workspace.run("/bin/sh", ["-c", "printf '%s' \"$PATH\""], { env, pathFirst: "/launcher" })).stdout;
    expect(await path({ PATH: "/usr/bin" })).toBe("/launcher:/usr/bin");
    expect(await path({ PATH: "" })).toBe("/launcher");
    expect(await path({ PATH: undefined })).toBe("/launcher");
  });

  test("drops the daemon's ambient capabilities from the commands it runs", async () => {
    daemonCapabilities(WITH_AMBIENT);
    const setpriv = standInSetpriv(await tmp("bin"));
    const workspace = new CharacterWorkspace(await tmp("dir"));
    expect((await workspace.run("sh", ["-c", "echo hi"])).stdout).toBe("hi\n");
    expect(setpriv.runs().map((run) => run.args)).toEqual([["--inh-caps=-all", "--ambient-caps=-all", "--", "sh", "-c", "echo hi"]]);
  });

  test("leaves another program's shell command alone, unless it must drop the daemon's ambient capabilities from it", async () => {
    daemonCapabilities(NO_CAPABILITIES);
    const setpriv = standInSetpriv(await tmp("bin"));
    const workspace = new CharacterWorkspace(await tmp("dir"));
    expect(await workspace.shellLine("bash", ["-c", "echo hi"])).toBeUndefined();
    daemonCapabilities(WITH_AMBIENT);
    const { line } = required(await workspace.shellLine("bash", ["-c", "echo \"it's\""]));
    const file = launcherOf(line);
    expect(line).toBe(`/bin/sh ${file} bash -c 'echo "it'\\''s"'`);
    expect(await readFile(file, "utf8")).toBe(`rm -f -- "$0"\nexec ${setpriv.path} --inh-caps=-all --ambient-caps=-all -- "$@"\n`);
    expect(Bun.spawnSync(["bash", "-c", line]).stdout.toString()).toBe("it's\n");
  });

  test("writes a command line whose settings, for a process that will not have them, and time limit are in the file it starts with, not in the line", async () => {
    daemonCapabilities(NO_CAPABILITIES);
    const own = fewSettings();
    const workspace = new CharacterWorkspace(await tmp("dir"));
    const env = { SHORE_EXTRA: "it's added", PWD: undefined };
    const script = "echo \"$SHORE_EXTRA|$PATH\"";
    const carried = required(await workspace.shellLine("bash", ["-c", script], { carried: true, env, pathFirst: "/launcher" }));
    expect(carried.line).toBe(`/bin/sh ${launcherOf(carried.line)} bash -c 'echo "$SHORE_EXTRA|$PATH"'`);
    expect(await launched(carried)).toBe(`env PATH=/launcher:/usr/bin:/bin ${own} 'SHORE_EXTRA=it'\\''s added' bash -c 'echo "$SHORE_EXTRA|$PATH"'`);
    expect(Bun.spawnSync(["bash", "-c", carried.line], { env: { PATH: "/usr/bin:/bin" } }).stdout.toString()).toBe("it's added|/launcher:/usr/bin:/bin\n");
    expect(await launched(await workspace.shellLine("bash", ["-c", "true"], { carried: true }))).toBe(`env PATH=/usr/bin:/bin ${own} bash -c true`);
    expect(await workspace.shellLine("bash", ["-c", "true"], { carried: false, env, pathFirst: "/launcher" })).toBeUndefined();
    expect(await workspace.shellLine("bash", ["-c", "true"], { env, pathFirst: "/launcher" })).toBeUndefined();

    expect(await launched(await workspace.shellLine("bash", ["-c", "true"], { limitMs: 1_001 }))).toBe("timeout --kill-after=5 2 bash -c true");
    expect(await launched(await workspace.shellLine("true", [], { limitMs: 1_000, carried: true, env: { SHORE_EXTRA: "added" } }))).toBe(`env PATH=/usr/bin:/bin ${own} SHORE_EXTRA=added timeout --kill-after=5 1 true`);
    expect(await launched(await workspace.shellLine("bash", ["-c", "true"], { limitMs: 20_000, carried: true }))).toBe(`env PATH=/usr/bin:/bin ${own} timeout --kill-after=5 20 bash -c true`);
    const limited = required(await workspace.shellLine("bash", ["-c", "sleep 30; echo late"], { limitMs: 300 })).line;
    const stopped = Bun.spawnSync(["bash", "-c", limited], { env: { PATH: "/usr/bin:/bin" } });
    expect([stopped.exitCode, stopped.stdout.toString()]).toEqual([124, ""]);
    expect(SHELL_LINE_KILL_AFTER_SECS).toBe(5);
  });

  test("puts the dropping of the daemon's capabilities first in a command line, before the settings it carries and the time limit", async () => {
    daemonCapabilities(WITH_AMBIENT);
    const own = fewSettings();
    const setpriv = standInSetpriv(await tmp("bin"));
    const workspace = new CharacterWorkspace(await tmp("dir"));
    const shell = await workspace.shellLine("bash", ["-c", "echo \"$SHORE_EXTRA\""], { carried: true, env: { SHORE_EXTRA: "added" }, limitMs: 5_000 });
    expect(await launched(shell)).toBe(`${setpriv.path} --inh-caps=-all --ambient-caps=-all -- env PATH=${process.env["PATH"] ?? ""} ${own} SHORE_EXTRA=added timeout --kill-after=5 5 bash -c 'echo "$SHORE_EXTRA"'`);
    expect(Bun.spawnSync(["bash", "-c", required(shell).line]).stdout.toString()).toBe("added\n");
  });

  test("starts detached commands in a process group of their own, and doesn't wait for them to exit", async () => {
    const workspace = new CharacterWorkspace(await tmp("dir"));
    const child = await workspace.detach("sleep", ["30"]);
    const pid = child.pid ?? 0;
    try {
      expect(groupOf(pid)).toBe(pid);
    } finally {
      process.kill(pid);
    }
    const script = [
      `import { CharacterWorkspace } from ${JSON.stringify(join(import.meta.dir, "..", "src", "tools", "character_workspace.ts"))};`,
      `const child = await new CharacterWorkspace(${JSON.stringify(workspace.dir)}).detach("sleep", ["5"]);`,
      `console.log(child.pid);`,
      `setTimeout(() => console.log("still running"), 3_000).unref();`,
    ].join("\n");
    const daemon = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
    expect(await daemon.exited).toBe(0);
    const [sleeper = "", ...rest] = (await new Response(daemon.stdout).text()).trim().split("\n");
    process.kill(Number(sleeper));
    expect(rest).toEqual([]);
  });
});

describe("a character's workspace with a user of its own", () => {
  test("is refused when the daemon cannot switch to that user, saying why", async () => {
    daemonCapabilities(NO_CAPABILITIES);
    const user = ownUserAs("ada", await tmp("home"));
    const workspace = new CharacterWorkspace(await tmp("dir"), toolsAs("ada"));
    const refused = await workspace.user().then(() => undefined, (error: unknown) => error);
    expect(refused).toBeInstanceOf(users.CharacterUserError);
    expect((refused as Error).message).toBe(required(users.switchUserProblem(user, NO_CAPABILITIES)));
  });

  test("gives the user it runs as, warning once if the daemon could not stop that user's commands", async () => {
    const warn = spyOn(shoreLog, "warn").mockImplementation(() => {});
    daemonCapabilities(CAN_SWITCH_USERS);
    const user = ownUserAs("ada", await tmp("home"));
    const workspace = new CharacterWorkspace(await tmp("dir"), toolsAs("ada"));
    expect(await workspace.user()).toEqual(user);
    expect(warn.mock.calls).toEqual([]);
    daemonCapabilities(CANNOT_KILL);
    expect(await workspace.user()).toEqual(user);
    expect(await workspace.user()).toEqual(user);
    expect(warn.mock.calls).toEqual([["shore: tools run as ada, but the daemon lacks CAP_KILL, so timeouts and cancellation cannot stop the character's commands"]]);
  });

  test("warns when it may raise privileges but the daemon itself runs with no_new_privs", async () => {
    const warn = spyOn(shoreLog, "warn").mockImplementation(() => {});
    daemonCapabilities(CAN_SWITCH_USERS);
    spyOn(users, "runsWithNoNewPrivs").mockReturnValue(true);
    ownUserAs("bea", await tmp("home"));
    await new CharacterWorkspace(await tmp("dir"), toolsAs("bea", false)).user();
    expect(warn.mock.calls).toEqual([["shore: tools run as bea may raise privileges (tools.no_new_privs = false), but the daemon itself runs with no_new_privs, so they cannot"]]);
  });

  test.skipIf(process.platform !== "linux")("runs commands through setpriv as that user, in the user's home unless told otherwise", async () => {
    daemonCapabilities(CAN_SWITCH_USERS);
    const setpriv = standInSetpriv(await tmp("bin"));
    const home = await tmp("home");
    const user = ownUserAs("ada", home);
    const elsewhere = await tmp("elsewhere");
    const workspace = new CharacterWorkspace(await tmp("dir"), toolsAs("ada"));
    expect((await workspace.run("pwd", [])).stdout).toBe(`${home}\n`);
    expect((await workspace.run("pwd", [], { cwd: elsewhere })).stdout).toBe(`${elsewhere}\n`);
    const identity = [`--reuid=${String(user.uid)}`, `--regid=${String(user.gid)}`, "--init-groups", "--no-new-privs", "--inh-caps=-all", "--ambient-caps=-all", "--", "env"];
    expect(setpriv.runs().map((run) => run.args)).toEqual([
      [...identity, `--chdir=${home}`, "--", "pwd"],
      [...identity, `--chdir=${elsewhere}`, "--", "pwd"],
    ]);
  });

  test.skipIf(process.platform !== "linux")("wraps another program's shell command to run as that user, where that shell is, with that user's environment and the changes asked for", async () => {
    daemonCapabilities(CAN_SWITCH_USERS);
    const setpriv = standInSetpriv(await tmp("bin"));
    const user = ownUserAs("ada", await tmp("home"));
    setTestEnv("SHORE_PROBE", "inherited");
    const elsewhere = await tmp("elsewhere");
    const workspace = new CharacterWorkspace(await tmp("dir"), toolsAs("ada"));
    const { line } = required(await workspace.shellLine("bash", ["-c", "pwd; echo \"${SHORE_PROBE-unset} $SHORE_EXTRA\"; echo \"$PATH\""], { env: { SHORE_EXTRA: "added" }, pathFirst: "/launcher" }));
    const ran = Bun.spawnSync(["bash", "-c", line], { cwd: elsewhere });
    const [where, values, path = ""] = ran.stdout.toString().split("\n");
    expect([where, values]).toEqual([elsewhere, "unset added"]);
    expect(path.startsWith("/launcher:")).toBe(true);
    const identity = [`--reuid=${String(user.uid)}`, `--regid=${String(user.gid)}`, "--init-groups", "--no-new-privs", "--inh-caps=-all", "--ambient-caps=-all", "--", "env", "-i"];
    expect(setpriv.runs().map((run) => run.args.slice(0, identity.length + 1))).toEqual([[...identity, `--chdir=${elsewhere}`]]);
  });

  test("writes a command line for that user that stops the command after a time limit, under the user's own settings, whether or not it is asked to carry them", async () => {
    daemonCapabilities(CAN_SWITCH_USERS);
    const setpriv = standInSetpriv(await tmp("bin"));
    ownUserAs("ada", await tmp("home"));
    const workspace = new CharacterWorkspace(await tmp("dir"), toolsAs("ada"));
    const script = "echo \"$SHORE_EXTRA\"; sleep 30; echo late";
    const shell = required(await workspace.shellLine("bash", ["-c", script], { carried: true, env: { SHORE_EXTRA: "added" }, limitMs: 300 }));
    const line = await launched(shell);
    expect(line).toContain(` SHORE_EXTRA=added timeout --kill-after=5 1 bash -c '${script}'`);
    expect(line.startsWith(`${setpriv.path} --reuid=`)).toBe(true);
    expect(line.split(" env -i \"--chdir=$PWD\" ")).toHaveLength(2);
    expect(await launched(await workspace.shellLine("bash", ["-c", script], { env: { SHORE_EXTRA: "added" }, limitMs: 300 }))).toBe(line);
    const stopped = Bun.spawnSync(["bash", "-c", shell.line]);
    expect([stopped.exitCode, stopped.stdout.toString()]).toEqual([124, "added\n"]);
    const unlimited = await launched(await workspace.shellLine("bash", ["-c", "true"], { carried: true }));
    expect(unlimited).not.toContain("timeout");
    expect(unlimited.endsWith(" bash -c true")).toBe(true);
  });

  test.skipIf(process.platform !== "linux")("keeps that user's settings, the secrets passed to it above all, out of the command line: they are in a file only the daemon can read, which the command removes as it starts and which is dropped when it never runs", async () => {
    daemonCapabilities(CAN_SWITCH_USERS);
    standInSetpriv(await tmp("bin"));
    ownUserAs("ada", await tmp("home"));
    setTestEnv("SHORE_SECRET_PROBE", "s3cret-980");
    const workspace = new CharacterWorkspace(await tmp("dir"), { ...toolsAs("ada"), passEnv: ["SHORE_SECRET_PROBE"] });
    const shell = required(await workspace.shellLine("bash", ["-c", "echo \"$SHORE_SECRET_PROBE $SHORE_TURN\""], { env: { SHORE_TURN: "turn-980" }, limitMs: 5_000 }));
    expect(shell.line).toBe(`/bin/sh ${launcherOf(shell.line)} bash -c 'echo "$SHORE_SECRET_PROBE $SHORE_TURN"'`);
    const file = launcherOf(shell.line);
    expect([(await stat(file)).mode & 0o777, (await stat(dirname(file))).mode & 0o777]).toEqual([0o600, 0o700]);
    const launcher = await readFile(file, "utf8");
    expect([launcher.includes(" SHORE_SECRET_PROBE=s3cret-980 "), launcher.includes(" SHORE_TURN=turn-980 timeout ")]).toEqual([true, true]);
    expect(Bun.spawnSync(["bash", "-c", shell.line]).stdout.toString()).toBe("s3cret-980 turn-980\n");
    expect(existsSync(file)).toBe(false);
    shell.drop();
    const unused = required(await workspace.shellLine("bash", ["-c", "true"]));
    expect(existsSync(launcherOf(unused.line))).toBe(true);
    unused.drop();
    expect(existsSync(launcherOf(unused.line))).toBe(false);
  });

  test("does its file operations in one helper started as that user, until the helpers are closed", async () => {
    daemonCapabilities(CAN_SWITCH_USERS);
    const setpriv = standInSetpriv(await tmp("bin"));
    const user = ownUserAs("ada", await tmp("home"));
    const dir = await tmp("dir");
    await mkdir(join(dir, "notes"));
    await writeFile(join(dir, "a.md"), "");
    const workspace = new CharacterWorkspace(dir, toolsAs("ada"));
    expect(await workspace.call("exists", { paths: [join(dir, "a.md"), join(dir, "gone.md")] })).toEqual([true, false]);
    expect(await workspace.call("entries", { path: dir })).toEqual(["a.md", "notes"]);
    const [first] = setpriv.runs();
    expect(setpriv.runs()).toHaveLength(1);
    expect(first?.args.slice(0, 7)).toEqual([`--reuid=${String(user.uid)}`, `--regid=${String(user.gid)}`, "--init-groups", "--no-new-privs", "--inh-caps=-all", "--ambient-caps=-all", "--"]);
    closeWorkspaceHelpers();
    expect(await workspace.call("exists", { paths: [dir] })).toEqual([true]);
    expect(setpriv.runs()).toHaveLength(2);
    await until(() => !running(first?.pid ?? 0), "the closed helper to exit");
  });
});
