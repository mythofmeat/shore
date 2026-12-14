import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  AlarmError, afterRinging, alarmErrorText, alarmsFile, changeAlarms, cleanNote, dueAlarms, everyKey, MAX_NOTE_LENGTH, nextAfter, parseEvery, parseWhen,
  readAlarms, requireEvery, requireWhen, retryDelayMs, upcoming, wakeBegun, wakeFailed, withNewAlarm, withoutAlarm, writeAlarms, type AlarmRecord, type AlarmsIndex,
} from "../src/engine/alarms.ts";
import { alarmViews } from "../src/commands/projects.ts";
import { Texts } from "../src/texts/texts.ts";
import { required } from "../src/util/required.ts";
import { testTmp } from "./support/tmp.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-11-18T14:30:00Z");
const NEW_YORK = "America/New_York";

const iso = (instant: number | undefined) => instant === undefined ? undefined : new Date(instant).toISOString();
const when = (text: string, now = NOW, zone = "UTC") => iso(parseWhen(text, now, zone));

function alarm(id: number, at: string, extra: Partial<AlarmRecord> = {}): AlarmRecord {
  return { id, at, note: `note ${String(id)}`, created_at: "2026-11-01T00:00:00.000Z", created_by: "user", ...extra };
}

function index(alarms: AlarmRecord[], next_id = 10): AlarmsIndex {
  return { version: 1, next_id, alarms };
}

function refusal(run: () => unknown): { kind: string; message: string; name: string } | undefined {
  try {
    run();
  } catch (error) {
    if (!(error instanceof AlarmError)) throw error;
    return { kind: error.kind, message: error.message, name: error.text.name };
  }
  return undefined;
}

