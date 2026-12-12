import { expect, test } from "bun:test";

import { frontmatterOf, nameFromPath, readScheduleFile, type FileRead, type Schedule } from "../src/autonomy/schedule_file.ts";
import { settle, type Problem } from "../src/autonomy/schedule_scan.ts";
import { Texts } from "../src/texts/texts.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = [0, 1, 2, 3, 4, 5, 6];
const SETTINGS = "every, at, check, thread, limit, cooldown, between, wake, name";

function file(settings: readonly string[], text = "Trim the lamp."): string {
  return ["---", "scheduled:", ...settings.map((line) => `  ${line}`), "---", text, ""].join("\n");
}

function read(content: string, path = "notes/lamp.md"): FileRead {
  return readScheduleFile(new Texts(), path, content);
}

function only(settings: readonly string[], text?: string): Schedule | string {
  const got = read(file(settings, text));
  if (got.kind === "none") throw new Error("not a schedule");
  return got.kind === "schedule" ? got.schedule : got.problem;
}

function whenOf(...settings: string[]): Schedule["when"] | string {
  const got = only(settings);
  return typeof got === "string" ? got : got.when;
}

function schedule(over: Partial<Schedule>): Schedule {
  return {
    name: "lamp", file: "notes/lamp.md", folder: "notes", when: { kind: "every", everyMs: HOUR }, wakes: true, text: "Trim the lamp.",
    check: undefined, thread: undefined, limitMs: undefined, cooldownMs: undefined, between: undefined, ...over,
  };
}

test("a schedule is a markdown file with a scheduled section in its frontmatter, and the text under the frontmatter is what its wake is told", () => {
  expect(read("---\nscheduled:\n  every: 1h\n---\nTrim the lamp.\n\nThe wick is short.\n")).toEqual({ kind: "schedule", schedule: schedule({ text: "Trim the lamp.\n\nThe wick is short." }) });
  expect(read("---\nscheduled:\n  every: 1h\n---\n\n\n  Trim the lamp.  \n\n")).toEqual({ kind: "schedule", schedule: schedule({}) });
  expect(read("﻿---\r\nscheduled:\r\n  every: 1h\r\n--- \r\nTrim the lamp.\r\n")).toEqual({ kind: "schedule", schedule: schedule({}) });
  expect(read(file(["every: 1h", "check: './mail.sh  '", "thread: ring", "limit: 2h", "cooldown: 6h", "between: 08:00-23:00", "name: '  mail '"], ""), "mail/README.md")).toEqual({
    kind: "schedule",
    schedule: {
      name: "mail", file: "mail/README.md", folder: "mail", when: { kind: "every", everyMs: HOUR }, wakes: true, text: "",
      check: "./mail.sh", thread: "ring", limitMs: 2 * HOUR, cooldownMs: 6 * HOUR, between: { startMinute: 8 * 60, endMinute: 23 * 60 },
    },
  });
});

test("a file without frontmatter, or with frontmatter that has no scheduled section, isn't a schedule, and neither is one whose frontmatter never closes", () => {
  for (const content of [
    "", "Trim the lamp.\n", "scheduled:\n  every: 1h\n", " ---\nscheduled:\n  every: 1h\n---\n", "---\nscheduled:\n  every: 1h\nTrim the lamp.\n",
    "---\ntitle: Notes\n---\nscheduled: not here\n", "---\n---\nscheduled:\n  every: 1h\n", "---\njust words\n---\n", "---\n- every\n- 1h\n---\n",
    "---\ntitle: [unclosed\n---\nNotes.\n",
  ]) {
    expect(read(content), content).toEqual({ kind: "none" });
  }
  expect(frontmatterOf("---\na: 1\n---\nFirst.\n\nSecond.\n")).toEqual({ yaml: "a: 1", text: "First.\n\nSecond." });
  expect(frontmatterOf("---\na: 1\nb: 2\n---")).toEqual({ yaml: "a: 1\nb: 2", text: "" });
  expect(frontmatterOf("---\n---\n")).toEqual({ yaml: "", text: "" });
  expect(frontmatterOf("--\na: 1\n---\n")).toBeUndefined();
});

