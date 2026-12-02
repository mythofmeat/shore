import { expect, test } from "bun:test";

import { ActivityTracker, classifyHours, localWallClock, median, weekdayOf, type HourClassification } from "../src/autonomy/activity.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MONDAY = Date.UTC(2026, 10, 2);
const NOW = MONDAY + 30 * DAY;

function tracker(...ats: number[]): ActivityTracker {
  const made = new ActivityTracker();
  for (const at of ats) made.recordMessage(at);
  return made;
}

function hours<T>(fill: T, at: Partial<Record<number, T>> = {}): T[] {
  return Array.from({ length: 24 }, (_unused, hour) => at[hour] ?? fill);
}

function tempo(medianGapSecs: number): number {
  return 1 / (1 + Math.exp((medianGapSecs - 900) / 400));
}

function spaced(start: number, gapsSecs: readonly number[]): number[] {
  const ats = [start];
  for (const gap of gapsSecs) ats.push((ats.at(-1) ?? start) + gap * SECOND);
  return ats;
}

test("a tracker that has heard nothing reports an empty, neutral picture", () => {
  expect(new ActivityTracker().stats(NOW, "Mon")).toStrictEqual({
    engagementScore: 0.2,
    sessionsPerDay: 0,
    hourHistogram: hours(0),
    hourClassifications: hours<HourClassification>("normal"),
    pooledHourHistogram: hours(0),
    pooledHourClassifications: hours<HourClassification>("normal"),
    weekdayCounts: { Mon: 0, Tue: 0, Wed: 0, Thu: 0, Fri: 0, Sat: 0, Sun: 0 },
    windowMessageCount: 0,
    hasSufficientHeatmap: false,
    medianSessionGap: undefined,
    computedAt: NOW,
  });
});

test("a single message is one session on one perfectly consistent day", () => {
  const stats = tracker(MONDAY + 9 * HOUR + 15 * MINUTE).stats(NOW, "Mon");
  expect(stats.engagementScore).toBeCloseTo(0.8, 12);
  expect(stats.sessionsPerDay).toBe(1);
  expect(stats.pooledHourHistogram).toEqual(hours(0, { 9: 1 }));
  expect(stats.pooledHourClassifications).toEqual(hours<HourClassification>("trough", { 9: "normal" }));
  expect(stats.weekdayCounts).toEqual({ Mon: 1, Tue: 0, Wed: 0, Thu: 0, Fri: 0, Sat: 0, Sun: 0 });
  expect(stats.windowMessageCount).toBe(1);
  expect(stats.medianSessionGap).toBeUndefined();
});

test("a gap of exactly half an hour starts a new session, and the gap is measured from the session's last message", () => {
  const stats = tracker(...spaced(MONDAY + 10 * HOUR, [1799, 1800])).stats(NOW, "Mon");
  expect(stats.sessionsPerDay).toBe(2);
  expect(stats.medianSessionGap).toBe(1800);
  expect(stats.engagementScore).toBeCloseTo(0.6 + 0.4 * tempo(1799), 12);
});

test("a gap just short of half an hour keeps the session going", () => {
  const stats = tracker(MONDAY + 10 * HOUR, MONDAY + 10 * HOUR + 1_799_999).stats(NOW, "Mon");
  expect(stats.sessionsPerDay).toBe(1);
  expect(stats.medianSessionGap).toBeUndefined();
  expect(stats.engagementScore).toBeCloseTo(0.6 + 0.4 * tempo(1799), 12);
});

test("quick replies within a session raise the tempo score", () => {
  const stats = tracker(...spaced(MONDAY + 8 * HOUR, [500, 500])).stats(NOW, "Mon");
  expect(stats.engagementScore).toBeCloseTo(0.6 + 0.4 / (1 + Math.exp(-1)), 12);
});

test("only the last ten gaps within sessions set the tempo", () => {
  const gaps = Array.from({ length: 12 }, (_unused, i) => (i + 1) * 100);
  const stats = tracker(...spaced(MONDAY + 8 * HOUR, gaps)).stats(NOW, "Mon");
  expect(stats.engagementScore).toBeCloseTo(0.6 + 0.4 * tempo(750), 12);
});

