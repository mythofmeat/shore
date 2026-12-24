import { afterEach, describe, expect, setSystemTime, test } from "bun:test";

import type { CallRecord } from "../src/call_store.ts";
import { capturedEvents, captureProviders, withCallCapture, type CallRecorder } from "../src/llm/capture.ts";
import { recordProviderEvent } from "../src/llm/provider_events.ts";
import { REDACTED } from "../src/llm/redact.ts";
import type { GenerateResponse, SidecarProvider, SidecarRequest, StreamEvent, Usage } from "../src/llm/types.ts";
import { required } from "../src/util/required.ts";
import { outcomeOf } from "./support/outcome.ts";

const MODULE = new URL("../src/llm/capture.ts", import.meta.url).pathname;
const TIMING = { total_ms: 5, time_to_first_token_ms: 1 };
const STEP: Usage = { input_tokens: 10, output_tokens: 2, cache_read_tokens: 3, cache_creation_tokens: 4 };
const FINAL: Usage = { input_tokens: 20, output_tokens: 7, cache_read_tokens: 5, cache_creation_tokens: 6 };
const NONE = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 };

afterEach(() => {
  setSystemTime();
});

function request(): SidecarRequest {
  return {
    sdk: "anthropic",
    model: "claude-test",
    provider_key: "work",
    api_key: "sk-secret",
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    max_tokens: 64,
    reasoning_replay: "all",
    context: { character: "ada", call_type: "message", rid: "r-1", thinking_enabled: false, thread: "story", attempt: "at_9" },
  };
}

function recorder(): CallRecorder & { records: CallRecord[] } {
  const records: CallRecord[] = [];
  return {
    records,
    recordCall: (record) => records.push(record),
  };
}

function clock(): () => number {
  const readings = [1_000, 1_450];
  return () => readings.shift() ?? 9_999;
}

async function streamed(store: CallRecorder, events: StreamEvent[], failure?: Error): Promise<string[]> {
  const seen: string[] = [];
  const source = async function* () {
    yield* events;
    if (failure !== undefined) throw failure;
  };
  for await (const event of capturedEvents(store, request(), source, clock())) seen.push(event.type);
  return seen;
}

function lines(record: CallRecord | undefined): unknown[] | null {
  const body = record?.response_body;
  return body === null || body === undefined ? null : body.split("\n").map((line) => JSON.parse(line) as unknown);
}

const text: StreamEvent = { type: "text", text: "hel" };
const step: StreamEvent = { type: "call_complete", usage: STEP, timing: TIMING, finish_reason: "tool_use", continuation: true };
const done: StreamEvent = { type: "done", content: "hello", finish_reason: "end_turn", usage: FINAL, timing: TIMING };