test("a schedule is named for its file without .md, a README for its folder, and a name of its own takes their place", () => {
  expect(nameFromPath("notes/Tide-Table.MD")).toBe("Tide-Table");
  expect(nameFromPath("garden/README.md")).toBe("garden");
  expect(nameFromPath("/home/ada/workspace/garden/readme.md")).toBe("garden");
  expect(nameFromPath("notes/readme-first.md")).toBe("readme-first");
  expect(nameFromPath("notes/lamp.txt")).toBe("lamp.txt");
  expect(readScheduleFile(new Texts(), "garden/README.md", file(["every: 1h"]))).toMatchObject({ kind: "schedule", schedule: { name: "garden", folder: "garden" } });
  expect(readScheduleFile(new Texts(), "/srv/boat/README.md", file(["every: 1h"]), "boat")).toMatchObject({ kind: "schedule", schedule: { name: "boat", file: "/srv/boat/README.md", folder: "/srv/boat" } });
  expect(only(["every: 1h", "name: 7"])).toMatchObject({ name: "7" });
  expect(only(["every: 1h", `name: ${"a".repeat(64)}`])).toMatchObject({ name: "a".repeat(64) });
  expect(only(["every: 1h", `name: ${"🕯".repeat(64)}`])).toMatchObject({ name: "🕯".repeat(64) });
  const tooLong = "`name` must be one line of at most 64 characters.";
  expect(only(["every: 1h", `name: ${"a".repeat(65)}`])).toBe(tooLong);
  expect(only(["every: 1h", "name: |", "    lamp", "    wick"])).toBe(tooLong);
  expect(only(["every: 1h", "name: ''"])).toBe("`name` needs a value.");
  expect(only(["every: 1h", "name: [lamp]"])).toBe("`name` needs a value.");
});

test("a schedule says when in exactly one way, `every` or `at`", () => {
  const one = "It needs one of `every` and `at`, and not both.";
  expect(whenOf("between: 08:00-23:00")).toBe(one);
  expect(whenOf("every: 1h", "at: 20:00")).toBe(one);
  expect(whenOf("every: 1h")).toEqual({ kind: "every", everyMs: HOUR });
  expect(whenOf("at: 20:00")).toEqual({ kind: "at", weekdays: WEEK, minute: 20 * 60 });
});

test("`every` is a length of time of at least a minute, and what it says is shown when it isn't one", () => {
  expect(whenOf("every: 1m")).toEqual({ kind: "every", everyMs: MINUTE });
  expect(whenOf("every: 2d")).toEqual({ kind: "every", everyMs: 2 * DAY });
  expect(whenOf("every: 1d12h")).toEqual({ kind: "every", everyMs: DAY + 12 * HOUR });
  expect(whenOf("every: 1h30")).toBe("`every: 1h30` isn't a length of time. Write one like `30m`, `2h` or `1d`.");
  expect(whenOf("every: 59s")).toBe("`every` can't be shorter than a minute.");
  expect(whenOf("every: soon")).toBe("`every: soon` isn't a length of time. Write one like `30m`, `2h` or `1d`.");
  expect(whenOf("every: 90")).toBe("`every: 90` isn't a length of time. Write one like `30m`, `2h` or `1d`.");
  expect(whenOf("every: [1, 2]")).toBe("`every: [1,2]` isn't a length of time. Write one like `30m`, `2h` or `1d`.");
});

test("`at` is a 24-hour time, on every day unless days are named, and the days come out in order without repeats", () => {
  expect(whenOf("at: 20:00")).toEqual({ kind: "at", weekdays: WEEK, minute: 1200 });
  expect(whenOf("at: ' 0:05 '")).toEqual({ kind: "at", weekdays: WEEK, minute: 5 });
  expect(whenOf("at: 23:59")).toEqual({ kind: "at", weekdays: WEEK, minute: 23 * 60 + 59 });
  expect(whenOf("at: Mon,Thu 09:30")).toEqual({ kind: "at", weekdays: [1, 4], minute: 570 });
  expect(whenOf("at: saturday, Thursday  monday SAT 7:00")).toEqual({ kind: "at", weekdays: [1, 4, 6], minute: 420 });
  expect(whenOf("at: sun 7:00")).toEqual({ kind: "at", weekdays: [0], minute: 420 });
  for (const wrong of ["24:00", "12:60", "8PM", "Someday 10:00", "Sat", "20:00 Sat", "8", "[1]"]) {
    expect(whenOf(`at: ${wrong}`), wrong).toBe(`\`at: ${wrong}\` isn't a time of day. Write one like \`08:00\`, or \`Mon,Thu 09:30\` to keep it to those days.`);
  }
  expect(whenOf("at: ''")).toBe("`at: ` isn't a time of day. Write one like `08:00`, or `Mon,Thu 09:30` to keep it to those days.");
});

