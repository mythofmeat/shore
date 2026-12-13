import { expect, test } from "bun:test";

import type { ToolTurn } from "../src/handler/generation.ts";
import { sharedToolDeps, type SharedToolDeps } from "../src/runtime.ts";
import type { McpHolder } from "../src/tools/mcp_holder.ts";

function world(): { deps: (more?: SharedToolDeps) => ReturnType<typeof sharedToolDeps> } {
  const mcp = { callView: () => ({ call: async () => "unused" }), current: { toolDefsFiltered: () => [], namesMatching: () => [] } } as unknown as McpHolder;
  return { deps: (more = {}) => sharedToolDeps(mcp, more) };
}

test("a turn's signal and thread go to its tools, and tools made outside a turn have neither", async () => {
  const { deps } = world();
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
  const { deps } = world();
  const asked: string[] = [];
  const upToDate = deps({ historyIndex: () => ({ bringUpToDate: async (character: string) => { asked.push(character); } }) }).historyUpToDate;
  if (upToDate === undefined) throw new Error("the deps offer no historyUpToDate");
  await upToDate("ada");
  expect(asked).toEqual(["ada"]);
  const missing = deps({ historyIndex: () => undefined }).historyUpToDate;
  await missing?.("ada");
  expect(["historyUpToDate" in deps(), asked]).toEqual([false, ["ada"]]);
});
