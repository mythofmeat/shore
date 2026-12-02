import { expect, test } from "bun:test";

import { KeyedMutex } from "../src/util/keyed_mutex.ts";
import { outcomeOf } from "./support/outcome.ts";

function gate(): { open: () => void; opened: Promise<void> } {
  let open = (): void => {};
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { open, opened };
}

test("work under a key waits for the work already holding it, and starts at once when nothing does, also once earlier work is done", async () => {
  const mutex = new KeyedMutex();
  const events: string[] = [];
  await mutex.withKey("ada", async () => { events.push("alone"); });
  const held = gate();
  const first = mutex.withKey("ada", async () => {
    events.push("first starts");
    await held.opened;
    events.push("first ends");
  });
  expect(events).toEqual(["alone", "first starts"]);
  const second = mutex.withKey("ada", async () => { events.push("second starts"); });
  expect(events).toEqual(["alone", "first starts"]);
  held.open();
  await Promise.all([first, second]);
  expect(events).toEqual(["alone", "first starts", "first ends", "second starts"]);
  const third = mutex.withKey("ada", async () => { events.push("third starts"); });
  expect(events.at(-1)).toBe("third starts");
  await third;
});

test("work under another key doesn't wait, and work that fails lets the next one run and gives the failure to its own caller only", async () => {
  const mutex = new KeyedMutex();
  const held = gate();
  const events: string[] = [];
  const failing = mutex.withKey("ada", async () => {
    await held.opened;
    throw new Error("the disk is full");
  });
  const after = mutex.withKey("ada", async () => {
    events.push("ada runs");
    return 7;
  });
  await mutex.withKey("bea", async () => { events.push("bea runs"); });
  expect(events).toEqual(["bea runs"]);
  held.open();
  expect(await outcomeOf(failing)).toThrow("the disk is full");
  expect(await after).toBe(7);
  expect(events).toEqual(["bea runs", "ada runs"]);
});

test("work asked for from inside the work holding the key waits for it, and runs as soon as that work is done", async () => {
  const mutex = new KeyedMutex();
  const events: string[] = [];
  let inner: Promise<void> | undefined;
  await mutex.withKey("ada", async () => {
    inner = mutex.withKey("ada", async () => { events.push("inner"); });
    await Promise.resolve();
    events.push("outer");
  });
  for (let turn = 0; turn < 20 && events.length < 2; turn += 1) await Promise.resolve();
  expect(events).toEqual(["outer", "inner"]);
  await inner;
});
