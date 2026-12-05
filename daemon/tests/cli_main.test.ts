import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT } from "../src/cli/commands.ts";
import { registration } from "../src/cli/completion.ts";
import type { Fetch } from "../src/cli/connection.ts";
import { renderHelp } from "../src/cli/help.ts";
import { instancesPath } from "../src/cli/address.ts";
import { CLIENT_VERSION } from "../src/cli/skew.ts";
import type { CommandSpec, Invocation } from "../src/cli/spec.ts";
import { Reported, watchOutput } from "../src/cli/terminal.ts";
import { printVersion } from "../src/cli/version.ts";
import { daemonProgram } from "../src/daemon/main.ts";
import { shoreLog } from "../src/log.ts";
import { route, shoreMain } from "../src/main.ts";
import { APPLY_PATCH_FLAG, WORKSPACE_HELPER_FLAG } from "../src/tools/workspace_helper_flag.ts";
import { required } from "../src/util/required.ts";
import { captured, cliDaemon, cliHome, shore, type CliDaemon } from "./support/cli.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testRunRoot } from "./support/tmp.ts";

function keepingExitCode(): () => void {
  const before = process.exitCode;
  const listening = process.stdout.listeners("error");
  return () => {
    process.exitCode = before ?? 0;
    for (const listener of process.stdout.listeners("error")) {
      if (!listening.includes(listener)) process.stdout.off("error", listener);
    }
  };
}

describe("running a command line", () => {
  test("a usage mistake is named, with how the command is used, and exits 2", async () => {
    expect(await shore(["devices", "--bogus"], {})).toEqual({
      code: 2,
      stdout: "",
      stderr: "error: unexpected argument '--bogus' found\n\nUsage: shore devices [OPTIONS] [COMMAND]\n\nFor more information, try '--help'.\n",
    });
  });

  test("a value mistake is named without the usage, and exits 2", async () => {
    expect(await shore(["completions", "elvish"], {})).toEqual({
      code: 2,
      stdout: "",
      stderr: "error: invalid value 'elvish' for '<SHELL>'\n  [possible values: bash, fish, zsh]\n\nFor more information, try '--help'.\n",
    });
  });

  test("a global option may come after the command", async () => {
    const after = await shore(["completions", "fish", "--addr", "x", "-c", "ada", "--thread", "side"], {});
    expect(after).toMatchObject({ code: 0, stderr: "" });
    expect(after.stdout).toBe((await shore(["--addr", "x", "completions", "fish"], {})).stdout);
  });

  test("help asked for, or no command at all, prints help", async () => {
    const env = { SHORE_ADDR: "http://x" };
    expect(await shore(["--help"], env)).toEqual({ code: 0, stdout: renderHelp([ROOT], env), stderr: "" });
    expect(await shore([], env)).toEqual({ code: 0, stdout: renderHelp([ROOT], env), stderr: "" });
    expect((await shore(["devices", "-h"], env)).stdout).toStartWith("List what's signed in to the daemon");
  });

  test("a command that fails prints its error once and exits 1", async () => {
    const seen: Invocation[] = [];
    const root: CommandSpec = {
      ...ROOT,
      commands: [
        { name: "plain", about: "", run: async () => { throw new Error("it broke"); } },
        { name: "reported", about: "", run: async () => { throw new Reported("already said"); } },
        { name: "odd", about: "", run: async () => { throw "a string" as unknown as Error; } },
        { name: "fine", about: "", options: [{ long: "x", value: "X", help: "" }], run: async (invocation) => { seen.push(invocation); } },
      ],
    };
    expect(await shore(["plain"], {}, {}, root)).toEqual({ code: 1, stdout: "", stderr: "error: it broke\n" });
    expect(await shore(["reported"], {}, {}, root)).toEqual({ code: 1, stdout: "", stderr: "" });
    expect(await shore(["odd"], {}, {}, root)).toEqual({ code: 1, stdout: "", stderr: "error: a string\n" });
    expect(await shore(["-c", "ada", "--addr", "http://a", "fine", "--x", "1"], { SHORE_THREAD: "porch" }, {}, root)).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(await shore(["-t", "garden", "fine"], { SHORE_THREAD: "porch" }, {}, root)).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(seen.map((invocation) => [invocation.path.map((command) => command.name), Object.fromEntries(invocation.values), invocation.leading])).toEqual([
      [["shore", "fine"], { character: "ada", addr: "http://a", x: "1", thread: "porch" }, { character: "ada", thread: "porch", threadFromEnv: true, addr: "http://a" }],
      [["shore", "fine"], { thread: "garden" }, { character: undefined, thread: "garden", threadFromEnv: false, addr: undefined }],
    ]);
  });
});

