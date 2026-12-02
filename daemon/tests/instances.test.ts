import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CorruptInstances, Instances, pidState, takeLock, type InstanceInfo } from "../src/daemon/instances.ts";
import { setTestEnv } from "./support/env.ts";
import { handlesUnder } from "./support/handles.ts";

const T = 1_800_000_000_000;
const DEAD_PID = 0x7fff_fffe;

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function freshRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "shore-instances-"));
  roots.push(root);
  return root;
}

function daemon(id: string, pid: number = process.pid): InstanceInfo {
  return { id, pid, addr: `127.0.0.1:${String(4000 + id.length)}`, started_at: "2026-12-02T09:00:00Z" };
}

function failureOf(attempt: () => unknown): unknown {
  try {
    attempt();
  } catch (e) {
    return e;
  }
  throw new Error("the attempt succeeded");
}

function heldSince(path: string, at: number): void {
  writeFileSync(path, "");
  utimesSync(path, at / 1000, at / 1000);
}

function onAClock<R>(start: number, run: (clock: { readonly now: () => number }) => R, onSleep: (now: number) => void = () => {}): R {
  let now = start;
  let reads = 0;
  const clock = spyOn(Date, "now").mockImplementation(() => {
    reads += 1;
    if (reads > 1_000) throw new Error("the clock was read a thousand times without a pause");
    return now;
  });
  const sleep = spyOn(Bun, "sleepSync").mockImplementation((ms: number) => {
    reads = 0;
    now += ms;
    onSleep(now);
  });
  try {
    return run({ now: () => now });
  } finally {
    clock.mockRestore();
    sleep.mockRestore();
  }
}

describe("the instance registry", () => {
  test("lives in the runtime directory unless given a path", () => {
    const root = freshRoot();
    setTestEnv("SHORE_RUNTIME_DIR", root);
    expect(new Instances().path).toBe(join(root, "instances.json"));
  });

  test("registering keeps one entry per id, latest last, as two-space JSON with no lock or handle left behind", () => {
    const root = freshRoot();
    const registry = new Instances(join(root, "not", "yet", "instances.json"));
    const moved = { ...daemon("a"), addr: "127.0.0.1:9999" };
    registry.register(daemon("a"));
    registry.register(daemon("b"));
    registry.register(moved);
    expect(registry.list()).toStrictEqual([daemon("b"), moved]);
    expect(readFileSync(registry.path, "utf8")).toBe(JSON.stringify([daemon("b"), moved], null, 2));
    expect(existsSync(registry.lockPath)).toBe(false);
    expect(handlesUnder(root)).toBe(0);
  });

  test("unregistering removes only the named daemon, and an unknown one leaves the registry as it was written", () => {
    const registry = new Instances(join(freshRoot(), "instances.json"));
    writeFileSync(registry.path, JSON.stringify([daemon("a"), daemon("b"), daemon("c")]));
    registry.unregister("b");
    const after = readFileSync(registry.path, "utf8");
    expect(after).toBe(JSON.stringify([daemon("a"), daemon("c")], null, 2));
    writeFileSync(registry.path, JSON.stringify([daemon("a"), daemon("c")]));
    registry.unregister("nobody");
    expect(readFileSync(registry.path, "utf8")).toBe(JSON.stringify([daemon("a"), daemon("c")]));
  });

  test("listing a registry that doesn't exist yet creates nothing", () => {
    const registry = new Instances(join(freshRoot(), "instances.json"));
    expect(registry.list()).toStrictEqual([]);
    expect(existsSync(registry.path)).toBe(false);
  });

  test("listing leaves a registry of live daemons exactly as it was written", () => {
    const registry = new Instances(join(freshRoot(), "instances.json"));
    const written = JSON.stringify([daemon("a"), daemon("b")]);
    writeFileSync(registry.path, written);
    expect(registry.list()).toStrictEqual([daemon("a"), daemon("b")]);
    expect(readFileSync(registry.path, "utf8")).toBe(written);
  });

  test("listing drops daemons whose process is gone and rewrites the registry without them", () => {
    const registry = new Instances(join(freshRoot(), "instances.json"));
    const unknowable = daemon("unknowable", 1e10);
    writeFileSync(registry.path, JSON.stringify([daemon("live"), daemon("gone", DEAD_PID), daemon("zero", 0), daemon("half", 1.5), unknowable]));
    expect(registry.list()).toStrictEqual([daemon("live"), unknowable]);
    expect(readFileSync(registry.path, "utf8")).toBe(JSON.stringify([daemon("live"), unknowable], null, 2));
  });

  test("a blank registry file reads as no daemons", () => {
    const registry = new Instances(join(freshRoot(), "instances.json"));
    writeFileSync(registry.path, "  \n");
    expect(registry.list()).toStrictEqual([]);
  });

  test("a registry that can't be read is reported as it is", () => {
    const registry = new Instances(join(freshRoot(), "instances.json"));
    mkdirSync(registry.path);
    expect(failureOf(() => registry.list())).toMatchObject({ code: "EISDIR" });
  });

  test("a registry write that can't be flushed is reported and leaves the old registry in place", () => {
    const registry = new Instances(join(freshRoot(), "instances.json"));
    registry.register(daemon("a"));
    const before = readFileSync(registry.path, "utf8");
    const full = Object.assign(new Error("no space left"), { code: "ENOSPC" });
    const flush = spyOn(fs, "fsyncSync").mockImplementation(() => {
      throw full;
    });
    try {
      expect(failureOf(() => registry.register(daemon("b")))).toBe(full);
    } finally {
      flush.mockRestore();
    }
    expect(readFileSync(registry.path, "utf8")).toBe(before);
  });

  describe("that isn't JSON", () => {
    function corrupted(name: string): { readonly root: string; readonly failure: unknown } {
      const root = freshRoot();
      writeFileSync(join(root, name), "{not json");
      const failure = onAClock(T, () => failureOf(() => new Instances(join(root, name)).register(daemon("a"))));
      return { root, failure };
    }

    test("is kept as it was, preserved beside itself and reported", () => {
      const { root, failure } = corrupted("instances.json");
      const path = join(root, "instances.json");
      const backup = join(root, `instances.corrupt-${String(T)}.json`);
      expect(failure).toBeInstanceOf(CorruptInstances);
      expect((failure as CorruptInstances).name).toBe("CorruptInstances");
      expect((failure as CorruptInstances).backup).toStrictEqual({ written: true, path: backup });
      expect((failure as Error).message).toStartWith(`corrupt registry JSON in ${path}: SyntaxError: `);
      expect((failure as Error).message).toEndWith(`. Preserved backup at ${backup}`);
      expect(readFileSync(backup, "utf8")).toBe("{not json");
      expect(readFileSync(path, "utf8")).toBe("{not json");
    });

    test("is preserved under a name that keeps its extension last", () => {
      const names = ["i.state", "registry", ".instances", "a.b.state"].map((name) => (corrupted(name).failure as CorruptInstances).backup.path.split("/").at(-1));
      expect(names).toStrictEqual([`i.corrupt-${String(T)}.state`, `registry.corrupt-${String(T)}.json`, `.instances.corrupt-${String(T)}.json`, `a.b.corrupt-${String(T)}.state`]);
    });

    test("says so when its bytes can't be preserved", () => {
      const root = freshRoot();
      const backup = join(root, `instances.corrupt-${String(T)}.json`);
      mkdirSync(backup);
      writeFileSync(join(root, "instances.json"), "{not json");
      const failure = onAClock(T, () => failureOf(() => new Instances(join(root, "instances.json")).list()));
      expect(failure).toBeInstanceOf(CorruptInstances);
      expect((failure as CorruptInstances).backup).toMatchObject({ written: false, path: backup, cause: { code: "EISDIR" } });
      expect((failure as Error).message).toContain(`. The original bytes could NOT be preserved at ${backup}: `);
      expect((failure as Error).message).toContain("EISDIR");
    });
  });
});

