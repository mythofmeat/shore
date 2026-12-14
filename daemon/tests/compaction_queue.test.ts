import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";

import { defaultAppConfig } from "../src/config/app.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { shoreLog } from "../src/log.ts";
import { compactLater, stopBackgroundCompactions, type CompactionCompletion } from "../src/memory/compaction/background.ts";
import { compactAfterTurn, maybeCompact, type CompactionRunner } from "../src/handler/turn.ts";
import { threadContextTokens } from "../src/engine/threads.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

const CONFIG = {} as LoadedConfig;
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await stopBackgroundCompactions(root);
});

async function dataDir(): Promise<string> {
  const root = await mkdtemp(testTmp("shore-compaction-queue-"));
  roots.push(root);
  return root;
}

function held(): { started: () => boolean; release: () => void; run: () => Promise<void> } {
  let started = false;
  const { promise, resolve } = Promise.withResolvers<void>();
  return {
    started: () => started,
    release: () => { resolve(); },
    run: async () => { started = true; await promise; },
  };
}

describe("archives queued after a turn", () => {
  test("wait one at a time for each character, are asked for once per thread while they wait, and can be asked for again once done", async () => {
    const data = await dataDir();
    const home = held();
    const side = held();
    let again = 0;
    compactLater(data, "ada", "main", home.run);
    compactLater(data, "ada", "main", async () => { again += 1; });
    compactLater(data, "ada", "side", side.run);
    let other = 0;
    compactLater(data, "bo", "main", async () => { other += 1; });
    await until(() => home.started() && other === 1, "home and the other character's archive starting");
    expect(side.started()).toBe(false);
    home.release();
    await until(side.started, "the side thread's archive starting once home's is done");
    compactLater(data, "ada", "main", async () => { again += 1; });
    side.release();
    await until(() => again > 0, "home's archive, asked for again once done, running");
    await stopBackgroundCompactions(data);
    expect(again).toBe(1);
  });

  test("that fail are logged, and the archives after them still run", async () => {
    const data = await dataDir();
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      let ran = 0;
      compactLater(data, "ada", "main", () => Promise.reject(new Error("disk full")));
      compactLater(data, "ada", "side", async () => { ran += 1; });
      await until(() => ran > 0, "the archive after the failed one running");
      expect(ran).toBe(1);
      expect(warned.mock.calls.map(([line]) => String(line))).toEqual(["shore: background compaction for ada/main failed: Error: disk full"]);
    } finally {
      warned.mockRestore();
    }
  });

  test("aren't started while their daemon is stopping, which waits for the one running", async () => {
    const data = await dataDir();
    const home = held();
    let started = 0;
    compactLater(data, "ada", "main", home.run);
    compactLater(data, "ada", "side", async () => { started += 1; });
    await until(home.started, "home's archive starting");
    let stopped = false;
    const stopping = stopBackgroundCompactions(data).then(() => { stopped = true; });
    compactLater(data, "ada", "story", async () => { started += 1; });
    await Bun.sleep(20);
    expect(stopped).toBe(false);
    home.release();
    await stopping;
    expect(started).toBe(0);
    compactLater(data, "ada", "story", async () => { started += 1; });
    await until(() => started > 0, "an archive asked for after the stop running");
    expect(started).toBe(1);
  });
});

describe("an archive after a turn", () => {
  function runner(outcome: () => Promise<CompactionCompletion>, threads: (string | undefined)[] = []): CompactionRunner {
    return {
      run: async (_character, _config, thread) => { threads.push(thread); return await outcome(); },
      applyDeferredEdits: async () => {},
    };
  }

  test("that fails is warned about and goes no further, and one with nothing to archive says nothing", async () => {
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      await compactAfterTurn("ada", CONFIG, "main", runner(async () => ({ kind: "completed", retained: 2 })));
      await compactAfterTurn("ada", CONFIG, "main", runner(async () => ({ kind: "skipped", reason: "empty_or_changed" })));
      expect(warned.mock.calls).toEqual([]);
      await compactAfterTurn("ada", CONFIG, "main", runner(() => Promise.reject(new Error("busy"))));
      expect(warned.mock.calls.map(([line]) => String(line))).toEqual(["shore: compaction after a turn failed for ada/main: Error: busy"]);
    } finally {
      warned.mockRestore();
    }
  });

  test("is queued for the thread the turn was in once its turns or its context reach their limits, never under the least turns unless it is crowded, and never with compaction off", async () => {
    const data = await dataDir();
    const queued = async (limits: Partial<LoadedConfig["app"]["compaction"]>, turns: number, tokens: number, crowded = false): Promise<(string | undefined)[]> => {
      const threads: (string | undefined)[] = [];
      const app = defaultAppConfig();
      app.compaction = { ...app.compaction, enabled: true, min_turns: 3, max_turns: 5, max_context_tokens: 1000, ...limits };
      maybeCompact({ thread: "side", userTurnCount: () => turns }, "ada", { ...CONFIG, app }, data, tokens, runner(async () => ({ kind: "completed", retained: 0 }), threads), crowded);
      compactLater(data, "ada", "after", async () => { threads.push("after"); });
      await until(() => threads.includes("after"), "the queue emptying");
      return threads;
    };
    for (const [limits, turns, tokens, crowded] of [[{}, 2, 5000, false], [{}, 4, 999, false], [{ max_turns: 0, max_context_tokens: 0 }, 90, 90_000, false], [{ enabled: false }, 5, 5000, true]] as const) {
      expect(await queued(limits, turns, tokens, crowded), JSON.stringify([limits, turns, tokens, crowded])).toEqual(["after"]);
    }
    for (const [limits, turns, tokens, crowded] of [[{}, 3, 1000, false], [{}, 5, 0, false], [{}, 0, 0, true], [{ min_turns: 0, max_turns: 0, max_context_tokens: 1 }, 0, 1, false]] as const) {
      expect(await queued(limits, turns, tokens, crowded), JSON.stringify([limits, turns, tokens, crowded])).toEqual(["side", "after"]);
    }
    expect(threadContextTokens(data, "ada", "side"), "what the last turn took up is kept").toBe(1);
  });
});