describe("a time to ring", () => {
  test("a length from now is read in minutes, hours, days and weeks, with or without in, spaces and parts added up", () => {
    expect([when("in 90m"), when("90 minutes"), when("1h 30m"), when("in 1 hr 30 mins"), when("IN 1H30M")]).toEqual(Array.from({ length: 5 }, () => iso(NOW + 90 * MINUTE)));
    expect([when("2 hours"), when("in 2hrs"), when("1 hour 1 minute"), when("3d"), when("in 1 day"), when("1w"), when("2 wk"), when("1 week 1 day")]).toEqual([
      iso(NOW + 2 * HOUR), iso(NOW + 2 * HOUR), iso(NOW + HOUR + MINUTE), iso(NOW + 3 * DAY), iso(NOW + DAY), iso(NOW + 7 * DAY), iso(NOW + 14 * DAY), iso(NOW + 8 * DAY),
    ]);
  });

  test("a length of nothing, a unit Shore doesn't know, and a time past a century from now are not times", () => {
    expect([when("in 0m"), when("0h 0m"), when("in 1 dog"), when("1 month"), when("in 2"), when("in"), when(""), when("soonish")]).toEqual(Array.from<undefined>({ length: 8 }).fill(undefined));
    expect([when("in 36525d"), when("in 36526d"), when("in 99999999999999 weeks")]).toEqual([iso(NOW + 36_525 * DAY), undefined, undefined]);
  });

  test("a date rings at nine in the morning there unless a time is given, and a date that doesn't exist is not one", () => {
    expect([when("2026-11-20"), when("2026-11-20 17:45"), when("2026-11-20T5pm"), when(" 2026-11-20 9:05 am ")]).toEqual([
      "2026-11-20T09:00:00.000Z", "2026-11-20T17:45:00.000Z", "2026-11-20T17:00:00.000Z", "2026-11-20T09:05:00.000Z",
    ]);
    expect(when("2026-11-20", NOW, NEW_YORK)).toBe("2026-11-20T14:00:00.000Z");
    expect([when("2026-02-30"), when("2026-11-20 25:00"), when("2026-11-20 noon"), when("2026-13-01")]).toEqual(Array.from<undefined>({ length: 4 }).fill(undefined));
  });

  test("an instant with its offset is taken as it is, and one that doesn't exist is not a time", () => {
    expect([when("2026-11-20T10:00:00+02:00"), when("2026-11-20T10:00Z"), when("2026-11-20T10:00:00-0500")]).toEqual([
      "2026-11-20T08:00:00.000Z", "2026-11-20T10:00:00.000Z", "2026-11-20T15:00:00.000Z",
    ]);
    expect([when("2026-13-45T10:00Z"), when("2026-11-20T10:00")]).toEqual([undefined, "2026-11-20T10:00:00.000Z"]);
  });

  test("a time of day is the next one, today while it is still ahead and tomorrow once it has come", () => {
    expect([when("5pm"), when("14:31"), when("14:30"), when("2pm"), when("12am"), when("12pm"), when("23:59")]).toEqual([
      "2026-11-18T17:00:00.000Z", "2026-11-18T14:31:00.000Z", "2026-11-19T14:30:00.000Z", "2026-11-19T14:00:00.000Z",
      "2026-11-19T00:00:00.000Z", "2026-11-19T12:00:00.000Z", "2026-11-18T23:59:00.000Z",
    ]);
    expect([when("9 a.m."), when("9a"), when("9:15PM"), when("9 pm."), when("7:05 P.M")]).toEqual([
      "2026-11-19T09:00:00.000Z", "2026-11-19T09:00:00.000Z", "2026-11-18T21:15:00.000Z", "2026-11-18T21:00:00.000Z", "2026-11-18T19:05:00.000Z",
    ]);
    expect([when("1pm"), when("1am"), when("1:59 pm")]).toEqual(["2026-11-19T13:00:00.000Z", "2026-11-19T01:00:00.000Z", "2026-11-19T13:59:00.000Z"]);
    expect([when("13pm"), when("0am"), when("7:60pm"), when("24:00"), when("9:5pm"), when("14:60"), when("123:00")]).toEqual(Array.from<undefined>({ length: 7 }).fill(undefined));
  });

  test("a time of day is read on the clock of the zone given", () => {
    expect([when("5pm", NOW, NEW_YORK), when("9am", NOW, NEW_YORK), when("9:30", NOW, NEW_YORK), when("9:31", NOW, NEW_YORK)]).toEqual([
      "2026-11-18T22:00:00.000Z", "2026-11-19T14:00:00.000Z", "2026-11-19T14:30:00.000Z", "2026-11-18T14:31:00.000Z",
    ]);
  });

  test("today, tomorrow and a weekday of three letters or more ring at nine unless a time is given", () => {
    expect([when("tomorrow"), when("Tomorrow 8pm"), when("today 5pm"), when("fri"), when("Saturday 7:30"), when("sun"), when("thur 6am")]).toEqual([
      "2026-11-19T09:00:00.000Z", "2026-11-19T20:00:00.000Z", "2026-11-18T17:00:00.000Z", "2026-11-20T09:00:00.000Z",
      "2026-11-21T07:30:00.000Z", "2026-11-22T09:00:00.000Z", "2026-11-19T06:00:00.000Z",
    ]);
    expect([when("we"), when("tomorrow noon"), when("someday 9am"), when("tomorrow 13pm")]).toEqual(Array.from<undefined>({ length: 4 }).fill(undefined));
  });

  test("today's weekday is today while its time is ahead and next week once it has passed, but today is today even when its time has passed", () => {
    expect([when("wednesday 3pm"), when("wed 2pm"), when("wed"), when("TODAY 9am"), when("today")]).toEqual([
      "2026-11-18T15:00:00.000Z", "2026-11-25T14:00:00.000Z", "2026-11-25T09:00:00.000Z", "2026-11-18T09:00:00.000Z", "2026-11-18T09:00:00.000Z",
    ]);
    expect([when("wed 14:30"), when("wed 14:31"), when("mon"), when("tue 23:59")]).toEqual([
      "2026-11-25T14:30:00.000Z", "2026-11-18T14:31:00.000Z", "2026-11-23T09:00:00.000Z", "2026-11-24T23:59:00.000Z",
    ]);
  });

  test("a day named across a change of the clocks rings at the time on the new clock", () => {
    const saturdayNoon = Date.parse("2026-10-31T16:00:00Z");
    expect([when("tomorrow", saturdayNoon, NEW_YORK), when("in 1d", saturdayNoon, NEW_YORK), when("sun 8pm", saturdayNoon, NEW_YORK)]).toEqual([
      "2026-11-01T14:00:00.000Z", "2026-11-01T16:00:00.000Z", "2026-11-02T01:00:00.000Z",
    ]);
  });

  test("a time is refused with its own words when it can't be read and when it has passed", () => {
    expect(requireWhen(" in 2h ", NOW, "UTC")).toBe(NOW + 2 * HOUR);
    expect(refusal(() => requireWhen(" soonish ", NOW, "UTC"))).toEqual({
      kind: "invalid_when", name: "alarms_when_form",
      message: "\"soonish\" isn't a time Shore can read. Give a local time like 18:00, 6pm, \"tomorrow 9:00\", \"fri 18:00\" or \"2026-12-24 08:00\", or a length like \"in 2h\".",
    });
    expect(refusal(() => requireWhen("today 9am", NOW, "UTC"))).toEqual({ kind: "invalid_when", name: "alarms_when_past", message: "\"today 9am\" has already passed." });
    expect(refusal(() => requireWhen("2026-11-18T14:30:00Z", NOW, "UTC"))?.name).toBe("alarms_when_past");
    let thrown: unknown;
    try {
      requireWhen("soonish", NOW, "UTC");
    } catch (error) {
      thrown = error;
    }
    expect([thrown instanceof AlarmError, thrown instanceof Error ? thrown.name : undefined]).toEqual([true, "AlarmError"]);
  });
});