test("a schedule wakes the character unless told not to, and needs text to tell its wake or a check", () => {
  expect(only(["every: 1h"])).toMatchObject({ wakes: true, check: undefined, text: "Trim the lamp." });
  expect(only(["every: 1h", "wake: true"])).toMatchObject({ wakes: true });
  expect(only(["every: 1h", "wake: false", "check: tide.sh"], "")).toMatchObject({ wakes: false, check: "tide.sh", text: "" });
  expect(only(["every: 1h", "check: tide.sh"], "")).toMatchObject({ wakes: true, check: "tide.sh", text: "" });
  expect(only(["every: 1h", "wake: no"])).toBe("`wake` is `true` or `false`.");
  expect(only(["every: 1h", "wake: 'false'", "check: tide.sh"])).toBe("`wake` is `true` or `false`.");
  expect(only(["every: 1h", "wake: false"])).toBe("With `wake: false` only its check runs, so it needs a `check`.");
  expect(only(["every: 1h"], "")).toBe("It has nothing to tell a wake. Write text under the frontmatter, or give it a `check`.");
  expect(only(["every: 1h", "check: 5"])).toBe("`check` must be a command.");
  expect(only(["every: 1h", "check: '  '"])).toBe("`check` must be a command.");
  expect(only(["every: 1h", "check: [a]"])).toBe("`check` must be a command.");
});

test("a schedule's cooldown is a length of time, and `between` is a range of local hours that may cross midnight", () => {
  expect(only(["every: 1h"])).toMatchObject({ cooldownMs: undefined, between: undefined });
  expect(only(["every: 1h", "cooldown: 10m", "between: 22:30-06:00"])).toMatchObject({ cooldownMs: 10 * MINUTE, between: { startMinute: 22 * 60 + 30, endMinute: 6 * 60 } });
  expect(only(["every: 1h", "cooldown: 0s"])).toMatchObject({ cooldownMs: 0 });
  expect(only(["every: 1h", "cooldown: 2h 30m"])).toMatchObject({ cooldownMs: 150 * MINUTE });
  expect(only(["every: 1h", "cooldown: 6"])).toBe("`cooldown: 6` isn't a length of time. Write one like `30m`, `2h` or `1d`.");
  for (const wrong of ["25:00-03:00", "08:00-08:00", "8"]) {
    expect(only(["every: 1h", `between: ${wrong}`]), wrong).toBe(`\`between: ${wrong}\` isn't a range of hours. Write one like \`08:00-23:00\`.`);
  }
});

test("a schedule can name the thread its wake is for, and how long its wake may run, but only if it wakes", () => {
  const where = (...settings: string[]): Pick<Schedule, "thread" | "limitMs"> | string => {
    const got = only(["every: 1h", ...settings]);
    return typeof got === "string" ? got : { thread: got.thread, limitMs: got.limitMs };
  };
  expect(where()).toEqual({ thread: undefined, limitMs: undefined });
  expect(where("thread: ' garden '")).toEqual({ thread: "garden", limitMs: undefined });
  expect(where("thread: 2026")).toEqual({ thread: "2026", limitMs: undefined });
  expect(where("thread: garden", "limit: 2h")).toEqual({ thread: "garden", limitMs: 2 * HOUR });
  expect(where("limit: 1m")).toEqual({ thread: undefined, limitMs: MINUTE });
  expect(where("limit: 1h30m")).toEqual({ thread: undefined, limitMs: 90 * MINUTE });
  expect(where("limit: 1h 30m")).toEqual({ thread: undefined, limitMs: 90 * MINUTE });
  expect(where("limit: 59s")).toBe("`limit` can't be shorter than a minute.");
  expect(where("limit: 2")).toBe("`limit: 2` isn't a length of time. Write one like `30m`, `2h` or `1d`.");
  expect(where("thread: the garden")).toBe("`thread: the garden` isn't a thread's name.");
  expect(where("thread: ''")).toBe("`thread` needs a value.");
  expect(where("thread: garden", "wake: false", "check: tide.sh")).toBe("With `wake: false` nothing is sent, so it takes no `thread`.");
  expect(where("limit: 2h", "wake: false", "check: tide.sh")).toBe("With `wake: false` there is no wake, so it takes no `limit`.");
});

