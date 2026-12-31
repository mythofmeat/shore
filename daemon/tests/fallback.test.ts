import { describe, expect, test } from "bun:test";
import { getEventListeners } from "node:events";

import { isAbortError } from "../src/llm/abort.ts";
import { buildWarningMessage, llmHttpStatus, missingKeyReason, retryAfterHint, retryDelayMs, sanitizeReason, streamWithCredentialFallback, streamWithRetry, type FallbackEvent, type RetrySettings } from "../src/llm/fallback";
import { CREDENTIAL_FAILURE_KINDS, type KeyCandidate } from "../src/llm/credentials";
import type { LlmError } from "../src/llm/errors";
import { rejectionOf } from "./support/outcome.ts";
import { until } from "./support/until.ts";
import { GOOGLE_REJECTS_KEY } from "./support/google.ts";

const byteLen = (s: string) => Buffer.byteLength(s, "utf8");

const cand = (name: string, env: string, warn = false): KeyCandidate => ({
  name,
  env,
  warn_on_fallback: warn,
});

describe("a fallback reason names the failure without leaking the credential", () => {
  test("an HTTP failure gives its status and withholds the body", () => {
    const error: LlmError = {
      kind: "http_status",
      status: 401,
      body: '{"error":"bad key sk-abc123"}',
    };
    expect(sanitizeReason(error)).toBe("HTTP 401");
    expect(sanitizeReason(error)).not.toContain("sk-abc123");
    expect(llmHttpStatus(error)).toBe(401);
  });

  test("a missing key names the variable, because that is the fix", () => {
    expect(sanitizeReason({ kind: "missing_api_key", var: "SOME_KEY" })).toBe("SOME_KEY isn't set on the daemon");
    expect(missingKeyReason("SOME_KEY")).toBe("SOME_KEY isn't set on the daemon");
  });

  test("a key stored by the daemon is named as such, not as an environment variable", () => {
    expect(missingKeyReason('stored key "work"')).toBe("the key \"work\" isn't saved on the daemon");
    expect(sanitizeReason({ kind: "missing_api_key", var: 'stored key "work"' })).toBe("the key \"work\" isn't saved on the daemon");
  });

  test("every other failure carries its own message, after the kind of failure it was", () => {
    const cases: [LlmError, string][] = [
      [{ kind: "launch_failed", message: "claude exited with code 1" }, "claude exited with code 1"],
      [{ kind: "provider", message: "quota exceeded" }, "provider error: quota exceeded"],
      [{ kind: "transport", message: "socket hang up" }, "transport error: socket hang up"],
      [{ kind: "serialize", message: "circular" }, "request serialization failed: circular"],
      [{ kind: "deserialize", message: "unexpected token" }, "response deserialization failed: unexpected token"],
      [{ kind: "budget_blocked", message: "weekly cap reached" }, "weekly cap reached"],
      [
        {
          kind: "stream_errored",
          message: "upstream closed",
          usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 },
          timing: { total_ms: 0, time_to_first_token_ms: 0 },
        },
        "stream errored: upstream closed",
      ],
    ];
    for (const [error, text] of cases) {
      expect(sanitizeReason(error), error.kind).toBe(text);
    }
  });

  test("a failure with nothing to say still says which kind it was", () => {
    expect(sanitizeReason({ kind: "incomplete_stream" })).toBe("stream ended without done event");
    expect(sanitizeReason({ kind: "aborted", message: "x" })).toBe("request cancelled");
  });

  test("a long message is capped, and never mid-character", () => {
    const wide = `${"x".repeat(199)}\u4E16${"y".repeat(400)}`;
    const reason = sanitizeReason({ kind: "provider", message: wide });
    expect(byteLen(reason)).toBeLessThanOrEqual(220);
    expect(reason).not.toContain("\uFFFD");
    expect(reason.endsWith("\u2026")).toBe(true);

    const exact = "x".repeat(200);
    expect(sanitizeReason({ kind: "provider", message: exact })).toContain(exact);
  });

  test("a message is cut at the last whole character that fits in 200 bytes, and one that fits exactly is left whole", () => {
    const cut = (message: string) => sanitizeReason({ kind: "transport", message });
    expect(cut("x".repeat(200))).toBe(`transport error: ${"x".repeat(200)}`);
    expect(cut("x".repeat(201))).toBe(`transport error: ${"x".repeat(200)}\u2026`);
    expect(cut(`${"x".repeat(199)}\u4E16tail`)).toBe(`transport error: ${"x".repeat(199)}\u2026`);
    expect(cut(`${"x".repeat(199)}\u4E41tail`)).toBe(`transport error: ${"x".repeat(199)}\u2026`);
    expect(cut(`${"x".repeat(198)}\u4E16tail`)).toBe(`transport error: ${"x".repeat(198)}\u2026`);
    expect(cut(`ab${"x".repeat(300)}`)).toBe(`transport error: ab${"x".repeat(198)}\u2026`);
  });
});

