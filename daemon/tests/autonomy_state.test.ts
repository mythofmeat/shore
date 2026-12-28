import { expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { CharacterAutonomy, type AutonomyExecutor } from "../src/autonomy/runner.ts";
import { decodeState, encodeState, STATE_FILENAME, STATE_VERSION, type AutonomyStateFile } from "../src/autonomy/state_file.ts";
import { testTmp } from "./support/tmp.ts";

const T0 = Date.UTC(2026, 9, 30, 12);
const HOUR = 3_600_000;

const KEPT = { thread: "main", prompt: "as it was sent" };
const WHOLE = {
  keepalive_thread: "main",
  keepalive_prompt: "as it was sent",
  keepalive_model: "claude-fixture",
  keepalive_interval_ms: 240_000,
  keepalive_last_warm_at: "2026-10-30T11:00:00+00:00",
  keepalive_last_active_at: "2026-10-30T10:59:00+00:00",
};

function file(fields: Record<string, unknown>): string {
  return JSON.stringify({ version: STATE_VERSION, ...fields });
}

test("what a character's keepalive keeps comes back from its state file as it was written, and nothing else is written", () => {
  const kept: AutonomyStateFile = { keepalive: { thread: "side", prompt: "as it was sent", model: "claude-fixture", identity: "key-1", intervalMs: 240_000, lastWarmAt: T0 - HOUR, lastActiveAt: T0 - HOUR - 60_000, pingsSent: 2, maxPings: 6 } };
  expect(decodeState(encodeState(kept))).toEqual(kept);
  const none: AutonomyStateFile = { keepalive: undefined };
  expect(decodeState(encodeState(none))).toEqual(none);
  expect(JSON.parse(encodeState(none))).toEqual({
    version: STATE_VERSION, keepalive_thread: null, keepalive_prompt: null, keepalive_model: null, keepalive_identity: null, keepalive_interval_ms: null,
    keepalive_last_warm_at: null, keepalive_last_active_at: null, keepalive_pings_sent: null, keepalive_max_pings: null,
  });
  expect(encodeState(none)).toStartWith(`{\n  "version": ${String(STATE_VERSION)},\n`);
});

test("a state file that isn't one, or is from a version Shore never wrote, is not read", () => {
  for (const raw of ["{not json", "null", "[]", '"text"', "4", file({ version: 3 }), JSON.stringify({ version: 6, ...WHOLE }), JSON.stringify({})]) expect(decodeState(raw), raw).toBeUndefined();
  expect([(JSON.parse(encodeState({ keepalive: undefined })) as { version: unknown }).version, decodeState(JSON.stringify({ version: 5, ...WHOLE }))?.keepalive?.model]).toEqual([5, "claude-fixture"]);
});

test("a character's state file is written when its keepalive schedule changes, and not again until it changes", async () => {
  const statePath = join(await mkdtemp(testTmp("autonomy-runner-")), STATE_FILENAME);
  const executor: AutonomyExecutor = { ringReminders: async () => {} };
  const runner = new CharacterAutonomy({
    character: "ada", executor, statePath, now: () => T0,
  });
  await runner.persist();
  expect(existsSync(statePath), "nothing has changed yet").toBe(false);
  const schedule = { ...KEPT, model: "claude-fixture", intervalMs: 240_000, lastWarmAt: T0, lastActiveAt: T0 };
  runner.setKeepaliveSchedule(schedule);
  await runner.persist();
  expect(decodeState(encodeState({ keepalive: schedule }))).toEqual(runner.snapshot());
  expect(existsSync(statePath)).toBe(true);
  rmSync(statePath);
  await runner.persist();
  expect(existsSync(statePath), "what was written isn't written again").toBe(false);
  runner.setKeepaliveSchedule({ ...schedule });
  await runner.persist();
  expect(existsSync(statePath), "the same schedule again is no change").toBe(false);
  runner.setKeepaliveSchedule({ ...schedule, pingsSent: 1 });
  await runner.persist();
  expect(existsSync(statePath)).toBe(true);
});

test("a state file from when Shore had wakes of its own is read for its keepalive, and the rest is let go", () => {
  const old = decodeState(JSON.stringify({ version: 4, ticks_without_user: 1, last_user_at: "2026-10-30T11:00:00+00:00", forced_dormant: true, ...WHOLE }));
  expect(old).toEqual({ keepalive: { ...KEPT, model: "claude-fixture", intervalMs: 240_000, lastWarmAt: T0 - HOUR, lastActiveAt: T0 - HOUR - 60_000 } });
});

test("a saved keepalive schedule is read back only when its thread, prompt, model, interval and both times are all there, and its counts only when they are numbers", () => {
  expect(decodeState(file(WHOLE))?.keepalive).toEqual({ ...KEPT, model: "claude-fixture", intervalMs: 240_000, lastWarmAt: T0 - HOUR, lastActiveAt: T0 - HOUR - 60_000 });
  for (const missing of Object.keys(WHOLE)) {
    expect(decodeState(file(Object.fromEntries(Object.entries(WHOLE).filter(([key]) => key !== missing))))?.keepalive, missing).toBeUndefined();
  }
  expect(decodeState(file({ ...WHOLE, keepalive_last_warm_at: "not a time" }))?.keepalive).toBeUndefined();
  expect(decodeState(file({ ...WHOLE, keepalive_interval_ms: "240000" }))?.keepalive).toBeUndefined();
  expect(decodeState(file({ ...WHOLE, keepalive_identity: 3, keepalive_pings_sent: "2", keepalive_max_pings: null }))?.keepalive).toEqual({ ...KEPT, model: "claude-fixture", intervalMs: 240_000, lastWarmAt: T0 - HOUR, lastActiveAt: T0 - HOUR - 60_000 });
});
