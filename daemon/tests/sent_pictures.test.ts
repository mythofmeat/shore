import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { displayCopyPath, findSentPicture, isSentMedia, isSentPicture, keepSentAudio, keepSentPicture, keepSentVideo, MAX_SENT_AUDIO_BYTES, MAX_SENT_VIDEO_BYTES, shownPicturePath } from "../src/storage/sent_pictures.ts";
import { animatedPng, noisyTransparentPng, transparentPng, withTextChunk } from "./support/test_images.ts";
import { testTmp } from "./support/tmp.ts";

const MIB = 1024 * 1024;
const HASH = "a".repeat(64);

async function sentDir(): Promise<string> {
  const dir = join(testTmp(`sent-pictures-${crypto.randomUUID()}`), "media", "ada", "sent");
  await mkdir(dir, { recursive: true });
  return dir;
}

async function refusal(attempt: Promise<unknown>): Promise<string> {
  return await attempt.then(() => "it went through", (error: unknown) => String(error));
}

function chunk(type: string, body: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, Buffer.from(type, "latin1"), body, Buffer.alloc(4)]);
}

function sized(png: Buffer, total: number): Buffer {
  return withTextChunk(png, total - png.length - 18);
}

async function webp(png: Buffer): Promise<Buffer> {
  return Buffer.from(await new Bun.Image(png).webp({ quality: 85 }).bytes());
}

async function dimensions(path: string): Promise<[number, number]> {
  const { width, height } = await new Bun.Image(readFileSync(path)).metadata();
  return [width, height];
}

test("a still picture is shown as it is up to 1600 pixels on its long edge, and past that through a smaller copy", async () => {
  const dir = await sentDir();
  const edge = await keepSentPicture(dir, transparentPng(1600, 4), "image/png");
  const past = await keepSentPicture(dir, transparentPng(1601, 4), "image/png");

  expect(shownPicturePath(edge)).toBe(edge);
  expect(shownPicturePath(past)).toBe(displayCopyPath(past));
  expect(await dimensions(displayCopyPath(past))).toEqual([1600, 4]);
});

test("the smaller copy is a quality 85 WebP of the picture at its new size", async () => {
  const dir = await sentDir();
  const png = noisyTransparentPng(2000, 10);
  const kept = await keepSentPicture(dir, png, "image/png");

  const expected = Buffer.from(await new Bun.Image(png).resize(1600, 8, { fit: "fill" }).webp({ quality: 85 }).bytes());
  expect(readFileSync(displayCopyPath(kept)).equals(expected)).toBe(true);
});

test("a still picture is shown as it is up to a mebibyte, and past that through a copy at its own size", async () => {
  const dir = await sentDir();
  const small = transparentPng(16, 16);
  const whole = await keepSentPicture(dir, sized(small, MIB), "image/png");
  const over = await keepSentPicture(dir, sized(small, MIB + 1), "image/png");

  expect(shownPicturePath(whole)).toBe(whole);
  expect(shownPicturePath(over)).toBe(displayCopyPath(over));
  expect(readFileSync(displayCopyPath(over)).equals(await webp(small))).toBe(true);
});

test("a moving picture of exactly eight mebibytes is still shown moving", async () => {
  const dir = await sentDir();
  const moving = animatedPng(transparentPng(16, 16));
  const kept = await keepSentPicture(dir, sized(moving, 8 * MIB), "image/png");

  expect(shownPicturePath(kept)).toBe(kept);
});

test("an animated WebP of exactly eight mebibytes is kept", async () => {
  const dir = await sentDir();
  const canvas = Buffer.from([0x02, 0, 0, 0, 0x0f, 0, 0, 0x0f, 0, 0]);
  const padding = Buffer.alloc(8 * MIB - 12 - 18 - 8);
  const body = Buffer.concat([Buffer.from("WEBPVP8X"), Buffer.from([10, 0, 0, 0]), canvas, Buffer.from("JUNK"), Buffer.alloc(4), padding]);
  body.writeUInt32LE(padding.length, 22);
  const head = Buffer.from("RIFF0000");
  head.writeUInt32LE(body.length, 4);
  const kept = await keepSentPicture(dir, Buffer.concat([head, body]), "image/webp");

  expect(shownPicturePath(kept)).toBe(kept);
});

test("a still WebP gets a smaller copy whether or not it has an extended header, whatever its reserved flag says", async () => {
  const dir = await sentDir();
  const plain = await webp(transparentPng(1700, 4));
  const extended = await webp(transparentPng(1701, 4));
  extended[20] = (extended[20] ?? 0) | 0x01;
  const opaque = Buffer.from(await new Bun.Image(Buffer.from(await new Bun.Image(noisyTransparentPng(1702, 4)).jpeg({ quality: 80 }).bytes())).webp({ quality: 85 }).bytes());

  expect([plain.toString("latin1", 12, 16), extended.toString("latin1", 12, 16)]).toEqual(["VP8X", "VP8X"]);
  expect(opaque.toString("latin1", 12, 16)).toBe("VP8 ");
  for (const picture of [plain, extended, opaque]) {
    const kept = await keepSentPicture(dir, picture, "image/webp");
    expect(shownPicturePath(kept)).toBe(displayCopyPath(kept));
  }
});