describe("the registry lock", () => {
  test("a waiter takes it on its first try after the holder lets go, and leaves nothing once released", () => {
    const lock = join(freshRoot(), "instances.lock");
    heldSince(lock, T);
    const { release, acquiredAt } = onAClock(T, ({ now }) => ({ release: takeLock(lock), acquiredAt: now() }), (now) => {
      if (now >= T + 30 && existsSync(lock)) unlinkSync(lock);
    });
    expect(acquiredAt).toBe(T + 40);
    expect(existsSync(lock)).toBe(true);
    release();
    expect(existsSync(lock)).toBe(false);
    release();
  });

  test("a waiter gives up five seconds after it started", () => {
    const lock = join(freshRoot(), "instances.lock");
    heldSince(lock, T);
    const { failure, gaveUpAt } = onAClock(T, ({ now }) => ({ failure: failureOf(() => takeLock(lock)), gaveUpAt: now() }));
    expect(failure).toMatchObject({ message: `timed out waiting for the instance registry lock at ${lock}` });
    expect(gaveUpAt).toBe(T + 5_000);
  });

  test("a lock more than ten seconds old is broken, and one exactly ten seconds old is not", () => {
    const lock = join(freshRoot(), "instances.lock");
    heldSince(lock, T);
    expect(onAClock(T + 10_000, () => failureOf(() => takeLock(lock, 0)))).toMatchObject({ message: `timed out waiting for the instance registry lock at ${lock}` });
    onAClock(T + 10_001, () => takeLock(lock, 0))();
    expect(existsSync(lock)).toBe(false);
  });

  test("two waiters breaking the same stale lock don't trip over each other", () => {
    const lock = join(freshRoot(), "instances.lock");
    heldSince(lock, Date.now() - 60_000);
    const realStat = fs.statSync;
    const stat = spyOn(fs, "statSync").mockImplementation(((path: fs.PathLike) => {
      const stats = realStat(path);
      if (path === lock) unlinkSync(lock);
      return stats;
    }) as typeof fs.statSync);
    try {
      takeLock(lock, 0)();
    } finally {
      stat.mockRestore();
    }
    expect(existsSync(lock)).toBe(false);
  });

  test("a lock that can't be created for any other reason is reported at once", () => {
    const lock = join(freshRoot(), "missing", "instances.lock");
    expect(failureOf(() => takeLock(lock, 0))).toMatchObject({ code: "ENOENT" });
  });
});

describe("a daemon's process", () => {
  test("is alive, dead or unknowable by its id", () => {
    expect([process.pid, 1].map((pid) => pidState(pid))).toStrictEqual(["alive", "alive"]);
    expect([0, -5, 1.5, DEAD_PID].map((pid) => pidState(pid))).toStrictEqual(["dead", "dead", "dead", "dead"]);
    expect(pidState(1e10)).toBe("unknown");
  });
});
