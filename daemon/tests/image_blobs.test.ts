import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

import { shoreLog } from "../src/log.ts";
import { imageBlobDir, imageBlobs, withImageData, withImageReferences, withImageTokens } from "../src/storage/image_blobs.ts";
import { attachmentCacheDir, DEFAULT_IMAGE_CACHE_BYTES, setImageCacheLimit } from "../src/storage/image_cache.ts";
import { Texts } from "../src/texts/texts.ts";
import { ONE_PIXEL_GIF, transparentPng } from "./support/test_images.ts";
import { testTmp } from "./support/tmp.ts";

const GIF_SHA256 = createHash("sha256").update(Buffer.from(ONE_PIXEL_GIF, "base64")).digest("hex");
const texts = () => new Texts();

afterEach(() => {
  setImageCacheLimit(DEFAULT_IMAGE_CACHE_BYTES);
});

function freshCache(): string {
  return testTmp(`image-blobs-${crypto.randomUUID()}`);
}

function picture(source: Record<string, unknown>, type = "image"): Record<string, unknown> {
  return { type, source };
}

const gif = { type: "base64", media_type: "image/gif", data: ONE_PIXEL_GIF };
const reference = { type: "shore_image", sha256: GIF_SHA256, media_type: "image/gif", bytes: 43 };

function warnings(run: () => void): string[] {
  const warn = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    run();
    return warn.mock.calls.map((call) => String(call[0]));
  } finally {
    warn.mockRestore();
  }
}

test("an inline picture is kept in the image cache once and replaced by a reference that reads back as the same picture", () => {
  const cache = freshCache();
  const blobs = imageBlobs(cache, "ada", false);
  const stored = withImageReferences([picture(gif)], blobs);
  const blob = join(imageBlobDir(cache, "ada"), `${GIF_SHA256}.gif`);

  expect(stored).toEqual([picture(reference)]);
  expect(readFileSync(blob).toString("base64")).toBe(ONE_PIXEL_GIF);
  const kept = statSync(blob).ino;
  expect(withImageReferences([picture(gif)], blobs)).toEqual([picture(reference)]);
  expect(statSync(blob).ino).toBe(kept);
  expect(withImageData(stored, blobs, texts)).toEqual([picture(gif)]);
});

test("a tool's sound or video is kept the same way, and one no longer kept is told in its place as sound or video", () => {
  const cache = freshCache();
  const blobs = imageBlobs(cache, "ada", false);
  const bytes = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(9, 7)]);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const sound = { type: "base64", media_type: "audio/mpeg", data: bytes.toString("base64") };
  const stored = withImageReferences([picture(sound, "media")], blobs);
  expect(stored).toEqual([picture({ type: "shore_image", sha256, media_type: "audio/mpeg", bytes: 12 }, "media")]);
  expect(readFileSync(join(imageBlobDir(cache, "ada"), `${sha256}.bin`))).toEqual(bytes);
  expect(withImageData(stored, blobs, texts)).toEqual([picture(sound, "media")]);
  const gone = imageBlobs(freshCache(), "ada", false);
  const video = picture({ type: "shore_image", sha256, media_type: "video/mp4", bytes: 12 }, "media");
  expect(withImageData([...stored, video, picture(reference)], gone, texts)).toEqual([
    { type: "text", text: `[sound omitted: ${sha256.slice(0, 12)}.bin — no longer cached]` },
    { type: "text", text: `[video omitted: ${sha256.slice(0, 12)}.bin — no longer cached]` },
    { type: "text", text: `[image omitted: ${GIF_SHA256.slice(0, 12)}.gif — no longer cached]` },
  ]);
});

