import { expect, test } from "bun:test";

import { soundMime } from "../src/tools/sound.ts";

const header = (...parts: (string | number[])[]): Buffer => Buffer.concat(parts.map((part) => typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part)));

test("a sound file is known by its first bytes, whatever its name", () => {
  expect([
    header("RIFF", [1, 2, 3, 4], "WAVEfmt "),
    header("FORM", [0, 0, 0, 9], "AIFFCOMM"),
    header("FORM", [0, 0, 0, 9], "AIFCFVER"),
    header("fLaC", [0, 0, 0, 34]),
    header("OggS", [0, 2]),
    header([0, 0, 0, 32], "ftypM4A ", [0, 0, 2, 0]),
    header([0, 0, 0, 32], "ftypM4B "),
    header([0, 0, 0, 32], "ftypM4P "),
    header("ID3", [4, 0, 0]),
    header([0xff, 0xf1, 0x50]),
    header([0xff, 0xf9]),
    header([0xff, 0xf0]),
    header([0xff, 0xf8]),
    header([0xff, 0xfb, 0x90]),
    header([0xff, 0xf3]),
    header([0xff, 0xe3]),
    header([0xff, 0xfa]),
    header([0xff, 0xff]),
    header([0xff, 0xe2]),
    header([0xff, 0xe7]),
  ].map(soundMime)).toEqual([
    "audio/wav", "audio/aiff", "audio/aiff", "audio/flac", "audio/ogg", "audio/mp4", "audio/mp4", "audio/mp4", "audio/mpeg",
    "audio/aac", "audio/aac", "audio/aac", "audio/aac",
    "audio/mpeg", "audio/mpeg", "audio/mpeg", "audio/mpeg", "audio/mpeg", "audio/mpeg", "audio/mpeg",
  ]);
});

test("other files, and files that only look partly like sound, are not taken for sound", () => {
  expect([
    header("RIFF", [1, 2, 3, 4], "WEBPVP8 "),
    header("RIFX", [1, 2, 3, 4], "WAVE"),
    header("FORM", [0, 0, 0, 9], "ILBM"),
    header("FORX", [0, 0, 0, 9], "AIFF"),
    header("fLaX"),
    header("OggX"),
    header([0, 0, 0, 32], "ftypM4V "),
    header([0, 0, 0, 32], "ftypisom"),
    header([0, 0, 0, 32], "ftipM4A "),
    header("ID4"),
    header([0xff, 0xd8, 0xff]),
    header([0xff, 0xe0]),
    header([0xff, 0xe1]),
    header([0xff, 0xe8]),
    header([0xff, 0xef]),
    header([0xfe, 0xfb]),
    header([0xff]),
    header("hello there"),
    Buffer.alloc(0),
  ].map(soundMime)).toEqual(Array.from({ length: 19 }, () => undefined));
});
