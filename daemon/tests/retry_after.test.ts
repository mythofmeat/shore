import { describe, expect, test } from "bun:test";

import { retryAfterHint, retryDelayMs, streamWithRetry } from "../src/llm/fallback.ts";
import type { LlmError } from "../src/llm/errors.ts";
import { parseRetryAfterMs, rateLimitSnapshot, retryAfterMsFromError } from "../src/llm/retry_after.ts";
import { rejectionOf } from "./support/outcome.ts";

const NOW = Date.parse("2026-08-11T11:19:00Z");
const now = () => NOW;

describe("parseRetryAfterMs", () => {
  test("Anthropic's millisecond variant wins over the seconds one", () => {
    const headers = new Headers({ "retry-after-ms": "1500", "retry-after": "60" });
    expect(parseRetryAfterMs(headers, now)).toBe(1500);
  });

  test("a bare seconds value, including a fractional one", () => {
    expect(parseRetryAfterMs(new Headers({ "retry-after": "3" }), now)).toBe(3000);
    expect(parseRetryAfterMs(new Headers({ "retry-after": "1.5" }), now)).toBe(1500);
  });

  test("an HTTP date becomes the remaining interval, never negative", () => {
    expect(parseRetryAfterMs({ "Retry-After": "Tue, 11 Aug 2026 11:19:18 GMT" }, now)).toBe(18_000);
    expect(parseRetryAfterMs({ "Retry-After": "Tue, 11 Aug 2026 11:18:00 GMT" }, now)).toBe(0);
  });

  test("zero waits nothing, a negative wait is no wait, and a fraction of a second counts", () => {
    expect(parseRetryAfterMs({ "retry-after-ms": "0" }, now)).toBe(0);
    expect(parseRetryAfterMs({ "retry-after-ms": "-5" }, now)).toBeUndefined();
    expect(parseRetryAfterMs({ "retry-after": "0" }, () => 0)).toBe(0);
    expect(parseRetryAfterMs({ "retry-after": "0.5" }, () => 0)).toBe(500);
    expect(parseRetryAfterMs({ "retry-after": "-1" }, now)).toBe(0);
  });

  test("no header and unparseable values yield nothing", () => {
    expect(parseRetryAfterMs(new Headers(), now)).toBeUndefined();
    expect(parseRetryAfterMs({ "retry-after": "soon" }, now)).toBeUndefined();
    expect(parseRetryAfterMs(undefined, now)).toBeUndefined();
  });

  test("plain objects are read case-insensitively, as header arrays too", () => {
    expect(parseRetryAfterMs({ "RETRY-AFTER-MS": "250" }, now)).toBe(250);
    expect(parseRetryAfterMs([["Retry-After", "2"]], now)).toBe(2000);
  });

  test("a header given as a list is read from its first value, and a list that starts with anything but text is skipped", () => {
    expect(parseRetryAfterMs({ "retry-after": ["7", "9"] }, now)).toBe(7000);
    expect(parseRetryAfterMs({ "retry-after": ["7"] }, now)).toBe(7000);
    expect(parseRetryAfterMs({ "retry-after": [5] }, now)).toBeUndefined();
    expect(parseRetryAfterMs({ "retry-after": 5 }, now)).toBeUndefined();
  });

  test("a header pair whose name isn't text is skipped, and the rest are still read", () => {
    expect(parseRetryAfterMs([[5, "1"], ["retry-after", "2"]], now)).toBe(2000);
  });

  test("something that is neither headers nor a record of them is not read", () => {
    expect(parseRetryAfterMs(Object.assign(() => "", { "retry-after": "3" }), now)).toBeUndefined();
    expect(parseRetryAfterMs("retry-after: 3", now)).toBeUndefined();
  });
});

describe("rateLimitSnapshot", () => {
  test("reads each of Anthropic's limits as a whole number, with when the requests reset", () => {
    expect(rateLimitSnapshot(new Headers({
      "anthropic-ratelimit-requests-remaining": "100",
      "anthropic-ratelimit-requests-limit": "4000",
      "anthropic-ratelimit-input-tokens-remaining": "12.7",
      "anthropic-ratelimit-input-tokens-limit": "400000",
      "anthropic-ratelimit-output-tokens-remaining": "none",
      "anthropic-ratelimit-output-tokens-limit": "80000",
      "anthropic-ratelimit-requests-reset": "2026-08-11T11:20:00Z",
      "anthropic-ratelimit-input-tokens-reset": "2026-08-11T11:21:00Z",
    }))).toStrictEqual({
      requests_remaining: 100,
      requests_limit: 4000,
      input_tokens_remaining: 12,
      input_tokens_limit: 400000,
      output_tokens_limit: 80000,
      resets_at: "2026-08-11T11:20:00Z",
    });
  });

  test("falls back to when the input tokens reset, and a single limit or a reset alone is enough to report", () => {
    expect(rateLimitSnapshot({ "anthropic-ratelimit-input-tokens-reset": "2026-08-11T11:21:00Z" })).toStrictEqual({ resets_at: "2026-08-11T11:21:00Z" });
    expect(rateLimitSnapshot({ "anthropic-ratelimit-requests-limit": "50" })).toStrictEqual({ requests_limit: 50 });
  });

  test("headers without any limit, or with only unreadable ones, and no headers at all report nothing", () => {
    expect(rateLimitSnapshot(new Headers({ "content-type": "application/json" }))).toBeUndefined();
    expect(rateLimitSnapshot({ "anthropic-ratelimit-requests-limit": "lots" })).toBeUndefined();
    expect(rateLimitSnapshot(undefined)).toBeUndefined();
  });
});

describe("retryAfterMsFromError", () => {
  test("reads the headers an SDK APIError carries", () => {
    const err = Object.assign(new Error("429 rate_limit_error"), {
      status: 429,
      headers: new Headers({ "retry-after": "7" }),
    });
    expect(retryAfterMsFromError(err, now)).toBe(7000);
  });

  test("something thrown that isn't an object carries no wait", () => {
    expect(retryAfterMsFromError(null, now)).toBeUndefined();
    expect(retryAfterMsFromError("429", now)).toBeUndefined();
  });

  test("an error without headers is silent rather than wrong", () => {
    expect(retryAfterMsFromError(new Error("nope"), now)).toBeUndefined();
  });
});

describe("the hint reaches the backoff", () => {
  test("a carried retry_after_ms overrides the exponential schedule", () => {
    const error: LlmError = {
      kind: "http_status",
      status: 429,
      body: "slow down",
      retry_after_ms: 9000,
    };
    expect(retryAfterHint(error)).toBe(9000);
    expect(retryDelayMs({ maxRetries: 2, backoffBaseMs: 500 }, 0, {
      retryAfterMs: retryAfterHint(error) ?? 0,
      random: () => 0,
    })).toBe(9000);
  });

  test("streamWithRetry waits the server's window, not its own 500ms", async () => {
    const delays: number[] = [];
    let calls = 0;
    expect(
      await rejectionOf(streamWithRetry(
        async () => {
          calls += 1;
          throw {
            kind: "http_status",
            status: 429,
            body: "rate_limit_error",
            retry_after_ms: 12_000,
          } satisfies LlmError;
        },
        { maxRetries: 2, backoffBaseMs: 500 },
        undefined,
        async (ms) => {
          delays.push(ms);
        },
        { random: () => 0 },
      )),
    ).toMatchObject({ status: 429 });
    expect(calls).toBe(3);
    expect(delays).toEqual([12_000, 12_000]);
  });
});
