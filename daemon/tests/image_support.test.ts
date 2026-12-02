import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

import { imageSupportFor, isImageRejection, learnedImageSupportPath, readLearnedImageSupport, recordImageRejection } from "../src/llm/image_support.ts";
import { shoreLog } from "../src/log.ts";
import { testTmp } from "./support/tmp.ts";

const freshCache = (): string => testTmp(`image-support-${randomUUID()}`);

function learned(cache: string, text: string): string {
  const path = learnedImageSupportPath(cache, "openrouter");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

describe("what's been learned about a provider's models and pictures", () => {
  test("is read back model by model, keeping only yes-or-no answers", () => {
    const cache = freshCache();
    learned(cache, JSON.stringify({ version: 1, models: { refuses: false, takes: true, unsure: "maybe" } }));
    expect(readLearnedImageSupport(cache, "openrouter")).toStrictEqual({ refuses: false, takes: true });
  });

  test("is nothing when the file is missing, unreadable, or holds no models", () => {
    const cache = freshCache();
    expect(readLearnedImageSupport(cache, "openrouter")).toStrictEqual({});
    for (const text of ["{not json", "null", "5", '"models"', '{"version":1}', '{"models":null}', '{"models":7}']) {
      learned(cache, text);
      expect(readLearnedImageSupport(cache, "openrouter")).toStrictEqual({});
    }
  });

  test("a refusal is written as version 1, beside what was already known, in two-space JSON", () => {
    const cache = freshCache();
    const path = learned(cache, JSON.stringify({ version: 1, models: { takes: true, older: false } }));
    recordImageRejection(cache, "openrouter", "takes");
    recordImageRejection(cache, "openrouter", "new");
    expect(readFileSync(path, "utf8")).toBe(`${JSON.stringify({ version: 1, models: { takes: false, older: false, new: false } }, null, 2)}\n`);
  });

  test("a refusal into an empty cache makes the folders it needs", () => {
    const cache = freshCache();
    recordImageRejection(cache, "openrouter", "refuses");
    expect(readLearnedImageSupport(cache, "openrouter")).toStrictEqual({ refuses: false });
  });

  test("a refusal already known leaves the file as it is", () => {
    const cache = freshCache();
    const text = '{"version":1,"models":{"refuses":false}}';
    const path = learned(cache, text);
    recordImageRejection(cache, "openrouter", "refuses");
    expect(readFileSync(path, "utf8")).toBe(text);
  });

  test("a refusal that can't be written is only warned about, once", () => {
    const cache = freshCache();
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, "providers"), "a file where the folder should be");
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      recordImageRejection(cache, "openrouter", "refuses");
      expect(warned.mock.calls.map(([message]) => String(message).split(":")[1])).toEqual([" could not record that openrouter/refuses refuses images"]);
    } finally {
      warned.mockRestore();
    }
  });

  test("a model's declared support comes first, then what discovery found, then what was learned", () => {
    const cache = freshCache();
    learned(cache, JSON.stringify({ version: 1, models: { m: false } }));
    const support = (declared?: boolean, discovered?: boolean) =>
      imageSupportFor({ providerKey: "openrouter", modelId: "m", ...(declared === undefined ? {} : { declared }), ...(discovered === undefined ? {} : { discovered }) }, cache);
    expect([support(true, false), support(undefined, true), support(undefined, undefined)]).toEqual([true, true, false]);
    expect(imageSupportFor({ providerKey: "openrouter", modelId: "unknown" }, cache)).toBeUndefined();
  });
});

describe("telling a refused picture from other errors", () => {
  const failure = (message: string, status?: number) => (status === undefined ? new Error(message) : Object.assign(new Error(message), { status }));

  test("each way providers word it counts, with no status or a client error status", () => {
    for (const message of [
      "messages.content.type is invalid",
      "this model does not support vision",
      "Images are not supported",
      "vision is not supported here",
      "image input is not supported",
    ]) {
      expect([isImageRejection(failure(message)), isImageRejection(failure(message, 400)), isImageRejection(failure(message, 499))]).toEqual([true, true, true]);
    }
    expect(isImageRejection("model does not support image")).toBe(true);
    expect(isImageRejection({ kind: "http_status", status: 422, body: "image input is not supported" })).toBe(true);
  });

  test("a server error or a status below the client range doesn't, whatever it says", () => {
    const message = "does not support image";
    expect([isImageRejection(failure(message, 500)), isImageRejection(failure(message, 399))]).toEqual([false, false]);
    expect(isImageRejection({ kind: "http_status", status: 503, body: message })).toBe(false);
  });

  test("other errors don't, and a status that isn't a number is no status", () => {
    expect(isImageRejection(failure("rate limited", 400))).toBe(false);
    expect(isImageRejection(Object.assign(new Error("images are not supported"), { status: "500" }))).toBe(true);
    expect([isImageRejection(null), isImageRejection(undefined)]).toEqual([false, false]);
  });
});