test("only the last thirty sessions set the median gap between sessions", () => {
  const gaps = Array.from({ length: 30 }, (_unused, i) => 2000 + (i + 1) * 100);
  const stats = tracker(...spaced(MONDAY, gaps)).stats(NOW, "Mon");
  expect(stats.medianSessionGap).toBe(3600);
});

test("the hour histogram is today's own once today has five messages, and every day's before that", () => {
  const monday = Array.from({ length: 5 }, (_unused, i) => MONDAY + 9 * HOUR + i * MINUTE);
  const tuesday = MONDAY + DAY + 20 * HOUR;
  const pooled = hours(0, { 9: 5 / 6, 20: 1 / 6 });

  const full = tracker(...monday, tuesday);
  expect(full.computeStats("Mon").hourHistogram).toEqual(hours(0, { 9: 1 }));
  expect(full.computeStats("Mon").hourClassifications).toEqual(hours<HourClassification>("trough", { 9: "normal" }));
  expect(full.computeStats("Mon").pooledHourHistogram).toEqual(pooled);
  expect(full.computeStats("Tue").hourHistogram).toEqual(pooled);

  expect(tracker(...monday.slice(1), tuesday).computeStats("Mon").hourHistogram).toEqual(hours(0, { 9: 4 / 5, 20: 1 / 5 }));
});

test("hours are classed against the average share of the hours that have any messages", () => {
  const counts: Record<number, number> = { 1: 6, 2: 2, 3: 7, 4: 1 };
  const ats = Object.entries(counts).flatMap(([hour, count]) =>
    Array.from({ length: count }, (_unused, i) => MONDAY + Number(hour) * HOUR + i * MINUTE));
  const stats = tracker(...ats).stats(NOW, "Mon");
  expect(stats.pooledHourHistogram).toEqual(hours(0, { 1: 0.375, 2: 0.125, 3: 0.4375, 4: 0.0625 }));
  expect(stats.pooledHourClassifications).toEqual(hours<HourClassification>("trough", { 1: "normal", 2: "normal", 3: "peak" }));
});

test("classing an empty histogram calls every hour normal", () => {
  expect(classifyHours(hours(0))).toEqual(hours<HourClassification>("normal"));
});

test("the heatmap counts as sufficient from twenty messages over seven days", () => {
  const firstDay = Array.from({ length: 14 }, (_unused, i) => MONDAY + 9 * HOUR + i * MINUTE);
  const laterDays = Array.from({ length: 6 }, (_unused, i) => MONDAY + (i + 1) * DAY + 9 * HOUR);

  const enough = tracker(...firstDay, ...laterDays).stats(NOW, "Mon");
  expect(enough.hasSufficientHeatmap).toBe(true);
  expect(enough.weekdayCounts).toEqual({ Mon: 14, Tue: 1, Wed: 1, Thu: 1, Fri: 1, Sat: 1, Sun: 1 });
  expect(enough.sessionsPerDay).toBe(1);

  expect(tracker(...firstDay.slice(1), ...laterDays).stats(NOW, "Mon").hasSufficientHeatmap).toBe(false);
  expect(tracker(...firstDay, MONDAY + 10 * HOUR, ...laterDays.slice(1)).stats(NOW, "Mon").hasSufficientHeatmap).toBe(false);
});

test("a window keeps the messages of its last days, including one exactly on its edge", () => {
  const made = tracker(NOW - DAY - 1, NOW - DAY, NOW - HOUR);
  expect(made.computeStats("Mon", { localNow: NOW, days: 1 }).windowMessageCount).toBe(2);
  expect(made.computeStats("Mon", { localNow: NOW, days: 2 }).windowMessageCount).toBe(3);
  expect(made.computeStats("Mon").windowMessageCount).toBe(3);
});

test("a message at midnight belongs to the day it starts", () => {
  const stats = tracker(MONDAY + DAY - 1, MONDAY + DAY).stats(NOW, "Mon");
  expect(stats.sessionsPerDay).toBe(0.5);
  expect(stats.weekdayCounts).toEqual({ Mon: 1, Tue: 1, Wed: 0, Thu: 0, Fri: 0, Sat: 0, Sun: 0 });
});