describe("a streamed call is recorded when it ends", () => {
  test("with its identity, the request without its key, every event, the final usage and how long it took", async () => {
    setSystemTime(new Date("2026-03-04T05:06:07.089Z"));
    const store = recorder();
    expect(await streamed(store, [text, step, done])).toEqual(["text", "call_complete", "done"]);
    expect(store.records).toHaveLength(1);
    const [record] = store.records;
    expect(record?.call_id).toMatch(/^20260304T050607089-\d{4}$/);
    expect(JSON.parse(record?.request_body ?? "{}")).toEqual({ ...request(), api_key: REDACTED, context: undefined });
    expect({ ...record, call_id: null, request_body: null, response_body: lines(record) }).toStrictEqual({
      call_id: null,
      ts: new Date("2026-03-04T05:06:07.089Z"),
      call_type: "message",
      character: "ada",
      model: "claude-test",
      provider: "work",
      sdk: "anthropic",
      rid: "r-1",
      thread: "story",
      turn: "at_9",
      request_body: null,
      finish_reason: "end_turn",
      usage: { input_tokens: 20, output_tokens: 7, cache_read_tokens: 5, cache_write_tokens: 6 },
      duration_ms: 450,
      error: null,
      response_body: [text, step, done],
    });
  });

  test("a call with no context or provider key is recorded under its SDK, with nulls for the rest", async () => {
    const store = recorder();
    const { context: _context, provider_key: _key, ...bare } = request();
    await Array.fromAsync(capturedEvents(store, bare, async function* () {
      yield done;
    }));
    const [record] = store.records;
    expect([record?.provider, record?.call_type, record?.character, record?.rid, record?.thread, record?.turn]).toEqual(["anthropic", null, null, null, null, null]);
  });

  test("a call that ends on a completed step keeps that step's usage and finish reason", async () => {
    const store = recorder();
    await streamed(store, [text, { ...step, finish_reason: "max_tokens" }]);
    expect([store.records[0]?.usage, store.records[0]?.finish_reason]).toEqual([
      { input_tokens: 10, output_tokens: 2, cache_read_tokens: 3, cache_write_tokens: 4 },
      "max_tokens",
    ]);
  });

  test("an error event gives its message and usage, and the finish reason from before it stays", async () => {
    const store = recorder();
    await streamed(store, [step, { type: "error", message: "overloaded", usage: FINAL, timing: TIMING }]);
    const [record] = store.records;
    expect([record?.error, record?.usage.input_tokens, record?.finish_reason]).toEqual(["overloaded", 20, "tool_use"]);
  });

  test("a call that never reports usage is recorded with none, and no finish reason", async () => {
    const store = recorder();
    await streamed(store, [text, { type: "text", text: "lo" }]);
    expect([store.records[0]?.usage, store.records[0]?.finish_reason, store.records[0]?.error]).toEqual([NONE, null, null]);
  });

  test("a stream that throws is recorded with the error and its one event, and the caller still sees it", async () => {
    const store = recorder();
    expect(await outcomeOf(streamed(store, [text], new Error("socket hang up")))).toThrow("socket hang up");
    expect([store.records[0]?.error, store.records[0]?.duration_ms, lines(store.records[0])]).toEqual(["socket hang up", 450, [text]]);
  });

  test("a stream that fails before any event is recorded with no response at all", async () => {
    const store = recorder();
    expect(await outcomeOf(streamed(store, [], new Error("refused")))).toThrow("refused");
    expect([store.records[0]?.error, store.records[0]?.response_body]).toEqual(["refused", null]);
  });

  test("an event that can't be written down is recorded by its type", async () => {
    const store = recorder();
    await streamed(store, [{ type: "tool_use", id: "t1", name: "read", input: { size: 1n } }, done]);
    expect(lines(store.records[0])).toEqual([{ type: "tool_use", error: "event not serializable" }, done]);
  });

  test("a streamed call records the initial request even if the provider mutates req.messages while streaming", async () => {
    const store = recorder();
    const req = request();
    await Array.fromAsync(capturedEvents(store, req, async function* () {
      required(req.messages[0]).content.push({ type: "text", text: "added" });
      req.messages.push({ role: "assistant", content: [{ type: "text", text: "mutated" }] });
      yield done;
    }));
    const recorded = JSON.parse(store.records[0]?.request_body ?? "{}") as { messages?: unknown[] };
    expect(recorded.messages).toEqual([{ role: "user", content: [{ type: "text", text: "hi" }] }]);
  });

  test("each call's id counts on by one from the call before it", async () => {
    const store = recorder();
    await streamed(store, [done]);
    await streamed(store, [done]);
    const [first, second] = store.records.map((record) => Number(record.call_id.slice(-4)));
    expect(((first ?? 0) + 1) % 10_000).toBe(second ?? -1);
  });

  test("the first call a daemon makes is numbered 0001, and the numbers wrap after 9999", async () => {
    const script = `
      const { withCallCapture } = await import(${JSON.stringify(MODULE)});
      const ids = [];
      const provider = withCallCapture({ stream: () => [], generate: async () => ({ usage: undefined }) }, { recordCall: (record) => ids.push(record.call_id.slice(-5)) });
      for (let i = 0; i < 10_001; i++) await provider.generate({ sdk: "anthropic", model: "m", api_key: "" });
      console.log(JSON.stringify([ids[0], ids[9_998], ids[9_999], ids[10_000]]));
    `;
    const child = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stderr: "inherit" });
    expect(await child.exited).toBe(0);
    expect(JSON.parse(await new Response(child.stdout).text())).toEqual(["-0001", "-9999", "-0000", "-0001"]);
  });
});

