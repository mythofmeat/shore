import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { mediaBytes } from "../src/tools/media_size.ts";
import { WORKSPACE_OPS } from "../src/tools/workspace_ops.ts";
import { testTmp } from "./support/tmp.ts";

function folder(name: string): string {
  const dir = testTmp(name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function padded(head: Buffer | string, size: number): Buffer {
  const start = Buffer.from(head);
  return Buffer.concat([start, Buffer.alloc(size - start.length, 0x20)]);
}

const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypisom")]);

test("a picture, a sound file, a video or a PDF counts as media at its whole size, whatever its name", async () => {
  const dir = folder("media-size-kinds");
  const files: [string, Buffer][] = [
    ["picture.txt", padded(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 1_000)],
    ["sound.bin", padded("RIFF\0\0\0\0WAVEfmt ", 2_000)],
    ["clip", padded(MP4, 3_000)],
    ["paper.dat", padded("%PDF-1.7\n", 4_000)],
  ];
  for (const [name, data] of files) writeFileSync(join(dir, name), data);
  expect(await Promise.all(files.map(([name]) => mediaBytes(join(dir, name))))).toEqual([1_000, 2_000, 3_000, 4_000]);
});

test("text, an empty file, a missing file and a folder are no media", async () => {
  const dir = folder("media-size-none");
  writeFileSync(join(dir, "notes.png"), "just some notes about a picture\n".repeat(10));
  writeFileSync(join(dir, "empty.mp4"), "");
  writeFileSync(join(dir, "almost.pdf"), "%PDF");
  mkdirSync(join(dir, "folder.mp3"));
  const names = ["notes.png", "empty.mp4", "almost.pdf", "missing.ogg", "folder.mp3"];
  expect(await Promise.all(names.map((name) => mediaBytes(join(dir, name))))).toEqual([null, null, null, null, null]);
});

test("the workspace answers how big a media file is, so it can be asked as the character's own user", async () => {
  const dir = folder("media-size-op");
  writeFileSync(join(dir, "clip.mp4"), padded(MP4, 5_000));
  expect(await WORKSPACE_OPS.mediaBytes({ path: join(dir, "clip.mp4") })).toBe(5_000);
  expect(await WORKSPACE_OPS.mediaBytes({ path: join(dir, "gone.mp4") })).toBeNull();
});
