import { describe, expect, test } from "bun:test";
import { DEFAULT_IMAGE_SETTINGS, type ImageSettings } from "../src/llm/image_settings.ts";
import { HIGH_RESOLUTION_IMAGE_TIER, STANDARD_IMAGE_TIER } from "../src/llm/image_tokens.ts";
import { DEFAULT_IMAGE_LIMITS, fullResolution, imageLimitsFor, limitImageBlock, prepareImageBlock, prepareImageBlocks, reduceImage } from "../src/llm/prepare_images.ts";
import type { ContentBlock } from "../src/engine/types.ts";
import { base64Bytes } from "../src/util/base64.ts";
import { sizedImage } from "./support/sized_image.ts";
import { MOVING_GIF, noisePng, noisyTransparentPng, ONE_PIXEL_GIF, transparentPng } from "./support/test_images.ts";

const source = (media_type: string, data: Buffer | string) => ({ type: "base64" as const, media_type, data: typeof data === "string" ? data : data.toString("base64") });
const settings = (over: Partial<ImageSettings>): ImageSettings => ({ ...DEFAULT_IMAGE_SETTINGS, ...over });
const encoded = async (bytes: Buffer, as: "jpeg" | "webp", quality: number, size?: { width: number; height: number }): Promise<string> => {
  const image = size === undefined ? new Bun.Image(bytes) : new Bun.Image(bytes).resize(size.width, size.height, { fit: "fill" });
  return await (as === "jpeg" ? image.jpeg({ quality }) : image.webp({ quality })).toBase64();
};

describe("reducing a picture", () => {
  test("a GIF goes as a PNG even when nothing else changes, and a PNG that fits as it is goes untouched", async () => {
    const gif = await reduceImage(source("image/gif", ONE_PIXEL_GIF), DEFAULT_IMAGE_SETTINGS);
    expect(gif).toMatchObject({ changed: true, original: { mediaType: "image/gif" }, sent: { mediaType: "image/png" }, source: { media_type: "image/png" } });
    expect(Buffer.from(gif.source.data, "base64").subarray(1, 4).toString()).toBe("PNG");
    const moving = await reduceImage(source("image/gif", MOVING_GIF), DEFAULT_IMAGE_SETTINGS);
    expect([moving.source.media_type, moving.source.data === gif.source.data], "one that moves goes as its first frame").toEqual(["image/png", true]);
    const png = await sizedImage(40, 30);
    expect(await reduceImage(source("image/png", png), DEFAULT_IMAGE_SETTINGS)).toMatchObject({ changed: false, source: source("image/png", png) });
  });

  test("a JPEG asked for as JPEG stays as it is, a PNG asked for as JPEG becomes one, and one past the edge is resized", async () => {
    const jpeg = await sizedImage(40, 30, (image) => image.jpeg());
    expect(await reduceImage(source("image/jpeg", jpeg), settings({ format: "jpeg" }))).toMatchObject({ changed: false });
    expect(await reduceImage(source("image/png", await sizedImage(40, 30)), settings({ format: "jpeg" }))).toMatchObject({ changed: true, source: { media_type: "image/jpeg" } });
    expect(await reduceImage(source("image/png", await sizedImage(300, 100)), settings({ max_edge: 150 }))).toMatchObject({ changed: true, sent: { dimensions: { width: 150, height: 50 } } });
  });

  test("a PNG kept in its format but too big at its size is tried as WebP at that same size first", async () => {
    const noisy = await noisePng(200, 200);
    const webp = await encoded(noisy, "webp", 85);
    const reduced = await reduceImage(source("image/png", noisy), settings({ max_bytes: base64Bytes(webp) + 100 }));
    expect(reduced).toMatchObject({ source: { media_type: "image/webp" }, sent: { dimensions: { width: 200, height: 200 } } });
  });

  test("a picture with transparency asked for as JPEG goes as WebP, keeping its see-through part", async () => {
    expect(await reduceImage(source("image/png", transparentPng(40, 30)), settings({ format: "jpeg" }))).toMatchObject({ source: { media_type: "image/webp" } });
  });

  test("lossy quality steps down by ten, down to the floor, before the size comes down at the last quality", async () => {
    const noisy = await noisePng(100, 100);
    const at60 = await encoded(noisy, "jpeg", 60);
    const at50 = await encoded(noisy, "jpeg", 50);
    const stepped = await reduceImage(source("image/png", noisy), settings({ format: "jpeg", quality: 60, max_bytes: Math.floor((base64Bytes(at60) + base64Bytes(at50)) / 2) }));
    expect(stepped).toMatchObject({ source: { media_type: "image/jpeg", data: at50 }, sent: { dimensions: { width: 100, height: 100 } } });
    const smaller = await encoded(noisy, "jpeg", 50, { width: 80, height: 80 });
    const shrunk = await reduceImage(source("image/png", noisy), settings({ format: "jpeg", quality: 60, max_bytes: base64Bytes(smaller) }));
    expect(shrunk).toMatchObject({ source: { media_type: "image/jpeg", data: smaller }, sent: { dimensions: { width: 80, height: 80 } } });
  });

  test("a see-through picture's WebP steps down in quality like any other before it shrinks", async () => {
    const noisy = noisyTransparentPng(100, 100);
    const at85 = await encoded(noisy, "webp", 85);
    const at75 = await encoded(noisy, "webp", 75);
    const stepped = await reduceImage(source("image/png", noisy), settings({ format: "jpeg", max_bytes: Math.floor((base64Bytes(at85) + base64Bytes(at75)) / 2) }));
    expect(stepped).toMatchObject({ source: { media_type: "image/webp", data: at75 }, sent: { dimensions: { width: 100, height: 100 } } });
  });

  test("a tool result's pictures are limited too", async () => {
    const block: ContentBlock = { type: "tool_result", tool_use_id: "t", content: [{ type: "image", source: source("image/gif", ONE_PIXEL_GIF) }] };
    expect(await limitImageBlock(block)).toMatchObject({ type: "tool_result", content: [{ type: "image", source: { media_type: "image/png" } }] });
  });
});

