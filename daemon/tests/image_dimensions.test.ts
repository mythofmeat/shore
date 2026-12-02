import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { base64ImageDimensions, fileImageDimensions, mayBeTransparent } from "../src/llm/image_dimensions.ts";
import { sizedImage, type Encode } from "./support/sized_image.ts";
import { testTmp } from "./support/tmp.ts";

const SIZE = { width: 333, height: 211 };
const MODULE = new URL("../src/llm/image_dimensions.ts", import.meta.url).pathname;
const PROBE_MS = 10_000;

function scratch(): string {
  const dir = testTmp("image-dimensions");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function saved(name: string, bytes: Buffer): string {
  const path = join(scratch(), name);
  writeFileSync(path, bytes);
  return path;
}

function segment(code: number, payload: number): Buffer {
  const bytes = Buffer.alloc(4 + payload, 0x20);
  bytes.writeUInt16BE(0xff00 | code, 0);
  bytes.writeUInt16BE(payload + 2, 2);
  return bytes;
}

function frameSegment(code: number): Buffer {
  const frame = segment(code, 15);
  frame.writeUInt16BE(SIZE.height, 5);
  frame.writeUInt16BE(SIZE.width, 7);
  return frame;
}

const base64Size = (bytes: Buffer) => base64ImageDimensions(bytes.toString("base64"));

const ENCODINGS: [string, Encode][] = [
  ["a PNG", (image) => image.png()],
  ["a baseline JPEG", (image) => image.jpeg()],
  ["a progressive JPEG", (image) => image.jpeg({ progressive: true })],
  ["a lossy WebP", (image) => image.webp()],
  ["a lossless WebP", (image) => image.webp({ lossless: true })],
];

describe("an image's size comes from its header", () => {
  for (const [name, encode] of ENCODINGS) {
    test(`${name}, as base64 or as a file`, async () => {
      const bytes = await sizedImage(SIZE.width, SIZE.height, encode);
      expect(base64ImageDimensions(bytes.toString("base64"))).toEqual(SIZE);
      expect(fileImageDimensions(saved(`${name.replaceAll(" ", "-")}.img`, bytes))).toEqual(SIZE);
    });
  }

  test("a GIF, by its logical screen", () => {
    const gif = Buffer.alloc(13);
    gif.write("GIF89a");
    gif.writeUInt16LE(SIZE.width, 6);
    gif.writeUInt16LE(SIZE.height, 8);
    expect(base64ImageDimensions(gif.toString("base64"))).toEqual(SIZE);
    gif.write("GIF87a");
    expect(fileImageDimensions(saved("old.gif", gif))).toEqual(SIZE);
  });

  test("an extended WebP, by its canvas", () => {
    const webp = Buffer.alloc(30);
    webp.write("RIFF");
    webp.writeUInt32LE(22, 4);
    webp.write("WEBPVP8X", 8);
    webp.writeUInt32LE(10, 16);
    webp.writeUIntLE(SIZE.width - 1, 24, 3);
    webp.writeUIntLE(SIZE.height - 1, 27, 3);
    expect(base64ImageDimensions(webp.toString("base64"))).toEqual(SIZE);
  });

  test("a lossy WebP, without the scaling bits packed beside its size", () => {
    const webp = Buffer.alloc(30);
    webp.write("RIFF");
    webp.writeUInt32LE(22, 4);
    webp.write("WEBPVP8 ", 8);
    webp.writeUInt32LE(10, 16);
    webp.writeUIntBE(0x9d012a, 23, 3);
    webp.writeUInt16LE(0x4000 | SIZE.width, 26);
    webp.writeUInt16LE(0x8000 | SIZE.height, 28);
    expect(base64ImageDimensions(webp.toString("base64"))).toEqual(SIZE);
  });

  test("a JPEG with tables and other segments before its frame header", async () => {
    const plain = await sizedImage(SIZE.width, SIZE.height, (image) => image.jpeg());
    const tablesFirst = Buffer.concat([
      plain.subarray(0, 2),
      segment(0xc4, 20),
      segment(0xc8, 20),
      segment(0xcc, 20),
      plain.subarray(2),
    ]);
    expect(base64ImageDimensions(tablesFirst.toString("base64"))).toEqual(SIZE);
  });

  test("a header cut off right after the size still gives it", () => {
    const png = Buffer.alloc(24);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
    png.writeUInt32BE(13, 8);
    png.write("IHDR", 12);
    png.writeUInt32BE(SIZE.width, 16);
    png.writeUInt32BE(SIZE.height, 20);
    const gif = Buffer.alloc(10);
    gif.write("GIF89a");
    gif.writeUInt16LE(SIZE.width, 6);
    gif.writeUInt16LE(SIZE.height, 8);
    const lossless = Buffer.alloc(25);
    lossless.write("RIFF");
    lossless.write("WEBPVP8L", 8);
    lossless[20] = 0x2f;
    lossless.writeUInt32LE((SIZE.width - 1) | ((SIZE.height - 1) << 14), 21);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), frameSegment(0xc0).subarray(0, 9)]);
    for (const bytes of [png, gif, lossless, jpeg]) expect(base64Size(bytes)).toEqual(SIZE);
  });

  test("a JPEG's frame header can carry any start-of-frame code, after fill bytes and markers that aren't one", () => {
    expect(base64Size(Buffer.concat([Buffer.from([0xff, 0xd8]), frameSegment(0xcf)]))).toEqual(SIZE);
    expect(base64Size(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), frameSegment(0xc0)]))).toEqual(SIZE);
    expect(base64Size(Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xd0, 7), frameSegment(0xc2)]))).toEqual(SIZE);
  });

  test("a JPEG's frame header is found as its 512th segment, but no later", () => {
    const after = (skipped: number) => Buffer.concat([Buffer.from([0xff, 0xd8]), ...Array.from({ length: skipped }, () => segment(0xe0, 0)), frameSegment(0xc0)]);
    expect(base64Size(after(511))).toEqual(SIZE);
    expect(base64Size(after(512))).toBeUndefined();
  });

  test("a JPEG whose metadata pushes its frame header far past the start", async () => {
    const plain = await sizedImage(SIZE.width, SIZE.height, (image) => image.jpeg());
    const padded = Buffer.concat([
      plain.subarray(0, 2),
      segment(0xe1, 60_000),
      Buffer.from([0xff]),
      segment(0xe2, 60_000),
      plain.subarray(2),
    ]);
    expect((await new Bun.Image(padded).metadata()).width).toBe(SIZE.width);
    expect(base64ImageDimensions(padded.toString("base64"))).toEqual(SIZE);
    expect(fileImageDimensions(saved("padded.jpg", padded))).toEqual(SIZE);
  });
});

