import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { pathTriggersReload, startConfigWatcher, type DebounceClock, type DirectoryWatch } from "../src/daemon/hot_reload.ts";
import { until } from "./support/until.ts";

const CONFIG = "/srv/shore/config";
const CONFIG_PATH = join(CONFIG, "config.toml");

describe("which changes reload the config", () => {
  test.each([
    [CONFIG_PATH, true],
    ["/elsewhere/shore.toml", false],
    [CONFIG, false],
    [join(CONFIG, ".env"), true],
    [join(CONFIG, "sub", ".env"), false],
    [join(CONFIG, "conf.d"), true],
    [join(CONFIG, "conf.d", "keys.toml"), true],
    [join(CONFIG, "conf.d", "notes.txt"), false],
    [join(CONFIG, "characters"), true],
    [join(CONFIG, "characters", "ada"), true],
    [join(CONFIG, "characters", "ada", "config.toml"), true],
    [join(CONFIG, "characters", "ada", "character.md"), true],
    [join(CONFIG, "characters", "ada", "avatar.png"), false],
    [join(CONFIG, "characters", "ada", "prompts", "extra.toml"), true],
    [join(CONFIG, "characters", "ada", "prompts", "wake.md"), false],
    [join(CONFIG, "characters", "ada", "workspace"), false],
    [join(CONFIG, "characters", "ada", "workspace", "SOUL.md"), false],
    [join(CONFIG, "characters", "ada", "workspace", "TRIGGERS.toml"), false],
    [join(CONFIG, "other.toml"), true],
    [join(CONFIG, "prompts", "wake.md"), false],
    [join(CONFIG, "prompts"), false],
    [`${CONFIG}/./.env`, true],
    [`${CONFIG}//conf.d/keys.toml`, true],
    [`${CONFIG}.old/keys.toml`, false],
  ])("%s → %p", (path, reloads) => {
    expect(pathTriggersReload(CONFIG, CONFIG_PATH, path)).toBe(reloads);
  });

  test("the config file reloads wherever it is, and the config directory itself never does, whatever it is called", () => {
    expect(pathTriggersReload(CONFIG, "/etc/shore/main.conf", "/etc/shore/main.conf")).toBe(true);
    expect(pathTriggersReload("/srv/conf.toml", "/srv/conf.toml/config.toml", "/srv/conf.toml")).toBe(false);
  });

  test("a config directory at the root of the filesystem still covers what is under it", () => {
    expect(pathTriggersReload("/", "/etc/shore.toml", "/conf.d/keys.toml")).toBe(true);
    expect(pathTriggersReload("/", "/etc/shore.toml", "/")).toBe(false);
  });

  test("a relative config directory and path are taken from the working directory", () => {
    expect(pathTriggersReload("config", "config/config.toml", resolve("config", "config.toml"))).toBe(true);
    expect(pathTriggersReload("config", "config/config.toml", resolve("config", "characters", "bo"))).toBe(true);
  });
});

interface Harness {
  reloads: string[][];
  logs: string[];
  delays: number[];
  due: () => (() => void)[];
  fire: () => void;
  pending: () => number;
  change: (name: string) => void;
  fail: (error: unknown) => void;
  closed: () => boolean;
}

function harness(reload?: (paths: readonly string[]) => Promise<void>): Harness & { watcher: ReturnType<typeof startConfigWatcher> } {
  const timers = new Map<number, () => void>();
  let next = 0;
  const delays: number[] = [];
  const clock: DebounceClock = {
    set: (fire, ms) => { delays.push(ms); timers.set(++next, fire); return next; },
    clear: (handle) => { timers.delete(handle as number); },
  };
  let onChange: (name: string) => void = () => {};
  let onError: (error: unknown) => void = () => {};
  let closed = false;
  const watched: string[] = [];
  const watchDirectory: DirectoryWatch = (dir, change, error) => {
    watched.push(dir);
    onChange = change;
    onError = error;
    return { close: () => { closed = true; } };
  };
  const reloads: string[][] = [];
  const logs: string[] = [];
  const watcher = startConfigWatcher({
    configPath: CONFIG_PATH,
    configDir: CONFIG,
    reload: reload ?? (async (paths) => { reloads.push([...paths]); }),
    log: {
      info: (msg, fields) => logs.push(`info ${msg} ${JSON.stringify(fields ?? {})}`),
      warn: (msg, fields) => logs.push(`warn ${msg} ${JSON.stringify(fields ?? {})}`),
    },
    debounceMs: 25,
    clock,
    watchDirectory,
  });
  expect(watched).toEqual([CONFIG]);
  return {
    watcher,
    reloads,
    logs,
    delays,
    due: () => [...timers.values()],
    fire: () => {
      const due = [...timers.values()];
      timers.clear();
      for (const run of due) run();
    },
    pending: () => timers.size,
    change: (name) => onChange(name),
    fail: (error) => onError(error),
    closed: () => closed,
  };
}

