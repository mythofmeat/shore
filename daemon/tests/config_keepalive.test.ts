import { describe, expect, test } from "bun:test";

import { keepaliveToString, keepaliveWindowSecs, parseCacheKeepalive, parseKeepalivePings, parsePositiveDuration } from "../src/config/keepalive.ts";

describe("cache keepalive settings", () => {
  test("the interval is off or a duration above nothing and at most 50,000,000 days", () => {
    const setting = (raw: string): string => {
      const parsed = parseCacheKeepalive(raw);
      return "err" in parsed ? parsed.err : keepaliveToString(parsed.ok);
    };
    expect([" off ", "55m", "50000000d", "0s", "50000001d", "soon"].map(setting)).toEqual([
      "off",
      "55m",
      "50000000d",
      'cache_keepalive interval must be > 0; use "off" to disable',
      "cache_keepalive interval must not exceed 50000000d",
      "invalid duration suffix: soon",
    ]);
  });

  test("a duration that must be positive is refused at zero, naming the setting", () => {
    const setting = (raw: string): string | number => {
      const parsed = parsePositiveDuration("cache_ttl", raw);
      return "err" in parsed ? parsed.err : parsed.ok.asMillis();
    };
    expect([" 5m ", "0s", "soon"].map(setting)).toEqual([300_000, "cache_ttl must be > 0", "invalid duration suffix: soon"]);
  });

  test("the ping count is a whole number from 1 to 4294967295, given as a number or as text", () => {
    const pings = (raw: unknown): string | number => {
      const parsed = parseKeepalivePings(raw);
      return "err" in parsed ? parsed.err : parsed.ok;
    };
    const refused = (shown: string) => `cache_keepalive_pings must be a whole number >= 1; got ${shown}`;
    expect([1, " 4 ", 4_294_967_295, 0, 4_294_967_296, 1.5, "", "x", true, null, undefined].map(pings)).toEqual([
      1, 4, 4_294_967_295, refused("0"), refused("4294967296"), refused("1.5"), refused('""'), refused('"x"'), refused("true"), refused("null"), refused("null"),
    ]);
  });

  test("the time a cache is kept warm is the interval times the pings, one ping when unsaid, in whole seconds, and none without an interval", () => {
    expect([keepaliveWindowSecs(300_000, 3), keepaliveWindowSecs(300_000, undefined), keepaliveWindowSecs(1_999, 1), keepaliveWindowSecs(undefined, 3)]).toEqual([900, 300, 1, 0]);
  });
});