describe("anything else has no size", () => {
  test("data that is not an image, or is cut off before its size", async () => {
    const png = await sizedImage(SIZE.width, SIZE.height);
    expect(base64ImageDimensions("A".repeat(4096))).toBeUndefined();
    expect(base64ImageDimensions("")).toBeUndefined();
    expect(base64ImageDimensions(png.subarray(0, 20).toString("base64"))).toBeUndefined();
  });

  test("a RIFF file that isn't WebP, whatever it holds", () => {
    const wave = Buffer.alloc(30);
    wave.write("RIFF");
    wave.write("WAVEVP8X", 8);
    wave.writeUIntLE(SIZE.width - 1, 24, 3);
    wave.writeUIntLE(SIZE.height - 1, 27, 3);
    expect(base64Size(wave)).toBeUndefined();
  });

  test("a JPEG must start with its start-of-image marker, and every segment with 0xff", () => {
    for (const start of [[0xff, 0x00], [0x00, 0xd8], [0x00, 0x00]]) expect(base64Size(Buffer.concat([Buffer.from(start), frameSegment(0xc0)]))).toBeUndefined();
    const unmarked = Buffer.concat([Buffer.from([0xff, 0xd8]), frameSegment(0xc0)]);
    unmarked[2] = 0x00;
    expect(base64Size(unmarked)).toBeUndefined();
  });

  test("a JPEG that ends before its frame header, or is cut off at a marker or inside a segment's length", () => {
    expect(base64Size(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0x00, 0x02]), frameSegment(0xc0)]))).toBeUndefined();
    for (const cut of [[0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02], [0xff, 0xd8, 0xff, 0xe0], [0xff, 0xd8, 0xff, 0xe0, 0x00]]) {
      expect(base64Size(Buffer.from(cut))).toBeUndefined();
    }
  });

  test("a PNG whose first chunk is not its header", () => {
    const png = Buffer.alloc(33);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
    png.writeUInt32BE(4, 8);
    png.write("CgBI", 12);
    png.writeUInt32BE(SIZE.width, 16);
    png.writeUInt32BE(SIZE.height, 20);
    expect(base64ImageDimensions(png.toString("base64"))).toBeUndefined();
  });

  test("a WebP frame without its start code or signature", () => {
    const lossy = Buffer.alloc(30);
    lossy.write("RIFF");
    lossy.write("WEBPVP8 ", 8);
    lossy.writeUInt16LE(SIZE.width, 26);
    lossy.writeUInt16LE(SIZE.height, 28);
    expect(base64ImageDimensions(lossy.toString("base64"))).toBeUndefined();
    const lossless = Buffer.alloc(30);
    lossless.write("RIFF");
    lossless.write("WEBPVP8L", 8);
    lossless.writeUInt32LE((SIZE.width - 1) | ((SIZE.height - 1) << 14), 21);
    expect(base64ImageDimensions(lossless.toString("base64"))).toBeUndefined();
  });

  test("a JPEG whose scan starts before any frame header, whatever the scan data holds", () => {
    const frame = segment(0xc0, 15);
    frame.writeUInt16BE(SIZE.height, 5);
    frame.writeUInt16BE(SIZE.width, 7);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xda, 12), frame]);
    expect(base64ImageDimensions(jpeg.toString("base64"))).toBeUndefined();
    expect(base64ImageDimensions(Buffer.concat([Buffer.from([0xff, 0xd8]), frame]).toString("base64"))).toEqual(SIZE);
  });

  test("a file cut off partway through its frame header", async () => {
    const jpeg = await sizedImage(SIZE.width, SIZE.height, (image) => image.jpeg());
    const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
    expect(frame).toBeGreaterThan(0);
    expect(fileImageDimensions(saved("cut.jpg", jpeg.subarray(0, frame + 8)))).toBeUndefined();
  });

  test("a missing file, or a directory", () => {
    expect(fileImageDimensions(join(scratch(), "missing.png"))).toBeUndefined();
    expect(fileImageDimensions(scratch())).toBeUndefined();
  });

  test("a named pipe, which is never opened because opening it would wait for a writer", async () => {
    const fifo = join(scratch(), "pipe.png");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    const probe = Bun.spawn(
      ["bun", "-e", `const { fileImageDimensions } = await import(${JSON.stringify(MODULE)}); console.log(String(fileImageDimensions(${JSON.stringify(fifo)})));`],
      { stdout: "pipe", stderr: "ignore" },
    );
    const finished = await Promise.race([probe.exited.then(() => true), Bun.sleep(PROBE_MS).then(() => false)]);
    probe.kill();
    expect(finished).toBe(true);
    expect((await new Response(probe.stdout).text()).trim()).toBe("undefined");
  }, PROBE_MS + 5_000);
});

