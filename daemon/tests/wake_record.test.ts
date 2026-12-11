import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import type { BackgroundLoopResult } from "../src/autonomy/background_loop.ts";
import { cutLastWords, forgetWake, keepWakeRecord, recordWakeEnd, stopOf, wakeRecord, wakeStopNote, WakeWords, type WakeEnd, type WakeRecord, type WakeStop } from "../src/autonomy/wake_record.ts";
import { readDocument, writeDocument } from "../src/storage/documents.ts";
import { testTmp } from "./support/tmp.ts";
import { Texts } from "../src/texts/texts.ts";
import { forgetThreadState } from "../src/storage/conversations.ts";

const MINUTE = 60_000;
const T0 = Date.UTC(2026, 9, 30, 12);

async function character(): Promise<string> {
  return join(await mkdtemp(testTmp("shore-wake-record-")), "ada");
}

function loop(over: Partial<BackgroundLoopResult> = {}): BackgroundLoopResult {
  return { rounds: 3, ...over };
}

function wrote(...rounds: [text: string, tool: boolean][]): WakeWords {
  const words = new WakeWords();
  for (const [text, tool] of rounds) {
    words.heard({ role: "assistant", blocks: [{ type: "thinking", thinking: "not this", signature: "s" }, { type: "text", text }, ...(tool ? [{ type: "tool_use" as const, id: "t", name: "read", input: {} }] : [])] });
  }
  return words;
}

function ended(over: Partial<WakeEnd> = {}): WakeEnd {
  return { startedAt: T0 + 60 * MINUTE, endedAt: T0 + 70 * MINUTE, limitMs: 30 * MINUTE, loop: loop(), words: new WakeWords(), sent: false, ...over };
}

const BEFORE: WakeRecord = { through: T0 };

test("a wake's words are the last text it wrote, with or without a tool call after", () => {
  const words = wrote(["Let me look.", true], ["  \n", true]);
  expect(words.last).toBe("Let me look.");
  words.heard({ role: "user", blocks: [{ type: "text", text: "a nudge" }] });
  expect(words.last).toBe("Let me look.");
  words.heard({ role: "assistant", blocks: [{ type: "text", text: " Half " }, { type: "text", text: "done. " }] });
  expect(words.last).toBe("Half done.");
  words.heard({ role: "assistant", blocks: [{ type: "text", text: "One more." }, { type: "tool_use", id: "t", name: "read", input: {} }] });
  expect(words.last).toBe("One more.");
});

test("a wake that finished moves where its thread was looked at up to its start, and keeps nothing of what it wrote", async () => {
  const dir = await character();
  expect(wakeRecord(dir, "ring")).toEqual({});
  recordWakeEnd(dir, "ring", {}, ended());
  expect(wakeRecord(dir, "ring")).toEqual({ through: T0 + 60 * MINUTE });

  recordWakeEnd(dir, "ring", BEFORE, ended({ words: wrote(["Verse three is done.", false]) }));
  expect(wakeRecord(dir, "ring")).toEqual({ through: T0 + 60 * MINUTE });
  expect(wakeRecord(dir, "garden")).toEqual({});
});

