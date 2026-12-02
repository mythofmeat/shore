import { expect, test } from "bun:test";

import { inDayWindow, tickDecision, type TickInputs } from "../src/autonomy/tick.ts";

const longIdle: TickInputs = {
  compactionEnabled: true,
  compactionTriggered: false,
  deepArchiveDone: false,
  activeTurnCount: 0,
  minTurns: 0,
  idleSecs: 7200,
  idleTriggerSecs: 0,
  archiveAfterSecs: 3600,
};

test("a long-idle conversation is archived only while archiving is on", () => {
  expect(tickDecision(longIdle)).toEqual({ compaction: undefined, deepArchive: true });
  expect(tickDecision({ ...longIdle, archiveAfterSecs: 0 })).toEqual({ compaction: undefined, deepArchive: false });
});

test("hours that run past midnight begin at their first minute", () => {
  const night = { startMinute: 22 * 60, endMinute: 6 * 60 };
  expect(inDayWindow(night, 22 * 60 - 1)).toBe(false);
  expect(inDayWindow(night, 22 * 60)).toBe(true);
  expect(inDayWindow(night, 6 * 60 - 1)).toBe(true);
  expect(inDayWindow(night, 6 * 60)).toBe(false);
});
