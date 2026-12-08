import { afterEach, beforeEach, expect, jest, test } from "bun:test";

import { AGY_STALL_MS, AgyStalled, AgyStallWatch } from "../src/llm/providers/agy_stall.ts";

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

interface Watched {
  watch: AgyStallWatch;
  turn: AbortController;
  stalls: () => number;
  busy: { now: boolean };
}

function watched(limitMs = 1000): Watched {
  let stalls = 0;
  const busy = { now: false };
  const turn = new AbortController();
  turn.signal.addEventListener("abort", () => {
    stalls += 1;
  });
  const watch = new AgyStallWatch(limitMs, () => busy.now, turn);
  return { watch, turn, stalls: () => stalls, busy };
}

test("an agy turn is given ten minutes of silence before Shore calls it stalled", () => {
  expect(AGY_STALL_MS).toBe(600_000);
});

test("a watch that hears nothing for the whole limit stops the turn as stalled once, and not a moment sooner", () => {
  const { watch, stalls } = watched();
  jest.advanceTimersByTime(999);
  expect([stalls(), watch.stalled]).toEqual([0, false]);
  jest.advanceTimersByTime(1);
  expect([stalls(), watch.stalled]).toEqual([1, true]);
  watch.heard();
  jest.advanceTimersByTime(5000);
  expect(stalls()).toBe(1);
});

test("each word from agy starts the limit again", () => {
  const { watch, stalls } = watched();
  jest.advanceTimersByTime(999);
  watch.heard();
  jest.advanceTimersByTime(999);
  watch.heard();
  jest.advanceTimersByTime(999);
  expect(stalls()).toBe(0);
  jest.advanceTimersByTime(1);
  expect(stalls()).toBe(1);
});

test("while a tool runs, silence is no stall however long it lasts, and once the tool is done the turn stalls at the next check", () => {
  const { watch, stalls, busy } = watched();
  busy.now = true;
  jest.advanceTimersByTime(10_000);
  expect([stalls(), watch.stalled]).toEqual([0, false]);
  busy.now = false;
  jest.advanceTimersByTime(999);
  expect(stalls()).toBe(0);
  jest.advanceTimersByTime(1);
  expect([stalls(), watch.stalled]).toEqual([1, true]);
});

test("once its turn is stopped for any other reason a watch never calls it stalled, even if agy is heard from after", () => {
  const { watch, turn } = watched();
  jest.advanceTimersByTime(500);
  turn.abort();
  jest.advanceTimersByTime(5000);
  expect(watch.stalled).toBe(false);
  watch.heard();
  jest.advanceTimersByTime(5000);
  expect(watch.stalled).toBe(false);
});

test("a stalled turn's error says how long agy was silent, in whole minutes or seconds, and where agy's log is", () => {
  const error = new AgyStalled(600_000, "/data/.agy/acp.log");
  expect(error).toBeInstanceOf(Error);
  expect(error.name).toBe("AgyStalled");
  expect(error.message).toBe("agy sent nothing for 10 minutes while no tool was running, so Shore stopped the turn. agy's log is at /data/.agy/acp.log");
  const said = (ms: number): string => new AgyStalled(ms, "log").message.split(" while ")[0] ?? "";
  expect([60_000, 90_000, 1_400, 2_600, 50].map(said)).toEqual([
    "agy sent nothing for 1 minute",
    "agy sent nothing for 90 seconds",
    "agy sent nothing for 1 second",
    "agy sent nothing for 3 seconds",
    "agy sent nothing for 1 second",
  ]);
});