function provider(generate: SidecarProvider["generate"]): SidecarProvider {
  return {
    async *stream() {
      yield done;
    },
    generate,
  };
}

const response: GenerateResponse = { content: "ok", content_blocks: [{ type: "text", text: "ok" }], finish_reason: "end_turn", usage: STEP, timing: TIMING, model: "claude-test" };

describe("a generated call is recorded", () => {
  test("with its response, usage and duration, and no provider events when there were none", async () => {
    const store = recorder();
    expect(await withCallCapture(provider(async () => response), store, clock()).generate(request())).toEqual(response);
    const [record] = store.records;
    expect(JSON.parse(record?.request_body ?? "{}")).toMatchObject({ model: "claude-test", api_key: REDACTED, messages: request().messages });
    expect([record?.finish_reason, record?.usage.cache_write_tokens, record?.duration_ms, record?.error, JSON.parse(record?.response_body ?? "null")]).toEqual([
      "end_turn", 4, 450, null, response,
    ]);
  });

  test("with the provider events it saw beside the response", async () => {
    const store = recorder();
    await withCallCapture(provider(async () => {
      recordProviderEvent("anthropic", { kind: "rate_limit" });
      return response;
    }), store).generate(request());
    expect(JSON.parse(store.records[0]?.response_body ?? "null")).toEqual({ ...response, provider_events: [{ type: "provider_event", provider: "anthropic", event: { kind: "rate_limit" } }] });
  });

  test("when it fails, with the error and any provider events, and the caller still sees it", async () => {
    const store = recorder();
    const failing = (events: number) => withCallCapture(provider(() => {
      for (let i = 0; i < events; i++) recordProviderEvent("anthropic", { attempt: i });
      return Promise.reject(new Error("bad request"));
    }), store, clock());
    expect(await outcomeOf(failing(1).generate(request()))).toThrow("bad request");
    expect(await outcomeOf(failing(0).generate(request()))).toThrow("bad request");
    const [withEvents, without] = store.records;
    expect([withEvents?.finish_reason, withEvents?.usage, withEvents?.duration_ms, withEvents?.error, JSON.parse(withEvents?.response_body ?? "null")]).toEqual([
      null, NONE, 450, "bad request", { provider_events: [{ type: "provider_event", provider: "anthropic", event: { attempt: 0 } }] },
    ]);
    expect([without?.error, without?.response_body]).toEqual(["bad request", null]);
  });
});

describe("wrapping providers for capture", () => {
  test("with no store a provider is used as it is", () => {
    const plain = provider(async () => response);
    expect(withCallCapture(plain, undefined)).toBe(plain);
    const providers = { anthropic: plain };
    expect(captureProviders(providers, undefined)).toBe(providers);
  });

  test("a provider already captured for a store isn't wrapped again, so each call is recorded once", async () => {
    const store = recorder();
    const once = withCallCapture(provider(async () => response), store);
    const twice = withCallCapture(once, store);
    expect(twice).toBe(once);
    await twice.generate(request());
    expect(store.records).toHaveLength(1);
  });

  test("a provider serving several keys is wrapped once, apart from the others", async () => {
    const store = recorder();
    const shared = provider(async () => response);
    const other = provider(async () => response);
    const out = captureProviders<"anthropic" | "work" | "spare">({ anthropic: shared, work: shared, spare: other }, store);
    expect([out.anthropic === out.work, out.anthropic === shared, out.spare === out.work, Object.keys(out)]).toEqual([true, false, false, ["anthropic", "work", "spare"]]);
    await out.work?.generate(request());
    expect(store.records).toHaveLength(1);
  });
});