describe("the version", () => {
  let daemon: CliDaemon;
  beforeAll(async () => {
    daemon = await cliDaemon();
  });
  afterAll(async () => {
    await daemon.stop();
  });

  test("names this client and the daemon it would connect to, without signing in", async () => {
    const home = { ...cliHome(), SHORE_ADDR: daemon.origin };
    for (const flag of ["--version", "-V"]) {
      expect(await shore([flag], home)).toEqual({ code: 0, stdout: `shore ${CLIENT_VERSION}\ndaemon ${CLIENT_VERSION} at ${daemon.origin}\n`, stderr: "" });
    }
    expect((await shore(["-V", "devices"], home)).stdout).toStartWith(`shore ${CLIENT_VERSION}\n`);
  });

  test("says when the daemon can't be found or reached", async () => {
    const home = cliHome();
    mkdirSync(required(home["SHORE_RUNTIME_DIR"]), { recursive: true });
    writeFileSync(instancesPath(home), JSON.stringify([{ addr: "http://127.0.0.1:1" }, { addr: "http://127.0.0.1:2" }]));
    expect((await shore(["--version"], home)).stdout).toBe(`shore ${CLIENT_VERSION}\ndaemon: not found (discovery error: 2 daemons are running (http://127.0.0.1:1, http://127.0.0.1:2); name one with --addr or SHORE_ADDR, or set default_address in client.toml)\n`);
    writeFileSync(instancesPath(home), JSON.stringify([{ addr: "http://127.0.0.1:1" }]));
    const unreachable = await shore(["--version"], home);
    expect(unreachable.code).toBe(0);
    expect(unreachable.stdout).toStartWith(`shore ${CLIENT_VERSION}\ndaemon: not reachable at http://127.0.0.1:1 (connection failed: nothing answered at http://127.0.0.1:1 (`);
  });

  test("says which side to upgrade when the versions differ", async () => {
    const invocation = (addr: string): Invocation & { terminal: ReturnType<typeof captured> } => ({
      path: [ROOT],
      values: new Map([["version", true]]),
      terminal: captured(cliHome()),
      leading: { character: undefined, thread: undefined, threadFromEnv: false, addr },
    });
    const answering = (version: string): Fetch => async () => new Response(null, { headers: { "shore-version": version } });
    const older = invocation("desk");
    const timeout = spyOn(AbortSignal, "timeout");
    try {
      await printVersion(older, answering("0.0.1"));
      expect(timeout.mock.calls).toEqual([[2000]]);
    } finally {
      timeout.mockRestore();
    }
    expect(older.terminal.stdout).toBe(`shore ${CLIENT_VERSION}\ndaemon 0.0.1 at desk\nThis client is ${CLIENT_VERSION} and the daemon is 0.0.1. Upgrade the daemon, or restart it if it has been upgraded.\n`);
    const newer = invocation("desk");
    await printVersion(newer, answering("999.0.0"));
    expect(newer.terminal.stdout).toBe(`shore ${CLIENT_VERSION}\ndaemon 999.0.0 at desk\nThis client is ${CLIENT_VERSION} and the daemon is 999.0.0. Upgrade the client.\n`);
    const stranger = invocation("desk");
    await printVersion(stranger, async () => new Response("hi"));
    expect(stranger.terminal.stdout).toBe(`shore ${CLIENT_VERSION}\ndaemon: not reachable at desk (protocol error: something answered at http://desk:7340, but it isn't a Shore daemon)\n`);
  });
});

