import { expect, test } from "bun:test";
import { mkdir, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { MAX_SENT_AUDIO_BYTES, MAX_SENT_VIDEO_BYTES } from "../src/storage/sent_pictures.ts";
import { lookUpPictures } from "../src/tools/message_pictures.ts";
import { MAX_READ_IMAGE_BYTES } from "../src/tools/read_image.ts";
import { transparentPng } from "./support/test_images.ts";
import { testTmp } from "./support/tmp.ts";

const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(12)]);

async function workspace(): Promise<string> {
  const dir = testTmp(`message-pictures-${crypto.randomUUID()}`);
  await mkdir(join(dir, "folder.png"), { recursive: true });
  await writeFile(join(dir, "words.png"), "just some words");
  await writeFile(join(dir, "song.mp3"), "ID3");
  await truncate(join(dir, "song.mp3"), MAX_SENT_AUDIO_BYTES + 1);
  for (const [name, head, size] of [["limit.png", transparentPng(2, 2), MAX_READ_IMAGE_BYTES], ["over.png", transparentPng(2, 2), MAX_READ_IMAGE_BYTES + 1], ["over.mp4", mp4, MAX_SENT_VIDEO_BYTES + 1]] as const) {
    await writeFile(join(dir, name), head);
    await truncate(join(dir, name), size);
  }
  return dir;
}

test("a picture in a message is looked up as a file that is a picture or video within its size limit, or audio of any size, and refused with why otherwise", async () => {
  const dir = await workspace();
  const found = await lookUpPictures({ workspaceDir: dir, texts: {}, targets: ["limit.png", "folder.png", "words.png", "over.png", "over.mp4", "song.mp3"].map((target) => ({ target, wikilink: false })) });
  expect(found).toEqual([
    { path: join(dir, "limit.png") },
    { problem: `${join(dir, "folder.png")} is not a regular file` },
    { problem: "unsupported format (expected PNG, JPEG, GIF, WebP, MP4, WebM, or audio)" },
    { problem: `${String(MAX_READ_IMAGE_BYTES + 1)} bytes exceeds the ${String(MAX_READ_IMAGE_BYTES)}-byte limit for images` },
    { problem: `${String(MAX_SENT_VIDEO_BYTES + 1)} bytes exceeds the ${String(MAX_SENT_VIDEO_BYTES)}-byte limit for videos` },
    { path: join(dir, "song.mp3"), sound: true },
  ]);
});

test("a picture in a message not found at the path it gives is looked for by its name elsewhere in the workspace", async () => {
  const dir = testTmp(`message-pictures-${crypto.randomUUID()}`);
  await mkdir(join(dir, "pics"), { recursive: true });
  await writeFile(join(dir, "pics", "lamp.png"), transparentPng(2, 2));
  expect(await lookUpPictures({ workspaceDir: dir, texts: {}, targets: [{ target: "lamp.png", wikilink: false }] })).toEqual([{ path: join(dir, "pics", "lamp.png") }]);
});