describe("how often an alarm rings again", () => {
  test("is a number and a unit, or a word for one of them", () => {
    expect(["30m", "2 hours", " 3D ", "90 mins", "1 week", "4hr", "2 wk", "1 minute", "5 days"].map(parseEvery)).toEqual([
      { count: 30, unit: "m" }, { count: 2, unit: "h" }, { count: 3, unit: "d" }, { count: 90, unit: "m" }, { count: 1, unit: "w" },
      { count: 4, unit: "h" }, { count: 2, unit: "w" }, { count: 1, unit: "m" }, { count: 5, unit: "d" },
    ]);
    expect(["hourly", "Daily", "day", "weekly", "week", "hour"].map(parseEvery)).toEqual([
      { count: 1, unit: "h" }, { count: 1, unit: "d" }, { count: 1, unit: "d" }, { count: 1, unit: "w" }, { count: 1, unit: "w" }, { count: 1, unit: "h" },
    ]);
  });

  test("is never nothing, a unit Shore doesn't know, more than one part, or more than a year", () => {
    expect(["0m", "1 dog", "1h30m", "monthly", "every 2h", "", "m", "-1d"].map(parseEvery)).toEqual(Array.from<undefined>({ length: 8 }).fill(undefined));
    expect(["366d", "367d", "52w", "53w", "8784h", "8785h", "527040m", "527041m"].map(parseEvery)).toEqual([
      { count: 366, unit: "d" }, undefined, { count: 52, unit: "w" }, undefined, { count: 8784, unit: "h" }, undefined, { count: 527_040, unit: "m" }, undefined,
    ]);
  });

  test("is kept as its count and unit, and refused with its own words", () => {
    expect([everyKey({ count: 30, unit: "m" }), everyKey(requireEvery(" daily "))]).toEqual(["30m", "1d"]);
    expect(refusal(() => requireEvery(" 1 dog "))).toEqual({
      kind: "invalid_every", name: "alarms_every_form",
      message: "\"1 dog\" isn't how often Shore can read. Give a number and m, h, d or w, a year at most, like 30m, 2h, 1d or 1w.",
    });
  });

  test("the next ring after now is a whole number of steps on, and minutes and hours step by the clock's length", () => {
    const at = Date.parse("2026-11-18T09:00:00Z");
    const hourly = { count: 1, unit: "h" } as const;
    expect([
      nextAfter(at, hourly, at + 30 * MINUTE, "UTC"), nextAfter(at, hourly, at + 3 * HOUR, "UTC"), nextAfter(at, hourly, at + 3.5 * HOUR, "UTC"),
      nextAfter(at, hourly, at - 5 * HOUR, "UTC"), nextAfter(at, { count: 30, unit: "m" }, at + 85 * MINUTE, "UTC"), nextAfter(at, { count: 2, unit: "h" }, at, NEW_YORK),
    ].map(iso)).toEqual([
      "2026-11-18T10:00:00.000Z", "2026-11-18T13:00:00.000Z", "2026-11-18T13:00:00.000Z", "2026-11-18T10:00:00.000Z", "2026-11-18T10:30:00.000Z", "2026-11-18T11:00:00.000Z",
    ]);
  });

  test("days and weeks keep the time on the clock across a change of the clocks", () => {
    const fridayNine = Date.parse("2026-10-30T13:00:00Z");
    expect([
      nextAfter(Date.parse("2026-10-31T13:00:00Z"), { count: 1, unit: "d" }, Date.parse("2026-10-31T13:01:00Z"), NEW_YORK),
      nextAfter(Date.parse("2026-10-28T13:00:00Z"), { count: 1, unit: "w" }, Date.parse("2026-11-01T00:00:00Z"), NEW_YORK),
      nextAfter(fridayNine, { count: 2, unit: "d" }, Date.parse("2026-11-03T15:00:00Z"), NEW_YORK),
      nextAfter(fridayNine, { count: 2, unit: "d" }, Date.parse("2026-11-03T13:30:00Z"), NEW_YORK),
      nextAfter(fridayNine, { count: 1, unit: "d" }, fridayNine, NEW_YORK),
    ].map(iso)).toEqual(["2026-11-01T14:00:00.000Z", "2026-11-04T14:00:00.000Z", "2026-11-05T14:00:00.000Z", "2026-11-03T14:00:00.000Z", "2026-10-31T13:00:00.000Z"]);
  });
});

