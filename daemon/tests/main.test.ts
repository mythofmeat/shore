import { expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";

import { shoreLog } from "../src/log.ts";
import { WORKSPACE_HELPER_FLAG } from "../src/tools/workspace_helper_flag.ts";
import { setTestEnv } from "./support/env.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

const EXIT_AFTER_MS = 10_000;

function catchingTheExitTimer(): () => void {
  const set = spyOn(globalThis, "setTimeout");
  return () => {
    for (const [index, call] of set.mock.calls.entries()) {
      if (call[1] === EXIT_AFTER_MS) clearTimeout(set.mock.results[index]?.value as ReturnType<typeof setTimeout>);
    }
    set.mockRestore();
  };
}

function givenArgv(argv: readonly string[]): () => void {
  const saved = process.argv;
  process.argv = [saved[0] ?? "bun", "main.ts", ...argv];
  return () => {
    process.argv = saved;
  };
}

test("the daemon program runs the daemon until it is signalled", { timeout: 60_000 }, async () => {
  const root = await mkdtemp(testTmp("shore-main-"));
  const configPath = join(root, "config", "shore.toml");
  await mkdir(join(root, "config", "characters", "ada", "workspace"), { recursive: true });
  await writeFile(configPath, "");
  for (const [name, dir] of [["XDG_CONFIG_HOME", "xdg-config"], ["XDG_DATA_HOME", "data"], ["XDG_CACHE_HOME", "cache"], ["XDG_RUNTIME_DIR", "runtime"]] as const) setTestEnv(name, join(root, dir));
  setTestEnv("HOME", root);
  const lines: string[] = [];
  const said = spyOn(shoreLog, "error").mockImplementation((line: unknown) => { lines.push(String(line)); });
  const exit = spyOn(process, "exit").mockImplementation(() => { throw new Error("the daemon program tried to exit"); });
  const restoreArgv = givenArgv(["--config", configPath, "--addr", "127.0.0.1:0"]);
  let releaseExitTimer = (): void => {};
  try {
    let finished = false;
    const running = import("../src/daemon/main.ts").finally(() => { finished = true; });
    await until(() => lines.some((line) => line.startsWith("INFO Listening ")) || finished, "the daemon to listen", 30_000);
    restoreArgv();
    expect(finished, lines.join("\n")).toBe(false);
    releaseExitTimer = catchingTheExitTimer();
    process.emit("SIGINT");
    await running;
    expect(lines).toContain("INFO Daemon shut down cleanly");
  } finally {
    restoreArgv();
    releaseExitTimer();
    said.mockRestore();
    exit.mockRestore();
  }
});

test("the daemon program serves the workspace helper on its standard streams when asked to", async () => {
  const stdin = Object.getOwnPropertyDescriptor(process, "stdin");
  const write = Object.getOwnPropertyDescriptor(process.stdout, "write");
  const log = console.log;
  const info = console.info;
  const written: string[] = [];
  Object.defineProperty(process, "stdin", { value: Readable.from([`${JSON.stringify({ id: 1, op: "no_such_op", args: {} })}\n`]), configurable: true });
  process.stdout.write = (chunk: string | Uint8Array) => {
    written.push(String(chunk));
    return true;
  };
  let quieted = false;
  const restoreArgv = givenArgv([WORKSPACE_HELPER_FLAG]);
  const helperEntry: string = "../src/daemon/main.ts?workspace-helper";
  try {
    await import(helperEntry);
    quieted = console.log === console.error && console.info === console.error;
  } finally {
    restoreArgv();
    if (write === undefined) Reflect.deleteProperty(process.stdout, "write");
    else Object.defineProperty(process.stdout, "write", write);
    if (stdin !== undefined) Object.defineProperty(process, "stdin", stdin);
    console.log = log;
    console.info = info;
  }
  expect(quieted).toBe(true);
  expect(written.map((line) => JSON.parse(line) as unknown)).toEqual([{ id: 1, error: { name: "NotImplemented", message: "no_such_op: not yet implemented", tool: "no_such_op" } }]);
});
