import { expect, test } from "bun:test";

import { CallStore, ZERO_USAGE, type CallRecord } from "../src/call_store.ts";
import { callLog, transcript } from "../src/commands/call_log.ts";
import type { CallInspection } from "../src/protocol/CallInspection.ts";
import type { CallListing } from "../src/protocol/CallListing.ts";
import type { CallLogResult } from "../src/protocol/CallLogResult.ts";

function stored(rounds: number): CallStore {
  const store = CallStore.openInMemory();
  for (let iteration = 0; iteration < rounds; iteration += 1) {
    store.recordTranscript({ ts: new Date(Date.UTC(2026, 10, 17, 12, iteration)), source: "wake", character: "ada", call_type: "wake_tool_loop", iteration, usage: ZERO_USAGE, entry_json: "{}" });
  }
  store.recordTranscript({ ts: new Date(Date.UTC(2026, 10, 17, 13)), source: "wake", character: "bo", call_type: "wake", iteration: 0, usage: ZERO_USAGE, entry_json: "{}" });
  return store;
}

const at = (minute: number): Date => new Date(Date.UTC(2026, 10, 17, 12, minute));

function recorded(store: CallStore, minute: number, overrides: Partial<CallRecord> = {}): number {
  return store.recordCall({ call_id: `call-${String(minute)}`, ts: at(minute), call_type: "message", character: "ada", model: "m", usage: ZERO_USAGE, request_body: JSON.stringify({ turn: minute }), ...overrides });
}

function listing(result: CallLogResult): CallListing {
  if (!("entries" in result)) throw new Error("expected a list of calls");
  return result;
}

function inspection(result: CallLogResult): CallInspection {
  if (!("call" in result)) throw new Error("expected one call");
  return result;
}