test("a PNG counts as moving only when it names its animation before its image data", async () => {
  const dir = await sentDir();
  const still = transparentPng(2000, 4);
  const late = Buffer.concat([still.subarray(0, still.length - 12), chunk("acTL", Buffer.from([0, 0, 0, 2, 0, 0, 0, 0])), still.subarray(still.length - 12)]);
  const lateKept = await keepSentPicture(dir, late, "image/png");
  expect(shownPicturePath(lateKept)).toBe(displayCopyPath(lateKept));

  const named = Buffer.concat([still.subarray(0, 33), Buffer.from([0, 0, 0, 8]), Buffer.from("acTL", "latin1")]);
  const namedKept = await keepSentPicture(dir, named, "image/png");
  expect(shownPicturePath(namedKept)).toBe(namedKept);
});

test("a PNG with no image data is not taken for moving: a small one is shown as it is, and a large one can't be made smaller", async () => {
  const dir = await sentDir();
  const small = await keepSentPicture(dir, transparentPng(10, 10).subarray(0, 33), "image/png");
  expect(shownPicturePath(small)).toBe(small);

  expect(await refusal(keepSentPicture(dir, transparentPng(2000, 4).subarray(0, 33), "image/png"))).toContain("decode failed");
});

test("a smaller copy that is already there is kept rather than made again", async () => {
  const dir = await sentDir();
  const png = transparentPng(1700, 4);
  const kept = await keepSentPicture(dir, png, "image/png");
  writeFileSync(displayCopyPath(kept), "made earlier");

  expect(await keepSentPicture(dir, png, "image/png")).toBe(kept);
  expect(readFileSync(displayCopyPath(kept), "utf8")).toBe("made earlier");
});

test("a picture of a type that can't be sent is refused by name", async () => {
  const dir = await sentDir();
  expect(await refusal(keepSentPicture(dir, Buffer.from("II*\0"), "image/tiff"))).toBe("Error: image/tiff files cannot be sent");
});

test("a video of exactly 25 MiB is kept, and one byte more is refused", async () => {
  const dir = await sentDir();
  const header = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(12)]);
  const limit = Buffer.concat([header, Buffer.alloc(MAX_SENT_VIDEO_BYTES - header.length)]);
  expect(MAX_SENT_VIDEO_BYTES).toBe(25 * MIB);

  const kept = await keepSentVideo(dir, limit, "video/mp4", () => Promise.resolve(undefined));
  expect(existsSync(kept)).toBe(true);
  expect(await refusal(keepSentVideo(dir, Buffer.concat([limit, Buffer.alloc(1)]), "video/mp4", () => Promise.resolve(undefined))))
    .toBe(`Error: it is ${String(25 * MIB + 1)} bytes, over the ${String(25 * MIB)}-byte limit for videos`);
});

test("audio of exactly 64 MiB is kept as it is, and one byte more is refused", async () => {
  const dir = await sentDir();
  expect(MAX_SENT_AUDIO_BYTES).toBe(64 * MIB);
  const limit = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(MAX_SENT_AUDIO_BYTES - 3)]);
  const kept = await keepSentAudio(dir, limit, "audio/mpeg");
  expect(kept).toMatch(/\/sent\/[0-9a-f]{64}\.mp3$/);
  expect(readFileSync(kept).equals(limit)).toBe(true);
  expect(shownPicturePath(kept)).toBe(kept);
  expect(await refusal(keepSentAudio(dir, Buffer.concat([limit, Buffer.alloc(1)]), "audio/mpeg"))).toBe(`Error: it is ${String(64 * MIB + 1)} bytes, over the ${String(64 * MIB)}-byte limit for audio`);
});

test("audio is kept under the name of its type and found again by it", async () => {
  const dir = await sentDir();
  const kept = await Promise.all([["audio/mpeg", "a"], ["audio/mp4", "b"], ["audio/wav", "c"], ["audio/flac", "d"]].map(([mime = "", bytes = ""]) => keepSentAudio(dir, Buffer.from(bytes), mime)));
  expect(kept.map((path) => path.split(".").at(-1))).toEqual(["mp3", "m4a", "wav", "flac"]);
  expect(kept.map((path) => findSentPicture(join(dir, "..", "..", ".."), path.split("/").at(-1) ?? ""))).toEqual(kept);
  expect(await refusal(keepSentAudio(dir, Buffer.from("e"), "audio/ogg"))).toBe("Error: audio/ogg files cannot be sent");
});

test("only a file named by its hash in a sent folder is a sent picture, and only such a file that is a video or audio is sent media", () => {
  expect([
    isSentPicture(`/data/media/ada/sent/${HASH}.png`),
    isSentPicture(`/data/media/ada/workspace/${HASH}.png`),
    isSentPicture("/data/media/ada/sent/cat.png"),
  ]).toEqual([true, false, false]);
  expect([
    isSentMedia(`/data/media/ada/sent/${HASH}.mp4`),
    isSentMedia(`/data/media/ada/sent/${HASH}.mp3`),
    isSentMedia(`/data/media/ada/sent/${HASH}.png`),
    isSentMedia("/workspace/clip.mp4"),
  ]).toEqual([true, true, false, false]);
});
