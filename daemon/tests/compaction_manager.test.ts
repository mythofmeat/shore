import { expect, test } from "bun:test";

import { beginCompaction, tryBeginCompaction, type CompactionRunGuard } from "../src/memory/compaction/manager.ts";
import { required } from "../src/util/required.ts";

const place = (): string => `/compaction-manager-${crypto.randomUUID()}`;

async function soon<T>(pending: Promise<T>): Promise<T | "still waiting"> {
  return await Promise.race([pending, new Promise<"still waiting">((resolve) => { setImmediate(() => { resolve("still waiting"); }); })]);
}

async function started(pending: Promise<CompactionRunGuard>): Promise<CompactionRunGuard> {
  const guard = await soon(pending);
  if (guard === "still waiting") throw new Error("the compaction never started");
  return guard;
}

test("only one compaction of a character runs at a time: trying while one runs gets nothing, while another character's may run", () => {
  const data = place();
  const first = required(tryBeginCompaction(data, "ada"));
  expect(tryBeginCompaction(data, "ada")).toBeUndefined();
  required(tryBeginCompaction(data, "bo")).release();
  first.release();
  required(tryBeginCompaction(data, "ada")).release();
});

test("waiting compactions start one at a time, each as the one before it ends", async () => {
  const data = place();
  const held = await beginCompaction(data, "ada");
  expect(tryBeginCompaction(data, "ada")).toBeUndefined();
  const second = beginCompaction(data, "ada");
  const third = beginCompaction(data, "ada");
  expect(await soon(second)).toBe("still waiting");
  held.release();
  const secondGuard = await started(second);
  expect(await soon(third)).toBe("still waiting");
  expect(tryBeginCompaction(data, "ada")).toBeUndefined();
  secondGuard.release();
  const thirdGuard = await started(third);
  expect(tryBeginCompaction(data, "ada")).toBeUndefined();
  thirdGuard[Symbol.dispose]();
  required(tryBeginCompaction(data, "ada")).release();
});

test("ending a compaction twice ends it once", async () => {
  const data = place();
  const first = required(tryBeginCompaction(data, "ada"));
  first.release();
  const second = required(tryBeginCompaction(data, "ada"));
  first.release();
  expect(tryBeginCompaction(data, "ada")).toBeUndefined();
  const waiting = beginCompaction(data, "ada");
  const queued = beginCompaction(data, "ada");
  second.release();
  const next = await started(waiting);
  second.release();
  expect(await soon(queued)).toBe("still waiting");
  next.release();
  (await started(queued)).release();
});