test("only base64 pictures with a media type and data are kept, and only references with every field are read back", () => {
  const blobs = imageBlobs(freshCache(), "ada", false);
  const untouched = [
    picture(gif, "document"),
    picture({ type: "file", media_type: "image/gif", data: ONE_PIXEL_GIF }),
    picture({ type: "base64", data: ONE_PIXEL_GIF }),
    picture({ type: "base64", media_type: "image/gif" }),
    picture({ type: "base64", media_type: "image/gif", data: "R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw" }),
    { type: "image", source: "inline" },
    "text",
  ];
  const stored = withImageReferences(untouched, blobs);
  expect(stored).toBe(untouched);

  const unread = [
    picture(reference, "document"),
    picture({ ...gif, sha256: GIF_SHA256, bytes: 43 }),
    picture({ type: "shore_image", media_type: "image/gif", bytes: 43 }),
    picture({ type: "shore_image", sha256: GIF_SHA256, bytes: 43 }),
    picture({ type: "shore_image", sha256: GIF_SHA256, media_type: "image/gif" }),
    picture(gif),
  ];
  expect(withImageData(unread, blobs, texts)).toBe(unread);
});

test("a value with no pictures in it comes back as the very same value", () => {
  const blobs = imageBlobs(freshCache(), "ada", false);
  const value = { messages: [{ content: [{ type: "text", text: "hi" }] }], count: 2 };
  expect(withImageReferences(value, blobs)).toBe(value);
  expect(withImageData(value, blobs, texts)).toBe(value);
});

test("a picture that can't be kept stays inline, says why, and leaves no partial file behind", () => {
  const cache = freshCache();
  mkdirSync(join(imageBlobDir(cache, "ada"), `${GIF_SHA256}.gif`), { recursive: true });
  writeFileSync(join(imageBlobDir(cache, "ada"), `${GIF_SHA256}.gif`, "inside"), "");
  const blobs = imageBlobs(cache, "ada", false);
  let stored: unknown;
  const said = warnings(() => { stored = withImageReferences([picture(gif)], blobs); });

  expect(stored).toEqual([picture(gif)]);
  expect(said).toHaveLength(1);
  expect(said[0]).toStartWith(`shore: could not keep an image in the image cache at ${join(imageBlobDir(cache, "ada"), `${GIF_SHA256}.gif`)}, so it stays where it was: `);
  expect(readdirSync(imageBlobDir(cache, "ada"))).toEqual([`${GIF_SHA256}.gif`]);

  const blocked = freshCache();
  mkdirSync(join(blocked, "characters", "ada"), { recursive: true });
  writeFileSync(join(blocked, "characters", "ada", "images"), "a file where a folder should be");
  let kept: unknown;
  expect(warnings(() => { kept = withImageReferences([picture(gif)], imageBlobs(blocked, "ada", false)); })).toHaveLength(1);
  expect(kept).toEqual([picture(gif)]);
});

test("a picture kept in the cache counts toward its limit, so older pictures make room", () => {
  const cache = freshCache();
  const old = join(attachmentCacheDir(cache, "ada"), "old.png");
  mkdirSync(attachmentCacheDir(cache, "ada"), { recursive: true });
  writeFileSync(old, Buffer.alloc(100));
  const hoursAgo = new Date(Date.now() - 3 * 3_600_000);
  utimesSync(old, hoursAgo, hoursAgo);
  setImageCacheLimit(120);
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  try {
    withImageReferences([picture(gif)], imageBlobs(cache, "ada", false));
  } finally {
    info.mockRestore();
  }

  expect(existsSync(old)).toBe(false);
});

test("pictures in captured text become tokens naming their hash, type and size, and base64 that isn't a picture stays", () => {
  const png = transparentPng(4, 4);
  const pngText = png.toString("base64");
  const wave = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt "), Buffer.alloc(60)]).toString("base64");
  const text = JSON.stringify({ image: pngText, sound: wave });

  expect(withImageTokens(text)).toBe(JSON.stringify({
    image: `shore-image:sha256=${createHash("sha256").update(png).digest("hex")};type=image/png;bytes=${String(png.byteLength)}`,
    sound: wave,
  }));
});