test("a setting that isn't one is named with the list of those that are, and a scheduled section with no settings under it says so", () => {
  expect(only(["every: 1h", "reason: Trim it.", "follows: tide"])).toBe(`\`scheduled\` has no setting \`reason\`. Its settings are ${SETTINGS}.`);
  expect(only(["on: 2026-11-12 00:00"])).toBe(`\`scheduled\` has no setting \`on\`. Its settings are ${SETTINGS}.`);
  for (const section of ["scheduled:", "scheduled: 5", "scheduled: [every]", "scheduled: every 1h"]) {
    expect(read(`---\n${section}\n---\nText.\n`), section).toEqual({ kind: "problem", file: "notes/lamp.md", name: "lamp", problem: "`scheduled` needs settings under it, like `every: 1h`." });
  }
});

test("frontmatter that isn't YAML is a problem only where it has a scheduled section, and the problem names the first line that can't be read", () => {
  const yaml = (line: number): string => `Its frontmatter isn't valid YAML at line ${String(line)}: Unexpected token. A value with \`: \` or \` #\` in it needs quotes.`;
  expect(read("---\nscheduled: [\n  every: 1h\n---\nText.\n")).toEqual({ kind: "problem", file: "notes/lamp.md", name: "lamp", problem: yaml(2) });
  expect(read("---\nscheduled:\n  check: echo a: b\n  every: 1h\n---\nText.\n")).toMatchObject({ problem: yaml(3) });
  expect(read("---\nscheduled:\n  every: 1h\n  check: echo a: b\n---\nText.\n")).toMatchObject({ problem: yaml(4) });
  expect(read("---\ntitle: [\nscheduled:\n  every: 1h\n---\nText.\n")).toMatchObject({ problem: yaml(2) });
  expect(read("---\ntitle: [\nnotes: true\n---\nText.\n")).toEqual({ kind: "none" });
});

test("a schedule that can't run is named by its own name where it gives a sound one, and by its file's otherwise", () => {
  const nameOf = (...settings: string[]): string | undefined => {
    const got = read(file(settings));
    return got.kind === "problem" ? got.name : undefined;
  };
  expect(nameOf("every: soon", "name: '  mail '")).toBe("mail");
  expect(nameOf("every: soon", "name: ' '")).toBe("lamp");
  expect(nameOf("every: soon", "name: 7")).toBe("lamp");
  expect(nameOf("every: soon", "name: |", "    mail", "    box")).toBe("lamp");
  expect(nameOf("every: soon")).toBe("lamp");
});

test("of the files that claim one name, the one that had it keeps it, a broken one included, the first by path when none had it, and capital letters don't make another name", () => {
  const texts = new Texts();
  const reads = (...files: [string, string][]): FileRead[] => files.map(([path, content]) => readScheduleFile(texts, path, content));
  const lamp = file(["every: 1h"]);
  const taken = (path: string, name: string, holder: string): Problem => ({ file: path, name, problem: `\`${name}\` is already the name of \`${holder}\`, which keeps it. Give this one another \`name\`.` });

  const fresh = settle(texts, reads(["b/lamp.md", lamp], ["a/Lamp.md", lamp], ["tide.md", file(["every: 2h"])], ["notes.md", "# Notes\n"]), {});
  expect(fresh.schedules.map((each) => each.file)).toEqual(["a/Lamp.md", "tide.md"]);
  expect(fresh.problems).toEqual([taken("b/lamp.md", "lamp", "a/Lamp.md")]);
  expect(fresh.holders).toEqual({ lamp: "a/Lamp.md", tide: "tide.md" });

  const kept = settle(texts, reads(["a/Lamp.md", lamp], ["b/lamp.md", lamp]), { lamp: "b/lamp.md" });
  expect(kept.schedules.map((each) => each.file)).toEqual(["b/lamp.md"]);
  expect(kept.problems).toEqual([taken("a/Lamp.md", "Lamp", "b/lamp.md")]);

  const broken = settle(texts, reads(["a/lamp.md", lamp], ["b/lamp.md", file(["every: soon"])]), { lamp: "b/lamp.md" });
  expect(broken.schedules).toEqual([]);
  expect(broken.problems).toEqual([
    taken("a/lamp.md", "lamp", "b/lamp.md"),
    { file: "b/lamp.md", name: "lamp", problem: "`every: soon` isn't a length of time. Write one like `30m`, `2h` or `1d`." },
  ]);
  expect(broken.holders).toEqual({ lamp: "b/lamp.md" });

  const gone = settle(texts, reads(["a/lamp.md", lamp]), { lamp: "b/lamp.md", tide: "tide.md" });
  expect([gone.schedules.map((each) => each.file), gone.holders]).toEqual([["a/lamp.md"], { lamp: "a/lamp.md" }]);
  expect(settle(texts, [], { lamp: "b/lamp.md" })).toEqual({ schedules: [], problems: [], holders: {} });
});