describe("an alarm's note", () => {
  test("is trimmed, and refused when empty or too long", () => {
    expect([cleanNote("  water the plants \n"), cleanNote("x".repeat(MAX_NOTE_LENGTH)).length]).toEqual(["water the plants", 4000]);
    expect(refusal(() => cleanNote(" \n "))).toEqual({ kind: "invalid_note", name: "alarms_note_empty", message: "Give the alarm a note: what it is for. It is what you are told when it goes off." });
    expect(refusal(() => cleanNote("x".repeat(MAX_NOTE_LENGTH + 1)))).toEqual({
      kind: "invalid_note", name: "alarms_note_long", message: "The note is too long. Keep it under 4000 characters, and put the rest in a file the note names.",
    });
    expect(cleanNote(` ${"x".repeat(MAX_NOTE_LENGTH)} `).length).toBe(MAX_NOTE_LENGTH);
  });

  test("a refusal is worded again by the texts given, with the values it was refused with", () => {
    const error = refusal(() => withoutAlarm(index([]), 7));
    expect(error).toEqual({ kind: "not_found", name: "alarms_not_found", message: "You have no alarm #7." });
    try {
      withoutAlarm(index([]), 7);
    } catch (thrown) {
      expect(alarmErrorText(Texts.from({ alarms_not_found: "nothing numbered {{id}}" }), thrown as AlarmError)).toBe("nothing numbered 7");
    }
  });
});

