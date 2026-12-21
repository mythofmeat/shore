import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { ImageRef, Message } from "../src/engine/types.ts";
import { embedImageData, embedMessagesImageData, imageDataForPath } from "../src/engine/wire_images.ts";
import { MAX_IMAGE_BYTES, modelCopyPath } from "../src/llm/images.ts";
import { shoreLog } from "../src/log.ts";
import { testTmp } from "./support/tmp.ts";

function picture(): string {
  const dir = testTmp(`wire-images-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "lamp.png");
  writeFileSync(path, "the lamp");
  return path;
}

const bytes = Buffer.from("the lamp").toString("base64");

describe("the bytes sent with a picture", () => {
  test("are read from its file, none for a file that is missing, and a warning only for one that can't be read for another reason", () => {
    const lamp = picture();
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      expect([imageDataForPath(lamp), imageDataForPath(""), imageDataForPath(join(lamp, "..", "missing.png"))]).toEqual([bytes, undefined, undefined]);
      expect(warned.mock.calls).toEqual([]);
      expect(imageDataForPath(join(lamp, ".."))).toBeUndefined();
      expect(warned.mock.calls.map(([line]) => String(line).startsWith(`shore: failed to read image for wire embedding at ${join(lamp, "..")}: `))).toEqual([true]);
    } finally {
      warned.mockRestore();
    }
  });

  test("are added to each picture of a message and of its alternatives, and bytes a picture already carries stay", () => {
    const lamp = picture();
    const alternative = { content: "", content_blocks: [], images: [{ path: lamp }], timestamp: "2026-11-24T12:00:00Z" } as unknown as NonNullable<Message["alternatives"]>[number];
    const message = {
      msg_id: "a1", role: "assistant", content: "", content_blocks: [], timestamp: "2026-11-24T12:00:00Z",
      images: [{ path: lamp }, { path: lamp, data: "kept" }], alternatives: [alternative, { content: "", content_blocks: [], timestamp: "2026-11-24T12:00:00Z" }],
    } as unknown as Message;
    embedMessagesImageData([message]);
    expect(message.images.map((image) => image.data)).toEqual([bytes, "kept"]);
    expect(message.alternatives?.[0]?.images?.map((image: ImageRef) => image.data)).toEqual([bytes]);
    expect(() => embedImageData(undefined)).not.toThrow();
  });

  test("are its copy for the model's when it is too big to travel, its own at exactly the limit, and its own when it has no copy", () => {
    const photo = picture();
    const copy = modelCopyPath(photo, "image/webp") ?? "";
    mkdirSync(dirname(copy), { recursive: true });
    writeFileSync(copy, "the lamp, smaller");
    const sentBytes = () => Buffer.from(imageDataForPath(photo) ?? "", "base64").length;
    expect(sentBytes()).toBe("the lamp".length);
    writeFileSync(photo, Buffer.alloc(MAX_IMAGE_BYTES));
    expect(sentBytes()).toBe(MAX_IMAGE_BYTES);
    writeFileSync(photo, Buffer.alloc(MAX_IMAGE_BYTES + 1));
    expect(sentBytes()).toBe("the lamp, smaller".length);
    rmSync(copy);
    expect(sentBytes()).toBe(MAX_IMAGE_BYTES + 1);
  });

  test("are not read for a file the user attached that isn't a picture, so it never travels to a client", () => {
    const notes = picture();
    const images: ImageRef[] = [{ path: notes, name: "notes.png", file: true }, { path: notes, name: "lamp.png" }];
    embedImageData(images);
    expect(images.map((image) => image.data)).toEqual([undefined, bytes]);
  });
});