test("a wake that was stopped leaves where its thread was looked at alone, and records why, after how many rounds, what it sent and the last thing it wrote", async () => {
  const dir = await character();
  const said = wrote(["Reading the log.", true], ["Now the lamp.", true]);
  recordWakeEnd(dir, "ring", BEFORE, ended({ loop: loop({ timedOut: true, failedRound: 3, rounds: 4 }), words: said, sent: true, limitMs: 90 * MINUTE }));
  expect(wakeRecord(dir, "ring")).toEqual({
    ...BEFORE,
    stopped: { at: T0 + 70 * MINUTE, why: "time", limitMs: 90 * MINUTE, rounds: 4, sent: true, last: "Now the lamp." },
  });

  recordWakeEnd(dir, "ring", {}, ended({ loop: loop({ stoppedAt: "rounds" }) }));
  expect(wakeRecord(dir, "ring")).toEqual({ stopped: { at: T0 + 70 * MINUTE, why: "rounds", limitMs: 30 * MINUTE, rounds: 3, sent: false, last: "" } });

  const long = wrote([`${"é".repeat(1500)}!`, true]);
  recordWakeEnd(dir, "ring", {}, ended({ loop: loop({ stoppedAt: "rounds" }), words: long }));
  expect(wakeRecord(dir, "ring").stopped).toMatchObject({ why: "rounds", last: `${"é".repeat(1500)}… [cut]` });
  expect(cutLastWords("é".repeat(1500))).toBe("é".repeat(1500));

  expect(stopOf(loop())).toBeUndefined();
  expect(stopOf(loop({ stoppedAt: "rounds" }))).toEqual({ why: "rounds" });
  expect(stopOf(loop({ timedOut: true, stoppedAt: "rounds", failedRound: 2, failure: new Error("aborted") }))).toEqual({ why: "time" });
  expect(stopOf(loop({ timedOut: false, stoppedAt: "rounds", failedRound: 2, failure: new Error("aborted") }))).toEqual({ why: "rounds" });
});

test("a wake whose model call failed records that it failed, with the error, and leaves where its thread was looked at alone", async () => {
  const dir = await character();
  const failure = new Error("claude_agent: usage limit reached", { cause: new Error("429") });
  recordWakeEnd(dir, "ring", BEFORE, ended({ loop: loop({ failedRound: 3, failure, rounds: 4 }), words: wrote(["Half done.", true]) }));
  expect(wakeRecord(dir, "ring")).toEqual({
    ...BEFORE,
    stopped: { at: T0 + 70 * MINUTE, why: "failed", error: "claude_agent: usage limit reached", limitMs: 30 * MINUTE, rounds: 4, sent: false, last: "Half done." },
  });
  expect(stopOf(loop({ failedRound: 0, failure: "not an Error" }))).toEqual({ why: "failed", error: "not an Error" });
  expect(stopOf(loop({ failedRound: 1, failure: new Error(`${"é".repeat(99)}ab`) }))).toEqual({ why: "failed", error: `${"é".repeat(99)}ab` });
  expect(stopOf(loop({ failedRound: 1, failure: new Error(`${"é".repeat(99)}abc`) }))).toEqual({ why: "failed", error: `${"é".repeat(99)}ab…` });
  const budget = (summary?: string) => new Error("call refused", { cause: Object.assign(new Error("Budget Monthly is spent until 2026-12-01"), { name: "BudgetBlocked", ...(summary === undefined ? {} : { summary }) }) });
  expect([stopOf(loop({ failedRound: 1, failure: budget("Monthly budget spent") })), stopOf(loop({ failedRound: 1, failure: budget() }))]).toEqual([
    { why: "failed", error: "Monthly budget spent" }, { why: "failed", error: "Budget Monthly is spent until 2026-12-01" },
  ]);
});

