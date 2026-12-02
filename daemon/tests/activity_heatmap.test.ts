import { expect, test } from "bun:test";

import type { ActivityStats } from "../src/autonomy/activity.ts";
import { handleActivityHeatmap } from "../src/tools/activity.ts";

function stats(over: Partial<ActivityStats> = {}): ActivityStats {
  return {
    engagementScore: 0.75,
    consistency: 0.5,
    tempoScore: 0.5,
    sessionCount: 6,
    sessionsPerDay: 1.5,
    hourHistogram: [],
    hourClassifications: [],
    pooledHourHistogram: Array.from({ length: 24 }, (_, hour) => hour / 100),
    pooledHourClassifications: Array.from({ length: 24 }, (_, hour) => (hour === 9 ? "peak" : "normal")),
    weekdayCounts: { Mon: 2, Tue: 1, Wed: 0, Thu: 0, Fri: 1, Sat: 0, Sun: 0 },
    windowMessageCount: 4,
    hasSufficientData: true,
    hasSufficientHeatmap: true,
    medianSessionGap: undefined,
    anomalyZScore: undefined,
    computedAt: 0,
    ...over,
  };
}

test("an activity heatmap shows each hour and each weekday's share of the window, from the tracked stats", () => {
  const asked: number[] = [];
  const heatmap = handleActivityHeatmap({ days: 7 }, (days) => {
    asked.push(days);
    return { stats: stats(), messageCount: 40 };
  });
  expect(asked).toEqual([7]);
  expect(heatmap.hours).toHaveLength(24);
  expect(heatmap.hours[9]).toEqual({ hour: 9, density: 0.09, classification: "peak" });
  expect(heatmap.hours[23]).toEqual({ hour: 23, density: 0.23, classification: "normal" });
  expect(heatmap.weekdays.map((day) => [day.weekday, day.message_count, day.density])).toEqual([
    ["Mon", 2, 0.5], ["Tue", 1, 0.25], ["Wed", 0, 0], ["Thu", 0, 0], ["Fri", 1, 0.25], ["Sat", 0, 0], ["Sun", 0, 0],
  ]);
  expect({ ...heatmap, hours: [], weekdays: [] }).toEqual({
    days: 7, hours: [], weekdays: [], total_messages: 40, messages_in_window: 4, has_sufficient_data: true, engagement_score: 0.75, sessions_per_day: 1.5,
  });
});

test("an hour the stats say nothing of is an empty normal hour, and a window with one message or none gives whole or empty shares", () => {
  const short = handleActivityHeatmap({}, () => ({ stats: stats({ pooledHourHistogram: [0.5], pooledHourClassifications: [] }), messageCount: 1 }));
  expect(short.hours.slice(0, 2)).toEqual([{ hour: 0, density: 0.5, classification: "normal" }, { hour: 1, density: 0, classification: "normal" }]);
  const one = handleActivityHeatmap({}, () => ({ stats: stats({ weekdayCounts: { Mon: 1, Tue: 0, Wed: 0, Thu: 0, Fri: 0, Sat: 0, Sun: 0 }, windowMessageCount: 1 }), messageCount: 1 }));
  expect(one.weekdays.map((day) => day.density)).toEqual([1, 0, 0, 0, 0, 0, 0]);
  const none = handleActivityHeatmap({}, () => ({ stats: stats({ weekdayCounts: { Mon: 0, Tue: 0, Wed: 0, Thu: 0, Fri: 0, Sat: 0, Sun: 0 }, windowMessageCount: 0 }), messageCount: 1 }));
  expect(none.weekdays.map((day) => day.density)).toEqual([0, 0, 0, 0, 0, 0, 0]);
});

test("an activity heatmap with no stats to read is empty", () => {
  expect(handleActivityHeatmap({ days: 3 }, () => undefined)).toEqual({
    days: 3,
    hours: Array.from({ length: 24 }, (_, hour) => ({ hour, density: 0, classification: "normal" })),
    weekdays: (["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const).map((weekday) => ({ weekday, message_count: 0, density: 0 })),
    total_messages: 0,
    messages_in_window: 0,
    has_sufficient_data: false,
    engagement_score: 0,
    sessions_per_day: 0,
  });
});

test("an activity heatmap covers 30 days unless given a whole number of days above zero", () => {
  const daysFor = (days: unknown): number => handleActivityHeatmap({ days }, () => undefined).days;
  expect([undefined, "7", 2.5, -1, 0, 1, 90].map(daysFor)).toEqual([30, 30, 30, 30, 30, 1, 90]);
});
