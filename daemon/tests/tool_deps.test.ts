import { expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Ask } from "../src/autonomy/asked_list.ts";
import { loadConfig, type LoadedConfig } from "../src/config/loader.ts";
import type { ToolTurn } from "../src/handler/generation.ts";
import { sharedToolDeps, type SharedToolDeps } from "../src/runtime.ts";
import type { McpHolder } from "../src/tools/mcp_holder.ts";
import { Texts } from "../src/texts/texts.ts";
import { testTmp } from "./support/tmp.ts";

async function world(data?: (root: string) => Promise<string>, toml = ""): Promise<{ root: string; config: LoadedConfig; asked: Ask[]; deps: (more?: Partial<SharedToolDeps>) => ReturnType<typeof sharedToolDeps> }> {
  const root = await mkdtemp(testTmp("shore-tool-deps-"));
  await writeFile(join(root, "config.toml"), toml);
  const loaded = loadConfig(join(root, "config.toml"), { env: { SHORE_CONFIG_DIR: root }, onWarn: () => {} });
  const config: LoadedConfig = { ...loaded, dirs: { ...loaded.dirs, data: data === undefined ? join(root, "data") : await data(root) } };
  const asked: Ask[] = [];
  const autonomy = {
    activityStats: () => { throw new Error("no call expected"); },
    wakesMayRun: () => true,
    requestWake: (_character: string, ask: Ask) => { asked.push(ask); return { answer: "queued" }; },
  } as unknown as Parameters<typeof sharedToolDeps>[2];
  const registry = {
    effectiveConfig: () => config,
    listThreads: () => [{ id: "main" }, { id: "ring" }],
    sealedThreads: () => [{ id: "vault" }],
    wakesThread: () => "wakes",
    sealThread: () => { throw new Error("no call expected"); },
  } as unknown as SharedToolDeps["registry"];
  const mcp = { callView: () => ({ call: async () => "unused" }), current: { toolDefsFiltered: () => [], namesMatching: () => [] } } as unknown as McpHolder;
  return { root, config, asked, deps: (more = {}) => sharedToolDeps(config, mcp, autonomy, { registry, ...more }) };
}

test("a wake asked for in a thread the character has no such thread of is refused, and one in an open or sealed thread is queued", async () => {
  const { asked, deps } = await world();
  const wake = deps().wakeInThread;
  if (wake === undefined) throw new Error("the deps offer no wakeInThread");
  const words = { texts: new Texts(), user: "User", clock: () => "", length: () => "" };
  expect(wake("ada", "main", { thread: "nosuch", text: "look", limitMs: undefined, startsAt: undefined }, words)).toEqual({ kind: "no_thread" });
  expect(wake("ada", "main", { thread: "vault", text: "look", limitMs: undefined, startsAt: undefined }, words)).toEqual({ answer: "queued" });
  expect(wake("ada", "main", { thread: "ring", text: "again", limitMs: undefined, startsAt: 1_800_000_000_000 }, words)).toEqual({ answer: "queued" });
  expect(asked.map((each) => [each.thread, each.text, each.at])).toEqual([["vault", "look", undefined], ["ring", "again", 1_800_000_000_000]]);
});

test("a turn's signal and thread go to its tools, and tools made outside a turn have neither", async () => {
  const { deps } = await world();
  const signal = new AbortController().signal;
  const turn: ToolTurn = { send: () => {}, now: () => "2026-11-27T00:00:00Z", newMessageId: () => "m_1", signal, rid: "r_1", thread: "ring" };
  const full = deps({ turn });
  expect([full.signal, full.thread]).toEqual([signal, "ring"]);
  const bare = deps();
  expect(["signal" in bare, "thread" in bare]).toEqual([false, false]);
  const { thread: _thread, ...unthreaded } = turn;
  const elsewhere = deps({ turn: unthreaded });
  expect([elsewhere.signal, "thread" in elsewhere]).toEqual([signal, false]);
});

test("a shell command first brings the character's chat logs up to date, and the deps of a Shore with no reading database skip it", async () => {
  const { deps } = await world();
  const asked: string[] = [];
  const upToDate = deps({ historyIndex: () => ({ bringUpToDate: async (character: string) => { asked.push(character); } }) }).historyUpToDate;
  if (upToDate === undefined) throw new Error("the deps offer no historyUpToDate");
  await upToDate("ada");
  expect(asked).toEqual(["ada"]);
  const missing = deps({ historyIndex: () => undefined }).historyUpToDate;
  await missing?.("ada");
  expect(["historyUpToDate" in deps(), asked]).toEqual([false, ["ada"]]);
});