describe("choosing a picture's format", () => {
  const colorType = (data: string) => Buffer.from(data, "base64")[25];

  test("a PNG asked for as WebP becomes one, and a JPEG asked for as PNG becomes one", async () => {
    expect(await reduceImage(source("image/png", await sizedImage(40, 30)), settings({ format: "webp" }))).toMatchObject({ changed: true, source: { media_type: "image/webp" } });
    expect(await reduceImage(source("image/jpeg", await sizedImage(40, 30, (image) => image.jpeg())), settings({ format: "png" }))).toMatchObject({ changed: true, source: { media_type: "image/png" } });
  });

  test("a see-through WebP asked for as JPEG that fits is left as it is", async () => {
    const webp = Buffer.from(await new Bun.Image(transparentPng(40, 30)).webp({ quality: 80 }).bytes());
    expect(await reduceImage(source("image/webp", webp), settings({ format: "jpeg" }))).toMatchObject({ changed: false, source: source("image/webp", webp) });
  });

  test("a PNG is written with a palette only when the settings ask for one", async () => {
    const jpeg = source("image/jpeg", await sizedImage(40, 30, (image) => image.jpeg()));
    const paletted = await reduceImage(jpeg, settings({ format: "png", png_palette: true }));
    const full = await reduceImage(jpeg, settings({ format: "png", png_palette: false }));
    expect([colorType(paletted.source.data), colorType(full.source.data)]).toEqual([3, 6]);
  });

  test("a PNG is packed at the level the settings ask for, up to the highest", async () => {
    const photo = await encoded(await noisePng(20, 15), "jpeg", 90, { width: 200, height: 150 });
    const packed = async (level: number) => await new Bun.Image(Buffer.from(photo, "base64")).png({ compressionLevel: level }).toBase64();
    const highest = await reduceImage(source("image/jpeg", photo), settings({ format: "png", png_compression: 9 }));
    expect([highest.source.data === await packed(9), highest.source.data === await packed(6)]).toEqual([true, false]);
  });
});

