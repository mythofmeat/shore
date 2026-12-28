import { afterEach, describe, expect, jest, spyOn, test, type Mock } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { AutonomyService } from "../src/autonomy/service.ts";
import { resolveShoreDirs } from "../src/config/dirs.ts";
import { bounded, describeRejection, main, startDaemon, type RunningDaemon } from "../src/daemon/run.ts";
import { INTERRUPTED_REPLY_NOTE } from "../src/engine/interrupted_note.ts";
import { MessageStore } from "../src/engine/message_store.ts";
import * as turnModule from "../src/handler/turn.ts";
import { shoreLog } from "../src/log.ts";
import type { Logger } from "../src/swp/handshake.ts";
import { setTestEnv } from "./support/env.ts";
import { PROMPT_LIST_TOML } from "./support/prompt_list.ts";
import { signedInCli } from "./support/signed_in.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";
import { asConversation } from "./support/storage.ts";

const EXIT_AFTER_MS = 10_000;

class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`exited ${String(code)}`);
  }
}

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) {
    daemon.stop();
    await daemon.done;
  }
});

interface Place {
  readonly root: string;
  readonly configPath: string;
  readonly env: Record<string, string>;
}

async function place(characters: readonly string[] = ["ada"]): Promise<Place> {
  const root = await mkdtemp(testTmp("shore-run-"));
  const configDir = join(root, "config");
  await mkdir(configDir, { recursive: true });
  const configPath = join(configDir, "shore.toml");
  await writeFile(configPath, "");
  for (const name of characters) {
    await mkdir(join(configDir, "characters", name, "workspace"), { recursive: true });
    await writeFile(join(configDir, "characters", name, "workspace", "SOUL.md"), `# ${name}\n`);
  }
  const env = {
    XDG_CONFIG_HOME: join(root, "xdg-config"),
    XDG_DATA_HOME: join(root, "data"),
    XDG_CACHE_HOME: join(root, "cache"),
    XDG_RUNTIME_DIR: join(root, "runtime"),
    HOME: root,
  };
  return { root, configPath, env };
}

function recorder(): { log: Logger; lines: string[]; fields: (line: string) => Record<string, unknown>[] } {
  const lines: string[] = [];
  const given: (Record<string, unknown> | undefined)[] = [];
  const noted = (line: string, fields?: Record<string, unknown>): void => {
    lines.push(line);
    given.push(fields);
  };
  return {
    log: { info: noted, warn: (msg, fields) => { noted(`warn: ${msg}`, fields); }, error: (msg, fields) => { noted(`error: ${msg}`, fields); } },
    lines,
    fields: (line) => lines.flatMap((at, index) => at === line ? [given[index] ?? {}] : []),
  };
}

interface CommandLine {
  readonly lines: string[];
  readonly finished: () => boolean;
  readonly done: Promise<void>;
  readonly watchForExit: () => void;
  readonly exitTimer: () => (() => void) | undefined;
  readonly exits: (number | undefined)[];
  readonly restore: () => void;
}

function fromTheCommandLine(at: Place, argv: readonly string[], run: () => Promise<unknown> = main): CommandLine {
  for (const [name, value] of Object.entries(at.env)) setTestEnv(name, value);
  setTestEnv("SHORE_LOG_LEVEL", "info");
  const lines: string[] = [];
  const exits: (number | undefined)[] = [];
  const said = spyOn(shoreLog, "error").mockImplementation((line: unknown) => { lines.push(String(line)); });
  let set: Mock<typeof setTimeout> | undefined;
  const exit = spyOn(process, "exit").mockImplementation((code?: number | string | null) => {
    exits.push(typeof code === "number" ? code : undefined);
    throw new Exited(typeof code === "number" ? code : undefined);
  });
  const saved = process.argv;
  process.argv = [saved[0] ?? "bun", "run.ts", ...argv];
  let finished = false;
  let done: Promise<void>;
  try {
    done = run().then(() => undefined).finally(() => { finished = true; });
  } finally {
    process.argv = saved;
  }
  const exitTimers = (): number[] => set?.mock.calls.flatMap((call, index) => call[1] === EXIT_AFTER_MS ? [index] : []) ?? [];
  return {
    lines,
    finished: () => finished,
    done,
    exits,
    watchForExit: () => {
      set = spyOn(globalThis, "setTimeout");
    },
    exitTimer: () => {
      const last = exitTimers().at(-1);
      return last === undefined ? undefined : set?.mock.calls[last]?.[0] as () => void;
    },
    restore: () => {
      for (const index of exitTimers()) clearTimeout(set?.mock.results[index]?.value as ReturnType<typeof setTimeout>);
      said.mockRestore();
      set?.mockRestore();
      exit.mockRestore();
    },
  };
}

