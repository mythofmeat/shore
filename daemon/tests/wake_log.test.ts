import { Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { decodeEvent, encodeEvent, forgetWakeEvents, wakeEventKey, WakeLog } from "../src/autonomy/wake_log.ts";
import { shoreLog } from "../src/log.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { closeStorageConnections, databasePath, insertEvent, unpack, withStorage } from "../src/storage/store.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(closeStorageConnections);

const WHEN = "2026-11-01T00:00:00.000Z";

test("a wake log whose stored events can't be read says so and answers with the newest of the events still waiting to be stored", async () => {
  const data = join(await mkdtemp(testTmp("shore-wake-log-")), "data");
  initializeDatabase(data);
  const log = await WakeLog.load(join(data, "ada", "wakes.jsonl"));
  log.push("message_sent", "stored", WHEN);
  await log.flushIfDirty();
  for (const detail of ["first", "second", "third"]) log.push("message_sent", detail, WHEN);
  expect(log.recent(3).map((event) => event.detail)).toEqual(["first", "second", "third"]);
  expect(log.recent(4).map((event) => event.detail)).toEqual(["stored", "first", "second", "third"]);

  closeStorageConnections();
  const db = new Database(databasePath(data));
  db.run("ALTER TABLE events RENAME COLUMN content TO content_elsewhere");
  db.close();
  const said = spyOn(shoreLog, "error").mockImplementation(() => {});
  try {
    expect(log.recent(2).map((event) => event.detail)).toEqual(["second", "third"]);
    expect(said.mock.calls.map((call) => String(call[0]).split(":").slice(0, 2).join(":"))).toEqual(["shore: failed to read retained wake events"]);
  } finally {
    said.mockRestore();
  }
});

async function freshLog(stored: readonly string[] = []): Promise<{ data: string; path: string; log: WakeLog }> {
  const data = join(await mkdtemp(testTmp("shore-wake-log-")), "data");
  initializeDatabase(data);
  withStorage(data, (db) => {
    for (const content of stored) insertEvent(db, { character: "ada", kind: "wake", timestamp: WHEN, content });
  });
  const path = join(data, "ada", "wakes.jsonl");
  return { data, path, log: await WakeLog.load(path) };
}

function breakStorage(data: string): () => void {
  closeStorageConnections();
  for (const suffix of ["-wal", "-shm"]) rmSync(databasePath(data) + suffix, { force: true });
  writeFileSync(databasePath(data), "not a database");
  return () => {
    closeStorageConnections();
    rmSync(databasePath(data), { force: true });
  };
}

const event = (detail: string, kind = "wake"): string => JSON.stringify({ timestamp: WHEN, kind, detail });

test("a stored line is read as a wake event only when it is one", () => {
  expect(decodeEvent(event("woke"))).toEqual({ timestamp: WHEN, kind: "wake", detail: "woke" });
  for (const line of ["{", "null", "5", '"text"', JSON.stringify({ timestamp: WHEN, kind: "wake" }), JSON.stringify({ kind: "wake", detail: "d" }), event("d", "heartbeat"), JSON.stringify({ timestamp: WHEN, kind: 5, detail: "d" })]) {
    expect(decodeEvent(line), line).toBeUndefined();
  }
});

test("a wake log reads what is stored each time it is asked, so an event taken out of storage is gone from it, and a stored line that isn't a wake event is left out", async () => {
  const { data, log } = await freshLog([event("first"), event("second"), event("lost", "heartbeat")]);
  expect(log.recent(3).map((each) => each.detail)).toEqual(["first", "second"]);
  withStorage(data, (db) => db.run("DELETE FROM events WHERE id = 1"));
  expect(log.recent(3).map((each) => each.detail)).toEqual(["second"]);
});

function storedKeys(data: string): [string, string | null][] {
  return withStorage(data, (db) => (db.query("SELECT content, event_key FROM events ORDER BY id").all() as { content: Uint8Array; event_key: string | null }[])
    .map((row) => [decodeEvent(unpack(row.content))?.detail ?? "", row.event_key]));
}

test("an event is stored with the wake it was given, and one tagged with its wake while it waits is stored with that wake", async () => {
  const { data, log } = await freshLog();
  const tag = log.push("tick_fired", "woken", WHEN);
  log.push("tool_use", "read", WHEN, wakeEventKey("ring", WHEN));
  log.push("dormant", "rested", WHEN);
  tag(wakeEventKey("ring", WHEN));
  await log.flushIfDirty();
  expect(storedKeys(data)).toEqual([["woken", `ring ${WHEN}`], ["read", `ring ${WHEN}`], ["rested", null]]);
});

async function storedLog(events: readonly [string, string, string, (string | null)?][]): Promise<{ data: string; characterDir: string }> {
  const data = join(await mkdtemp(testTmp("shore-wake-log-")), "data");
  initializeDatabase(data);
  withStorage(data, (db) => {
    for (const [timestamp, kind, detail, key] of events) insertEvent(db, { character: "ada", kind: "wake", key: key ?? undefined, timestamp, content: JSON.stringify({ timestamp, kind, detail }) });
    insertEvent(db, { character: "bea", kind: "wake", key: `main ${OPENED}`, timestamp: OPENED, content: JSON.stringify({ timestamp: OPENED, kind: "tool_use", detail: "hers" }) });
  });
  return { data, characterDir: join(data, "ada") };
}

const OPENED = "2026-11-01T10:00:00.250Z";
const at = (minutes: number, seconds = 0): string => new Date(Date.UTC(2026, 10, 1, 10, minutes, seconds)).toISOString().replace(/\.\d{3}Z$/, "+00:00");

function detailsLeft(data: string): string[] {
  return storedKeys(data).map(([detail]) => detail);
}

test("a wake's events are forgotten by the wake they were stored with, leaving other wakes' events and other characters' alone", async () => {
  const { data, characterDir } = await storedLog([
    [at(0), "tick_fired", 'Woken in "main" by trigger "lamp"', `main ${OPENED}`],
    [at(1), "tool_use", "Tool: read → ok", `main ${OPENED}`],
    [at(1), "wake", "User returned — idle counter reset"],
    [at(2), "tick_fired", 'Woken in "ring" by trigger "show"', `ring ${at(2)}`],
    [at(3), "tool_use", "Tool: bash → done", `ring ${at(2)}`],
  ]);
  expect(forgetWakeEvents(characterDir, { thread: "main", at: OPENED })).toBe(2);
  expect(detailsLeft(data)).toEqual(["User returned — idle counter reset", 'Woken in "ring" by trigger "show"', "Tool: bash → done", "hers"]);
});

test("a wake that left a single line loses that line alone, not the lines of an older wake in the same thread", async () => {
  const opened = "2026-11-01T10:05:00.000Z";
  const { data, characterDir } = await storedLog([
    [at(0), "tick_fired", 'Woken in "main" by trigger "lamp"'],
    [at(1), "tool_use", "Tool: read → earlier wake"],
    [at(5), "tick_fired", 'Woken in "main" by trigger "lamp"', `main ${opened}`],
  ]);
  expect(forgetWakeEvents(characterDir, { thread: "main", at: opened })).toBe(1);
  expect(detailsLeft(data)).toEqual(['Woken in "main" by trigger "lamp"', "Tool: read → earlier wake", "hers"]);
});

test("a wake whose events were stored before Shore kept their wake loses its firing and what it wrote, up to the next firing, and nothing the runner noted meanwhile", async () => {
  const { data, characterDir } = await storedLog([
    [at(0), "tick_fired", 'Woken in "main" by trigger "lamp"'],
    [at(1), "tool_use", "Tool: read → earlier wake"],
    [at(0, 10), "tick_fired", 'Woken in "main" by trigger "lamp"'],
    [at(0, 20), "wake", "User active in another thread — idle counter reset"],
    [at(0, 30), "call_failed", 'Wake skipped: "gone" is archived'],
    [at(1), "tool_use", "Tool: bash → ok"],
    [at(1), "call_failed", "Model call failed on round 2 — boom"],
    [at(1), "wake", 'Wake in "main" stopped for Ren\'s message'],
    [at(1), "wake", 'Wake in "ring" stopped for Ren\'s message'],
    [at(1), "wake", 'Wake in "main" not picked up again for trigger "lamp"'],
    [at(1), "timeout", 'Wake in "main" used up its rounds and was stopped'],
    [at(1), "budget_paused", "Wake paused on round 3 — over budget"],
    [at(1), "message_skipped", "Wake completed — no message sent"],
    [at(1), "message_sent", "Autonomous message sent: hello"],
    [at(1), "dormant", "Went dormant (wakes without the user: 3)"],
    [at(1), "dormant_ping", "Pinged while dormant"],
    [at(1), "tool_use", "Tool: read → a later wake's", `ring ${at(1)}`],
    [at(2), "tick_fired", 'Woken in "ring" by trigger "show"'],
    [at(3), "tool_use", "Tool: read → ring"],
  ]);
  expect(forgetWakeEvents(characterDir, { thread: "main", at: "2026-11-01T10:00:10.400Z" })).toBe(8);
  expect(detailsLeft(data)).toEqual([
    'Woken in "main" by trigger "lamp"', "Tool: read → earlier wake",
    "User active in another thread — idle counter reset", 'Wake skipped: "gone" is archived',
    'Wake in "ring" stopped for Ren\'s message', 'Wake in "main" not picked up again for trigger "lamp"',
    "Went dormant (wakes without the user: 3)", "Pinged while dormant", "Tool: read → a later wake's",
    'Woken in "ring" by trigger "show"', "Tool: read → ring", "hers",
  ]);
});

test("the last wake in the log loses what it wrote up to the end of the log", async () => {
  const { data, characterDir } = await storedLog([
    [at(0), "tick_fired", 'Woken in "main" by trigger "lamp"'],
    [at(1), "tool_use", "Tool: read → ok"],
    [at(2), "wake", "User returned — idle counter reset"],
  ]);
  expect(forgetWakeEvents(characterDir, { thread: "main", at: at(0) })).toBe(2);
  expect(detailsLeft(data)).toEqual(["User returned — idle counter reset", "hers"]);
});

test("nothing is forgotten when the last firing before a wake's opening is in another thread, was stored with a wake, or isn't there", async () => {
  const cases: [string, [string, string, string, (string | null)?][]][] = [
    ["another thread", [[at(0), "tick_fired", 'Woken in "ring" by trigger "show"'], [at(1), "tool_use", "Tool: read → ok"]]],
    ["kept with a wake", [[at(0), "tick_fired", 'Woken in "main" by trigger "lamp"', `main ${at(0)}`], [at(1), "tool_use", "Tool: read → ok"]]],
    ["after the opening", [[at(0, 30), "tick_fired", 'Woken in "main" by trigger "lamp"'], [at(1), "tool_use", "Tool: read → ok"]]],
    ["no firing", [[at(0), "dormant", "Went dormant (wakes without the user: 3)"], [at(1), "tool_use", "Tool: read → ok"]]],
    ["a line that isn't an event", [[at(0), "heartbeat", "old"], [at(1), "tool_use", "Tool: read → ok"]]],
  ];
  for (const [name, events] of cases) {
    const { data, characterDir } = await storedLog(events);
    expect(forgetWakeEvents(characterDir, { thread: "main", at: at(0, 10) }), name).toBe(0);
    expect(detailsLeft(data), name).toEqual([...events.map(([, kind, detail]) => kind === "heartbeat" ? "" : detail), "hers"]);
  }
});

test("a firing behind other events and lines that aren't events is still found", async () => {
  const { data, characterDir } = await storedLog([
    [at(0), "tick_fired", 'Woken in "main" by trigger "lamp"'],
    [at(0, 1), "heartbeat", "old"],
    [at(0, 2), "wake", "User returned — idle counter reset"],
    [at(1), "heartbeat", "old"],
    [at(1), "tool_use", "Tool: read → ok"],
  ]);
  expect(forgetWakeEvents(characterDir, { thread: "main", at: at(0, 5) })).toBe(2);
  expect(detailsLeft(data)).toEqual(["", "User returned — idle counter reset", "", "hers"]);
});

test("events Shore couldn't store are stored with the next flush, each once, and a flush with nothing new leaves the store alone", async () => {
  const { data, path, log } = await freshLog();
  log.push("wake", "first", WHEN);
  const repair = breakStorage(data);
  const said = spyOn(shoreLog, "error").mockImplementation(() => {});
  try {
    await log.flushIfDirty();
    expect(said.mock.calls.map((call) => String(call[0]).split(":").slice(0, 2).join(":"))).toEqual([`shore: failed to flush the wake log at ${path}`]);
    repair();
    await log.flushIfDirty();
    log.push("wake", "second", WHEN);
    await log.flushIfDirty();
    expect((await WakeLog.load(path)).recent(10).map((each) => each.detail)).toEqual(["first", "second"]);

    breakStorage(data);
    await log.flushIfDirty();
    expect(said).toHaveBeenCalledTimes(1);
  } finally {
    said.mockRestore();
  }
});

test("a past wake whose first line was stored before its key was known still says what set it off, and a log with no wakes reads as none", async () => {
  const { log } = await freshLog();
  const said = spyOn(shoreLog, "error").mockImplementation(() => {});
  try {
    expect(log.wakes(5)).toEqual([]);
    expect(said).not.toHaveBeenCalled();
  } finally {
    said.mockRestore();
  }
  const setOff = { thread: "main", schedules: ["lamp"], asked: 2, asked_from: "garden", by_hand: true };
  const started = "2026-11-01T01:00:00.000Z";
  log.push("tick_fired", 'Woken in "main" by wake 2', started, undefined, setOff);
  await log.flushIfDirty();
  log.push("message_sent", "Autonomous message sent: hello", "2026-11-01T01:01:00.000Z", wakeEventKey("main", started));
  await log.flushIfDirty();
  expect(log.wakes(1).map((wake) => [wake.woken, wake.setOff])).toEqual([['Woken in "main" by wake 2', setOff]]);
});

test("past wakes come newest first, whether stored or still waiting to be, and in whatever order they were logged", async () => {
  const { log } = await freshLog();
  const woken = (thread: string, started: string): void => {
    log.push("tick_fired", `Woken in "${thread}"`, started, undefined, { thread, schedules: [] });
    log.push("message_sent", "Autonomous message sent: hello", started, wakeEventKey(thread, started));
  };
  woken("bay", "2026-11-01T01:00:00.000Z");
  woken("attic", "2026-11-01T00:30:00.000Z");
  await log.flushIfDirty();
  woken("cellar", "2026-11-01T02:00:00.000Z");
  expect(log.wakes(5).map((wake) => wake.woken)).toEqual(['Woken in "cellar"', 'Woken in "bay"', 'Woken in "attic"']);
  expect(log.wakes(2).map((wake) => wake.woken)).toEqual(['Woken in "cellar"', 'Woken in "bay"']);
});

test("what set a wake off is kept with its line, and one that makes no sense is read as nothing", () => {
  const line = (setOff: unknown): string => JSON.stringify({ timestamp: WHEN, kind: "tick_fired", detail: "Woken", set_off: setOff });
  const setOff = { thread: "main", schedules: ["lamp"], asked: 2, asked_from: "garden" };
  expect(decodeEvent(encodeEvent({ timestamp: WHEN, kind: "tick_fired", detail: "Woken", set_off: setOff }))?.set_off).toEqual(setOff);
  expect(encodeEvent({ timestamp: WHEN, kind: "tick_fired", detail: "Woken" })).not.toContain("set_off");
  expect([decodeEvent(line({ thread: 5, schedules: [] })), decodeEvent(line({ thread: "main", schedules: "lamp" }))]).toEqual([{ timestamp: WHEN, kind: "tick_fired", detail: "Woken" }, { timestamp: WHEN, kind: "tick_fired", detail: "Woken" }]);
});
