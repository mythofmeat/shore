import { describe, expect, test } from "bun:test";
import { mkdtemp, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Texts } from "../src/texts/texts.ts";
import { handleRead } from "../src/tools/read.ts";
import { imageMime } from "../src/tools/read_image.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

describe("a picture's kind, told from its first bytes", () => {
  test("is JPEG for FF D8 FF, and nothing when any of the three differs", () => {
    expect(imageMime(Buffer.from([255, 216, 255, 224]))).toBe("image/jpeg");
    expect([[0, 216, 255, 224], [255, 0, 255, 224], [255, 216, 0, 224], [255, 0, 0, 224]].map((head) => imageMime(Buffer.from(head)))).toStrictEqual([undefined, undefined, undefined, undefined]);
  });

  test("is GIF for either GIF signature, and nothing for another", () => {
    expect(["GIF87a\0\0", "GIF89a\0\0", "GIF88a\0\0"].map((head) => imageMime(Buffer.from(head)))).toStrictEqual(["image/gif", "image/gif", undefined]);
  });

  test("is WebP for a RIFF file of the WEBP kind, and nothing for another RIFF kind or another container", () => {
    expect(["RIFF\0\0\0\0WEBPVP8 ", "RIFF\0\0\0\0WAVEfmt ", "RIFX\0\0\0\0WEBPVP8 "].map((head) => imageMime(Buffer.from(head)))).toStrictEqual(["image/webp", undefined, undefined]);
  });
});

test("a picture bigger than 64 MiB is refused without being read", async () => {
  const dir = await mkdtemp(testTmp("read-image-"));
  const path = join(dir, "huge.png");
  await writeFile(path, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  await truncate(path, 64 * 1024 * 1024 + 1);
  expect(String(await rejectionOf(handleRead({ file_path: "huge.png" }, dir, new Texts())))).toBe(`ToolIoError: io: ${path}: image exceeds the 67108864-byte input limit`);
});
