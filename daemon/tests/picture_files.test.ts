import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { pictureFileMatches, sha256Hex } from "../src/engine/picture_files.ts";
import { testTmp } from "./support/tmp.ts";

function folder(): string {
  const dir = testTmp(`picture-files-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

const MOMENT = new Date(1_700_000_000_000);

describe("whether a picture's file is still the one it names", () => {
  test("a picture that names no hash, or whose file is named by its hash, is taken as it is", () => {
    const dir = folder();
    const lamp = join(dir, "lamp.png");
    writeFileSync(lamp, "the lamp");
    expect(pictureFileMatches({ path: lamp })).toBe(true);
    const named = join(dir, `${sha256Hex(Buffer.from("the lamp"))}.png`);
    writeFileSync(named, "since redrawn");
    expect(pictureFileMatches({ path: named, sha256: sha256Hex(Buffer.from("the lamp")) })).toBe(true);
  });

  test("otherwise its file's bytes must hash to it, and a file that is missing, or gone since it was hashed, is not it", () => {
    const dir = folder();
    const lamp = join(dir, "lamp.png");
    writeFileSync(lamp, "the lamp");
    const hash = sha256Hex(Buffer.from("the lamp"));
    expect([pictureFileMatches({ path: lamp, sha256: hash }), pictureFileMatches({ path: lamp, sha256: sha256Hex(Buffer.from("a door")) })]).toEqual([true, false]);
    expect(pictureFileMatches({ path: join(dir, "missing.png"), sha256: hash })).toBe(false);
    rmSync(lamp);
    expect(pictureFileMatches({ path: lamp, sha256: hash })).toBe(false);
  });

  test("a file is hashed again only once its inode, size or time changes", () => {
    const dir = folder();
    const lamp = join(dir, "lamp.png");
    writeFileSync(lamp, "the lamp");
    utimesSync(lamp, MOMENT, MOMENT);
    const hash = sha256Hex(Buffer.from("the lamp"));
    expect(pictureFileMatches({ path: lamp, sha256: hash })).toBe(true);
    writeFileSync(lamp, "the door");
    utimesSync(lamp, MOMENT, MOMENT);
    expect(pictureFileMatches({ path: lamp, sha256: hash })).toBe(true);
    utimesSync(lamp, MOMENT, new Date(MOMENT.getTime() + 1_000));
    expect(pictureFileMatches({ path: lamp, sha256: hash })).toBe(false);
  });

  test("a file that can't be read is not it until it can be", () => {
    const dir = folder();
    const lamp = join(dir, "lamp.png");
    writeFileSync(lamp, "the lamp");
    const hash = sha256Hex(Buffer.from("the lamp"));
    chmodSync(lamp, 0o000);
    try {
      expect(pictureFileMatches({ path: lamp, sha256: hash })).toBe(false);
    } finally {
      chmodSync(lamp, 0o644);
    }
    expect(pictureFileMatches({ path: lamp, sha256: hash })).toBe(true);
  });
});