describe("the alarms of a character", () => {
  test("a new alarm takes the next number and keeps only what it was given, with a check's folder only beside a check", () => {
    const first = alarm(3, "2026-11-19T09:00:00.000Z");
    const plain = withNewAlarm(index([first], 4), { at: NOW + HOUR, note: " stretch ", by: "user" }, NOW);
    expect(plain).toEqual({
      index: { version: 1, next_id: 5, alarms: [first, plain.alarm] },
      alarm: { id: 4, at: "2026-11-18T15:30:00.000Z", note: "stretch", created_at: "2026-11-18T14:30:00.000Z", created_by: "user" },
    });
    const full = withNewAlarm(index([], 9), {
      at: NOW + DAY, every: { count: 1, unit: "d" }, project: "garden", note: "water", check: "  ./dry.sh ", cwd: "/home/ada", by: "character", createdIn: "main",
    }, NOW).alarm;
    expect(full).toEqual({
      id: 9, at: "2026-11-19T14:30:00.000Z", every: "1d", project: "garden", note: "water", check: "./dry.sh", cwd: "/home/ada",
      created_at: "2026-11-18T14:30:00.000Z", created_by: "character", created_in: "main",
    });
    expect([
      withNewAlarm(index([]), { at: NOW, note: "a", check: "   ", cwd: "/home/ada", by: "user" }, NOW).alarm,
      withNewAlarm(index([]), { at: NOW, note: "a", cwd: "/home/ada", by: "user" }, NOW).alarm,
    ].map((each) => Object.keys(each))).toEqual([["id", "at", "note", "created_at", "created_by"], ["id", "at", "note", "created_at", "created_by"]]);
    expect(refusal(() => withNewAlarm(index([]), { at: NOW, note: "", by: "user" }, NOW))?.name).toBe("alarms_note_empty");
  });

  test("an alarm is cancelled by its number, and one there isn't is refused", () => {
    const [one, two] = [alarm(1, "2026-11-19T09:00:00.000Z"), alarm(2, "2026-11-20T09:00:00.000Z")];
    expect(withoutAlarm(index([one, two], 3), 1)).toEqual({ index: index([two], 3), alarm: one });
    expect(refusal(() => withoutAlarm(index([one]), 2))?.kind).toBe("not_found");
  });

  test("the alarms due are those at or before now, soonest first and then by number, and upcoming lists them all that way without reordering the index", () => {
    const alarms = [alarm(5, "2026-11-18T14:30:00.000Z"), alarm(2, "2026-11-18T14:30:00.000Z"), alarm(3, "2026-11-18T10:00:00.000Z"), alarm(1, "2026-11-18T14:30:00.001Z"), alarm(4, "2026-11-19T09:00:00.000Z")];
    const kept = index(alarms);
    expect(dueAlarms(kept, NOW).map((each) => each.id)).toEqual([3, 2, 5]);
    expect(upcoming(kept).map((each) => each.id)).toEqual([3, 2, 5, 1, 4]);
    expect(kept.alarms.map((each) => each.id)).toEqual([5, 2, 3, 1, 4]);
  });

  test("an alarm whose wake runs is off the list but kept, and one whose wake failed is back on it with why, due again after a wait that doubles up to an hour", () => {
    const [one, other] = [alarm(1, "2026-11-18T14:00:00.000Z"), alarm(2, "2026-11-18T20:00:00.000Z")];
    const begun = wakeBegun(index([one, other]), 1, { thread: "water", rang: "2026-11-18T14:30:00.000Z", tries: 1 }, NOW);
    expect([begun.alarm?.at, begun.index.alarms.map((each) => each.id), upcoming(begun.index).map((each) => each.id)]).toEqual(["2026-11-18T14:31:00.000Z", [1, 2], [2]]);
    const failed = wakeFailed(begun.index, 1, "no internet", NOW + 5 * 60_000);
    expect(failed.alarm).toEqual({ ...one, at: "2026-11-18T14:36:00.000Z", waking: { thread: "water", rang: "2026-11-18T14:30:00.000Z", tries: 1, failed: { at: "2026-11-18T14:35:00.000Z", text: "no internet" } } });
    expect(upcoming(failed.index)).toEqual([required(failed.alarm), other]);
    expect([1, 2, 6, 7, 2000].map((tries) => retryDelayMs(tries) / 60_000)).toEqual([1, 2, 32, 60, 60]);
    for (const left of [index([other]), index([one, other])]) expect(wakeFailed(left, 1, "x", NOW)).toEqual({ index: left, alarm: undefined });
    expect(wakeBegun(index([other]), 1, { thread: "water", rang: "", tries: 1 }, NOW)).toEqual({ index: index([other]), alarm: undefined });
  });

  test("the list a client gets says that a wake failed, when, why and where, and nothing else about it", () => {
    const waking = { thread: "water", rang: "2026-11-18T14:30:00.000Z", tries: 1, output: "secret", failed: { at: "2026-11-18T14:35:00.000Z", text: "no internet" } };
    const plain = alarm(1, "2026-11-18T14:00:00.000Z");
    const { failed: _failed, ...unfinished } = waking;
    expect(alarmViews(index([plain, { ...plain, id: 2, waking }, { ...plain, id: 3, waking: { ...unfinished, running: "a daemon that crashed" } }]))).toEqual([
      plain, { ...plain, id: 2, wake_failed: { at: "2026-11-18T14:35:00.000Z", text: "no internet", thread: "water" } }, { ...plain, id: 3 },
    ]);
  });

  test("after it rings a one-off alarm is gone, and a repeating one moves to its next time, keeping why it last failed only when it failed again", () => {
    const once = alarm(1, "2026-11-18T14:00:00.000Z");
    const daily = alarm(2, "2026-11-18T09:00:00.000Z", { every: "1d", failed: { at: "2026-11-17T09:00:00.000Z", text: "old" } });
    const odd = alarm(3, "2026-11-18T09:00:00.000Z", { every: "monthly" });
    const other = alarm(4, "2026-11-25T09:00:00.000Z");
    const kept = index([once, daily, odd, other], 5);
    expect(afterRinging(kept, 9, NOW, "UTC")).toBe(kept);
    expect(afterRinging(kept, 1, NOW, "UTC")).toEqual(index([daily, odd, other], 5));
    expect(afterRinging(kept, 3, NOW, "UTC")).toEqual(index([once, daily, other], 5));
    const { failed: _failed, ...cleared } = daily;
    expect(afterRinging(kept, 2, NOW, "UTC")).toEqual(index([once, { ...cleared, at: "2026-11-19T09:00:00.000Z" }, odd, other], 5));
    expect(afterRinging(kept, 2, NOW, "UTC", "the check failed").alarms[1]).toEqual({ ...cleared, at: "2026-11-19T09:00:00.000Z", failed: { at: "2026-11-18T14:30:00.000Z", text: "the check failed" } });
  });
});

