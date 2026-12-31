import { describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { sha256Hex } from "../src/engine/picture_files.ts";
import { encodeImageBlock, extensionForMediaType, fileExtension, ingestImages, mediaTypeForPath, pictureFileName, sanitizeFilename, sniffMediaType } from "../src/handler/images.ts";
import { findModelCopy } from "../src/llm/images.ts";
import { shoreLog } from "../src/log.ts";
import * as imageCache from "../src/storage/image_cache.ts";
import { Texts } from "../src/texts/texts.ts";
import { sizedImage } from "./support/sized_image.ts";
import { testTmp } from "./support/tmp.ts";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];
const ascii = (text: string): number[] => Array.from(text, (c) => c.charCodeAt(0));
const bytes = (...parts: number[][]): Uint8Array => Uint8Array.from(parts.flat());

describe("telling a picture's type", () => {
  test("a file's extension names its type whatever its case, and other extensions name none", () => {
    expect(["a.jpg", "b.JPEG", "c.png", "d.Gif", "e.webp", "f.bmp", "noext"].map(mediaTypeForPath)).toEqual([
      "image/jpeg", "image/jpeg", "image/png", "image/gif", "image/webp", undefined, undefined,
    ]);
  });

  test("a picture's first bytes name its type, even when they are all there is", () => {
    expect([
      bytes(PNG), bytes(JPEG, [0xe0]), bytes(JPEG), bytes(ascii("GIF87a")), bytes(ascii("GIF89a"), [1]),
      bytes(ascii("RIFF"), [0, 0, 0, 0], ascii("WEBP")), bytes(ascii("RIFF"), [0, 0, 0, 0], ascii("WEBPVP8 ")),
    ].map(sniffMediaType)).toEqual(["image/png", "image/jpeg", "image/jpeg", "image/gif", "image/gif", "image/webp", "image/webp"]);
  });

  test("bytes that only start like a picture, or are some other RIFF file, name no type", () => {
    expect([
      bytes(PNG.slice(0, 7)), bytes([0xff, 0xd8]), bytes([0xff, 0xd9, 0xff]), bytes([0xfe, 0xd8, 0xff]), bytes(ascii("GIF88a")),
      bytes(ascii("RIFF"), [0, 0, 0, 0], ascii("WAVE")), bytes(ascii("RIFF"), [0, 0, 0, 0], ascii("WEB")), bytes(ascii("RIFF"), [0, 0, 0, 0, 0], ascii("WEBP")), bytes(),
    ].map(sniffMediaType)).toEqual(Array.from({ length: 9 }, () => undefined));
  });

  test("a media type names its extension, ignoring case, spaces and parameters", () => {
    expect(["image/jpeg", "IMAGE/JPG", " image/png ; charset=binary", "image/gif", "image/webp", "image/bmp", ""].map(extensionForMediaType)).toEqual([
      "jpg", "jpg", "png", "gif", "webp", undefined, undefined,
    ]);
  });
});

describe("naming an attachment", () => {
  test("only the last part of a path is kept, without null characters, and a name that is nothing or a dot becomes image", () => {
    expect(["a/b.png", "c\\d.png", "x\u0000y.png", "", ".", "..", "..."].map(sanitizeFilename)).toEqual(["b.png", "d.png", "xy.png", "image", "image", "image", "..."]);
  });

  test("a name with a picture's extension is kept as it is, whatever the bytes say", () => {
    expect(pictureFileName("photo.PNG", "image/jpeg", bytes(JPEG))).toBe("photo.PNG");
  });

  test("a name without one takes the extension its bytes show, or else the one its declared type names", () => {
    expect([
      pictureFileName("upload", "image/webp", bytes(PNG)),
      pictureFileName("upload", "image/webp; q=1", bytes(ascii("text"))),
      pictureFileName("dir/notes.txt", undefined, bytes(ascii("GIF89a"))),
    ]).toEqual(["upload.png", "upload.webp", "notes.txt.gif"]);
  });

  test("with neither, it is not a picture", () => {
    expect(pictureFileName("notes", "text/plain", bytes(ascii("text")))).toBeUndefined();
  });

  test("a file keeps its extension in lower case when it is one to sixteen letters and digits after a dot that doesn't start the name", () => {
    expect(["talk.M4A", "a.tar.gz", "a.b", "noext", ".bashrc", "trailing.", "odd.ex-t", `long.${"x".repeat(16)}`, `longer.${"x".repeat(17)}`].map(fileExtension)).toEqual([
      "m4a", "gz", "b", undefined, undefined, undefined, undefined, "x".repeat(16), undefined,
    ]);
  });
});

