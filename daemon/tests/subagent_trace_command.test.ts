import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { CommandError } from "../src/commands/errors.ts";
import { subagentTrace } from "../src/commands/subagent_trace.ts";
import { characterDataDir } from "../src/config/dirs.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { appendSubagentTrace } from "../src/tools/subagent_trace.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

async function traced(count: number): Promise<string> {
  const data = join(testTmp(`subagent-trace-${crypto.randomUUID()}`), "data");
  await mkdir(join(data, "ada"), { recursive: true });
  initializeDatabase(data);
  for (let at = 0; at < count; at += 1) {
    await appendSubagentTrace(characterDataDir(data, "ada"), { subagent: "scout", parent_tool_use_id: `p${String(at)}`, model: "m", messages: [], ts: `2026-12-02T10:00:${String(at).padStart(2, "0")}Z` });
  }
  return data;
}

const parents = (result: { entries: readonly { parent_tool_use_id: string }[] }): string[] => result.entries.map((entry) => entry.parent_tool_use_id);
const range = (from: number, to: number): string[] => Array.from({ length: to - from }, (_, at) => `p${String(from + at)}`);

test("the last twenty traces are shown unless another count is asked for, and a count of zero shows them all", async () => {
  const data = await traced(25);
  const ctx = { dataDir: data, characterName: "ada" };
  const shown = await subagentTrace(ctx, {});
  expect(shown).toEqual({ character: "ada", entries: shown.entries });
  expect(parents(shown)).toEqual(range(5, 25));
  expect(parents(await subagentTrace(ctx, { count: 3 }))).toEqual(range(22, 25));
  expect(parents(await subagentTrace(ctx, { count: 0 }))).toEqual(range(0, 25));
  for (const count of [-1, 2.5, "3"]) expect(parents(await subagentTrace(ctx, { count: count as number }))).toEqual(range(5, 25));
});

test("traces asked for by id are shown however many there are, and ids that aren't text are left out", async () => {
  const data = await traced(25);
  const ctx = { dataDir: data, characterName: "ada" };
  const asked = await subagentTrace(ctx, { ids: ["p3", 5, "p9"] as string[], count: 1 });
  expect([asked.requested_ids, parents(asked)]).toEqual([["p3", "p9"], ["p3", "p9"]]);
  expect(parents(await subagentTrace(ctx, { ids: ["p7"] }))).toEqual(["p7"]);
  for (const ids of [[], [5], "p3"]) {
    const unasked = await subagentTrace(ctx, { ids: ids as unknown as string[] });
    expect([Object.keys(unasked), parents(unasked)]).toEqual([["character", "entries"], range(5, 25)]);
  }
});

test("traces that can't be read are refused, saying why", async () => {
  const root = testTmp(`subagent-trace-${crypto.randomUUID()}`);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "data"), "not a folder");
  const error = await rejectionOf(subagentTrace({ dataDir: join(root, "data"), characterName: "ada" }, {}));
  expect(error).toBeInstanceOf(CommandError);
  expect((error as CommandError).message).toMatch(/^subagent trace read failed: EEXIST: /);
});
