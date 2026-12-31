import { describe, expect, test } from "bun:test";

import { AbortError } from "../src/llm/abort.ts";
import { describeError, describeLlmError, isLlmError, noEnabledKeys, toLlmError, type LlmError } from "../src/llm/errors.ts";

function circular(): Record<string, unknown> {
  const self: Record<string, unknown> = {};
  self["self"] = self;
  return self;
}

describe("describing a failure", () => {
  test("each kind of failure reads as what went wrong", () => {
    const cases: [LlmError, string][] = [
      [{ kind: "transport", message: "socket hang up" }, "Request failed: socket hang up"],
      [{ kind: "http_status", status: 503, body: "busy" }, "HTTP 503: busy"],
      [{ kind: "http_status", status: 400, body: '{"error":{"message":"Invalid model"}}' }, "HTTP 400: Invalid model"],
      [{ kind: "http_status", status: 502, body: "<!DOCTYPE html><html><body>Bad gateway</body></html>" }, "HTTP 502: Bad gateway"],
      [{ kind: "serialize", message: "circular" }, "Failed to encode request: circular"],
      [{ kind: "deserialize", message: "bad json" }, "Failed to read provider response: bad json"],
      [{ kind: "incomplete_stream" }, "The model stream ended unexpectedly before finishing."],
      [{ kind: "stream_errored", message: "reset", usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 0, time_to_first_token_ms: 0 } }, "Stream interrupted: reset"],
      [{ kind: "missing_api_key", var: "ANTHROPIC_API_KEY" }, "API key environment variable ANTHROPIC_API_KEY is not set. Add a key in Settings › Providers or set ANTHROPIC_API_KEY."],
      [{ kind: "missing_api_key", var: 'stored key "work"' }, 'The stored key "work" has no value saved. Add an API key in Settings › Providers.'],
      [{ kind: "missing_api_key", var: noEnabledKeys("xai") }, "Provider 'xai' has no enabled keys. Enable or add one in Settings › Providers."],
      [{ kind: "launch_failed", message: "claude exited with code 1" }, "claude exited with code 1"],
      [{ kind: "provider", message: "quota exceeded" }, "Provider error: quota exceeded"],
      [{ kind: "budget_blocked", message: "weekly cap reached" }, "weekly cap reached"],
      [{ kind: "aborted", message: "stopped" }, "Request cancelled: stopped"],
    ];
    for (const [error, text] of cases) expect(describeLlmError(error), error.kind).toBe(text);
  });

  const said = (status: number, body: unknown) => describeLlmError({ kind: "http_status", status, body: typeof body === "string" ? body : JSON.stringify(body) });

  test("a web page or nothing at all in place of an answer reads as what its status means", () => {
    for (const nothing of ["\n<html><body>nginx</body></html>", "<!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.0 Strict//EN\"><html></html>", " \n", { error: { message: "<!doctype html>\n<html></html>", code: 502 } }, { error: { message: "" } }]) {
      expect([403, 499, 500, 502, 503, 504, 529, 530].map((status) => said(status, nothing)), JSON.stringify(nothing)).toEqual([
        "HTTP 403", "HTTP 499", "HTTP 500: Upstream server error", "HTTP 502: Bad gateway", "HTTP 503: Service unavailable",
        "HTTP 504: Gateway timeout", "HTTP 529: Provider overloaded", "HTTP 530: Upstream server error",
      ]);
    }
  });

  test("an HTTP failure's body reads as the first message in it, else as it came, on one line", () => {
    const cases: [unknown, string][] = [
      [{ error: { message: " Invalid model " }, message: "second" }, "Invalid model"],
      [{ error: { message: 7 }, message: "second" }, "second"],
      [{ error: null, message: "second" }, "second"],
      [{ message: "second", detail: "third" }, "second"],
      [{ message: 7, detail: "third" }, "third"],
      [{ error: "invalid_grant", detail: "third" }, "third"],
      [{ error: "invalid_grant" }, "invalid_grant"],
      [{ error: { message: " " }, detail: "third" }, "third"],
      [{ error: { message: JSON.stringify({ error: { code: 429, message: "Your credits are\nused up." } }, null, 2), code: 429 } }, "Your credits are used up."],
      [{ error: { code: 7 } }, '{"error":{"code":7}}'],
      ["null", "null"], ["42", "42"], ['"busy"', "busy"], ["not\n  JSON", "not JSON"], ["the tag <html> is not allowed", "the tag <html> is not allowed"],
      ["a".repeat(900), "a".repeat(900)],
    ];
    for (const [body, text] of cases) expect(said(400, body), JSON.stringify(body)).toBe(`HTTP 400: ${text}`);
  });

  test("a failure that a router passes on reads as what the provider behind it said, with that provider's name", () => {
    const passedOn = (raw: unknown) => said(400, { error: { message: "Provider returned error", code: 400, metadata: { provider_name: "Lamp", raw } } });
    expect(passedOn(JSON.stringify({ error: { message: "too long" } }))).toBe("HTTP 400: [Lamp] too long");
    expect(passedOn({ message: "too long" })).toBe("HTTP 400: [Lamp] too long");
    expect(passedOn("too long")).toBe("HTTP 400: [Lamp] too long");
    for (const nothing of ["<html></html>", "", { code: 7 }, null, undefined]) expect(passedOn(nothing), JSON.stringify(nothing)).toBe("HTTP 400: [Lamp] Provider returned error");
    expect(said(400, { error: { message: "too long", metadata: { provider_name: null } } })).toBe("HTTP 400: too long");
    expect(said(502, { error: { message: "", metadata: { provider_name: "Lamp" } } })).toBe("HTTP 502: Bad gateway");
  });

  test("an error of a provider's library reads as what the provider said, and any other error as its own message", () => {
    const page = "<html><body>nginx</body></html>";
    const cases: [string, Record<string, unknown>, string][] = [
      [`502 ${page}`, { status: 502 }, "HTTP 502: Bad gateway"],
      [`502 ${page} (request_id: req_1, path: /v1/messages)`, { status: 502 }, "HTTP 502: Bad gateway"],
      ["503 no healthy upstream (path: /v1/messages)", { status: 503 }, "HTTP 503: no healthy upstream"],
      ["500 status code (no body)", { status: 500 }, "HTTP 500: Upstream server error"],
      ["500 status code (no body) (path: /v1/messages)", { status: 500 }, "HTTP 500: Upstream server error"],
      ["404 pages were left out (see below)", { status: 400 }, "HTTP 400: 404 pages were left out (see below)"],
      ['got status: UNAVAILABLE. {"error":{"message":"The model is overloaded."}}', { status: 503 }, "HTTP 503: The model is overloaded."],
      ["Bad Gateway", { statusCode: 502, responseBody: page }, "HTTP 502: Bad gateway"],
      ["Internal Server Error", { statusCode: 500, responseBody: "" }, "HTTP 500: Internal Server Error"],
      ["Overloaded (request_id: req_1, path: /v1/messages, type: overloaded_error)", { error: { type: "error", error: { message: "Overloaded" } } }, "Overloaded"],
      ["socket hang up", { error: { code: "ECONNRESET" } }, "socket hang up"],
      ["socket hang up", { error: "" }, "socket hang up"],
      ["socket hang up", {}, "socket hang up"],
    ];
    for (const [message, fields, text] of cases) expect(describeError(Object.assign(new Error(message), fields)), message).toBe(text);
    expect(describeError({ kind: "provider", message: "no" })).toBe("Provider error: no");
    expect(describeError("gave up")).toBe("gave up");
  });
});