describe("an image needs at least one pixel each way", () => {
  const gif = (width: number, height: number) => {
    const bytes = Buffer.alloc(13);
    bytes.write("GIF89a");
    bytes.writeUInt16LE(width, 6);
    bytes.writeUInt16LE(height, 8);
    return base64Size(bytes);
  };

  test("a single pixel has a size, and nothing wide or tall has none", () => {
    expect(gif(1, 1)).toEqual({ width: 1, height: 1 });
    expect([gif(0, 5), gif(5, 0), gif(0, 0)]).toEqual([undefined, undefined, undefined]);
  });
});

describe("reading a file's size", () => {
  test("leaves no file open behind it", async () => {
    const path = saved("open.png", await sizedImage(SIZE.width, SIZE.height));
    const open = () => readdirSync("/dev/fd").length;
    const before = open();
    for (let i = 0; i < 20; i++) expect(fileImageDimensions(path)).toEqual(SIZE);
    expect(open()).toBe(before);
  });
});

const PNG_START = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function pngChunk(type: string, length: number): Buffer {
  const chunk = Buffer.alloc(12 + length);
  chunk.writeUInt32BE(length, 0);
  chunk.write(type, 4, "ascii");
  return chunk;
}

function pngOf(colorType: number, ...chunks: Buffer[]): Buffer {
  const header = pngChunk("IHDR", 13);
  header.writeUInt32BE(SIZE.width, 8);
  header.writeUInt32BE(SIZE.height, 12);
  header[16] = 8;
  header[17] = colorType;
  return Buffer.concat([PNG_START, header, ...chunks]);
}

