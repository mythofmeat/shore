import { afterEach, beforeEach, describe, expect, jest, spyOn, test, type Mock } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";

import { shoreLog } from "../src/log.ts";
import { NotImplemented, ToolIoError } from "../src/tools/errors.ts";
import { helperCommand, WorkspaceHelper, type HelperLaunch } from "../src/tools/workspace_helper.ts";
import { serveWorkspaceHelper } from "../src/tools/workspace_helper_server.ts";
import { encodeError, WORKSPACE_OPS } from "../src/tools/workspace_ops.ts";
import { required } from "../src/util/required.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

const STAND_IN = join(import.meta.dir, "support", "stand_in_helper.ts");
const STAND_IN_LAUNCH: HelperLaunch = { command: process.execPath, args: [STAND_IN], env: process.env };
const started: WorkspaceHelper[] = [];
let warn: Mock<typeof shoreLog.warn>;

interface Echo {
  request: unknown;
  pid: number;
}

beforeEach(() => {
  warn = spyOn(shoreLog, "warn").mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
  for (const helper of started.splice(0)) helper.close();
  warn.mockRestore();
});

function helperFor(launch: () => Promise<HelperLaunch>): WorkspaceHelper {
  const helper = new WorkspaceHelper("Ada", launch);
  started.push(helper);
  return helper;
}

function standIn(): WorkspaceHelper {
  return helperFor(() => Promise.resolve(STAND_IN_LAUNCH));
}

async function settled<T>(call: Promise<T>): Promise<() => T> {
  let outcome: (() => T) | undefined;
  void outcomeOf(call).then((known) => {
    outcome = known;
  });
  await until(() => outcome !== undefined, "the call to settle");
  return required(outcome);
}

async function answered<T>(call: Promise<T>): Promise<T> {
  return (await settled(call))();
}

async function refused(call: Promise<unknown>): Promise<unknown> {
  const outcome = await settled(call);
  return await rejectionOf(Promise.resolve().then(outcome));
}

async function echo(helper: WorkspaceHelper, args: unknown = {}, signal?: AbortSignal): Promise<Echo> {
  return await answered(helper.call("echo", args, signal)) as Echo;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function running(pid: number): boolean {
  const state = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)]).stdout.toString().trim();
  return state !== "" && !state.startsWith("Z");
}

