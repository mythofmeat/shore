import { expect, test } from "bun:test";

import { askedFiring, askedWakeFailure, modelCallFailure, startedByUser } from "../src/autonomy/runner.ts";

const T0 = Date.UTC(2026, 9, 30, 12);

test("a wake with nothing that set it off was not started by the user", () => {
  expect(startedByUser([])).toBe(false);
  expect(startedByUser([{ name: "lamp", reason: "", at: T0, file: "lamp.md", byHand: true }])).toBe(true);
});

test("a wake asked for carries its number, the thread it was asked from and its text, and nothing of when it was to start", () => {
  expect(askedFiring({ number: 2, text: "Look in.", thread: "garden", from: "main", askedAt: T0, at: T0 + 1, fromWake: false, limitMs: 60_000 })).toEqual({ name: "", asked: 2, from: "main", reason: "Look in.", at: T0, thread: "garden", limitMs: 60_000 });
});

test("a model call failure is read only from a failed call's own line, and a wake that could not start only from its skipped line", () => {
  const events = (...each: [kind: "call_failed" | "wake", detail: string][]): { events: { kind: "call_failed" | "wake"; detail: string }[] } => ({ events: each.map(([kind, detail]) => ({ kind, detail })) });
  expect(modelCallFailure(events(["wake", "Model call failed on round 1 — overloaded"]))).toBeUndefined();
  expect(modelCallFailure(events(["call_failed", "Wake skipped: no chat model resolves"]))).toBeUndefined();
  expect(modelCallFailure(events(["call_failed", "Model call failed on round 2 — overloaded"]))).toBe("overloaded");
  expect(askedWakeFailure(events(["wake", "Wake skipped: no chat model resolves"]))).toBeUndefined();
  expect(askedWakeFailure(events(["call_failed", 'Wake in "main" stopped: its thread went']))).toBeUndefined();
  expect(askedWakeFailure(events(["call_failed", "Wake skipped: no chat model resolves"]))).toBe("no chat model resolves");
});
