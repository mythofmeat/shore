import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";

import type { CommandDeps, CommandSession } from "../src/commands/dispatch.ts";
import type { ArchiveContext } from "../src/commands/archive.ts";
import { CommandError } from "../src/commands/errors.ts";
import { archiveWithSignal, threadContext, threadListingContext } from "../src/commands/thread_context.ts";
import type { ConversationEngine } from "../src/engine/conversation.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

test("a thread command's context marks the thread whose cache is kept warm and runs its work as a snapshot, when there are both", async () => {
  const session = { dataDir: await mkdtemp(testTmp("shore-thread-context-")) } as unknown as CommandSession;
  const engine = { characterName: "ada", thread: "main" } as unknown as ConversationEngine;
  const threads = { listThreads: () => [{ id: "main", created_at: "2026-11-18T00:00:00Z", compaction: true }] };
  const ran: string[] = [];
  const full = await threadListingContext({
    threads,
    keepalive: { keepalive: { warmThread: () => "main" } },
    archive: { withSnapshot: async <T>(run: () => Promise<T>) => { ran.push("snapshot"); return await run(); } },
  } as unknown as CommandDeps, engine, session);
  await full.withSnapshot?.(async () => { ran.push("work"); });
  expect([full.warm, ran]).toEqual(["main", ["snapshot", "work"]]);

  const bare = await threadListingContext({ threads, keepalive: { keepalive: { warmThread: () => undefined } } } as unknown as CommandDeps, engine, session);
  expect(["warm" in bare, "withSnapshot" in bare]).toEqual([false, false]);
});

test("a thread command without a character registry is refused, and one with a request's signal carries it", () => {
  const engine = { characterName: "ada", thread: "main" } as unknown as ConversationEngine;
  expect(() => threadContext({} as CommandDeps, engine)).toThrow(new CommandError("internal_error", "thread commands need a character registry, and this one has none"));
  const deps = { threads: { listThreads: () => [] } } as unknown as CommandDeps;
  const request = new AbortController();
  expect(threadContext(deps, engine, request.signal).signal).toBe(request.signal);
  expect("signal" in threadContext(deps, engine)).toBe(false);
  const titles = { rename: () => Promise.reject(new Error("unused")) };
  expect([threadContext({ ...deps, titles }, engine).titles, "titles" in threadContext(deps, engine)], "a namer goes with the context only when the daemon has one").toEqual([titles, false]);
});

test("work that waits for a snapshot is not started once its request is cancelled, and otherwise runs through the snapshot", async () => {
  const ran: string[] = [];
  const request = new AbortController();
  const archive = {
    owner: "daemon",
    withSnapshot: async <T>(run: () => Promise<T>) => { ran.push("snapshot"); request.abort(); return await run(); },
  } as unknown as ArchiveContext;
  const work = async () => { ran.push("work"); return "done"; };

  const session = { dataDir: await mkdtemp(testTmp("shore-thread-context-")), signal: request.signal } as unknown as CommandSession;
  const listing = await threadListingContext({ threads: { listThreads: () => [] }, archive } as unknown as CommandDeps, { characterName: "ada", thread: "main" } as unknown as ConversationEngine, session);
  expect(await rejectionOf(listing.withSnapshot?.(work))).toBe(request.signal.reason);
  expect(ran).toEqual(["snapshot"]);

  ran.length = 0;
  const later = new AbortController();
  const guarded = archiveWithSignal({ ...archive, withSnapshot: async <T>(run: () => Promise<T>) => { ran.push("snapshot"); later.abort(); return await run(); } }, later.signal);
  expect(await rejectionOf(guarded.withSnapshot(work))).toBe(later.signal.reason);
  expect(ran).toEqual(["snapshot"]);

  ran.length = 0;
  const live = archiveWithSignal({ ...archive, withSnapshot: async <T>(run: () => Promise<T>) => { ran.push("snapshot"); return await run(); } }, new AbortController().signal);
  expect([await live.withSnapshot(work), ran]).toEqual(["done", ["snapshot", "work"]]);

  ran.length = 0;
  const unguarded = archiveWithSignal({ ...archive, withSnapshot: async <T>(run: () => Promise<T>) => { ran.push("snapshot"); return await run(); } }, undefined);
  expect([unguarded.owner, await unguarded.withSnapshot(work), ran]).toEqual(["daemon", "done", ["snapshot", "work"]]);
});
