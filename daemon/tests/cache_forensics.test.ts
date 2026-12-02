import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { recordCacheCall, type CachePlacement } from "../src/cache/forensics.ts";

const PLACEMENT: CachePlacement = {
  msg_breakpoints: [3], sys_breakpoints: [0], msg_count: 4, sys_blocks: 1, cache_enabled: true, has_existing_markers: false,
  breakpoints_requested: 2, breakpoints_placed: 2, breakpoints_dropped_no_anchor: 0, breakpoints_dropped_over_limit: 0,
};
const USAGE = { input_tokens: 10, output_tokens: 2, cache_read_tokens: 900, cache_creation_tokens: 40 };

function rows(dir: string): Record<string, unknown>[] {
  return readFileSync(join(dir, "cache_forensics.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
}

test("a call made with a forensics folder appends what it placed and what it used there, with its request id when it has one", () => {
  const dir = mkdtempSync(join(tmpdir(), "shore-forensics-"));
  recordCacheCall({ character: "ada", call_type: "message", thinking_enabled: false, rid: "r1", forensics_dir: dir }, "claude-opus", PLACEMENT, USAGE, "warm");
  recordCacheCall({ character: "ada", call_type: "wake", thinking_enabled: false, forensics_dir: dir }, "claude-opus", PLACEMENT, USAGE, "cold");
  const [first, second] = rows(dir).map(({ ts, ...rest }) => [typeof ts, rest]);
  expect(first).toEqual(["string", { character: "ada", call_type: "message", rid: "r1", model: "claude-opus", outcome: "warm", ...PLACEMENT, ...USAGE }]);
  expect(second).toEqual(["string", { character: "ada", call_type: "wake", model: "claude-opus", outcome: "cold", ...PLACEMENT, ...USAGE }]);
  expect(second?.[1]).not.toHaveProperty("rid");
});

test("a call with no forensics folder, or no context at all, records nothing, and a folder that can't be written is passed over", () => {
  const dir = mkdtempSync(join(tmpdir(), "shore-forensics-"));
  recordCacheCall(undefined, "claude-opus", PLACEMENT, USAGE, "warm");
  recordCacheCall({ character: "ada", call_type: "message", thinking_enabled: false }, "claude-opus", PLACEMENT, USAGE, "warm");
  recordCacheCall({ character: "ada", call_type: "message", thinking_enabled: false, forensics_dir: join(dir, "missing") }, "claude-opus", PLACEMENT, USAGE, "warm");
  recordCacheCall({ character: "ada", call_type: "message", thinking_enabled: false, forensics_dir: dir }, "claude-opus", PLACEMENT, USAGE, "warm");
  expect(rows(dir)).toHaveLength(1);
});