const settle = () => new Promise<void>((_resolve) => { setTimeout(_resolve, 0); });

describe("the config watcher", () => {
  test("says it started, and reloads once for a burst of changes, with each changed path once, in order", async () => {
    const h = harness();
    expect(h.logs).toEqual([`info Config hot reload watcher started {"config_path":"${CONFIG_PATH}","config_dir":"${CONFIG}"}`]);
    h.change("conf.d/b.toml");
    h.change("config.toml");
    h.change("conf.d/b.toml");
    h.change("prompts/wake.md");
    expect(h.pending()).toBe(1);
    expect(h.delays).toEqual([25, 25, 25]);
    h.fire();
    await settle();
    expect(h.reloads).toEqual([[join(CONFIG, "conf.d", "b.toml"), CONFIG_PATH]]);

    h.fire();
    await settle();
    expect(h.reloads).toHaveLength(1);
  });

  test("a change that reloads nothing sets no timer", () => {
    const h = harness();
    h.change("prompts/wake.md");
    h.change("characters/ada/workspace/notes.toml");
    expect(h.pending()).toBe(0);
  });

  test("runs one reload at a time, and a reload that throws is logged and leaves the next one to run", async () => {
    const order: string[] = [];
    let release: () => void = () => {};
    let calls = 0;
    const h = harness(async (paths) => {
      calls++;
      order.push(`start ${paths.join(",")}`);
      if (calls === 1) await new Promise<void>((_resolve) => { release = _resolve; });
      if (calls === 2) throw new Error("bad toml");
      order.push(`end ${paths.join(",")}`);
    });
    h.change("config.toml");
    h.fire();
    await settle();
    h.change("conf.d/a.toml");
    h.fire();
    await settle();
    expect(order).toEqual([`start ${CONFIG_PATH}`]);
    release();
    await settle();
    await settle();
    h.change("characters/ada");
    h.fire();
    await settle();
    await settle();
    expect(order).toEqual([
      `start ${CONFIG_PATH}`, `end ${CONFIG_PATH}`,
      `start ${join(CONFIG, "conf.d", "a.toml")}`,
      `start ${join(CONFIG, "characters", "ada")}`, `end ${join(CONFIG, "characters", "ada")}`,
    ]);
    expect(h.logs).toContain('warn Config hot reload threw {"error":"Error: bad toml"}');
  });

  test("a watcher error is logged", () => {
    const h = harness();
    h.fail(new Error("too many files"));
    expect(h.logs.at(-1)).toBe('warn Config hot reload watcher error {"error":"Error: too many files"}');
  });

  test("stopping drops a pending change, closes the watch, waits for a reload under way, and says so", async () => {
    let release: () => void = () => {};
    const seen: string[][] = [];
    const h = harness(async (paths) => {
      seen.push([...paths]);
      await new Promise<void>((_resolve) => { release = _resolve; });
    });
    h.change("config.toml");
    h.fire();
    await settle();
    h.change("conf.d/a.toml");
    expect(h.pending()).toBe(1);

    let stopped = false;
    const stopping = h.watcher?.stop().then(() => { stopped = true; });
    expect(h.pending()).toBe(0);
    expect(h.closed()).toBe(true);
    await settle();
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
    expect(h.logs.at(-1)).toBe("info Config hot reload watcher stopped {}");

    h.change("config.toml");
    h.fire();
    await settle();
    expect(seen).toEqual([[CONFIG_PATH]]);
  });

  test("a change that comes due as it stops does not reload, nor does one queued behind a reload under way", async () => {
    const h = harness();
    h.change("config.toml");
    const due = h.due();
    await h.watcher?.stop();
    for (const run of due) run();
    await settle();
    expect(h.reloads).toEqual([]);

    let release: () => void = () => {};
    const seen: string[][] = [];
    const busy = harness(async (paths) => {
      seen.push([...paths]);
      if (seen.length === 1) await new Promise<void>((_resolve) => { release = _resolve; });
    });
    busy.change("config.toml");
    busy.fire();
    await settle();
    busy.change("conf.d/a.toml");
    busy.fire();
    const stopping = busy.watcher?.stop();
    release();
    await stopping;
    expect(seen).toEqual([[CONFIG_PATH]]);
  });

  test("a watch that can't start is logged, and there is no watcher", () => {
    const logs: string[] = [];
    const watcher = startConfigWatcher({
      configPath: CONFIG_PATH,
      configDir: CONFIG,
      reload: async () => {},
      log: { warn: (msg, fields) => logs.push(`${msg} ${JSON.stringify(fields ?? {})}`) },
      watchDirectory: () => { throw new Error("ENOSPC"); },
    });
    expect(watcher).toBeUndefined();
    expect(logs).toEqual([`Config hot reload watcher could not start {"config_dir":"${CONFIG}","error":"Error: ENOSPC"}`]);
  });
});

