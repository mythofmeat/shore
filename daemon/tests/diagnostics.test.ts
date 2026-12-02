import { describe, expect, test } from "bun:test";

import { Diagnostics, RingBuffer, type KeyFallbackEntry } from "../src/diagnostics.ts";

function fallback(n: number): KeyFallbackEntry {
  return { timestamp: `2026-12-02T09:00:${String(n).padStart(2, "0")}Z`, provider: "anthropic", model: "chat.opus", character: "ada", from_key: `key-${String(n)}`, kind: "rate_limited", reason: "429" };
}

describe("a ring buffer", () => {
  test("keeps the latest items up to its capacity, dropping the oldest", () => {
    const ring = new RingBuffer<number>(3);
    for (const n of [1, 2, 3]) ring.push(n);
    expect([ring.length, ring.lastN(3)]).toEqual([3, [1, 2, 3]]);
    ring.push(4);
    expect([ring.length, ring.lastN(3)]).toEqual([3, [2, 3, 4]]);
  });

  test("gives the last few items, or all of them when asked for more than it holds", () => {
    const ring = new RingBuffer<number>(10);
    for (const n of [1, 2, 3, 4, 5]) ring.push(n);
    expect(ring.lastN(2)).toEqual([4, 5]);
    expect(ring.lastN(10)).toEqual([1, 2, 3, 4, 5]);
    expect(ring.lastN(0)).toEqual([]);
  });
});

describe("the daemon's diagnostics", () => {
  test("report how many key fallbacks they hold and the latest ones asked for, keeping the last hundred", () => {
    const diagnostics = new Diagnostics();
    for (let n = 0; n < 101; n += 1) diagnostics.key_fallbacks.push(fallback(n));
    expect(diagnostics.toJson(2)).toStrictEqual({
      errors: { count: 0, recent: [] },
      key_fallbacks: { count: 100, recent: [fallback(99), fallback(100)] },
    });
    expect(diagnostics.toJson(200).key_fallbacks.recent[0]).toStrictEqual(fallback(1));
  });
});