describe("a rotation warning", () => {

  test("never leaks an environment variable name", () => {
    for (const kind of CREDENTIAL_FAILURE_KINDS) {
      const message = buildWarningMessage(
        "openrouter",
        cand("primary", "PRIMARY_KEY", true),
        cand("backup", "BACKUP_KEY"),
        kind,
      );
      expect(message, kind).not.toContain("PRIMARY_KEY");
      expect(message, kind).not.toContain("BACKUP_KEY");
    }
  });

  test("says what went wrong with the key it leaves and names the one it moves to", () => {
    const warned = Object.fromEntries(CREDENTIAL_FAILURE_KINDS.map((kind) => [kind, buildWarningMessage("openrouter", cand("primary", "P"), cand("backup", "B"), kind)]));
    expect(warned).toEqual({
      budget_exhausted: 'Budget warning: openrouter key "primary" is at its spending limit. Continuing with fallback key "backup".',
      quota_exhausted: 'Quota warning: openrouter key "primary" appears over quota. Continuing with fallback key "backup".',
      missing_key: 'openrouter key "primary" is not configured. Continuing with fallback key "backup".',
      invalid_key: 'openrouter key "primary" was rejected. Continuing with fallback key "backup".',
      rate_limited_credential: 'openrouter key "primary" is rate-limited. Continuing with fallback key "backup".',
      unknown: 'openrouter key "primary" failed (credential-related). Continuing with fallback key "backup".',
      not_credential_failure: 'openrouter fallback from "primary" to "backup".',
    });
  });
});

describe("credential rotation", () => {
  function harness(env: Record<string, string>) {
    const events: FallbackEvent[] = [];
    const tried: string[] = [];
    return {
      events,
      tried,
      readEnv: (c: KeyCandidate) => env[c.env],
      hooks: { record: (e: FallbackEvent) => events.push(e) },
      attempt(outcomes: Record<string, LlmError | "ok">) {
        return async (_apiKey: string, c: KeyCandidate) => {
          tried.push(c.name);
          const outcome = outcomes[c.name];
          if (outcome === undefined || outcome === "ok") return `served by ${c.name}`;
          throw outcome;
        };
      },
    };
  }

  test("a credential failure rotates to the next key", async () => {
    const h = harness({ A: "sk-a", B: "sk-b" });
    const got = await streamWithCredentialFallback(
      "openrouter",
      [cand("first", "A"), cand("second", "B")],
      h.readEnv,
      h.attempt({ first: { kind: "http_status", status: 401, body: "nope" } }),
      h.hooks,
    );
    expect(got).toBe("served by second");
    expect(h.tried).toEqual(["first", "second"]);
    expect(h.events[0]?.from.name).toBe("first");
    expect(h.events[0]?.to?.name).toBe("second");
  });

  test("a key whose variable isn't set is passed over for the next, and recorded with why", async () => {
    const h = harness({ B: "sk-b" });
    const got = await streamWithCredentialFallback("openrouter", [cand("first", "A", true), cand("second", "B")], h.readEnv, h.attempt({}), h.hooks);
    expect(got).toBe("served by second");
    expect(h.tried).toEqual(["second"]);
    expect(h.events).toStrictEqual([{
      from: cand("first", "A", true),
      to: cand("second", "B"),
      kind: "missing_key",
      reason: "A isn't set on the daemon",
      warning: 'openrouter key "first" is not configured. Continuing with fallback key "second".',
    }]);
  });

  test("a warning is given only by a key that asks for one and only when there is a key to move to", async () => {
    const h = harness({ A: "sk-a", B: "sk-b", C: "sk-c" });
    const refused: LlmError = { kind: "http_status", status: 401, body: "nope" };
    const refusedLast: LlmError = { kind: "http_status", status: 401, body: "nor this one" };
    expect(await rejectionOf(streamWithCredentialFallback(
      "openrouter",
      [cand("quiet", "A"), cand("loud", "B", true), cand("last", "C", true)],
      h.readEnv,
      h.attempt({ quiet: refused, loud: refused, last: refusedLast }),
      h.hooks,
    )), "the failure is what was said of the last key").toBe(refusedLast);
    expect(h.events).toStrictEqual([
      { from: cand("quiet", "A"), to: cand("loud", "B", true), kind: "invalid_key", status: 401, reason: "HTTP 401" },
      { from: cand("loud", "B", true), to: cand("last", "C", true), kind: "invalid_key", status: 401, reason: "HTTP 401", warning: 'openrouter key "loud" was rejected. Continuing with fallback key "last".' },
      { from: cand("last", "C", true), kind: "invalid_key", status: 401, reason: "HTTP 401" },
    ]);
  });

  test("with no key set the last missing one is the failure, and with no keys at all the provider is named", async () => {
    const h = harness({});
    expect(await rejectionOf(streamWithCredentialFallback("openrouter", [cand("first", "A"), cand("second", "B")], h.readEnv, h.attempt({}), h.hooks)))
      .toStrictEqual({ kind: "missing_api_key", var: "B" });
    expect(h.tried).toEqual([]);
    expect(await rejectionOf(streamWithCredentialFallback("openrouter", [], h.readEnv, h.attempt({}), h.hooks)))
      .toStrictEqual({ kind: "missing_api_key", var: "Provider 'openrouter' has no enabled keys" });
  });

  test("a non-credential failure does not rotate", async () => {
    const h = harness({ A: "sk-a", B: "sk-b" });
    expect(
      await rejectionOf(streamWithCredentialFallback(
        "openrouter",
        [cand("first", "A"), cand("second", "B")],
        h.readEnv,
        h.attempt({ first: { kind: "http_status", status: 500, body: "boom" } }),
        h.hooks,
      )),
    ).toMatchObject({ kind: "http_status", status: 500 });
    expect(h.tried).toEqual(["first"]);
  });

  test("a request refused as malformed moves to the next key only when the refusal says the key is bad", async () => {
    const bodies = ["Invalid_API_Key", "Invalid API key", "Authentication_Error", "Authentication failed", "Unauthorized", JSON.stringify(GOOGLE_REJECTS_KEY), "bad request"];
    const outcomes: [string, string][] = [];
    for (const body of bodies) {
      const h = harness({ A: "sk-a", B: "sk-b" });
      const outcome = await streamWithCredentialFallback(
        "gemini",
        [cand("first", "A"), cand("second", "B")],
        h.readEnv,
        h.attempt({ first: { kind: "http_status", status: 400, body } }),
        h.hooks,
      ).catch(() => "refused");
      outcomes.push([body, outcome]);
    }
    expect(outcomes).toEqual(bodies.map((body) => [body, body === "bad request" ? "refused" : "served by second"]));
  });
});