describe("one program for the daemon and the CLI", () => {
  test("the daemon runs for the daemon command, or for its helper flags", () => {
    expect(route(["daemon"])).toEqual({ program: "daemon", argv: [] });
    expect(route(["daemon", "--config", "c", "--addr", "x"])).toEqual({ program: "daemon", argv: ["--config", "c", "--addr", "x"] });
    expect(route([WORKSPACE_HELPER_FLAG])).toEqual({ program: "daemon", argv: [WORKSPACE_HELPER_FLAG] });
    expect(route([APPLY_PATCH_FLAG, "/w"])).toEqual({ program: "daemon", argv: [APPLY_PATCH_FLAG, "/w"] });
  });

  test("anything else is the CLI: the daemon's help, the helper flags or daemon anywhere but first, and a bare --addr", () => {
    expect(route(["daemon", "--help"])).toEqual({ program: "cli", argv: ["daemon", "--help"] });
    expect(route(["daemon", "--config", "c", "-h"])).toEqual({ program: "cli", argv: ["daemon", "--config", "c", "-h"] });
    expect(route([])).toEqual({ program: "cli", argv: [] });
    expect(route(["--addr", "x"])).toEqual({ program: "cli", argv: ["--addr", "x"] });
    expect(route(["msg", "daemon"])).toEqual({ program: "cli", argv: ["msg", "daemon"] });
    expect(route(["x", APPLY_PATCH_FLAG])).toEqual({ program: "cli", argv: ["x", APPLY_PATCH_FLAG] });
    expect(route(["--help"])).toEqual({ program: "cli", argv: ["--help"] });
  });

  test("the CLI writes to the process's own output and sets its exit code", async () => {
    const restore = keepingExitCode();
    const out = spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await shoreMain(["completions", "fish"]);
      expect(out.mock.calls).toEqual([[registration("fish")]]);
      expect(process.exitCode).toBe(0);
      await shoreMain(["completions", "elvish"]);
      expect(process.exitCode).toBe(2);
      expect(String(err.mock.calls[0]?.[0])).toStartWith("error: invalid value 'elvish'");
    } finally {
      out.mockRestore();
      err.mockRestore();
      restore();
    }
  });

  test("run as a program, it takes its command line from the process's arguments", async () => {
    const ran = Bun.spawn([process.execPath, join(import.meta.dir, "..", "src", "main.ts"), "completions", "fish"], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [code, stdout, stderr] = await Promise.all([ran.exited, new Response(ran.stdout).text(), new Response(ran.stderr).text()]);
    expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: registration("fish"), stderr: "" });
  });

  test("the CLI prints the daemon's help, and refuses daemon after another option", async () => {
    const restore = keepingExitCode();
    const out = spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await shoreMain(["daemon", "--help"]);
      expect(process.exitCode).toBe(0);
      expect(String(out.mock.calls[0]?.[0])).toStartWith("Run the daemon in the foreground\n\nThis is what the systemd service");
      await shoreMain(["-c", "ada", "daemon"]);
      expect(process.exitCode).toBe(1);
      expect(err.mock.calls).toEqual([["error: `shore daemon` must come first, before any other option\n"]]);
    } finally {
      out.mockRestore();
      err.mockRestore();
      restore();
    }
  });

  test("output the CLI can't write fails the run, unless whoever read it just stopped", async () => {
    const restore = keepingExitCode();
    const out = spyOn(process.stdout, "write").mockImplementation(() => {
      process.stdout.emit("error", Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }));
      return true;
    });
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await shoreMain(["completions", "fish"]);
      expect(process.exitCode).toBe(1);
      expect(err.mock.calls).toEqual([["error: ENOSPC: no space left on device, write\n"]]);
    } finally {
      out.mockRestore();
      err.mockRestore();
      restore();
    }
  });

  test("a broken pipe is quiet, and only the first other failure is said", () => {
    const restore = keepingExitCode();
    try {
      const stream = new EventEmitter();
      const terminal = captured({});
      const failed = watchOutput(stream, terminal);
      process.exitCode = 0;
      stream.emit("error", Object.assign(new Error("EPIPE: broken pipe, write"), { code: "EPIPE" }));
      expect([failed(), process.exitCode, terminal.stderr]).toEqual([false, 0, ""]);
      stream.emit("error", Object.assign(new Error("EIO: i/o error, write"), { code: "EIO" }));
      stream.emit("error", Object.assign(new Error("ENOSPC: no space"), { code: "ENOSPC" }));
      expect([failed(), process.exitCode, terminal.stderr]).toEqual([true, 1, "error: EIO: i/o error, write\n"]);
    } finally {
      restore();
    }
  });

  test("the daemon program applies a patch read from stdin when given its flag", async () => {
    const workspace = mkdtempSync(join(testRunRoot(), "entry-patch-"));
    const input = spyOn(Bun.stdin, "text").mockResolvedValue("*** Begin Patch\n*** Add File: made.txt\n+hi\n*** End Patch");
    const out = spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    const restore = keepingExitCode();
    try {
      process.exitCode = 0;
      await shoreMain([APPLY_PATCH_FLAG, workspace]);
      expect(readFileSync(join(workspace, "made.txt"), "utf8")).toBe("hi\n");
      expect(out.mock.calls).toEqual([["Success. Updated the following files:\nA made.txt\n"]]);
      expect([err.mock.calls, process.exitCode]).toEqual([[], 0]);
    } finally {
      input.mockRestore();
      out.mockRestore();
      err.mockRestore();
      restore();
    }
  });

  test("the daemon command passes the rest of the line to the daemon", async () => {
    const lines: string[] = [];
    const said = spyOn(shoreLog, "error").mockImplementation((line: unknown) => { lines.push(String(line)); });
    const exit = spyOn(process, "exit").mockImplementation(() => { throw new Error("exited"); });
    try {
      expect((await rejectionOf(shoreMain(["daemon", "--bogus"])) as Error).message).toBe("exited");
      expect((await rejectionOf(daemonProgram(["--bogus"])) as Error).message).toBe("exited");
      expect(lines.length).toBeGreaterThan(0);
      expect(new Set(lines).size).toBe(1);
      expect(lines[0]).toContain("--bogus");
      expect(exit.mock.calls.every((call) => call[0] === 1)).toBe(true);
    } finally {
      said.mockRestore();
      exit.mockRestore();
    }
  });
});
