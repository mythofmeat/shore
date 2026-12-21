import { describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { sha256Hex } from "../src/engine/picture_files.ts";
import type { ContentBlock } from "../src/engine/types.ts";
import { ingestImages } from "../src/handler/images.ts";
import { stripImageBlocks, textOnlyReason } from "../src/llm/image_support.ts";
import { findModelCopy, MAX_IMAGE_BYTES, modelCopies, modelCopyPath, resolveImage, resolveImageBlock } from "../src/llm/images.ts";
import type { WireMessage } from "../src/llm/types.ts";
import * as imageCache from "../src/storage/image_cache.ts";
import { Texts } from "../src/texts/texts.ts";
import { sizedImage } from "./support/sized_image.ts";
import { withTextChunk } from "./support/test_images.ts";
import { testTmp } from "./support/tmp.ts";

const GIF = "R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==";
const GIF_BYTES = Buffer.from(GIF, "base64");

describe("deciding whether a picture can be sent", () => {
  test("a block is sent at exactly its limit and left out one byte past it", () => {
    expect(resolveImageBlock({ media_type: "image/gif", data: GIF }, GIF_BYTES.length)).toEqual({ image: { mediaType: "image/gif", base64: GIF } });
    expect(resolveImageBlock({ media_type: "image/gif", data: GIF }, GIF_BYTES.length - 1)).toEqual({ omitted: { reason: "image_too_big", values: { bytes: String(GIF_BYTES.length), limit: String(GIF_BYTES.length - 1) } } });
  });

  test("a picture carried inline is sent from what it carries, unless it is over the limit, and one carrying nothing is read from its file", async () => {
    const dir = await mkdtemp(testTmp("resolve-image-"));
    const path = join(dir, "dot.gif");
    await writeFile(path, GIF_BYTES);
    expect(resolveImage({ path: join(dir, "elsewhere.gif"), data: GIF })).toEqual({ image: { mediaType: "image/gif", base64: GIF } });
    expect(resolveImage({ path: join(dir, "elsewhere.gif"), data: GIF }, GIF_BYTES.length - 1)).toEqual({ omitted: { reason: "image_too_big", values: { bytes: String(GIF_BYTES.length), limit: String(GIF_BYTES.length - 1) } } });
    expect(resolveImage({ path, data: "" })).toEqual({ image: { mediaType: "image/gif", base64: GIF } });
    expect(resolveImage({ path: join(dir, "elsewhere.gif"), data: GIF }, GIF_BYTES.length)).toEqual({ image: { mediaType: "image/gif", base64: GIF } });
    expect(resolveImage({ path: join(dir, "elsewhere.gif"), data: "R" })).toEqual({ image: { mediaType: "image/gif", base64: "R" } });
  });

  test("a file is sent at exactly its limit, left out past it, and left out when it can't be read", async () => {
    const dir = await mkdtemp(testTmp("resolve-image-"));
    const path = join(dir, "dot.gif");
    await writeFile(path, GIF_BYTES);
    expect(resolveImage({ path }, GIF_BYTES.length)).toEqual({ image: { mediaType: "image/gif", base64: GIF } });
    expect(resolveImage({ path }, GIF_BYTES.length - 1)).toEqual({ omitted: { reason: "image_too_big", values: { bytes: String(GIF_BYTES.length), limit: String(GIF_BYTES.length - 1) } } });
    await mkdir(join(dir, "folder.gif"));
    expect(resolveImage({ path: join(dir, "folder.gif") })).toMatchObject({ omitted: { reason: "image_unreadable" } });
    const gone = resolveImage({ path: join(dir, "gone.gif") });
    expect(gone).toMatchObject({ omitted: { reason: "image_unreadable" } });
    expect(String("omitted" in gone ? gone.omitted.values?.["error"] : "")).toContain("ENOENT");
  });

  test("a file whose contents no longer match the hash it was shown with is left out, unless the file is named by that hash or no hash was kept", async () => {
    const dir = await mkdtemp(testTmp("resolve-image-"));
    const path = join(dir, "dot.gif");
    await writeFile(path, GIF_BYTES);
    const right = sha256Hex(GIF_BYTES);
    const wrong = "0".repeat(64);
    expect(resolveImage({ path, sha256: right })).toEqual({ image: { mediaType: "image/gif", base64: GIF } });
    expect(resolveImage({ path, sha256: wrong })).toEqual({ omitted: { reason: "image_changed" } });
    expect(resolveImage({ path })).toEqual({ image: { mediaType: "image/gif", base64: GIF } });
    const named = join(dir, `${wrong}.gif`);
    await writeFile(named, GIF_BYTES);
    expect(resolveImage({ path: named, sha256: wrong })).toEqual({ image: { mediaType: "image/gif", base64: GIF } });
  });

  test("a file whose name doesn't end in a type models take is left out, naming the end of its name when it has one", () => {
    expect(resolveImage({ path: "/pics/scan.bmp", data: GIF })).toEqual({ omitted: { reason: "image_extension", values: { extension: ".bmp" } } });
    expect(resolveImage({ path: "/pics/scan", data: GIF })).toEqual({ omitted: { reason: "image_extension", values: { extension: "" } } });
    expect(resolveImage({ path: "/pics/DOT.GIF", data: GIF })).toEqual({ image: { mediaType: "image/gif", base64: GIF } });
  });
});

describe("a picture's copies for the model", () => {
  test("sit in a model folder beside it, named for the format they're in, and only PNG, JPEG and WebP have one", () => {
    expect(["image/png", "image/jpeg", "image/webp", "image/gif"].map((type) => modelCopyPath("/pics/dot.gif", type))).toEqual([
      "/pics/model/dot.gif.png",
      "/pics/model/dot.gif.jpg",
      "/pics/model/dot.gif.webp",
      undefined,
    ]);
  });

  test("are only the files that are there", async () => {
    const dir = await mkdtemp(testTmp("model-copies-"));
    const original = join(dir, "dot.gif");
    await mkdir(join(dir, "model", "dot.gif.webp"), { recursive: true });
    await writeFile(join(dir, "model", "dot.gif.png"), GIF_BYTES);
    expect(modelCopies(original)).toEqual([join(dir, "model", "dot.gif.png")]);
  });
});

describe("leaving pictures out of a request", () => {
  const texts = new Texts();
  const image = (): ContentBlock => ({ type: "image", source: { type: "base64", media_type: "image/gif", data: GIF } });

  test("only the pictures counted out are replaced, text beside them in a tool's result stays, and a tool result is an error only when it lost a picture or already was one", () => {
    const messages: WireMessage[] = [{ role: "user", content: [
      image(),
      { type: "tool_result", tool_use_id: "a", content: [{ type: "text", text: "kept words" }, image()] },
      { type: "tool_result", tool_use_id: "b", content: [{ type: "text", text: "no pictures" }], is_error: true },
      { type: "tool_result", tool_use_id: "c", content: "plain" },
      { type: "tool_result", tool_use_id: "d", content: [{ type: "text", text: "fine" }] },
      image(),
    ] }];
    const out = stripImageBlocks(texts, messages, textOnlyReason("p", "m"), 2).messages[0]?.content ?? [];
    expect(out.map((block) => block.type)).toEqual(["text", "tool_result", "tool_result", "tool_result", "tool_result", "image"]);
    expect(out[1]).toEqual({ type: "tool_result", tool_use_id: "a", is_error: true, content: [{ type: "text", text: "kept words" }, { type: "text", text: "[image omitted: a tool result image: p/m does not accept images]" }] });
    expect(out[2]).toMatchObject({ tool_use_id: "b", is_error: true });
    expect(out[3]).toEqual({ type: "tool_result", tool_use_id: "c", content: "plain" });
    expect(out[4]).toMatchObject({ tool_use_id: "d", is_error: false });
  });
});

describe("taking in pictures a client sends", () => {
  async function cache(): Promise<string> {
    return await mkdtemp(testTmp("ingest-cache-"));
  }

  test("a new picture is kept with a copy for the model, and what that adds to the cache is counted once; sending it again adds nothing", async () => {
    const dir = await cache();
    const png = (await sizedImage(4, 4)).toString("base64");
    const counted = spyOn(imageCache, "noteCachedImages");
    try {
      const first = await ingestImages(new Texts(), dir, "ada", ["lamp.png"], [{ filename: "lamp.png", data: png }]);
      expect(first.blocks).toEqual([]);
      expect(first.images).toHaveLength(1);
      const copy = findModelCopy(first.images[0]?.path ?? "");
      expect(copy).toBeDefined();
      const copyBytes = Bun.file(copy?.path ?? "").size;
      expect(counted.mock.calls.map(([, bytes]) => bytes)).toEqual([Buffer.from(png, "base64").length + copyBytes]);
      await ingestImages(new Texts(), dir, "ada", ["lamp.png"], [{ filename: "lamp.png", data: png }]);
      expect(counted.mock.calls).toHaveLength(1);
    } finally {
      counted.mockRestore();
    }
  });

  test("a new file that isn't a picture models take is kept as a file, counted in the cache once and not noted", async () => {
    const dir = await cache();
    const counted = spyOn(imageCache, "noteCachedImages");
    try {
      const data = Buffer.from("just words").toString("base64");
      const taken = await ingestImages(new Texts(), dir, "ada", [], [{ filename: "notes.txt", data }]);
      expect(taken.images.map((image) => [image.name, image.file])).toEqual([["notes.txt", true]]);
      expect(taken.blocks).toEqual([]);
      expect(counted.mock.calls.map(([, bytes]) => bytes)).toEqual([Buffer.from(data, "base64").length]);
      await ingestImages(new Texts(), dir, "ada", [], [{ filename: "notes.txt", data }]);
      expect(counted.mock.calls).toHaveLength(1);
    } finally {
      counted.mockRestore();
    }
  });

  test("a new picture too big for a model is taken in all the same, kept whole beside its smaller copy, and both are counted once", async () => {
    const dir = await cache();
    const counted = spyOn(imageCache, "noteCachedImages");
    try {
      const big = withTextChunk(await sizedImage(40, 30), MAX_IMAGE_BYTES);
      const upload = { filename: "photo.png", data: big.toString("base64") };
      const first = await ingestImages(new Texts(), dir, "ada", ["photo.png"], [upload]);
      expect([first.images.map((image) => [image.name, image.sha256]), first.blocks]).toEqual([[["photo.png", sha256Hex(big)]], []]);
      const kept = first.images[0]?.path ?? "";
      const copyBytes = Bun.file(findModelCopy(kept)?.path ?? "").size;
      expect([Bun.file(kept).size, copyBytes > 0, copyBytes < 1000]).toEqual([big.byteLength, true, true]);
      expect(counted.mock.calls.map(([, bytes]) => bytes)).toEqual([big.byteLength + copyBytes]);
      const again = await ingestImages(new Texts(), dir, "ada", ["photo.png"], [upload]);
      expect([again.images.map((image) => image.path), again.blocks, counted.mock.calls.length]).toEqual([[kept], [], 1]);
    } finally {
      counted.mockRestore();
    }
  });

  test("a new picture too big for a model that can't be made smaller is kept and counted in the cache once, but not taken in, and is noted with its size", async () => {
    const dir = await cache();
    const counted = spyOn(imageCache, "noteCachedImages");
    try {
      const big = Buffer.alloc(MAX_IMAGE_BYTES + 1);
      const data = big.toString("base64");
      const taken = await ingestImages(new Texts(), dir, "ada", ["big.png"], [{ filename: "big.png", data }]);
      expect(taken).toEqual({ images: [], blocks: [{ type: "text", text: `[image omitted: big.png: ${String(big.byteLength)} bytes exceeds the ${String(MAX_IMAGE_BYTES)}-byte limit]` }] });
      expect(existsSync(join(imageCache.attachmentCacheDir(dir, "ada"), `${sha256Hex(big)}.png`))).toBe(true);
      expect(counted.mock.calls.map(([, bytes]) => bytes)).toEqual([big.byteLength]);
      await ingestImages(new Texts(), dir, "ada", [], [{ filename: "big.png", data }]);
      expect(counted.mock.calls).toHaveLength(1);
    } finally {
      counted.mockRestore();
    }
  });

  test("each picture the client names is matched to the next one it sent, so only the ones it didn't send are noted", async () => {
    const dir = await cache();
    const png = (await sizedImage(2, 2)).toString("base64");
    const taken = await ingestImages(new Texts(), dir, "ada", ["a.png", "b.png", "c.png"], [{ filename: "a.png", data: png }, { filename: "b.png", data: png }]);
    expect(taken.images).toHaveLength(2);
    expect(taken.blocks).toEqual([{ type: "text", text: "[image omitted: c.png: the client could not upload it]" }]);
  });
});