function webpOf(kind: string, length = 30): Buffer {
  const bytes = Buffer.alloc(length);
  bytes.write("RIFF");
  bytes.write(`WEBP${kind}`, 8);
  return bytes;
}

describe("whether an image may have see-through pixels", () => {
  test("a PNG whose color type carries alpha may, and so may one cut off before its color type", () => {
    expect([mayBeTransparent(pngOf(6)), mayBeTransparent(pngOf(4)), mayBeTransparent(pngOf(2).subarray(0, 25))]).toEqual([true, true, true]);
  });

  test("an RGB or palette PNG may only when a transparency chunk comes before its image data", () => {
    const palette = pngChunk("PLTE", 9);
    expect(mayBeTransparent(pngOf(3, palette, pngChunk("tRNS", 3), pngChunk("IDAT", 10)))).toBe(true);
    expect(mayBeTransparent(pngOf(2, pngChunk("tRNS", 6)))).toBe(true);
    expect(mayBeTransparent(pngOf(3, palette, pngChunk("IDAT", 10), pngChunk("tRNS", 3)))).toBe(false);
    expect(mayBeTransparent(pngOf(2, pngChunk("IEND", 0), pngChunk("tRNS", 6)))).toBe(false);
    expect(mayBeTransparent(pngOf(2, pngChunk("IDAT", 10), pngChunk("IEND", 0)))).toBe(false);
  });

  test("a PNG cut off among its chunks may only if what's left names a transparency chunk", () => {
    expect(mayBeTransparent(pngOf(2).subarray(0, 26))).toBe(false);
    expect(mayBeTransparent(pngOf(2))).toBe(false);
    expect(mayBeTransparent(pngOf(2, pngChunk("tRNS", 6).subarray(0, 8)))).toBe(true);
    expect(mayBeTransparent(pngOf(2, pngChunk("tRNS", 6).subarray(0, 7)))).toBe(false);
  });

  test("an extended WebP may when its alpha flag is set, even with the rest of the file cut off", () => {
    const alpha = webpOf("VP8X");
    alpha[20] = 0x10;
    const others = webpOf("VP8X");
    others[20] = 0xef;
    expect([mayBeTransparent(alpha), mayBeTransparent(alpha.subarray(0, 21)), mayBeTransparent(alpha.subarray(0, 20))]).toEqual([true, true, false]);
    expect(mayBeTransparent(others)).toBe(false);
  });

  test("a lossless WebP may when its header's alpha bit is set, and not when only its version bits are", () => {
    const alpha = webpOf("VP8L");
    alpha.writeUInt32LE(1 << 28, 21);
    const version = webpOf("VP8L");
    version.writeUInt32LE(0xe000_0000, 21);
    expect([mayBeTransparent(alpha), mayBeTransparent(alpha.subarray(0, 25)), mayBeTransparent(alpha.subarray(0, 24))]).toEqual([true, true, false]);
    expect(mayBeTransparent(version)).toBe(false);
  });

  test("a lossy WebP, a RIFF file that isn't WebP, and a JPEG never do", async () => {
    const lossy = webpOf("VP8 ");
    lossy.fill(0xff, 16);
    const wave = webpOf("VP8X");
    wave.write("WAVE", 8);
    wave[20] = 0xff;
    const jpeg = await sizedImage(SIZE.width, SIZE.height, (image) => image.jpeg());
    expect([mayBeTransparent(lossy), mayBeTransparent(wave), mayBeTransparent(jpeg)]).toEqual([false, false, false]);
  });
});
