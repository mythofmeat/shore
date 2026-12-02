import { hostZone, naiveInZone } from "../ledger/zoned.ts";

export const SESSION_GAP_SECS = 1800;

export const SUFFICIENT_HEATMAP_MSGS = 20;
export const SUFFICIENT_HEATMAP_DAYS = 7;

export const WEEKDAY_HEATMAP_MIN = 5;

export const PEAK_HOUR_THRESHOLD = 1.5;
export const TROUGH_HOUR_THRESHOLD = 0.5;

export const STATS_CACHE_TTL_MS = 60_000;

export const SESSION_MEDIANS_WINDOW = 30;
export const SESSION_TEMPO_WINDOW = 10;

const DAY_MS = 86_400_000;

function gapSecs(a: number, b: number): number {
  return Math.trunc(Math.abs(b - a) / 1000);
}

export type Weekday = "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat" | "Sun";

const WEEKDAY_BY_UTC_DAY: readonly Weekday[] = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
];

export function weekdayOf(at: number): Weekday {
  const day = new Date(at).getUTCDay();
  return WEEKDAY_BY_UTC_DAY[day] ?? "Mon";
}

export function localWallClock(instant: number, zone: string = hostZone()): number {
  const wholeSecond = Math.floor(instant / 1000) * 1000;
  return instant + (naiveInZone(instant, zone) - wholeSecond);
}

export type HourClassification = import("../protocol/ActivityHourClass.ts").ActivityHourClass;

interface Recorded {
  readonly at: number;
  readonly weekday: Weekday;
  readonly hour: number;
  readonly day: number;
}

function record(at: number): Recorded {
  const d = new Date(at);
  return {
    at,
    weekday: WEEKDAY_BY_UTC_DAY[d.getUTCDay()] ?? "Mon",
    hour: d.getUTCHours(),
    day: Math.floor(at / DAY_MS),
  };
}

type WeekdayCounts = Readonly<Record<Weekday, number>>;

export interface ActivityWindow {
  readonly localNow: number;
  readonly days: number;
}

export interface ActivityStats {
  readonly engagementScore: number;
  readonly sessionsPerDay: number;
  readonly hourHistogram: readonly number[];
  readonly hourClassifications: readonly HourClassification[];
  readonly pooledHourHistogram: readonly number[];
  readonly pooledHourClassifications: readonly HourClassification[];
  readonly weekdayCounts: WeekdayCounts;
  readonly windowMessageCount: number;
  readonly hasSufficientHeatmap: boolean;
  readonly medianSessionGap: number | undefined;
  readonly computedAt: number;
}

export class ActivityTracker {
  #timestamps: Recorded[] = [];
  #cached: { stats: ActivityStats; days: number | undefined } | undefined;

  recordMessage(at: number): void {
    this.#timestamps.push(record(at));
    this.#cached = undefined;
  }

  backfill(ats: readonly number[]): void {
    if (this.#timestamps.length > 0 || ats.length === 0) return;
    this.#timestamps = ats.map(record).sort((a, b) => a.at - b.at);
    this.#cached = undefined;
  }

  get messageCount(): number {
    return this.#timestamps.length;
  }

  stats(now: number, today: Weekday, window?: ActivityWindow): ActivityStats {
    const cached = this.#cached;
    if (
      cached !== undefined &&
      cached.days === window?.days &&
      now - cached.stats.computedAt < STATS_CACHE_TTL_MS
    ) {
      return cached.stats;
    }
    return this.recomputeStats(now, today, window);
  }

  recomputeStats(now: number, today: Weekday, window?: ActivityWindow): ActivityStats {
    const stats = { ...this.computeStats(today, window), computedAt: now };
    this.#cached = { stats, days: window?.days };
    return stats;
  }

  computeStats(today: Weekday, window?: ActivityWindow): Omit<ActivityStats, "computedAt"> {
    const source = this.#within(window);
    const distinctDays = countDistinctDays(source);
    const msgCount = source.length;

    const sessions = detectSessions(source);

    const recent = recentSessions(sessions);
    const consistency = consistencyOf(source, distinctDays);
    const sessionGaps = gapsBetweenSessions(recent);
    const tempoScore = computeTempoScore(tempoGaps(recent));
    const hourHistogram = weekdayHourHistogram(source, today);
    const pooledHourHistogram = hourHistogramOf(source);

    return {
      engagementScore: 0.6 * consistency + 0.4 * tempoScore,
      sessionsPerDay: distinctDays > 0 ? sessions.length / distinctDays : 0,
      hourHistogram,
      hourClassifications: classifyHours(hourHistogram),
      pooledHourHistogram,
      pooledHourClassifications: classifyHours(pooledHourHistogram),
      weekdayCounts: countByWeekday(source),
      windowMessageCount: msgCount,
      hasSufficientHeatmap:
        msgCount >= SUFFICIENT_HEATMAP_MSGS && distinctDays >= SUFFICIENT_HEATMAP_DAYS,
      medianSessionGap: median(sessionGaps),
    };
  }

  #within(window: ActivityWindow | undefined): readonly Recorded[] {
    if (window === undefined) return this.#timestamps;
    const cutoff = window.localNow - window.days * DAY_MS;
    return this.#timestamps.filter((ts) => ts.at >= cutoff);
  }
}