describe("the wait before a retry", () => {
  const settings = (extra: Partial<RetrySettings> = {}): RetrySettings => ({ maxRetries: 3, backoffBaseMs: 1000, ...extra });

  test("doubles with each attempt and adds up to the jitter fraction on top, within the ceiling", () => {
    expect(retryDelayMs(settings({ jitterFraction: 0.5 }), 0, { random: () => 1 })).toBe(1500);
    expect(retryDelayMs(settings({ jitterFraction: 0.5 }), 1, { random: () => 0 })).toBe(2000);
    expect(retryDelayMs(settings({ backoffMaxMs: 1200, jitterFraction: 0.5 }), 0, { random: () => 1 })).toBe(1200);
    expect(retryDelayMs(settings({ jitterFraction: 0 }), 0, { random: () => 1 })).toBe(1000);
    expect(retryDelayMs(settings({ jitterFraction: -1 }), 0, { random: () => 1 })).toBe(1000);
    expect(retryDelayMs(settings({ backoffBaseMs: 0, jitterFraction: 0 }), 0, { random: () => 1 })).toBe(0);
  });

  test("at or past the ceiling it waits the ceiling less up to the jitter fraction, and never less than nothing", () => {
    expect(retryDelayMs(settings({ backoffMaxMs: 1000, jitterFraction: 0.5 }), 0, { random: () => 0.5 })).toBe(750);
    expect(retryDelayMs(settings({ backoffMaxMs: 1000, jitterFraction: 0.5 }), 0, { retryAfterMs: 5000, random: () => 0.5 })).toBe(750);
    expect(retryDelayMs(settings({ backoffMaxMs: 1000, jitterFraction: 2 }), 0, { random: () => 1 })).toBe(0);
    expect(retryDelayMs(settings({ backoffMaxMs: 0 }), 0, { random: () => 0 })).toBe(0);
    expect(retryDelayMs(settings({ backoffMaxMs: -5 }), 0, { random: () => 0 })).toBe(0);
  });

  test("a carried hint counts only as a finite, non-negative number, and otherwise the error's headers are read", () => {
    expect(retryAfterHint({ retry_after_ms: 0 })).toBe(0);
    expect(retryAfterHint({ retry_after_ms: 250 })).toBe(250);
    for (const carried of [-5, Number.NaN, Number.POSITIVE_INFINITY, "250"]) expect(retryAfterHint({ retry_after_ms: carried })).toBeUndefined();
    expect(retryAfterHint(Object.assign(new Error("429"), { headers: new Headers({ "retry-after": "7" }) }))).toBe(7000);
    expect(retryAfterHint(null)).toBeUndefined();
    expect(retryAfterHint("429")).toBeUndefined();
  });
});