function failure(run: () => unknown): string {
  try {
    run();
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return "no failure";
}

test("with call logging off the wake transcript says so and lists nothing", () => {
  expect(transcript({ characterName: "ada", callStore: undefined }, {})).toEqual({ enabled: false, source: "wake", entries: [] });
});

test("the wake transcript lists the character's newest twenty rounds oldest first, or as many as asked for", () => {
  const callStore = stored(25);
  const listed = transcript({ characterName: "ada", callStore }, {});
  expect([listed.enabled, listed.source, listed.character]).toEqual([true, "wake", "ada"]);
  expect(listed.entries.map((row) => row.iteration)).toEqual(Array.from({ length: 20 }, (_unused, n) => n + 5));
  expect(transcript({ characterName: "ada", callStore }, { source: "wake", count: 3 }).entries.map((row) => row.iteration)).toEqual([22, 23, 24]);
});

test("with call logging off the call log says so and lists nothing", () => {
  expect(callLog({ characterName: "ada", callStore: undefined }, { id: 1 })).toEqual({ enabled: false, entries: [] });
});

test("the call log lists the character's newest twenty calls oldest first, or as many as asked for, all of them for zero", () => {
  const callStore = CallStore.openInMemory();
  for (let minute = 0; minute < 25; minute += 1) recorded(callStore, minute);
  recorded(callStore, 30, { character: "bo" });
  const minutes = (args: Parameters<typeof callLog>[1]) => listing(callLog({ characterName: "ada", callStore }, args)).entries.map((call) => Number(call.call_id.slice(5)));
  const newest = (n: number) => Array.from({ length: n }, (_unused, i) => 25 - n + i);
  expect(listing(callLog({ characterName: "ada", callStore }, {})).enabled).toBe(true);
  expect(minutes({})).toEqual(newest(20));
  expect(minutes({ count: 3 })).toEqual(newest(3));
  expect(minutes({ count: 0 })).toEqual(newest(25));
  expect([minutes({ count: -1 }), minutes({ count: 2.5 }), minutes({ id: 1.5, count: null })]).toEqual([newest(20), newest(20), newest(20)]);
  expect(minutes({ character: "bo" })).toEqual([30]);
});

test("the call log can be narrowed to one type of call", () => {
  const callStore = CallStore.openInMemory();
  recorded(callStore, 0, { call_type: "wake" });
  recorded(callStore, 1);
  recorded(callStore, 2, { call_type: "wake" });
  const types = (args: Parameters<typeof callLog>[1]) => listing(callLog({ characterName: "ada", callStore }, args)).entries.map((call) => [call.call_id, call.call_type]);
  expect(types({ call_type: "wake" })).toEqual([["call-0", "wake"], ["call-2", "wake"]]);
  expect(types({ call_type: null })).toEqual([["call-0", "wake"], ["call-1", "message"], ["call-2", "wake"]]);
});

test("a call's detail shows its request and response decoded, and its wire exchanges with their bodies only when asked", () => {
  const callStore = CallStore.openInMemory();
  const id = recorded(callStore, 0, { request_body: '{"model":"m"}', response_body: '{"type":"text","text":"Hi"}\n{"type":"done","content":"Hi","finish_reason":"end_turn"}' });
  const encode = (text: string) => new TextEncoder().encode(text);
  callStore.recordHttpCall({
    call_id: "call-0", seq: 0, ts: at(0), character: "ada", call_type: "message", method: "POST", url: "https://api.example/v1/chat/completions", status: 200, status_text: "OK", duration_ms: 5,
    request_headers: [["content-type", "application/json"]], request_body: encode('{"model":"m"}'),
    response_headers: [["content-type", "text/event-stream"]], response_body: encode('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n'),
  });
  const ctx = { characterName: "ada", callStore };
  const plain = inspection(callLog(ctx, { id }));
  expect([plain.enabled, plain.call.id, plain.call.call_id, plain.call.request, plain.call.response, "diff" in plain]).toEqual([
    true, id, "call-0", { model: "m" }, { stream: "events", content: "Hi", finish_reason: "end_turn", chunk_count: 2 }, false,
  ]);
  expect(plain.wire.map((exchange) => [exchange.url, exchange.status, "request_headers" in exchange, "request_body" in exchange, "response_body" in exchange])).toEqual([
    ["https://api.example/v1/chat/completions", 200, false, false, false],
  ]);
  const bodies = inspection(callLog(ctx, { id, wire: true }));
  expect(bodies.wire.map((exchange) => [exchange.request_headers, exchange.request_body, exchange.response_headers, exchange.response_body])).toEqual([
    [[["content-type", "application/json"]], { model: "m" }, [["content-type", "text/event-stream"]], { stream: "sse", content: "Hi", chunk_count: 1 }],
  ]);
  expect(inspection(callLog(ctx, { id, wire: false })).wire.map((exchange) => "response_body" in exchange)).toEqual([false]);
});

test("asking for a call that isn't there, or that is of another type than expected, is refused", () => {
  const callStore = CallStore.openInMemory();
  const id = recorded(callStore, 0, { call_type: "wake" });
  const ctx = { characterName: "ada", callStore };
  expect(failure(() => callLog(ctx, { id: id + 1 }))).toBe(`no call with id ${String(id + 1)}`);
  expect(failure(() => callLog(ctx, { id, call_type: "message" }))).toBe(`call ${String(id)} has type "wake"; expected "message"`);
  expect([inspection(callLog(ctx, { id, call_type: "wake" })).call.id, inspection(callLog(ctx, { id, call_type: null })).call.id]).toEqual([id, id]);
});

test("a call compared with the one before it, or with one named, shows what changed in its request", () => {
  const callStore = CallStore.openInMemory();
  const first = recorded(callStore, 0, { request_body: JSON.stringify({ system: "same", messages: ["hello"] }) });
  const second = recorded(callStore, 1, { request_body: JSON.stringify({ system: "same", messages: ["hello", "again"] }) });
  const third = recorded(callStore, 2, { request_body: JSON.stringify({ system: "other", messages: [] }) });
  const ctx = { characterName: "ada", callStore };
  const previous = inspection(callLog(ctx, { id: second, diff: true }));
  expect([previous.enabled, previous.call.id, previous.diff?.from_call, previous.diff?.to_call, previous.wire]).toEqual([true, second, first, second, []]);
  const named = inspection(callLog(ctx, { id: third, diff: true, against: first, wire: true }));
  expect([named.call.id, named.diff?.from_call, named.diff?.to_call]).toEqual([third, first, third]);
  expect("diff" in inspection(callLog(ctx, { id: second, diff: false }))).toBe(false);
});

test("a comparison with no earlier call, or with a call that isn't there, is refused", () => {
  const callStore = CallStore.openInMemory();
  const first = recorded(callStore, 0);
  const ctx = { characterName: "ada", callStore };
  expect(failure(() => callLog(ctx, { id: first, diff: true }))).toBe(`call ${String(first)} has no earlier call to compare against`);
  expect(failure(() => callLog(ctx, { id: first, diff: true, against: first + 5 }))).toBe(`calls ${String(first + 5)} and ${String(first)} cannot be compared`);
});

test("a call store that fails says its query failed and why", () => {
  const broken = (reason: unknown) => ({
    getCall: () => { throw reason; },
    queryCalls: () => { throw reason; },
  }) as unknown as CallStore;
  expect(failure(() => callLog({ characterName: "ada", callStore: broken(new Error("database is locked")) }, { id: 1 }))).toBe("call store query failed: database is locked");
  expect(failure(() => callLog({ characterName: "ada", callStore: broken("disk gone") }, {}))).toBe("call store query failed: disk gone");
});