const listening = /^INFO Listening origin=http:\/\/127\.0\.0\.1:\d+ address=http:\/\/127\.0\.0\.1:\d+$/;

describe("the daemon run from the command line", () => {
  test("runs until a signal, goes down gracefully, says so, and lets go of the signals it took", { timeout: 60_000 }, async () => {
    const at = await place();
    const listeners = () => ["SIGINT", "SIGTERM", "unhandledRejection"].map((event) => process.listenerCount(event));
    const before = listeners();
    const run = fromTheCommandLine(at, ["--config", at.configPath, "--addr", "127.0.0.1:0"]);
    try {
      await until(() => run.lines.some((line) => listening.test(line)) || run.finished(), "the daemon to listen", 30_000);
      expect(run.finished(), run.lines.join("\n")).toBe(false);
      process.emit("unhandledRejection", new TypeError("nobody caught this"), Promise.resolve());
      run.watchForExit();
      process.emit("SIGINT");
      await run.done;
      expect(run.lines.filter((line) => line.includes("SIGINT"))).toEqual(["INFO Received SIGINT; send it again to stop without waiting"]);
      expect(run.lines.filter((line) => line.startsWith("WARN Unhandled rejection"))).toEqual([
        expect.stringMatching(/^WARN Unhandled rejection; the daemon is still running error=TypeError: nobody caught this\n {4}at /) as unknown as string,
      ]);
      expect(run.lines).toContain("INFO Daemon shut down cleanly");
      expect(listeners()).toEqual(before);
      const exitLater = run.exitTimer();
      expect(() => exitLater?.()).toThrow(Exited);
      expect([run.exits, run.lines.at(-1)]).toEqual([[0], `WARN Still running after shutting down; exiting anyway after_ms=${String(EXIT_AFTER_MS)}`]);
    } finally {
      run.restore();
    }
  });

  test("stops at once on a second signal while the first is waiting for work to finish", { timeout: 60_000 }, async () => {
    const at = await place();
    const held = Promise.withResolvers<void>();
    const quiet = spyOn(AutonomyService.prototype, "quiesce").mockImplementation(async () => { await held.promise; });
    const run = fromTheCommandLine(at, ["--config", at.configPath, "--addr", "127.0.0.1:0"]);
    try {
      await until(() => run.lines.some((line) => listening.test(line)) || run.finished(), "the daemon to listen", 30_000);
      expect(run.finished(), run.lines.join("\n")).toBe(false);
      run.watchForExit();
      process.emit("SIGTERM");
      await until(() => quiet.mock.calls.length > 0, "the shutdown to wait for work", 30_000);
      expect(run.finished()).toBe(false);
      process.emit("SIGTERM");
      await until(run.finished, "the daemon to stop", 15_000);
      expect(run.lines.filter((line) => line.includes("SIGTERM"))).toEqual([
        "INFO Received SIGTERM; send it again to stop without waiting",
        "INFO Received SIGTERM again; stopping now",
      ]);
    } finally {
      held.resolve();
      quiet.mockRestore();
      await run.done.catch(() => {});
      run.restore();
    }
  });

  test("that can't start says why and exits with failure", async () => {
    const at = await place();
    const missing = join(at.root, "missing.toml");
    const run = fromTheCommandLine(at, ["--config", missing]);
    try {
      expect(await run.done.then(() => "finished", (e: unknown) => e)).toBeInstanceOf(Exited);
      expect([run.exits, run.lines]).toEqual([[1], [`Invalid --config path ${missing}: file does not exist`]]);
    } finally {
      run.restore();
    }
  });

  async function program(at: Place, env: Record<string, string> = {}) {
    const daemon = Bun.spawn([process.execPath, join(import.meta.dir, "..", "src", "daemon", "run.ts"), "--config", at.configPath, "--addr", "127.0.0.1:0"], {
      cwd: join(import.meta.dir, ".."),
      env: { ...at.env, ...env, PATH: process.env["PATH"] ?? "" },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
    let said = "";
    const reading = (async () => {
      for await (const chunk of daemon.stderr) said += new TextDecoder().decode(chunk);
    })();
    const heard = (line: RegExp) => said.split("\n").filter((each) => line.test(each));
    const end = async () => {
      daemon.kill("SIGKILL");
      await daemon.exited;
      await reading;
    };
    try {
      await until(() => heard(listening).length > 0 || daemon.exitCode !== null, "the daemon to listen or exit", 30_000);
      expect([daemon.exitCode, heard(listening)], said).toEqual([null, [expect.stringMatching(listening) as unknown as string]]);
    } catch (error) {
      await end();
      throw error;
    }
    return { daemon, heard, end, origin: /origin=(\S+)/.exec(heard(listening)[0] ?? "")?.[1] ?? "" };
  }

  test("started as a program comes up and listens", { timeout: 60_000 }, async () => {
    const { end, origin } = await program(await place());
    await end();
    expect(origin).toStartWith("http://127.0.0.1:");
  });

  test("told to stop a second time ends at once, with a reply still being written, and the next start says so in the thread", { timeout: 60_000 }, async () => {
    const at = await place();
    const asked = Promise.withResolvers<void>();
    const model = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: async () => {
      asked.resolve();
      return await new Promise<Response>(() => {});
    } });
    await writeFile(at.configPath, `[providers.slow]\nsdk = "openai"\nbase_url = "http://127.0.0.1:${String(model.port)}/v1"\napi_key_env = "SLOW_KEY"\n[chat]\nmodel = "slow:thinker"\n${PROMPT_LIST_TOML}`);
    const post = async (origin: string, operation: string, body: Record<string, unknown>) => await fetch(`${origin}/api/op/${operation}?character=ada`, {
      method: "POST", headers: { authorization: `Bearer ${await signedInCli(origin)}`, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    try {
      const first = await program(at, { SLOW_KEY: "fixture-key" });
      try {
        const sent = post(first.origin, "message", { text: "take your time", stream: true }).catch(() => undefined);
        await asked.promise;
        first.daemon.kill("SIGTERM");
        await until(() => first.heard(/Waiting for running work/).length > 0, "the daemon to wait for the reply", 15_000);
        const again = performance.now();
        first.daemon.kill("SIGTERM");
        expect(await first.daemon.exited).toBe(0);
        expect(performance.now() - again).toBeLessThan(5000);
        expect(first.heard(/^WARN Stopping without/)).toEqual([expect.stringMatching(/^WARN Stopping without waiting for running work work=message for ada \(\d+s\)$/) as unknown as string]);
        await sent;
      } finally {
        await first.end();
      }
      const next = await program(at, { SLOW_KEY: "fixture-key" });
      try {
        const { messages } = await (await post(next.origin, "log", {})).json() as { messages: { role: string; content: string }[] };
        expect(messages.map(({ role, content }) => [role, content])).toEqual([["user", "take your time"], ["system", INTERRUPTED_REPLY_NOTE]]);
      } finally {
        await next.end();
      }
    } finally {
      await model.stop(true);
    }
  });
});

describe("a rejection the daemon didn't handle", () => {
  test("is described by its stack, or its name and message without one, or as itself", () => {
    const thrown = new RangeError("too far");
    expect(describeRejection(thrown)).toBe(thrown.stack ?? "");
    const bare = new RangeError("too far");
    delete (bare as { stack?: string }).stack;
    expect(describeRejection(bare)).toBe("RangeError: too far");
    expect(describeRejection(42)).toBe("42");
  });
});

describe("a shutdown step", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test("is given ten seconds unless told otherwise, then said to have timed out", async () => {
    jest.useFakeTimers();
    const { log, lines, fields } = recorder();
    let settled = false;
    const step = bounded(new Promise(() => {}), "web listener", log).then(() => { settled = true; });
    jest.advanceTimersByTime(9_999);
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(settled).toBe(false);
    jest.advanceTimersByTime(1);
    await step;
    expect(lines).toEqual(["warn: Shutdown step timed out"]);
    expect(fields("warn: Shutdown step timed out")).toEqual([{ step: "web listener", timeout_ms: 10_000 }]);
  });

  test("that finishes says nothing and leaves no timer behind, and one that fails says why", async () => {
    jest.useFakeTimers();
    const { log, lines, fields } = recorder();
    await bounded(Promise.resolve(), "clocks", log);
    expect([lines, jest.getTimerCount()]).toEqual([[], 0]);
    await bounded(Promise.reject(new Error("stuck")), "runtime", log);
    expect(fields("warn: Shutdown step failed")).toEqual([{ step: "runtime", error: "Error: stuck" }]);
  });
});

describe("a daemon coming up", () => {
  async function started(at: Place, log: Logger): Promise<RunningDaemon> {
    const daemon = await startDaemon({ argv: ["--config", at.configPath, "--addr", "127.0.0.1:0"], env: at.env, providers: {}, instancesPath: join(at.root, "instances.json"), log, autoDiscovery: false, watchConfig: false });
    running.push(daemon);
    return daemon;
  }

  test("says it started autonomy only when it has characters to start it for", { timeout: 60_000 }, async () => {
    const one = recorder();
    await started(await place(["ada"]), one.log);
    const none = recorder();
    await started(await place([]), none.log);
    expect([one.fields("Autonomy started for known characters"), none.fields("Autonomy started for known characters")]).toEqual([[{ characters: "ada" }], []]);
  });

  test("seeds each character's activity from its history, and leaves one already seeded alone", { timeout: 60_000 }, async () => {
    const at = await place(["ada", "bo"]);
    const userAt = new Date(Date.now() - 3_600_000).toISOString();
    const store = await MessageStore.load(asConversation(join(resolveShoreDirs(at.env).data, "ada", "threads", "main", "active.jsonl")));
    await store.append({ msg_id: "m_1", role: "user", content: "hello", images: [], content_blocks: [{ type: "text", text: "hello" }], timestamp: userAt });
    const real = turnModule.ensureAndBackfillAutonomy;
    const seeding = spyOn(turnModule, "ensureAndBackfillAutonomy").mockImplementation(async (ctx, engine, character, config) => {
      if (character === "ada") ctx.autonomy.backfillActivity("bo", []);
      await real(ctx, engine, character, config);
    });
    const { log, fields } = recorder();
    try {
      const daemon = await started(at, log);
      await daemon.settled;
      expect(fields("Seeded activity from history").map((given) => given["character"])).toEqual(["ada"]);
      expect([daemon.runtime.autonomy.activityStats("ada", Date.now())?.messageCount, daemon.runtime.autonomy.activityStats("bo", Date.now())?.messageCount]).toEqual([1, 0]);
    } finally {
      seeding.mockRestore();
    }
  });
});