describe("a workspace helper", () => {
  test("the daemon's own entry point serves workspace operations when started as the helper", async () => {
    expect(helperCommand(true)).toEqual([process.execPath, "--workspace-helper"]);
    expect(helperCommand(true, "--apply-patch")).toEqual([process.execPath, "--apply-patch"]);
    const [command = "", ...args] = helperCommand(false);
    const helper = helperFor(() => Promise.resolve({ command, args, env: process.env }));
    const dir = await mkdtemp(testTmp("workspace-helper-"));
    expect(await answered(helper.call("exists", { paths: [dir, join(dir, "gone")] }))).toEqual([true, false]);
    const unknown = await refused(helper.call("format", {}));
    expect(unknown).toBeInstanceOf(NotImplemented);
    expect(messageOf(unknown)).toBe("format: not yet implemented");
  });

  test("numbers its requests from one and sends each, with its op and arguments, to the one process it started", async () => {
    const helper = standIn();
    expect(helper.pid).toBeUndefined();
    const first = await echo(helper, { n: 1 });
    const second = await echo(helper, { n: 2 });
    expect(helper.pid).toBeNumber();
    expect(first).toEqual({ request: { id: 1, op: "echo", args: { n: 1 } }, pid: required(helper.pid) });
    expect(second).toEqual({ request: { id: 2, op: "echo", args: { n: 2 } }, pid: required(helper.pid) });
  });

  test("calls made together start one helper between them", async () => {
    let launches = 0;
    const helper = helperFor(() => {
      launches += 1;
      return Promise.resolve(STAND_IN_LAUNCH);
    });
    const [first, second] = await Promise.all([echo(helper), echo(helper)]);
    expect(first.pid).toBe(second.pid);
    expect(launches).toBe(1);
  });

  test("an operation that fails comes back as the error the helper sent, with its type, name and code", async () => {
    const helper = standIn();
    const io = await refused(helper.call("fail", { error: { name: "ToolIoError", message: "io: disk on fire", code: "EIO", reason: "disk on fire" } }));
    expect(io).toBeInstanceOf(ToolIoError);
    expect(io).toMatchObject({ name: "ToolIoError", message: "io: disk on fire", code: "EIO" });
    const odd = await refused(helper.call("fail", { error: { name: "OddError", message: "odd" } }));
    expect(odd).toBeInstanceOf(Error);
    expect(odd).not.toBeInstanceOf(ToolIoError);
    expect(odd).toMatchObject({ name: "OddError", message: "odd" });
    expect(Object.hasOwn(odd as object, "code")).toBe(false);
  });

  test("blank lines are passed over, other lines that aren't replies are logged, and replies to calls never made are dropped", async () => {
    const helper = standIn();
    expect(await answered(helper.call("noise", {}))).toBe("heard");
    expect(warn.mock.calls).toEqual([["shore: workspace helper for Ada wrote a line that is not a reply: not a reply"]]);
  });

  test("a helper that stops fails its calls saying how, with the last twenty lines it wrote to stderr, and the next call starts another", async () => {
    const helper = standIn();
    const lines = Array.from({ length: 25 }, (_, index) => `complaint ${String(index + 1)}`);
    const many = await refused(helper.call("exit", { code: 3, lines }));
    expect(messageOf(many)).toBe(`the workspace helper for Ada stopped (exit code 3): ${lines.slice(5).join("\n")}`);
    expect(helper.pid).toBeUndefined();
    const one = await refused(helper.call("exit", { code: 4, lines: ["only this"] }));
    expect(messageOf(one)).toBe("the workspace helper for Ada stopped (exit code 4): only this");
    const quiet = await refused(helper.call("exit", { code: 5 }));
    expect(messageOf(quiet)).toBe("the workspace helper for Ada stopped (exit code 5)");
    expect((await echo(helper)).pid).toBe(required(helper.pid));
  });

  test("a helper that cannot be started fails the call, and the next call tries again", async () => {
    let launch: HelperLaunch = { command: join(await mkdtemp(testTmp("workspace-helper-")), "missing"), args: [], env: process.env };
    const helper = helperFor(() => Promise.resolve(launch));
    expect(messageOf(await refused(helper.call("echo", {})))).toBe("the workspace helper for Ada stopped before it could echo");
    launch = STAND_IN_LAUNCH;
    expect((await echo(helper)).request).toEqual({ id: 1, op: "echo", args: {} });
  });

  test("a call whose signal is already aborted fails with its reason before any helper starts", async () => {
    const helper = standIn();
    const controller = new AbortController();
    const reason = new Error("never mind");
    controller.abort(reason);
    expect(await refused(helper.call("echo", {}, controller.signal))).toBe(reason);
    expect(helper.pid).toBeUndefined();
  });

  test("a call aborted while its helper starts is never sent", async () => {
    const controller = new AbortController();
    const reason = new Error("changed my mind");
    const helper = helperFor(() => {
      controller.abort(reason);
      return Promise.resolve(STAND_IN_LAUNCH);
    });
    expect(await refused(helper.call("echo", {}, controller.signal))).toBe(reason);
    expect(await answered(helper.call("received", {}))).toEqual([{ id: 1, op: "received", args: {} }]);
  });

  test("aborting a call asks the helper to stop that request, and the call fails with the abort's reason", async () => {
    const helper = standIn();
    const { pid } = await echo(helper);
    const controller = new AbortController();
    const reason = new Error("stop that");
    const held = helper.call("hold", { n: 1 }, controller.signal);
    await echo(helper);
    controller.abort(reason);
    expect(await refused(held)).toBe(reason);
    expect(await answered(helper.call("received", {}))).toEqual([
      { id: 1, op: "echo", args: {} },
      { id: 2, op: "hold", args: { n: 1 } },
      { id: 3, op: "echo", args: {} },
      { cancel: 2 },
      { id: 4, op: "received", args: {} },
    ]);
    expect(helper.pid).toBe(pid);
  });

  test("a helper that ignores an abort for five seconds is killed, with what it started", async () => {
    const helper = standIn();
    const grandchild = await answered(helper.call("grandchild", {})) as number;
    try {
      const controller = new AbortController();
      const reason = new Error("too slow");
      const ignored = helper.call("ignore", {}, controller.signal);
      await echo(helper);
      jest.useFakeTimers();
      controller.abort(reason);
      jest.advanceTimersByTime(5_000);
      jest.useRealTimers();
      expect(await refused(ignored)).toBe(reason);
      await until(() => !running(grandchild), "the helper's own child to be killed with it");
    } finally {
      if (running(grandchild)) process.kill(grandchild);
    }
  });

  test("a helper that stops an aborted request in time is left running", async () => {
    const helper = standIn();
    const { pid } = await echo(helper);
    const controller = new AbortController();
    const held = helper.call("hold", {}, controller.signal);
    await echo(helper);
    jest.useFakeTimers();
    controller.abort(new Error("stop that"));
    expect(messageOf(await rejectionOf(held))).toBe("stop that");
    jest.advanceTimersByTime(5_000);
    jest.useRealTimers();
    expect((await echo(helper)).pid).toBe(pid);
  });

  test("aborting a signal after its call has finished leaves the helper alone", async () => {
    const helper = standIn();
    const controller = new AbortController();
    const { pid } = await echo(helper, {}, controller.signal);
    jest.useFakeTimers();
    controller.abort();
    jest.advanceTimersByTime(5_000);
    jest.useRealTimers();
    expect(await answered(helper.call("received", {}))).toEqual([{ id: 1, op: "echo", args: {} }, { id: 2, op: "received", args: {} }]);
    expect(helper.pid).toBe(pid);
  });

  test("closing a helper ends it, failing what it was doing and any call made while it closes, without sending that call", async () => {
    const helper = standIn();
    helper.close();
    await echo(helper);
    const held = rejectionOf(helper.call("hold", {}));
    await echo(helper);
    helper.close();
    expect(messageOf(await refused(helper.call("echo", {})))).toBe("the workspace helper for Ada stopped before it could echo");
    expect(messageOf(await held)).toBe("the workspace helper for Ada stopped (exit code 0)");
    expect(helper.pid).toBeUndefined();
    expect((await echo(helper)).request).toEqual({ id: 4, op: "echo", args: {} });
  });

  test("aborting a call after its helper was closed fails it with the abort's reason and nothing else", async () => {
    const helper = standIn();
    const controller = new AbortController();
    const reason = new Error("too late");
    const held = helper.call("hold", {}, controller.signal);
    await echo(helper);
    helper.close();
    controller.abort(reason);
    expect(await refused(held)).toBe(reason);
  });

  test("a helper that was closed and then exited is not killed again later, nor warned about", async () => {
    const helper = standIn();
    const held = rejectionOf(helper.call("hold", {}));
    await echo(helper);
    jest.useFakeTimers();
    helper.close();
    expect(messageOf(await held)).toBe("the workspace helper for Ada stopped (exit code 0)");
    jest.advanceTimersByTime(5_000);
    jest.useRealTimers();
    expect(warn.mock.calls).toEqual([]);
  });

  test("a finished call's result is not held on to", async () => {
    const helper = standIn();
    const results: WeakRef<object>[] = [];
    for (let n = 0; n < 5; n++) results.push(new WeakRef(await echo(helper, { n })));
    await Bun.sleep(0);
    Bun.gc(true);
    expect(results.filter((result) => result.deref() === undefined).length).toBeGreaterThan(0);
  });

  test("the daemon can exit as soon as it closes its helpers, even with an aborted call to one that went quiet", async () => {
    const script = [
      `import { WorkspaceHelper } from ${JSON.stringify(join(import.meta.dir, "..", "src", "tools", "workspace_helper.ts"))};`,
      `const helper = new WorkspaceHelper("Ada", () => Promise.resolve({ command: process.execPath, args: [${JSON.stringify(STAND_IN)}], env: process.env }));`,
      `await helper.call("echo", {});`,
      `const controller = new AbortController();`,
      `void helper.call("vanish", {}, controller.signal).catch(() => {});`,
      `await new Promise((resolve) => setImmediate(resolve));`,
      `controller.abort();`,
      `helper.close();`,
      `setTimeout(() => console.log("still running"), 3_000).unref();`,
    ].join("\n");
    const daemon = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
    expect(await daemon.exited).toBe(0);
    expect(await new Response(daemon.stdout).text()).toBe("");
  });
});

