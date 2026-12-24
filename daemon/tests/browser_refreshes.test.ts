import { expect, test } from "bun:test";
import { oneAtATime } from "../src/browser/refreshes.ts";

test("asked for many times while it runs, the work runs once more after, and everyone who asked waits for that", async () => {
  const runs: PromiseWithResolvers<void>[] = [];
  const refresh = oneAtATime(() => { const run = Promise.withResolvers<void>(); runs.push(run); return run.promise; });
  const done: string[] = [];
  const first = refresh().then(() => done.push("first"));
  const later = ["second", "third"].map(async (name) => { await refresh(); done.push(name); });
  expect(runs.length).toBe(1);
  runs[0]?.resolve();
  await first;
  await Bun.sleep(0);
  expect([runs.length, done]).toEqual([2, ["first"]]);
  runs[1]?.resolve();
  await Promise.all(later);
  expect(done).toEqual(["first", "second", "third"]);
  void refresh();
  expect(runs.length, "and it runs at once when nothing is running").toBe(3);
});

test("work that fails doesn't stop the next", async () => {
  let runs = 0;
  const refresh = oneAtATime(async () => { runs += 1; await Bun.sleep(0); if (runs === 1) throw new Error("no"); });
  const first = refresh().catch((error: unknown) => String(error));
  await Promise.all([first, refresh()]);
  expect([await first, runs]).toEqual(["Error: no", 2]);
});

test("asked for while the run it was waiting for is going, the work runs once more after that too", async () => {
  const runs: PromiseWithResolvers<void>[] = [];
  const refresh = oneAtATime(() => { const run = Promise.withResolvers<void>(); runs.push(run); return run.promise; });
  void refresh();
  const second = refresh();
  runs[0]?.resolve();
  await Bun.sleep(0);
  let done = false;
  const third = refresh().then(() => { done = true; });
  runs[1]?.resolve();
  await second;
  await Bun.sleep(0);
  expect([runs.length, done]).toEqual([3, false]);
  runs[2]?.resolve();
  await third;
});