describe("turning anything thrown into a failure", () => {
  test("a failure that already has a kind passes through as it is, and nothing else is taken for one", () => {
    const failure: LlmError = { kind: "provider", message: "no" };
    expect(toLlmError(failure)).toBe(failure);
    expect(isLlmError(null)).toBe(false);
    expect(isLlmError("transport")).toBe(false);
    expect(isLlmError({ kind: "teapot" })).toBe(false);
  });

  test("something thrown that isn't an object is a transport failure in its own words", () => {
    expect(toLlmError("socket hang up")).toStrictEqual({ kind: "transport", message: "socket hang up" });
    expect(toLlmError(42)).toStrictEqual({ kind: "transport", message: "42" });
    expect(toLlmError(null)).toStrictEqual({ kind: "transport", message: "null" });
    expect(toLlmError(undefined)).toStrictEqual({ kind: "transport", message: "undefined" });
  });

  test("an object without a status speaks through its message, else its fields, else says it can't", () => {
    expect(toLlmError(new Error("boom"))).toStrictEqual({ kind: "transport", message: "boom" });
    expect(toLlmError({ message: "from a plain object" })).toStrictEqual({ kind: "transport", message: "from a plain object" });
    expect(toLlmError({ code: "ECONNRESET" })).toStrictEqual({ kind: "transport", message: '{"code":"ECONNRESET"}' });
    expect(toLlmError(circular())).toStrictEqual({ kind: "transport", message: "unknown error" });
  });

  test("a cancel is a cancel, and a timeout says it timed out", () => {
    expect(toLlmError(new AbortError("stopped by the user"))).toStrictEqual({ kind: "aborted", message: "stopped by the user" });
    expect(toLlmError(Object.assign(new Error("took too long"), { name: "TimeoutError" }))).toStrictEqual({ kind: "transport", message: "the request timed out: took too long" });
  });

  test("a status from 100 to 599 makes it an HTTP failure, statusCode before status, and any other leaves it a transport failure", () => {
    const failure = (fields: Record<string, unknown>): LlmError => toLlmError({ message: "m", ...fields });
    expect(failure({ status: 100 })).toMatchObject({ kind: "http_status", status: 100 });
    expect(failure({ status: 599 })).toMatchObject({ kind: "http_status", status: 599 });
    expect(failure({ statusCode: 429, status: 500 })).toMatchObject({ kind: "http_status", status: 429 });
    for (const odd of [50, 99, 600, 1000, 404.5, "500"]) expect(failure({ status: odd }).kind, String(odd)).toBe("transport");
  });

  test("an HTTP failure's body is its text, else its fields as JSON, else its error, else its message", () => {
    const body = (fields: Record<string, unknown>): string => {
      const failure = toLlmError({ status: 500, message: "server said no", ...fields });
      return failure.kind === "http_status" ? failure.body : `not an HTTP failure: ${failure.kind}`;
    };
    expect(body({ responseBody: "upstream down", body: "not read" })).toBe("upstream down");
    expect(body({ responseBody: null, body: "x" })).toBe("x");
    expect(body({ responseBody: " ", body: "x" })).toBe("x");
    expect(body({ body: "" })).toBe("server said no");
    expect(body({ body: { reason: "busy" } })).toBe('{"reason":"busy"}');
    expect(body({ error: { type: "overloaded_error" } })).toBe('{"type":"overloaded_error"}');
    expect(body({ responseBody: circular(), body: "not read" })).toBe("server said no");
    expect(body({ error: circular() })).toBe("server said no");
    expect(body({ error: null })).toBe("server said no");
  });

  test("an HTTP failure carries the wait its headers ask for, and no wait when they don't", () => {
    expect(toLlmError({ status: 429, body: "slow down", headers: { "retry-after": "2" } })).toStrictEqual({ kind: "http_status", status: 429, body: "slow down", retry_after_ms: 2000 });
    expect(toLlmError({ status: 429, body: "slow down" })).toStrictEqual({ kind: "http_status", status: 429, body: "slow down" });
  });
});