function countDistinctDays(source: readonly Recorded[]): number {
  return new Set(source.map((ts) => ts.day)).size;
}

function consistencyOf(source: readonly Recorded[], distinctDays: number): number {
  const first = source[0];
  if (first === undefined) return 0;
  const last = source.at(-1) ?? first;
  return Math.min(distinctDays / Math.max(last.day - first.day + 1, 1), 1);
}

function detectSessions(source: readonly Recorded[]): Recorded[][] {
  const sessions: Recorded[][] = [];
  let current: Recorded[] = [];

  for (const [i, ts] of source.entries()) {
    const prev = source[i - 1];
    if (prev !== undefined && gapSecs(prev.at, ts.at) >= SESSION_GAP_SECS) {
      sessions.push(current);
      current = [];
    }
    current.push(ts);
  }
  sessions.push(current);

  return sessions;
}

function gapsBetweenSessions(sessions: readonly Recorded[][]): number[] {
  const gaps: number[] = [];
  for (const [i, next] of sessions.entries()) {
    const prev = sessions[i - 1];
    const from = prev?.[prev.length - 1];
    const to = next[0];
    if (from === undefined || to === undefined) continue;
    gaps.push(gapSecs(from.at, to.at));
  }
  return gaps;
}

function tempoGaps(sessions: readonly Recorded[][]): number[] {
  const gaps: number[] = [];
  for (const session of sessions) {
    let prev: Recorded | undefined;
    for (const ts of session) {
      if (prev !== undefined) gaps.push(gapSecs(prev.at, ts.at));
      prev = ts;
    }
  }
  return gaps.slice(-SESSION_TEMPO_WINDOW);
}

function hourHistogramOf(source: readonly Recorded[]): number[] {
  const total = Math.max(source.length, 1);
  return Array.from({ length: 24 }, (_unused, hour) => source.filter((ts) => ts.hour === hour).length / total);
}

function weekdayHourHistogram(source: readonly Recorded[], today: Weekday): number[] {
  const onToday = source.filter((ts) => ts.weekday === today);
  return hourHistogramOf(onToday.length >= WEEKDAY_HEATMAP_MIN ? onToday : source);
}

function countByWeekday(source: readonly Recorded[]): WeekdayCounts {
  const counts: Record<Weekday, number> = {
    Mon: 0,
    Tue: 0,
    Wed: 0,
    Thu: 0,
    Fri: 0,
    Sat: 0,
    Sun: 0,
  };
  for (const ts of source) counts[ts.weekday] += 1;
  return counts;
}

export function recentSessions<T>(sessions: readonly T[]): readonly T[] {
  return sessions.slice(-SESSION_MEDIANS_WINDOW);
}

export function computeTempoScore(gaps: readonly number[]): number {
  const med = median(gaps);
  if (med === undefined) return 0.5;
  return 1 / (1 + Math.exp((med - 900) / 400));
}

export function classifyHours(histogram: readonly number[]): HourClassification[] {
  const nonZero = histogram.filter((d) => d > 0);
  const avg =
    nonZero.length === 0 ? 0 : nonZero.reduce((a, b) => a + b, 0) / nonZero.length;

  return histogram.map((density): HourClassification => {
    if (density > avg * PEAK_HOUR_THRESHOLD) return "peak";
    if (density < avg * TROUGH_HOUR_THRESHOLD) return "trough";
    return "normal";
  });
}

export function median(values: readonly number[]): number | undefined {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid];
  if (hi === undefined) return undefined;
  if (sorted.length % 2 !== 0) return hi;
  return ((sorted[mid - 1] ?? hi) + hi) / 2;
}