describe("the config watcher on the real clock and filesystem", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  function watching(dir: string, reloads: string[][], watchDirectory?: DirectoryWatch, logs: string[] = []): ReturnType<typeof startConfigWatcher> {
    return startConfigWatcher({
      configPath: join(dir, "config.toml"),
      configDir: dir,
      reload: async (paths) => { reloads.push([...paths]); },
      log: { warn: (msg, fields) => logs.push(`${msg} ${JSON.stringify(fields ?? {})}`) },
      debounceMs: 20,
      ...(watchDirectory === undefined ? {} : { watchDirectory }),
    });
  }

  test("waits half a second after a change unless told otherwise", () => {
    const delays: number[] = [];
    let onChange: (name: string) => void = () => {};
    startConfigWatcher({
      configPath: CONFIG_PATH,
      configDir: CONFIG,
      reload: async () => {},
      clock: { set: (_fire, ms) => { delays.push(ms); return delays.length; }, clear: () => {} },
      watchDirectory: (_dir, change) => { onChange = change; return { close: () => {} }; },
    });
    onChange("config.toml");
    expect(delays).toEqual([500]);
  });

  test("a burst of changes reloads once once its wait is over", async () => {
    jest.useFakeTimers();
    let onChange: (name: string) => void = () => {};
    const reloads: string[][] = [];
    const watcher = watching(CONFIG, reloads, (_dir, change) => { onChange = change; return { close: () => {} }; });
    onChange("config.toml");
    onChange("conf.d/a.toml");
    jest.advanceTimersByTime(19);
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(reloads).toEqual([]);
    jest.advanceTimersByTime(1);
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(reloads).toEqual([[join(CONFIG, "conf.d", "a.toml"), CONFIG_PATH]]);
    await watcher?.stop();
  });

  test("its wait doesn't keep the daemon alive", async () => {
    const set = spyOn(globalThis, "setTimeout");
    let onChange: (name: string) => void = () => {};
    const watcher = watching(CONFIG, [], (_dir, change) => { onChange = change; return { close: () => {} }; });
    try {
      onChange("config.toml");
      const waits = set.mock.results.filter((_, at) => set.mock.calls[at]?.[1] === 20).map((result) => (result.value as ReturnType<typeof setTimeout>).hasRef());
      expect(waits).toEqual([false]);
    } finally {
      set.mockRestore();
      await watcher?.stop();
    }
  });

  test("a change deep in a character's folder is seen", async () => {
    const dir = mkdtempSync(join(tmpdir(), "shore-hot-reload-"));
    mkdirSync(join(dir, "characters", "ada"), { recursive: true });
    const reloads: string[][] = [];
    const watcher = watching(dir, reloads);
    try {
      let polls = 0;
      await until(() => {
        if (polls++ % 20 === 0) writeFileSync(join(dir, "characters", "ada", "config.toml"), String(polls));
        return reloads.length > 0;
      }, "the change to be seen", 3_000);
      expect(reloads[0]).toEqual([join(dir, "characters", "ada", "config.toml")]);
    } finally {
      await watcher?.stop();
    }
  });

  test("a change the system can't name is ignored, an error the system reports is logged, and stopping closes the system's watch", async () => {
    const watched = new EventEmitter() as EventEmitter & { close: () => void };
    let closed = false;
    watched.close = () => { closed = true; };
    let report: (event: string, name: string | null) => void = () => {};
    const watch = spyOn(fs, "watch").mockImplementation(((_dir: string, _options: unknown, listener: (event: string, name: string | null) => void) => {
      report = listener;
      return watched;
    }) as unknown as typeof fs.watch);
    const reloads: string[][] = [];
    const logs: string[] = [];
    try {
      const watcher = watching(CONFIG, reloads, undefined, logs);
      report("rename", null);
      watched.emit("error", new Error("too many files"));
      await watcher?.stop();
    } finally {
      watch.mockRestore();
    }
    expect([reloads, logs, closed]).toEqual([[], ['Config hot reload watcher error {"error":"Error: too many files"}'], true]);
  });
});