test("the next wake is told how the last one was stopped, in these words", () => {
  const stop: WakeStop = { at: T0 + 30 * MINUTE, why: "time", limitMs: 30 * MINUTE, rounds: 4, sent: false, last: "" };
  expect(wakeStopNote(new Texts(), stop, "eve", "UTC")).toBe(
    "[Your last wake here reached its limit of 30 minutes and was stopped at Friday 2026-10-30 · 12:30 PM, after 4 rounds, before it had finished. " +
    "Nothing from it was sent to eve. Whatever it had already changed with its tools is still in place.]",
  );
  expect(wakeStopNote(new Texts(), { ...stop, why: "rounds", rounds: 1, sent: true, last: "Now the lamp." }, "eve", "UTC")).toBe(
    "[Your last wake here used up its rounds of tool use and was stopped at Friday 2026-10-30 · 12:30 PM, after 1 round, before it had finished. " +
    'The message it had already written was still sent to eve. The last thing it wrote: "Now the lamp." Whatever it had already changed with its tools is still in place.]',
  );
  expect(wakeStopNote(new Texts(), { ...stop, why: "interrupted", limitMs: 2 * 60 * MINUTE, rounds: 0 }, "eve", "UTC"), "a record left by a wake from before wakes ran apart").toBe(
    "[Your last wake here was stopped for eve's message at Friday 2026-10-30 · 12:30 PM, after 0 rounds, before it had finished. " +
    "Nothing from it was sent to eve. Whatever it had already changed with its tools is still in place.]",
  );
  expect(wakeStopNote(new Texts(), { ...stop, limitMs: 2 * 60 * MINUTE }, "eve", "UTC")).toStartWith("[Your last wake here reached its limit of 2 hours and was stopped at ");
  expect(wakeStopNote(new Texts(), { ...stop, why: "failed", error: "usage limit reached", rounds: 73, last: "Half done." }, "eve", "UTC")).toBe(
    '[Your last wake here failed at Friday 2026-10-30 · 12:30 PM, after 73 rounds, before it had finished, with this error: "usage limit reached". ' +
    'Nothing from it was sent to eve. The last thing it wrote: "Half done." Whatever it had already changed with its tools is still in place.]',
  );
});

test("a record goes when its thread's folder and state do", async () => {
  const dir = await character();
  keepWakeRecord(dir, "ring", { through: T0 });
  expect(wakeRecord(dir, "ring")).toEqual({ through: T0 });
  rmSync(join(dir, "threads", "ring"), { recursive: true, force: true });
  forgetThreadState(join(dir, ".."), "ada", "ring");
  expect(wakeRecord(dir, "ring")).toEqual({});
});

test("a record that can't be read is taken as none", async () => {
  const dir = await character();
  writeDocument(join(dir, "threads/ring/wake.json"), "{ not json");
  expect(wakeRecord(dir, "ring")).toEqual({});
});

const START = T0 + 60 * MINUTE;
const STOP: WakeStop = { at: T0 + 70 * MINUTE, why: "time", limitMs: 30 * MINUTE, rounds: 4, sent: true, last: "Now the lamp." };

test("forgetting a wake that finished puts where its thread was looked at back to the start of the last wake before it, or forgets the record when there was none", async () => {
  const dir = await character();
  keepWakeRecord(dir, "ring", { through: START });
  forgetWake(dir, "ring", START, [T0, T0 + 30 * MINUTE]);
  expect(wakeRecord(dir, "ring")).toEqual({ through: T0 + 30 * MINUTE });

  keepWakeRecord(dir, "ring", { through: START });
  forgetWake(dir, "ring", START, [T0, START]);
  expect(wakeRecord(dir, "ring"), "its own opening, if it is still there, is neither before nor after it").toEqual({ through: T0 });

  keepWakeRecord(dir, "ring", { through: START });
  forgetWake(dir, "ring", START, []);
  expect(readDocument(join(dir, "threads/ring/wake.json"))).toBeUndefined();
});

test("forgetting a wake that was stopped drops what it was stopped on and keeps where its thread was looked at, while what a wake before it left stays", async () => {
  const dir = await character();
  keepWakeRecord(dir, "ring", { through: T0, stopped: STOP });
  forgetWake(dir, "ring", START, [T0]);
  expect(wakeRecord(dir, "ring")).toEqual({ through: T0 });

  keepWakeRecord(dir, "ring", { stopped: { ...STOP, at: START } });
  forgetWake(dir, "ring", START, []);
  expect(readDocument(join(dir, "threads/ring/wake.json"))).toBeUndefined();

  const earlier: WakeRecord = { through: T0, stopped: { ...STOP, at: START - 1 } };
  keepWakeRecord(dir, "ring", earlier);
  forgetWake(dir, "ring", START, [T0, T0 + 10 * MINUTE]);
  expect(wakeRecord(dir, "ring"), "a wake deleted before it wrote its record").toEqual(earlier);
});