describe("the workspace helper's server", () => {
  function served(): { send: (request: unknown) => void; replies: unknown[]; end: () => Promise<void>; raw: PassThrough } {
    const input = new PassThrough();
    const output = new PassThrough();
    const replies: unknown[] = [];
    const done = serveWorkspaceHelper(input, output);
    return {
      send: (request) => input.write(typeof request === "string" ? request : `${JSON.stringify(request)}\n`),
      replies,
      raw: output,
      end: async () => {
        input.end();
        await done;
      },
    };
  }

  function listen(output: PassThrough, replies: unknown[]): void {
    createInterface({ input: output }).on("line", (line) => replies.push(JSON.parse(line)));
  }

  test("answers each request with its operation's result or error, passing over blank lines", async () => {
    const dir = await mkdtemp(testTmp("workspace-helper-server-"));
    const server = served();
    listen(server.raw, server.replies);
    server.send("\n   \n");
    server.send({ id: 1, op: "exists", args: { paths: [dir, join(dir, "gone")] } });
    await until(() => server.replies.length === 1, "the first reply");
    server.send({ id: 2, op: "format", args: {} });
    await until(() => server.replies.length === 2, "the second reply");
    await server.end();
    expect(server.replies).toEqual([
      { id: 1, result: [true, false] },
      { id: 2, error: { name: "NotImplemented", message: "format: not yet implemented", tool: "format" } },
    ]);
  });

  test("a cancel aborts the request it names while it runs, and nothing once it has finished", async () => {
    const signals: AbortSignal[] = [];
    const exists = spyOn(WORKSPACE_OPS, "exists").mockImplementation((({ paths }: { paths: string[] }, signal: AbortSignal) => {
      signals.push(signal);
      if (paths[0] !== "hold") return Promise.resolve([true]);
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("abandoned")));
      });
    }) as never);
    try {
      const server = served();
      listen(server.raw, server.replies);
      server.send({ id: 1, op: "exists", args: { paths: ["quick"] } });
      await until(() => server.replies.length === 1, "the quick reply");
      server.send({ cancel: 1 });
      server.send({ id: 2, op: "exists", args: { paths: ["hold"] } });
      server.send({ cancel: 2 });
      await until(() => server.replies.length === 2, "the held request's reply");
      await server.end();
      expect(server.replies).toEqual([{ id: 1, result: [true] }, { id: 2, error: { name: "Error", message: "abandoned" } }]);
      expect(signals.map((signal) => signal.aborted)).toEqual([false, true]);
    } finally {
      exists.mockRestore();
    }
  });

  test("at the end of its input it aborts what is still running, and ends only once those have replied", async () => {
    const exists = spyOn(WORKSPACE_OPS, "exists").mockImplementation(((_: unknown, signal: AbortSignal) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => setImmediate(() => reject(new Error("cut short"))));
    })) as never);
    try {
      const server = served();
      server.send({ id: 7, op: "exists", args: { paths: [] } });
      let written: unknown;
      void server.end().then(() => {
        written = server.raw.read() ?? "nothing";
      });
      await until(() => written !== undefined, "the server to end");
      expect(JSON.parse(String(written))).toEqual({ id: 7, error: { name: "Error", message: "cut short" } });
    } finally {
      exists.mockRestore();
    }
  });
});

describe("errors crossing to and from the helper", () => {
  test("keep an error's name, message and code, and say what anything else thrown was", () => {
    const denied = Object.assign(new Error("permission denied"), { code: "EACCES" });
    expect(encodeError(denied)).toStrictEqual({ name: "Error", message: "permission denied", code: "EACCES" });
    expect(encodeError(new ToolIoError("disk on fire"))).toStrictEqual({ name: "ToolIoError", message: "io: disk on fire", reason: "disk on fire" });
    expect(encodeError(Object.assign(new Error("odd"), { code: 5 }))).toStrictEqual({ name: "Error", message: "odd" });
    expect(encodeError("boom")).toStrictEqual({ name: "Error", message: "boom" });
  });
});
