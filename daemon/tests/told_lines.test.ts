import { expect, test } from "bun:test";

import type { Schedule } from "../src/autonomy/schedule_file.ts";
import { list, MOST_READ, tell, type Around, type Kept, type Listing, type News, type Told } from "../src/autonomy/schedule_status.ts";
import { Texts } from "../src/texts/texts.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = Date.UTC(2026, 9, 30, 12);

const WORDS = { texts: new Texts(), user: "User", clock: (instant: number): string => `<${String((instant - T0) / MINUTE)}>`, length: (ms: number): string => `${String(ms / MINUTE)} minutes` };
const AROUND: Around = { now: T0, home: "main", stopped: false, wakesOn: true, dormant: false, thread: () => "open", budget: () => undefined };
const LISTING: Listing = { folders: "your workspace", schedules: [], problems: [], asked: [], pauses: [] };
const KEPT: Kept = { nextAt: T0 + HOUR };

const schedule = (name: string): Schedule => ({ name, file: `${name}.md`, folder: ".", when: { kind: "every", everyMs: HOUR }, wakes: true, text: "", check: undefined, thread: undefined, limitMs: undefined, cooldownMs: undefined, between: undefined });

function linesOf(listing: Partial<Listing>, news: readonly News[] = [], told?: Told): string[] {
  return tell({ ...LISTING, ...listing }, news, told ?? { "*": "on" }, AROUND, WORDS).lines;
}

const read = (name: string): News => ({ about: "read", name, fresh: false });

test("up to the most that are told one by one, each schedule read is told; past that they are counted in one line", () => {
  const names = (count: number): string[] => Array.from({ length: count }, (_, index) => `s${String(index)}`);
  const most = names(MOST_READ);
  expect(linesOf({ schedules: most.map((name) => ({ schedule: schedule(name), kept: KEPT })) }, most.map(read))).toHaveLength(MOST_READ);
  const more = names(MOST_READ + 1);
  expect(linesOf({ schedules: more.map((name) => ({ schedule: schedule(name), kept: KEPT })) }, more.map(read))).toEqual([`[Shore read ${String(MOST_READ + 1)} schedules of yours that are new or changed. \`shore self schedules\` lists them.]`]);
});

test("a schedule just read that is paused, or whose check is failing, is told so once, in the line that says it was read", () => {
  const paused = linesOf({ schedules: [{ schedule: schedule("lamp"), kept: KEPT }], pauses: [{ name: "lamp", file: "lamp.md" }] }, [read("lamp")]);
  expect(paused).toHaveLength(1);
  expect(paused[0]).toStartWith('[Shore read your change to "lamp"');
  const failing = linesOf({ schedules: [{ schedule: schedule("lamp"), kept: { ...KEPT, checkFailing: { since: T0 - HOUR, how: "it exited with 1" } } }] }, [read("lamp")]);
  expect(failing).toHaveLength(1);
  expect(failing[0]).toStartWith('[Shore read your change to "lamp"');
});

test("a pause that ran out on its own this very minute is not told as lifted, and one lifted before its time is", () => {
  const lamp = { schedules: [{ schedule: schedule("lamp"), kept: KEPT }] };
  expect(linesOf(lamp, [], { "*": "on", "s:lamp": `paused ${String(T0)}` })).toEqual([]);
  expect(linesOf(lamp, [], { "*": "on", "s:lamp": `paused ${String(T0 + 1)}` })).toEqual(['[User resumed your schedule "lamp".]']);
  expect(linesOf(lamp, [], { "*": "on", "s:lamp": "paused " })).toEqual(['[User resumed your schedule "lamp".]']);
});

test("a file with a mistake is told as not running, and a folder Shore can't look in that held no schedule names none", () => {
  expect(linesOf({ problems: [{ file: "x.md", name: "x", problem: "`every` is missing." }, { file: "/mnt/slow", name: "", problem: "Shore can't look in /mnt/slow (it is gone).", folder: true }] })).toEqual([
    "[x.md isn't running as a schedule: `every` is missing.]",
    "[Shore can't look in /mnt/slow (it is gone).]",
  ]);
});

test("schedules waiting on the same thread are told in one line, as many when there are two or more", () => {
  const ring = (name: string): { schedule: Schedule; kept: Kept } => ({ schedule: { ...schedule(name), thread: "ring" }, kept: KEPT });
  const around: Around = { ...AROUND, thread: (id) => id === "ring" ? "on hold" : "open" };
  const said = (names: readonly string[]): string[] => tell({ ...LISTING, schedules: names.map(ring) }, [], { "*": "on" }, around, WORDS).lines;
  expect([said(["a"]), said(["a", "b"])]).toEqual([
    ['[Your schedule "a" is waiting: its thread "ring" is on hold.]'],
    ['[Your schedules "a" and "b" are waiting: their thread "ring" is on hold.]'],
  ]);
});

test("a part of the list that is switched off leaves no gap", () => {
  const words = { ...WORDS, texts: new Texts({ schedules_heading: false }) };
  expect(list({ ...LISTING, schedules: [{ schedule: schedule("lamp"), kept: KEPT }] }, AROUND, words)).toStartWith("lamp (lamp.md)");
});