test("forgetting a wake leaves the record alone once a later wake has opened in its thread, and touches no other thread", async () => {
  const dir = await character();
  const later: WakeRecord = { through: START, stopped: STOP };
  keepWakeRecord(dir, "ring", later);
  keepWakeRecord(dir, "garden", { through: START });
  forgetWake(dir, "ring", START, [T0, START + 1]);
  expect(wakeRecord(dir, "ring")).toEqual(later);
  expect(wakeRecord(dir, "garden")).toEqual({ through: START });
});

test("each wake's end keeps the record it replaced, and forgetting the latest wake puts that back as it was, however its wake before it ended, once and again", async () => {
  const dir = await character();
  const replaced = (): unknown => JSON.parse(readDocument(join(dir, "threads/ring/wake_replaced.json")) ?? "null");
  const at = (minutes: number): Partial<WakeEnd> => ({ startedAt: T0 + minutes * MINUTE, endedAt: T0 + (minutes + 10) * MINUTE });
  recordWakeEnd(dir, "ring", wakeRecord(dir, "ring"), ended(at(0)));
  recordWakeEnd(dir, "ring", wakeRecord(dir, "ring"), ended({ ...at(60), loop: loop({ timedOut: true, rounds: 4 }), words: wrote(["Now the lamp.", false]), sent: true }));
  const cutOff: WakeRecord = { through: T0, stopped: { why: "time", at: T0 + 70 * MINUTE, limitMs: 30 * MINUTE, rounds: 4, sent: true, last: "Now the lamp." } };
  expect(wakeRecord(dir, "ring")).toEqual(cutOff);
  recordWakeEnd(dir, "ring", wakeRecord(dir, "ring"), ended(at(120)));
  expect([wakeRecord(dir, "ring"), replaced()]).toEqual([{ through: T0 + 120 * MINUTE }, { replaced: [
    { started: T0, record: {} },
    { started: T0 + 60 * MINUTE, record: { through: T0 } },
    { started: T0 + 120 * MINUTE, record: cutOff },
  ] }]);

  forgetWake(dir, "ring", T0 + 120 * MINUTE, [T0, T0 + 60 * MINUTE]);
  expect([wakeRecord(dir, "ring"), replaced()]).toEqual([cutOff, { replaced: [{ started: T0, record: {} }, { started: T0 + 60 * MINUTE, record: { through: T0 } }] }]);
  forgetWake(dir, "ring", T0 + 60 * MINUTE, [T0]);
  expect(wakeRecord(dir, "ring")).toEqual({ through: T0 });
  forgetWake(dir, "ring", T0, []);
  expect([readDocument(join(dir, "threads/ring/wake.json")), replaced()]).toEqual([undefined, { replaced: [] }]);
});

test("only the records the last 20 wakes replaced are kept, and they go when their thread's folder and state do", async () => {
  const dir = await character();
  for (let wake = 0; wake < 21; wake += 1) recordWakeEnd(dir, "ring", wakeRecord(dir, "ring"), ended({ startedAt: T0 + wake * MINUTE }));
  const kept = (JSON.parse(readDocument(join(dir, "threads/ring/wake_replaced.json")) ?? "{}") as { replaced: { started: number; record: WakeRecord }[] }).replaced;
  expect([kept.length, kept[0], kept.at(-1)]).toEqual([20, { started: T0 + MINUTE, record: { through: T0 } }, { started: T0 + 20 * MINUTE, record: { through: T0 + 19 * MINUTE } }]);
  rmSync(join(dir, "threads", "ring"), { recursive: true, force: true });
  forgetThreadState(join(dir, ".."), "ada", "ring");
  expect(readDocument(join(dir, "threads/ring/wake_replaced.json"))).toBeUndefined();
});