describe("shrinking a picture that won't fit", () => {
  const pngAt = async (bytes: Buffer, edge: number) => await new Bun.Image(bytes).resize(edge, edge, { fit: "fill" }).png({ compressionLevel: 6 }).toBase64();

  test("each try is four fifths the size of the one before, starting below the target", async () => {
    const noisy = await noisePng(10, 10);
    const [at9, at8] = [await pngAt(noisy, 9), await pngAt(noisy, 8)];
    expect(base64Bytes(at9)).toBeGreaterThan(base64Bytes(at8));
    expect(await reduceImage(source("image/jpeg", await encoded(noisy, "jpeg", 90)), settings({ format: "png", max_bytes: base64Bytes(at8) }))).toMatchObject({
      sent: { dimensions: { width: 8, height: 8 } },
    });
  });

  test("the last try is a single pixel", async () => {
    const noisy = await noisePng(10, 10);
    const [at2, at1] = [await pngAt(noisy, 2), await pngAt(noisy, 1)];
    expect(base64Bytes(at2)).toBeGreaterThan(base64Bytes(at1));
    expect(await reduceImage(source("image/png", noisy), settings({ format: "png", max_bytes: base64Bytes(at1) }))).toMatchObject({
      sent: { dimensions: { width: 1, height: 1 } },
    });
  });
});

describe("the limits a model's pictures go under", () => {
  test("a Claude agent's pictures go at most 2000 pixels a side, Claude's own at 3000 by any route, and other models' at 8000, at the tier the model reads", () => {
    expect(imageLimitsFor("claude_agent", "claude-opus-4-5")).toEqual({ tier: STANDARD_IMAGE_TIER, maxEdge: 2000 });
    expect(imageLimitsFor("anthropic", "claude-opus-5-5")).toEqual({ tier: HIGH_RESOLUTION_IMAGE_TIER, maxEdge: 3000 });
    expect(imageLimitsFor("anthropic", "a-gateway-model")).toEqual({ tier: HIGH_RESOLUTION_IMAGE_TIER, maxEdge: 3000 });
    expect(imageLimitsFor("openrouter", "anthropic/claude-opus-5.6")).toEqual({ tier: HIGH_RESOLUTION_IMAGE_TIER, maxEdge: 3000 });
    expect(imageLimitsFor("gemini", "gemini-4-pro")).toEqual({ tier: HIGH_RESOLUTION_IMAGE_TIER, maxEdge: 8000 });
  });

  test("a picture's full resolution is what its tier and edge allow, and an unknown size stays unknown", () => {
    expect(fullResolution({ width: 3000, height: 1500 }, DEFAULT_IMAGE_LIMITS)).toEqual({ width: 2576, height: 1288 });
    expect(fullResolution({ width: 3000, height: 1500 }, { tier: STANDARD_IMAGE_TIER, maxEdge: 1000 })).toEqual({ width: 1000, height: 500 });
    expect(fullResolution(undefined, DEFAULT_IMAGE_LIMITS)).toBeUndefined();
  });
});

describe("preparing a message's blocks", () => {
  test("a picture that fits goes as the very same block, and blocks that aren't pictures go untouched", async () => {
    const fits: ContentBlock = { type: "image", source: source("image/png", await sizedImage(40, 30)) };
    const words: ContentBlock = { type: "text", text: "look" };
    const plain: ContentBlock = { type: "tool_result", tool_use_id: "t", content: "done" };
    const prepared = await prepareImageBlocks([fits, words, plain]);
    expect(prepared).toHaveLength(3);
    prepared.forEach((block, i) => { expect(block).toBe([fits, words, plain][i] as ContentBlock); });
  });

  test("a GIF goes as a PNG, in a tool result's content too", async () => {
    const gif: ContentBlock = { type: "image", source: source("image/gif", ONE_PIXEL_GIF) };
    const [alone, nested] = await prepareImageBlocks([gif, { type: "tool_result", tool_use_id: "t", content: [gif, { type: "text", text: "a dot" }] }]);
    expect(alone).toMatchObject({ type: "image", source: { media_type: "image/png" } });
    expect(nested).toMatchObject({ type: "tool_result", tool_use_id: "t", content: [{ type: "image", source: { media_type: "image/png" } }, { type: "text", text: "a dot" }] });
    expect(await prepareImageBlock(gif)).toMatchObject({ source: { media_type: "image/png" } });
  });
});
