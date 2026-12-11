import { expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { ask, due, type AskedWake, type Words } from "../src/autonomy/asked_list.ts";
import { ASKED_STATE, AskedWakes } from "../src/autonomy/asked_wakes.ts";
import { shoreLog } from "../src/log.ts";
import { Texts } from "../src/texts/texts.ts";
import { testTmp } from "./support/tmp.ts";

const T0 = Date.UTC(2026, 9, 30, 12);
const MINUTE = 60_000;
const WORDS: Words = { texts: new Texts(), user: "User", clock: (instant) => new Date(instant).toISOString(), length: (ms) => `${String(ms / MINUTE)} minutes` };
const WAKE: AskedWake = { number: 1, text: "Look in.", thread: "main", from: "main", askedAt: T0, fromWake: false, limitMs: 30 * MINUTE };

test("a wake asked for with nothing to say is refused", () => {
  expect(ask([], { text: "  ", thread: "main", from: "main", fromWake: false, limitMs: 30 * MINUTE }, T0, { wakesOn: true }, WORDS)).toEqual({ refused: "a reason is required: what the wake is for" });
});

test("a wake asked for at the very moment it is asked is refused as already past", () => {
  expect(ask([], { text: "Look in.", thread: "main", from: "main", fromWake: false, limitMs: 30 * MINUTE, at: T0 }, T0, { wakesOn: true }, WORDS)).toHaveProperty("refused");
  expect(ask([], { text: "Look in.", thread: "main", from: "main", fromWake: false, limitMs: 30 * MINUTE, at: T0 + 1 }, T0, { wakesOn: true }, WORDS)).toHaveProperty("wake.number", 1);
});

test("a wake asked for in a conversation with no time starts at once unless a reply is being written, and of two due together the lower number goes first", () => {
  expect(due([WAKE], T0, false).start).toBe(WAKE);
  expect(due([WAKE], T0, false, true).start).toBeUndefined();
  const second = { ...WAKE, number: 2 };
  const first = { ...WAKE, number: 1 };
  expect(due([second, first], T0, false).start).toBe(first);
});

test("what is kept about wakes asked for is read back with each entry checked: a bad entry is dropped and the rest kept", async () => {
  const dir = await mkdtemp(testTmp("shore-asked-kept-"));
  const news = [
    null,
    { about: "dropped", wake: WAKE, why: "dormant" },
    { about: "dropped", wake: WAKE, why: "on hold" },
    { about: "dropped", wake: WAKE, why: "archived" },
    { about: "dropped", wake: WAKE, why: "lost" },
    { about: "failed", wake: WAKE, at: T0, error: "overloaded" },
    { about: "failed", wake: WAKE, at: "soon", error: "overloaded" },
    { about: "failed", wake: WAKE, at: T0, error: 5 },
    { about: "weird", wake: WAKE, at: T0, error: "overloaded" },
    { about: "called off", wake: WAKE },
  ];
  await writeFile(join(dir, ASKED_STATE), JSON.stringify({ waiting: [WAKE, { ...WAKE, text: 3 }, { ...WAKE, thread: 5 }, { ...WAKE, from: null }], news }));
  const kept = new AskedWakes(dir, 30 * MINUTE);
  expect(kept.list()).toEqual([WAKE]);
  expect(kept.takeNews().map((each) => [each.about, "why" in each ? each.why : "error" in each ? each.error : ""])).toEqual([
    ["dropped", "dormant"], ["dropped", "on hold"], ["dropped", "archived"], ["failed", "overloaded"], ["called off", ""],
  ]);
});

test("a file of wakes asked for that holds only null is read as holding none, with nothing said", async () => {
  const dir = await mkdtemp(testTmp("shore-asked-kept-"));
  await writeFile(join(dir, ASKED_STATE), "null");
  const said = spyOn(shoreLog, "error").mockImplementation(() => {});
  try {
    expect(new AskedWakes(dir, 30 * MINUTE).list()).toEqual([]);
    expect(said).not.toHaveBeenCalled();
  } finally {
    said.mockRestore();
  }
});

test("taking news when there is none writes nothing", async () => {
  const dir = await mkdtemp(testTmp("shore-asked-kept-"));
  expect(new AskedWakes(dir, 30 * MINUTE).takeNews()).toEqual([]);
  expect(existsSync(join(dir, ASKED_STATE))).toBe(false);
});