describe("the alarms file", () => {
  test("lives in the character's folder, and reads as empty when missing or unreadable", async () => {
    const data = await mkdtemp(testTmp("alarms-"));
    expect(alarmsFile(data, "ada")).toBe(join(data, "ada", "alarms.json"));
    expect(readAlarms(data, "ada")).toEqual({ version: 1, next_id: 1, alarms: [] });
    await mkdir(join(data, "ada"), { recursive: true });
    for (const body of ["{", "null", "[]", "{\"alarms\": 3}"]) {
      await writeFile(alarmsFile(data, "ada"), body);
      expect(readAlarms(data, "ada")).toEqual({ version: 1, next_id: 1, alarms: [] });
    }
  });

  test("keeps only alarms with a number, a time and a note, and numbers the next one past every number in use", async () => {
    const data = await mkdtemp(testTmp("alarms-"));
    const good = alarm(4, "2026-11-19T09:00:00.000Z");
    const read = async (next: unknown) => {
      writeAlarms(data, "ada", { version: 1, next_id: next as number, alarms: [good, { id: "5", at: good.at, note: "x" }, { id: 6, at: "soon", note: "x" }, { id: 7, at: good.at }, null, "x"] as AlarmRecord[] });
      return readAlarms(data, "ada");
    };
    expect(await read(2)).toEqual({ version: 1, next_id: 5, alarms: [good] });
    expect([(await read(12)).next_id, (await read(1.5)).next_id, (await read(12.5)).next_id, (await read("9")).next_id]).toEqual([12, 5, 5, 5]);
    await writeFile(alarmsFile(data, "ada"), JSON.stringify({ alarms: [] }));
    expect(readAlarms(data, "ada").next_id).toBe(1);
  });

  test("is written as indented JSON ending in a newline, and changes made at once are each kept", async () => {
    const data = await mkdtemp(testTmp("alarms-"));
    writeAlarms(data, "ada", index([], 1));
    expect(await readFile(alarmsFile(data, "ada"), "utf8")).toBe("{\n  \"version\": 1,\n  \"next_id\": 1,\n  \"alarms\": []\n}\n");
    const add = (note: string) => changeAlarms(data, "ada", (kept) => {
      const { index: next, alarm: made } = withNewAlarm(kept, { at: NOW, note, by: "user" }, NOW);
      return { index: next, value: made.id };
    });
    expect(await Promise.all([add("one"), add("two"), add("three")])).toEqual([1, 2, 3]);
    expect(readAlarms(data, "ada")).toMatchObject({ next_id: 4, alarms: [{ id: 1, note: "one" }, { id: 2, note: "two" }, { id: 3, note: "three" }] });
    expect(await changeAlarms(data, "bea", (kept) => ({ index: kept, value: kept.next_id }))).toBe(1);
    expect(readAlarms(data, "bea")).toEqual({ version: 1, next_id: 1, alarms: [] });
  });
});
