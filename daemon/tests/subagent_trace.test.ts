import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import type { Message } from "../src/engine/types.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { insertEvent, withStorage } from "../src/storage/store.ts";
import { appendSubagentTrace, readSubagentTraces } from "../src/tools/subagent_trace.ts";
import { testTmp } from "./support/tmp.ts";

async function character(): Promise<{ dir: string; store: (...contents: string[]) => void }> {
  const data = join(testTmp(`subagent-trace-${crypto.randomUUID()}`), "data");
  await mkdir(join(data, "ada"), { recursive: true });
  initializeDatabase(data);
  return {
    dir: join(data, "ada"),
    store: (...contents) => {
      withStorage(data, (db) => {
        for (const content of contents) insertEvent(db, { character: "ada", kind: "subagent", key: "p", timestamp: "2026-12-02T10:00:00Z", content });
      });
    },
  };
}

test("a sub-agent's trace is read back as it was kept, with the time it was kept at when it gave none", async () => {
  const { dir } = await character();
  const messages: Message[] = [{ msg_id: "u1", role: "user", content: "look", images: [], content_blocks: [{ type: "text", text: "look" }], timestamp: "2026-12-02T10:00:00Z" }];
  await appendSubagentTrace(dir, { subagent: "scout", parent_tool_use_id: "p1", rid: "r1", model: "m", messages, messages_expired: true, result: "found it", error: "late" }, () => new Date("2026-12-02T10:00:00Z"));
  const [trace] = await readSubagentTraces(dir);
  expect(trace).toStrictEqual({ ts: trace?.ts ?? "", subagent: "scout", parent_tool_use_id: "p1", rid: "r1", model: "m", messages, messages_expired: true, result: "found it", error: "late" });
  expect(Date.parse(trace?.ts ?? "")).toBe(Date.parse("2026-12-02T10:00:00Z"));
});

test("a kept trace that isn't one is passed over, and what a trace leaves out reads as empty", async () => {
  const { dir, store } = await character();
  store(
    "not json",
    "null",
    "[1]",
    "7",
    JSON.stringify({ subagent: "scout" }),
    JSON.stringify({ parent_tool_use_id: "p0" }),
    JSON.stringify({ subagent: "scout", parent_tool_use_id: "p1", ts: 5, model: 6, messages: "none", messages_expired: "yes", rid: 1, result: 2, error: 3 }),
    JSON.stringify({ subagent: "scout", parent_tool_use_id: "p2", ts: "2026-12-02T10:00:00Z", model: "m", messages: [], messages_expired: false }),
  );
  expect(await readSubagentTraces(dir)).toStrictEqual([
    { ts: "", subagent: "scout", parent_tool_use_id: "p1", model: "", messages: [] },
    { ts: "2026-12-02T10:00:00Z", subagent: "scout", parent_tool_use_id: "p2", model: "m", messages: [] },
  ]);
});
