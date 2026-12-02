import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { atomicWriteSync } from "../src/engine/atomic.ts";
import { testTmp } from "./support/tmp.ts";

function folder(): string {
  const dir = testTmp(`atomic-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

const failure = (write: () => void): string | undefined => {
  try {
    write();
    return undefined;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code;
  }
};

test("a whole write lands in one step, making its folder on the way", () => {
  const dir = folder();
  atomicWriteSync(join(dir, "notes", "lamp.md"), "lit");
  expect([readFileSync(join(dir, "notes", "lamp.md"), "utf8"), readdirSync(join(dir, "notes"))]).toEqual(["lit", ["lamp.md"]]);
});

test("a write that can't land says why and leaves no temporary file behind", () => {
  const dir = folder();
  mkdirSync(join(dir, "taken", "inside"), { recursive: true });
  expect(failure(() => { atomicWriteSync(join(dir, "taken"), "lit"); })).toBe("EISDIR");
  expect(readdirSync(dir)).toEqual(["taken"]);

  const locked = folder();
  chmodSync(locked, 0o555);
  try {
    expect(failure(() => { atomicWriteSync(join(locked, "lamp.md"), "lit"); })).toBe("EACCES");
  } finally {
    chmodSync(locked, 0o755);
  }
  expect(readdirSync(locked)).toEqual([]);
});