describe("a model's copy of a picture a client sends", () => {
  test("a file named as a picture that isn't one gets no copy, only its own bytes are counted, and nothing is warned of", async () => {
    const dir = await mkdtemp(testTmp("handler-images-"));
    const counted = spyOn(imageCache, "noteCachedImages");
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      const data = Buffer.from("not a picture at all");
      const taken = await ingestImages(new Texts(), dir, "ada", ["fake.png"], [{ filename: "fake.png", data: data.toString("base64") }]);
      expect([taken.images.length, findModelCopy(taken.images[0]?.path ?? ""), counted.mock.calls.map(([, added]) => added), warned.mock.calls]).toEqual([1, undefined, [data.byteLength], []]);
    } finally {
      counted.mockRestore();
      warned.mockRestore();
    }
  });

  test("a picture whose copy can't be written is still taken in and counted without one, with a warning", async () => {
    const dir = await mkdtemp(testTmp("handler-images-"));
    const png = await sizedImage(4, 4);
    const attachments = imageCache.attachmentCacheDir(dir, "ada");
    await mkdir(join(attachments, "model"), { recursive: true });
    await chmod(join(attachments, "model"), 0o500);
    const counted = spyOn(imageCache, "noteCachedImages");
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      const taken = await ingestImages(new Texts(), dir, "ada", ["lamp.png"], [{ filename: "lamp.png", data: png.toString("base64") }]);
      expect([taken.images.map((image) => image.sha256), counted.mock.calls.map(([, added]) => added)]).toEqual([[sha256Hex(png)], [png.byteLength]]);
      expect(warned.mock.calls.map(([line]) => String(line).split(";")[0])).toEqual([`shore: could not reduce ${join(attachments, `${sha256Hex(png)}.png`)} for the model`]);
    } finally {
      counted.mockRestore();
      warned.mockRestore();
    }
  });
});

describe("taking in what a client sends", () => {
  test("an upload that isn't base64 is not saved, and is noted as such", async () => {
    const dir = await mkdtemp(testTmp("handler-images-"));
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      const taken = await ingestImages(new Texts(), dir, "ada", [], [{ filename: "dot.png", data: "not base64!" }]);
      expect([taken.images, taken.blocks.length, warned.mock.calls.length]).toEqual([[], 1, 1]);
      expect(String(warned.mock.calls[0]?.[0])).toStartWith("shore: failed to decode base64 attachment data for dot.png");
    } finally {
      warned.mockRestore();
    }
  });

  test("a picture is announced as saved the first time only", async () => {
    const dir = await mkdtemp(testTmp("handler-images-"));
    const png = (await sizedImage(4, 4)).toString("base64");
    const told = spyOn(shoreLog, "info").mockImplementation(() => {});
    try {
      const saved = () => told.mock.calls.filter(([line]) => String(line).startsWith("shore: saved incoming image")).length;
      await ingestImages(new Texts(), dir, "ada", [], [{ filename: "lamp.png", data: png }]);
      const first = saved();
      await ingestImages(new Texts(), dir, "ada", [], [{ filename: "lamp.png", data: png }]);
      expect([first, saved()]).toEqual([1, 1]);
    } finally {
      told.mockRestore();
    }
  });
});

describe("a file a client sends that isn't a picture", () => {
  test("is kept by its hash with its own extension, named as it was sent, counted once in the cache, announced once, and noted nowhere", async () => {
    const dir = await mkdtemp(testTmp("handler-images-"));
    const sound = Buffer.from("RIFF\u0000\u0000\u0000\u0000WAVEfmt ");
    const counted = spyOn(imageCache, "noteCachedImages");
    const told = spyOn(shoreLog, "info").mockImplementation(() => {});
    try {
      const upload = { filename: "dir/Interview.WAV", mime_type: "audio/wav", data: sound.toString("base64") };
      const first = await ingestImages(new Texts(), dir, "ada", [], [upload]);
      const again = await ingestImages(new Texts(), dir, "ada", [], [upload]);
      const path = join(imageCache.attachmentCacheDir(dir, "ada"), `${sha256Hex(sound)}.wav`);
      expect(first).toEqual({ images: [{ path, name: "Interview.WAV", sha256: sha256Hex(sound), file: true }], blocks: [] });
      expect(again.images).toEqual(first.images);
      expect(await readFile(path)).toEqual(sound);
      expect(findModelCopy(path)).toBeUndefined();
      expect(counted.mock.calls.map(([, added]) => added)).toEqual([sound.byteLength]);
      expect(told.mock.calls.map(([line]) => String(line))).toEqual([`shore: saved incoming file to attachments: dir/Interview.WAV -> ${path}`]);
    } finally {
      counted.mockRestore();
      told.mockRestore();
    }
  });

  test("a file without an extension is kept by its hash alone", async () => {
    const dir = await mkdtemp(testTmp("handler-images-"));
    const data = Buffer.from("plain words");
    const { images } = await ingestImages(new Texts(), dir, "ada", [], [{ filename: "README", data: data.toString("base64") }]);
    expect(images).toEqual([{ path: join(imageCache.attachmentCacheDir(dir, "ada"), sha256Hex(data)), name: "README", sha256: sha256Hex(data), file: true }]);
  });
});

