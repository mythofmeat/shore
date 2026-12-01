import { expect, test } from "bun:test";
import { rankByRoom, roomLeft, usedFraction, type Standing, type UsageReading, type UsageWindow } from "../src/llm/credential_room.ts";

const NOW = Date.parse("2026-05-04T10:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function at(ms: number): string {
  return new Date(ms).toISOString();
}

function reading(percent_used: number, resets_at: string | null = null): UsageReading {
  return { percent_used, resets_at };
}

function session(read: UsageReading | null, cutoff = 0.95, own = false): UsageWindow {
  return { window: "five_hour", label: "session", reading: read, cutoff, own, longest: false };
}

function weekly(read: UsageReading | null, cutoff = 0.98, own = false): UsageWindow {
  return { window: "seven_day", label: "weekly", reading: read, cutoff, own, longest: true };
}

function ranked(items: { name: string; standing: Standing }[], current?: string): string[] {
  return rankByRoom(items, current).map(item => item.name);
}

function ok(resetsAt: number | null, room: number): Standing {
  return { state: "ok", resetsAt, room, reason: "" };
}

function limited(availableAt: number | null): Standing {
  return { state: "limited", reason: "", availableAt, own: false };
}

test("a window counts as unused once its reset time has come, and its use is read as a share between none and all", () => {
  expect(usedFraction(reading(0.7, at(NOW - 1)), NOW)).toBe(0);
  expect(usedFraction(reading(0.7, at(NOW)), NOW)).toBe(0);
  expect(usedFraction(reading(0.7, at(NOW + 1)), NOW)).toBe(0.7);
  expect(usedFraction(reading(0.7), NOW)).toBe(0.7);
  expect(usedFraction(reading(1.5), NOW)).toBe(1);
  expect(usedFraction(reading(-0.2), NOW)).toBe(0);
});

test("a login with no readings is unknown for the reason given, and one with readings has room up to its tightest cutoff", () => {
  expect(roomLeft([session(null), weekly(null)], NOW, "not checked yet")).toEqual({ state: "unknown", reason: "not checked yet" });
  const room = roomLeft([session(reading(0.5, at(NOW + HOUR))), weekly(reading(0.9, at(NOW + 3 * HOUR)))], NOW, "unused");
  expect(room).toMatchObject({ state: "ok", resetsAt: NOW + 3 * HOUR, reason: "session 50% · weekly 90%" });
  expect(room.state === "ok" ? room.room : undefined).toBeCloseTo(0.08, 10);
  const roomy = roomLeft([session(reading(0.125)), weekly(reading(0.2))], NOW, "unused");
  expect(roomy).toMatchObject({ state: "ok", resetsAt: null, reason: "session 13% · weekly 20%" });
  expect(roomy.state === "ok" ? roomy.room : undefined).toBeCloseTo(0.78, 10);
});

test("a login's week only counts as starting when its longest window resets later, and with no longest window it hasn't started", () => {
  const week = (resets: string | null) => roomLeft([session(reading(0.1, at(NOW + HOUR))), weekly(reading(0.2, resets))], NOW, "unused");
  expect(week(at(NOW + 1))).toMatchObject({ state: "ok", resetsAt: NOW + 1 });
  expect(week(at(NOW))).toMatchObject({ state: "ok", resetsAt: null });
  expect(week(at(NOW - HOUR))).toMatchObject({ state: "ok", resetsAt: null });
  expect(week(null)).toMatchObject({ state: "ok", resetsAt: null });
  expect(week("not a time")).toMatchObject({ state: "ok", resetsAt: null });
  expect(roomLeft([session(reading(0.1, at(NOW + HOUR)))], NOW, "unused")).toMatchObject({ state: "ok", resetsAt: null, reason: "session 10%" });
});

test("a window used up to its cutoff limits the login until the last such window resets, and only when every one of them says when", () => {
  expect(roomLeft([session(reading(0.95, at(NOW + HOUR))), weekly(reading(0.5, at(NOW + 9 * HOUR)))], NOW, "unused")).toEqual({
    state: "limited", reason: "session 95% ≥ 95%", availableAt: NOW + HOUR, own: false,
  });
  expect(roomLeft([session(reading(0.96, at(NOW + HOUR)), 0.5, true), weekly(reading(0.99, at(NOW + 9 * HOUR)))], NOW, "unused")).toEqual({
    state: "limited", reason: "session 96% ≥ 50%, weekly 99% ≥ 98%", availableAt: NOW + 9 * HOUR, own: true,
  });
  expect(roomLeft([session(reading(0.97, at(NOW + HOUR))), weekly(reading(0.99))], NOW, "unused")).toEqual({
    state: "limited", reason: "session 97% ≥ 95%, weekly 99% ≥ 98%", availableAt: null, own: false,
  });
});

test("logins rank by state: room first, then limited, then unknown, then out", () => {
  const unknown: Standing = { state: "unknown", reason: "" };
  const out: Standing = { state: "out", reason: "" };
  expect(ranked([
    { name: "out", standing: out },
    { name: "unknown", standing: unknown },
    { name: "limited", standing: limited(null) },
    { name: "ok", standing: ok(null, 0.1) },
  ])).toEqual(["ok", "limited", "unknown", "out"]);
});

test("logins with room rank by the minute their week resets, then the one in use, then the most room, then as given", () => {
  const minuteStart = Math.ceil(NOW / MINUTE) * MINUTE;
  expect(ranked([
    { name: "never", standing: ok(null, 0.9) },
    { name: "later", standing: ok(minuteStart + 2 * HOUR, 0.9) },
    { name: "soon", standing: ok(minuteStart + HOUR, 0.1) },
  ])).toEqual(["soon", "later", "never"]);
  expect(ranked([
    { name: "end of the minute", standing: ok(minuteStart + HOUR + MINUTE - 1, 0.9) },
    { name: "start of the minute", standing: ok(minuteStart + HOUR, 0.2) },
  ])).toEqual(["end of the minute", "start of the minute"]);
  expect(ranked([
    { name: "little", standing: ok(minuteStart, 0.1) },
    { name: "much", standing: ok(minuteStart, 0.5) },
    { name: "in use", standing: ok(minuteStart, 0.2) },
  ], "in use")).toEqual(["in use", "much", "little"]);
  expect(ranked([
    { name: "first", standing: ok(minuteStart, 0.3) },
    { name: "second", standing: ok(minuteStart, 0.3) },
    { name: "in use", standing: ok(minuteStart, 0.1) },
  ], "in use")).toEqual(["in use", "first", "second"]);
  expect(ranked([
    { name: "first", standing: ok(null, 0.3) },
    { name: "second", standing: ok(null, 0.3) },
  ])).toEqual(["first", "second"]);
});

test("limited logins rank by the minute they free up, those that don't say last, and ties stay as given", () => {
  const minuteStart = Math.ceil(NOW / MINUTE) * MINUTE;
  expect(ranked([
    { name: "unsaid", standing: limited(null) },
    { name: "late", standing: limited(minuteStart + 2 * HOUR) },
    { name: "early", standing: limited(minuteStart + HOUR) },
    { name: "also unsaid", standing: limited(null) },
    { name: "early too", standing: limited(minuteStart + HOUR + MINUTE - 1) },
  ], "late")).toEqual(["early", "early too", "late", "unsaid", "also unsaid"]);
});