describe("retrying a failed attempt", () => {
  const overloaded: LlmError = { kind: "http_status", status: 529, body: "overloaded_error" };
  const settings: RetrySettings = { maxRetries: 3, backoffBaseMs: 100, jitterFraction: 0 };
  const withinLimit = (_error: LlmError, attempt: number, max: number): boolean => attempt < max;

  test("each retry is announced with its attempt and wait, and the stop signal is let go once the attempts end", async () => {
    const stop = new AbortController();
    const waits: number[] = [];
    const announced: Array<readonly [LlmError, number, number]> = [];
    let calls = 0;
    const result = await streamWithRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw overloaded;
        return await Promise.resolve("done");
      },
      settings,
      withinLimit,
      (ms) => { waits.push(ms); return Promise.resolve(); },
      { signal: stop.signal, onRetry: (error, attempt, delay) => { announced.push([error, attempt, delay]); } },
    );
    expect(result).toBe("done");
    expect(waits).toEqual([100, 200]);
    expect(announced).toEqual([[overloaded, 0, 100], [overloaded, 1, 200]]);
    expect(getEventListeners(stop.signal, "abort")).toEqual([]);
  });

  test("a stop during the wait ends it at once, and one that comes while deciding to retry skips the wait", async () => {
    const during = new AbortController();
    let attempts = 0;
    const waited = await rejectionOf(streamWithRetry(
      async () => { attempts += 1; await Promise.resolve(); throw overloaded; },
      settings,
      withinLimit,
      () => { during.abort(); return new Promise<void>(() => {}); },
      { signal: during.signal },
    ));
    expect(isAbortError(waited)).toBe(true);
    expect(attempts).toBe(1);

    const deciding = new AbortController();
    const slept: number[] = [];
    let tries = 0;
    const skipped = await rejectionOf(streamWithRetry(
      async () => { tries += 1; await Promise.resolve(); throw overloaded; },
      settings,
      withinLimit,
      (ms) => { slept.push(ms); return Promise.resolve(); },
      { signal: deciding.signal, onRetry: () => { deciding.abort(); } },
    ));
    expect(isAbortError(skipped)).toBe(true);
    expect(slept).toEqual([]);
    expect(tries).toBe(1);
  });

  test("by default a failure is tried five more times, waiting two seconds doubled each time plus a quarter, up to half a minute", async () => {
    const waits: number[] = [];
    let calls = 0;
    expect(await rejectionOf(streamWithRetry(
      async () => { calls += 1; await Promise.resolve(); throw overloaded; },
      undefined,
      undefined,
      (ms) => { waits.push(ms); return Promise.resolve(); },
      { random: () => 1 },
    ))).toBe(overloaded);
    expect(calls).toBe(6);
    expect(waits).toEqual([2500, 5000, 10_000, 20_000, 22_500]);
  });

  test("a provider that asks for a wait gets it plus up to a quarter, though never a shorter one than Shore's own or one past half a minute", async () => {
    const waited = async (asked: number, random: number): Promise<number | undefined> => {
      const waits: number[] = [];
      await rejectionOf(streamWithRetry(
        async () => { await Promise.resolve(); throw { ...overloaded, retry_after_ms: asked } satisfies LlmError; },
        undefined,
        withinLimit,
        (ms) => { waits.push(ms); return Promise.resolve(); },
        { random: () => random },
      ));
      return waits[0];
    };
    const ranges: [number, number, number][] = [[1000, 2000, 2500], [20_000, 20_000, 25_000], [300_000, 22_500, 30_000]];
    for (const [asked, least, most] of ranges) {
      const both = [await waited(asked, 0), await waited(asked, 1)].sort((a, b) => Number(a) - Number(b));
      expect([asked, both]).toEqual([asked, [least, most]]);
    }
  });

  test("without a sleep of its own it really waits before trying again", async () => {
    let calls = 0;
    let settled: unknown;
    void streamWithRetry(
      async () => {
        calls += 1;
        await Promise.resolve();
        if (calls === 1) throw overloaded;
        return "second try";
      },
      { maxRetries: 1, backoffBaseMs: 0, jitterFraction: 0 },
      withinLimit,
    ).then((value) => { settled = value; });
    await until(() => settled !== undefined, "the retry to finish", 2000);
    expect([settled, calls]).toEqual(["second try", 2]);
  });

  test("an abort thrown by the attempt itself is never retried, whatever the retry rule says", async () => {
    const aborted = new DOMException("The operation was aborted.", "AbortError");
    let calls = 0;
    expect(await rejectionOf(streamWithRetry(
      () => { calls += 1; return Promise.reject(aborted); },
      settings,
      withinLimit,
      () => Promise.resolve(),
    ))).toBe(aborted);
    expect(calls).toBe(1);
  });
});
