import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { sha256Hex } from "../src/engine/picture_files.ts";
import { shoreLog } from "../src/log.ts";
import {
  attachmentCacheDir,
  cachedImageBytes,
  DEFAULT_IMAGE_CACHE_BYTES,
  evictCachedImages,
  keepCachedImage,
  noteCachedImages,
  setImageCacheLimit,
  toolImageCacheDir,
} from "../src/storage/image_cache.ts";
import { testTmp } from "./support/tmp.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-11-01T12:00:00Z");

afterEach(() => {
  setImageCacheLimit(DEFAULT_IMAGE_CACHE_BYTES);
});

function freshCache(): string {
  return testTmp(`image-cache-${crypto.randomUUID()}`);
}

function put(path: string, bytes: number, usedAt: number): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
  truncateSync(path, bytes);
  utimesSync(path, usedAt / 1000, usedAt / 1000);
  return path;
}

function quietly<T>(run: () => T): { result: T; said: string[] } {
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  try {
    const result = run();
    return { result, said: info.mock.calls.map((call) => String(call[0])) };
  } finally {
    info.mockRestore();
  }
}

describe("the image cache", () => {
  test("by default holds 512 MiB of images before it lets the least recently used go", () => {
    const cache = freshCache();
    const dir = attachmentCacheDir(cache, "ada");
    const big = put(join(dir, "big.png"), 512 * 1024 * 1024, NOW - 3 * HOUR);
    quietly(() => noteCachedImages(cache, 512 * 1024 * 1024, NOW));
    expect(existsSync(big)).toBe(true);

    const small = put(join(dir, "small.png"), 1, NOW - 2 * HOUR);
    quietly(() => noteCachedImages(cache, 1, NOW));
    expect([existsSync(big), existsSync(small)]).toEqual([false, true]);
  });

  test("an image used in the last hour stays however full the cache is, and one used an hour ago or longer may go", () => {
    const cache = freshCache();
    const dir = attachmentCacheDir(cache, "ada");
    const hourAgo = put(join(dir, "hour.png"), 100, NOW - HOUR);
    const justUnder = put(join(dir, "under.png"), 100, NOW - HOUR + 1);

    const { result } = quietly(() => evictCachedImages(cache, 0, NOW));

    expect(result).toEqual({ removed: 1, freed: 100, remaining: 100 });
    expect([existsSync(hourAgo), existsSync(justUnder)]).toEqual([false, true]);
  });

  test("the least recently used image goes first, whatever its name", () => {
    const cache = freshCache();
    const dir = attachmentCacheDir(cache, "ada");
    const older = put(join(dir, "z.png"), 100, NOW - 3 * HOUR);
    const newer = put(join(dir, "a.png"), 100, NOW - 2 * HOUR);

    quietly(() => evictCachedImages(cache, 100, NOW));

    expect([existsSync(older), existsSync(newer)]).toEqual([false, true]);
  });

  test("of images last used at the same moment, the one whose path sorts first goes first", () => {
    const cache = freshCache();
    const dir = attachmentCacheDir(cache, "ada");
    const first = put(join(dir, "a.png"), 100, NOW - 3 * HOUR);
    const second = put(join(dir, "b.png"), 100, NOW - 3 * HOUR);

    quietly(() => evictCachedImages(cache, 100, NOW));

    expect([existsSync(first), existsSync(second)]).toEqual([false, true]);
  });

  test("an image last used at the epoch is older than one used a millisecond after it", () => {
    const cache = freshCache();
    const dir = attachmentCacheDir(cache, "ada");
    const epoch = put(join(dir, "b.png"), 100, 0);
    const after = put(join(dir, "a.png"), 100, 1);

    quietly(() => evictCachedImages(cache, 100, NOW));

    expect([existsSync(epoch), existsSync(after)]).toEqual([false, true]);
  });

  test("a picture and its copies made for models count as one image, used when any of them was, and go together", () => {
    const cache = freshCache();
    const dir = attachmentCacheDir(cache, "ada");
    const old = put(join(dir, "old.png"), 100, NOW - 3 * HOUR);
    const oldCopy = put(join(dir, "model", "old.png.jpg"), 40, NOW - 3 * HOUR);
    const kept = put(join(dir, "kept.png"), 100, NOW - 3 * HOUR);
    const keptCopy = put(join(dir, "model", "kept.png.jpg"), 40, NOW - 10 * 60_000);

    const { result } = quietly(() => evictCachedImages(cache, 0, NOW));

    expect(result).toEqual({ removed: 1, freed: 140, remaining: 140 });
    expect([old, oldCopy, kept, keptCopy].map((path) => existsSync(path))).toEqual([false, false, true, true]);
  });

  test("counts the bytes of every character's images, attachments and tool results alike", () => {
    const cache = freshCache();
    put(join(attachmentCacheDir(cache, "ada"), "a.png"), 100, NOW);
    put(join(attachmentCacheDir(cache, "ada"), "model", "a.png.jpg"), 30, NOW);
    put(join(toolImageCacheDir(cache, "bob"), "shot.png"), 7, NOW);

    expect(cachedImageBytes(cache)).toBe(137);
    expect(cachedImageBytes(freshCache())).toBe(0);
  });

  test("stops as soon as what is left fits, and says how much it removed", () => {
    const cache = freshCache();
    const dir = attachmentCacheDir(cache, "ada");
    const quarter = 262_144;
    const older = put(join(dir, "older.png"), quarter, NOW - 3 * HOUR);
    const newer = put(join(dir, "newer.png"), quarter, NOW - 2 * HOUR);

    const { result, said } = quietly(() => evictCachedImages(cache, quarter, NOW));

    expect(result).toEqual({ removed: 1, freed: quarter, remaining: quarter });
    expect([existsSync(older), existsSync(newer)]).toEqual([false, true]);
    expect(said).toEqual(["shore: the image cache was over 0.3 MB; removed the 1 least recently used images (0.3 MB), 0.3 MB remain"]);
  });

  test("says nothing when nothing had to go", () => {
    const cache = freshCache();
    put(join(attachmentCacheDir(cache, "ada"), "a.png"), 100, NOW - 3 * HOUR);

    const { result, said } = quietly(() => evictCachedImages(cache, 100, NOW));

    expect(result).toEqual({ removed: 0, freed: 0, remaining: 100 });
    expect(said).toEqual([]);
  });

  test("the first new image after a start looks at what is already on disk and evicts if the cache is over", () => {
    setImageCacheLimit(1000);
    const cache = freshCache();
    const dir = attachmentCacheDir(cache, "ada");
    const older = put(join(dir, "older.png"), 800, NOW - 3 * HOUR);
    const newer = put(join(dir, "newer.png"), 800, NOW - 2 * HOUR);

    quietly(() => noteCachedImages(cache, 800, NOW));

    expect([existsSync(older), existsSync(newer)]).toEqual([false, true]);
  });

  test("adds each new image to a running total and evicts once the total passes the limit", () => {
    setImageCacheLimit(1000);
    const cache = freshCache();
    const dir = attachmentCacheDir(cache, "ada");
    const first = put(join(dir, "first.png"), 400, NOW - 3 * HOUR);
    quietly(() => noteCachedImages(cache, 400, NOW));
    expect(existsSync(first)).toBe(true);

    const second = put(join(dir, "second.png"), 700, NOW - 2 * HOUR);
    quietly(() => noteCachedImages(cache, 700, NOW));

    expect([existsSync(first), existsSync(second)]).toEqual([false, true]);
  });

  test("after its first look, trusts the sizes it is told rather than reading the folders again, and lets a total of exactly the limit be", () => {
    setImageCacheLimit(1000);
    const cache = freshCache();
    const dir = attachmentCacheDir(cache, "ada");
    const first = put(join(dir, "first.png"), 500, NOW - 3 * HOUR);
    quietly(() => noteCachedImages(cache, 500, NOW));
    const unseen = put(join(dir, "unseen.png"), 600, NOW - 2 * HOUR);

    const { said } = quietly(() => noteCachedImages(cache, 500, NOW));

    expect(said).toEqual([]);
    expect([existsSync(first), existsSync(unseen)]).toEqual([true, true]);
  });

  test("an eviction at start sets the running total that later images add to", () => {
    setImageCacheLimit(1000);
    const cache = freshCache();
    const dir = attachmentCacheDir(cache, "ada");
    const first = put(join(dir, "first.png"), 500, NOW - 3 * HOUR);
    quietly(() => evictCachedImages(cache, 1000, NOW));
    const unseen = put(join(dir, "unseen.png"), 600, NOW - 2 * HOUR);

    const { said } = quietly(() => noteCachedImages(cache, 500, NOW));

    expect(said).toEqual([]);
    expect([existsSync(first), existsSync(unseen)]).toEqual([true, true]);
  });

  test("skips a link that leads nowhere, and passes over an image already gone when its turn comes", () => {
    const cache = freshCache();
    const dir = attachmentCacheDir(cache, "ada");
    const real = put(join(dir, "a.png"), 100, NOW - 3 * HOUR);
    symlinkSync(join(dir, "missing.png"), join(dir, "broken.png"));
    symlinkSync(join(cache, "characters", "ada"), join(cache, "characters", "zed"));

    expect(cachedImageBytes(cache)).toBe(200);
    const { result } = quietly(() => evictCachedImages(cache, 0, NOW));

    expect(result).toEqual({ removed: 2, freed: 200, remaining: 0 });
    expect(existsSync(real)).toBe(false);
  });

  test("keeping an image the cache already holds marks it used instead of writing it again", async () => {
    const dir = attachmentCacheDir(freshCache(), "ada");
    const bytes = new TextEncoder().encode("a picture");
    const kept = await keepCachedImage(dir, bytes, "png");
    expect(kept).toEqual({ path: join(dir, `${sha256Hex(bytes)}.png`), sha256: sha256Hex(bytes), added: true });
    utimesSync(kept.path, (NOW - 3 * HOUR) / 1000, (NOW - 3 * HOUR) / 1000);
    const before = Date.now();

    const again = await keepCachedImage(dir, bytes, "png");

    expect(again).toEqual({ ...kept, added: false });
    expect(statSync(kept.path).mtimeMs).toBeGreaterThanOrEqual(before - 1000);
  });
});
