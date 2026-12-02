import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { adoptHomeThreadModel } from "../src/config/home_model.ts";
import { parseConfigTable } from "../src/config/loader.ts";
import { ensureThreads, setThreadModel } from "../src/engine/threads.ts";
import { testTmp } from "./support/tmp.ts";

const NOW = "2026-12-02T10:00:00Z";

test("a home thread with no model of its own, or with one that no longer resolves, hands nothing to the character and keeps its pin", async () => {
  const root = await mkdtemp(testTmp("shore-home-model-"));
  const config = parseConfigTable({}, { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "run") }, () => {});
  const unpinned: string[] = [];
  const unpin = async (thread: string): Promise<void> => { unpinned.push(thread); };
  await ensureThreads(config.dirs.data, "ada", NOW);
  const unset = await adoptHomeThreadModel(config, "ada", unpin);
  await setThreadModel(config.dirs.data, "ada", "main", "ghost:gone", NOW);
  const gone = await adoptHomeThreadModel(config, "ada", unpin);
  expect([unset, gone, unpinned]).toEqual([false, false, []]);
});