describe("a file sent apart from its message", () => {
  const arrived = async (dir: string, content: Uint8Array): Promise<{ path: string; bytes: number; sha256: string }> => {
    const path = join(dir, `arrived-${crypto.randomUUID()}`);
    await writeFile(path, content);
    return { path, bytes: content.byteLength, sha256: sha256Hex(content) };
  };

  test("a picture is moved into the cache under its hash, named by its first bytes when its name doesn't say, with a copy for the model, and counted once", async () => {
    const dir = await mkdtemp(testTmp("handler-images-"));
    const webp = await new Bun.Image(await sizedImage(40, 30)).webp().bytes();
    const counted = spyOn(imageCache, "noteCachedImages");
    const told = spyOn(shoreLog, "info").mockImplementation(() => {});
    try {
      const first = await arrived(dir, webp);
      const taken = await ingestImages(new Texts(), dir, "ada", [], [{ filename: "holiday", file: first }]);
      const path = join(imageCache.attachmentCacheDir(dir, "ada"), `${sha256Hex(webp)}.webp`);
      expect(taken).toEqual({ images: [{ path, name: "holiday", sha256: sha256Hex(webp) }], blocks: [] });
      expect([existsSync(first.path), sha256Hex(await readFile(path))]).toEqual([false, sha256Hex(webp)]);
      const copy = Bun.file(findModelCopy(path)?.path ?? "").size;
      expect([copy > 0, counted.mock.calls.map(([, added]) => added)]).toEqual([true, [webp.byteLength + copy]]);

      const again = await arrived(dir, webp);
      expect(await ingestImages(new Texts(), dir, "ada", [], [{ filename: "holiday", file: again }])).toEqual(taken);
      expect([counted.mock.calls.length, told.mock.calls.length], "the one already kept is used").toEqual([1, 1]);
    } finally {
      counted.mockRestore();
      told.mockRestore();
    }
  });

  test("anything else is moved whole as a file, whatever its size", async () => {
    const dir = await mkdtemp(testTmp("handler-images-"));
    const film = Buffer.alloc(21 * 1024 * 1024, "film ");
    const taken = await ingestImages(new Texts(), dir, "ada", ["film.mkv"], [{ filename: "film.mkv", mime_type: "video/x-matroska", file: await arrived(dir, film) }]);
    const path = join(imageCache.attachmentCacheDir(dir, "ada"), `${sha256Hex(film)}.mkv`);
    expect(taken).toEqual({ images: [{ path, name: "film.mkv", sha256: sha256Hex(film), file: true }], blocks: [] });
    expect(Bun.file(path).size).toBe(film.byteLength);
    for (const [filename, words, mime_type] of [["notes.apng", "words", undefined], ["bed.svg", '<svg xmlns="http://www.w3.org/2000/svg"/>', "image/svg+xml"], ["beds.pdf", "%PDF-1.7", "application/pdf"]] as const) {
      const { images } = await ingestImages(new Texts(), dir, "ada", [], [{ filename, ...(mime_type === undefined ? {} : { mime_type }), file: await arrived(dir, Buffer.from(words)) }]);
      expect(images.map(({ name, file }) => [name, file])).toEqual([[filename, true]]);
    }
  });

  test("a picture too large to open at all isn't read to find that out, and goes as a file", async () => {
    const dir = await mkdtemp(testTmp("handler-images-"));
    const path = join(dir, "arrived");
    await writeFile(path, await sizedImage(4, 4));
    await truncate(path, 256 * 1024 * 1024 + 1);
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      const { images } = await ingestImages(new Texts(), dir, "ada", [], [{ filename: "scan.png", file: { path, bytes: 256 * 1024 * 1024 + 1, sha256: "f".repeat(64) } }]);
      expect(images.map(({ name, file }) => [name, file])).toEqual([["scan.png", true]]);
      expect(warned.mock.calls.map(([line]) => String(line).split(": ").at(-1))).toEqual(["input exceeds maxPixels limit"]);
    } finally {
      warned.mockRestore();
    }
  });

  test("one that can't be kept is noted, and what arrived stays for its message to let go of", async () => {
    const dir = await mkdtemp(testTmp("handler-images-"));
    await writeFile(join(dir, "characters"), "a file where the folder should be");
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      const file = await arrived(dir, Buffer.from("words"));
      const taken = await ingestImages(new Texts(), dir, "ada", [], [{ filename: "notes.txt", file }]);
      expect([taken.images, taken.blocks.length, existsSync(file.path)]).toEqual([[], 1, true]);
      expect(String(warned.mock.calls[0]?.[0])).toStartWith("shore: failed to save notes.txt to attachments: Error: ENOTDIR");
    } finally {
      warned.mockRestore();
    }
  });
});

describe("encoding a picture for a request", () => {
  test("a picture on disk is sent as base64 of its type", async () => {
    const dir = await mkdtemp(testTmp("handler-images-"));
    const png = await sizedImage(4, 4);
    await writeFile(join(dir, "lamp.png"), png);
    expect(await encodeImageBlock({ path: join(dir, "lamp.png") })).toEqual({ type: "base64", media_type: "image/png", data: png.toString("base64") });
  });
});