test("consistency is the share of days with messages across the span they cover", () => {
  const stats = tracker(MONDAY + 9 * HOUR, MONDAY + 9 * HOUR + 10 * MINUTE, MONDAY + 2 * DAY + 9 * HOUR).stats(NOW, "Mon");
  expect(stats.engagementScore).toBeCloseTo(0.6 * (2 / 3) + 0.4 * tempo(600), 12);
  expect(stats.sessionsPerDay).toBe(1);
  expect(stats.medianSessionGap).toBe(2 * 86_400 - 600);
});

test("messages recorded out of order still split by their gaps and never count as more than fully consistent", () => {
  const stats = tracker(MONDAY + 5 * DAY, MONDAY + 3 * DAY).stats(NOW, "Mon");
  expect(stats.engagementScore).toBeCloseTo(0.8, 12);
  expect(stats.sessionsPerDay).toBe(1);
  expect(stats.medianSessionGap).toBe(2 * 86_400);
});

test("stats are kept for a minute, whatever day is asked about", () => {
  const made = tracker(MONDAY + 9 * HOUR);
  const first = made.stats(NOW, "Mon");
  expect(made.stats(NOW + 59_999, "Tue")).toBe(first);
  const later = made.stats(NOW + 60_000, "Tue");
  expect(later).not.toBe(first);
  expect(later.computedAt).toBe(NOW + 60_000);
});

test("stats for another window are worked out afresh and then kept", () => {
  const made = tracker(NOW - 3 * DAY, NOW - HOUR);
  expect(made.stats(NOW, "Mon").windowMessageCount).toBe(2);
  const week = made.stats(NOW + 1, "Mon", { localNow: NOW, days: 1 });
  expect(week.windowMessageCount).toBe(1);
  expect(week.computedAt).toBe(NOW + 1);
  expect(made.stats(NOW + 2, "Mon", { localNow: NOW, days: 1 })).toBe(week);
});

test("a new message or a backfill drops the kept stats", () => {
  const made = new ActivityTracker();
  expect(made.stats(NOW, "Mon").windowMessageCount).toBe(0);
  made.backfill([NOW - 2 * HOUR, NOW - HOUR]);
  expect(made.stats(NOW + 1, "Mon").windowMessageCount).toBe(2);
  made.recordMessage(NOW - MINUTE);
  expect(made.stats(NOW + 2, "Mon").windowMessageCount).toBe(3);
});

test("a backfill fills an empty tracker in time order", () => {
  const made = new ActivityTracker();
  const start = MONDAY + 9 * HOUR;
  made.backfill([start + 2 * HOUR, start, start + 10 * MINUTE]);
  expect(made.messageCount).toBe(3);
  expect(made.stats(NOW, "Mon").medianSessionGap).toBe(2 * 3600 - 600);
});

test("a backfill never replaces messages the tracker already has, and an empty one changes nothing", () => {
  const made = tracker(MONDAY + 9 * HOUR);
  made.backfill([MONDAY, MONDAY + HOUR]);
  expect(made.messageCount).toBe(1);

  const empty = new ActivityTracker();
  empty.backfill([]);
  expect(empty.messageCount).toBe(0);
  empty.backfill([MONDAY]);
  expect(empty.messageCount).toBe(1);
});

test("each instant is read as the weekday it falls on", () => {
  expect(Array.from({ length: 7 }, (_unused, i) => weekdayOf(MONDAY + i * DAY + 23 * HOUR))).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
});

test("the local wall clock is the instant as read in a zone, milliseconds kept", () => {
  const instant = Date.UTC(2026, 10, 2, 12, 34, 56, 789);
  expect(localWallClock(instant, "UTC")).toBe(instant);
  expect(localWallClock(instant, "Asia/Tokyo")).toBe(instant + 9 * HOUR);
  expect(localWallClock(instant, "Asia/Kolkata")).toBe(instant + 5 * HOUR + 30 * MINUTE);
});

test("the median is the middle value, or the mean of the middle two", () => {
  expect(median([])).toBeUndefined();
  expect(median([7])).toBe(7);
  expect(median([9, 1, 5])).toBe(5);
  expect(median([9, 1, 5, 3])).toBe(4);
  expect(median([2, 10])).toBe(6);
});
