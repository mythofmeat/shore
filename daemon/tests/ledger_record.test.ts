import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { configureClaudePlanLimits, type ClaudePlanCheck } from "../src/ledger/plan_limits.ts";
import { configureAgyAccount } from "../src/llm/agy_account.ts";
import type { AgyAccount } from "../src/llm/providers/agy_usage.ts";
import {
  beginCallAttempt,
  cacheTtlSeconds,
  closeLedgers,
  continuationOf,
  ledgerFor,
  prepareCallAccounting,
  recordGenerate,
  recordGenerateError,
  recordingStream,
  setCallObserver,
  setNanoGptSubscriptionCacheDir,
  type CallAttempt,
} from "../src/ledger/record.ts";
import { isSubscriptionCall, setNanoGptSubscription, setSubscriptionProviders, type Ledger } from "../src/ledger/store.ts";
import { nanoGptSubscriptionPath, readNanoGptSubscription, writeNanoGptSubscription, type NanoGptSubscriptionState } from "../src/llm/nanogpt_subscription.ts";
import type { CallContext, GenerateResponse, SidecarRequest, StreamEvent, Usage } from "../src/llm/types.ts";
import { shoreLog } from "../src/log.ts";
import { required } from "../src/util/required.ts";
import { outcomeOf } from "./support/outcome.ts";
import { collect } from "./support/stream.ts";
import { testTmp } from "./support/tmp.ts";

const T = Date.parse("2026-03-18T12:00:00Z");
const MINUTE = 60_000;
const TIMING = { total_ms: 100, time_to_first_token_ms: 10 };

const restores: Array<() => void> = [];

afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  closeLedgers();
  setCallObserver(undefined);
  setSystemTime();
  setSubscriptionProviders(["opencode-go", "opencode"]);
  setNanoGptSubscription([], undefined);
  setNanoGptSubscriptionCacheDir(undefined);
  configureClaudePlanLimits();
});

function scratch(): string {
  return mkdtempSync(testTmp("ledger-record-"));
}

function ledgerPath(): string {
  return join(scratch(), "shore.db");
}

function usage(over: Partial<Usage> = {}): Usage {
  return { input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_creation_tokens: 0, ...over };
}

function context(ledger: string | undefined, over: Partial<CallContext> = {}): CallContext {
  return { ...(ledger === undefined ? {} : { ledger }), character: "ada", call_type: "message", thinking_enabled: false, ...over };
}

function request(ctx: CallContext | undefined, over: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk: "anthropic", model: "claude-opus-4-6", api_key: "key", max_tokens: 100, reasoning_replay: "all", messages: [],
    ...(ctx === undefined ? {} : { context: ctx }),
    ...over,
  };
}

function response(over: Partial<GenerateResponse> = {}): GenerateResponse {
  return { content: "", content_blocks: [], finish_reason: "end_turn", usage: usage(), timing: TIMING, model: "claude-opus-4-6", ...over };
}

function rows(path: string): Array<Record<string, unknown>> {
  return required(ledgerFor(path)).database.query("SELECT * FROM calls ORDER BY id").all() as Array<Record<string, unknown>>;
}

function attemptRows(path: string): Array<Record<string, unknown>> {
  return required(ledgerFor(path)).database.query("SELECT * FROM call_attempts ORDER BY rowid").all() as Array<Record<string, unknown>>;
}

function silenced(level: "warn" | "error"): () => string[] {
  const spy = spyOn(shoreLog, level).mockImplementation(() => {});
  restores.push(() => spy.mockRestore());
  return () => spy.mock.calls.map((args: unknown[]) => String(args[0]));
}

async function turn(): Promise<void> {
  await new Promise((resolve) => { setImmediate(resolve); });
}

async function settlesAtOnce(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  void promise.then(() => { settled = true; });
  await turn();
  return settled;
}

test("a background Claude call waits for plan limits five minutes old to be read again, while a foreground call never waits", async () => {
  const checks: Array<(check: ClaudePlanCheck) => void> = [];
  configureClaudePlanLimits({ home: scratch(), fetch: () => new Promise((resolve) => { checks.push(resolve); }) });
  const read = (): ClaudePlanCheck => ({ status: "ok", poll: { subscription_type: "pro", five_hour: null, seven_day: null } });
  const foreground = request(context(undefined), { sdk: "claude_agent" });
  const background = request(context(undefined, { call_type: "wake" }), { sdk: "claude_agent" });

  expect(await settlesAtOnce(prepareCallAccounting(foreground, fetch, T))).toBe(true);
  expect(checks).toHaveLength(1);
  required(checks[0])(read());
  await turn();

  await prepareCallAccounting(background, fetch, T + 5 * MINUTE - 1);
  expect(checks).toHaveLength(1);

  const waiting = prepareCallAccounting(background, fetch, T + 5 * MINUTE);
  expect(await settlesAtOnce(waiting)).toBe(false);
  expect(checks).toHaveLength(2);
  required(checks[1])(read());
  await waiting;
});

test("a background agy call waits for agy's limits five minutes old to be read again, while a foreground call never waits", async () => {
  const reads: Array<(account: AgyAccount) => void> = [];
  configureAgyAccount(() => new Promise((resolve) => { reads.push(resolve); }));
  restores.push(() => configureAgyAccount());
  const read: AgyAccount = { signedIn: true, detail: "", limits: [] };
  const foreground = request(context(undefined), { sdk: "agy" });
  const background = request(context(undefined, { call_type: "wake" }), { sdk: "agy" });

  expect(await settlesAtOnce(prepareCallAccounting(foreground, fetch, T))).toBe(true);
  expect(reads).toHaveLength(1);
  required(reads[0])(read);
  await turn();

  await prepareCallAccounting(background, fetch, T + 5 * MINUTE - 1);
  expect(reads).toHaveLength(1);

  const waiting = prepareCallAccounting(background, fetch, T + 5 * MINUTE);
  expect(await settlesAtOnce(waiting)).toBe(false);
  expect(reads).toHaveLength(2);
  required(reads[1])(read);
  await waiting;
});

function fetching(answer: () => Response): { fetchImpl: typeof fetch; fetched: string[] } {
  const fetched: string[] = [];
  const fetchImpl = ((input: string | URL | Request) => {
    fetched.push(input instanceof Request ? input.url : input.toString());
    return Promise.resolve(answer());
  }) as typeof fetch;
  return { fetchImpl, fetched };
}

test("a Claude agent call never looks at the NanoGPT subscription, whatever its provider is called", async () => {
  configureClaudePlanLimits({ home: scratch() });
  setNanoGptSubscriptionCacheDir(scratch());
  const { fetchImpl, fetched } = fetching(() => Response.json({ active: true, state: "active" }));
  await prepareCallAccounting(request(context(undefined), { sdk: "claude_agent", provider_key: "nanogpt" }), fetchImpl, T);
  expect(fetched).toEqual([]);
});

function nanoRequest(): SidecarRequest {
  return request(context(undefined), { sdk: "openai", provider_key: "nanogpt", model: "covered", base_url: "https://nano.example/api/v1", api_key: "nano-key" });
}

function subscription(fetchedAt: number, active: boolean): NanoGptSubscriptionState {
  return { version: 1, fetched_at: new Date(fetchedAt).toISOString(), active, state: active ? "active" : "inactive" };
}

test("a NanoGPT call uses the cached subscription while it is under five minutes old", async () => {
  const cacheDir = scratch();
  setNanoGptSubscriptionCacheDir(cacheDir);
  setNanoGptSubscription(["covered"], undefined);
  await writeNanoGptSubscription(nanoGptSubscriptionPath(cacheDir), subscription(T - MINUTE, true));
  const { fetchImpl, fetched } = fetching(() => Response.json({ active: false, state: "inactive" }));
  await prepareCallAccounting(nanoRequest(), fetchImpl, T);
  expect(fetched).toEqual([]);
  expect(isSubscriptionCall("nanogpt", "covered", T)).toBe(true);
});

test("a NanoGPT call with a stale cached subscription waits for a fresh one, saves it, and fetches again once that one is stale", async () => {
  const cacheDir = scratch();
  const path = nanoGptSubscriptionPath(cacheDir);
  setNanoGptSubscriptionCacheDir(cacheDir);
  setNanoGptSubscription(["covered"], undefined);
  await writeNanoGptSubscription(path, subscription(T - 10 * MINUTE, false));
  const { fetchImpl, fetched } = fetching(() => Response.json({ active: true, state: "active" }));

  await prepareCallAccounting(nanoRequest(), fetchImpl, T);
  expect(fetched).toEqual(["https://nano.example/api/subscription/v1/usage"]);
  expect(isSubscriptionCall("nanogpt", "covered", T)).toBe(true);
  expect(await readNanoGptSubscription(path)).toEqual({ version: 1, fetched_at: "2026-03-18T12:00:00+00:00", active: true, state: "active" });

  await prepareCallAccounting(nanoRequest(), fetchImpl, T + 10 * MINUTE);
  expect(fetched).toHaveLength(2);
});

test("a NanoGPT subscription that can't be fetched leaves the cached one in place and says so once", async () => {
  const cacheDir = scratch();
  const path = nanoGptSubscriptionPath(cacheDir);
  setNanoGptSubscriptionCacheDir(cacheDir);
  setNanoGptSubscription(["covered"], undefined);
  const stale = subscription(T - 10 * MINUTE, true);
  await writeNanoGptSubscription(path, stale);
  const warned = silenced("warn");
  const { fetchImpl } = fetching(() => new Response("down", { status: 500 }));

  await prepareCallAccounting(nanoRequest(), fetchImpl, T);
  expect(await readNanoGptSubscription(path)).toEqual(stale);
  expect(warned().map((line) => line.slice(0, line.indexOf(":", 7)))).toEqual(["shore: could not refresh NanoGPT subscription state"]);
});

test("a tool loop's next round is a tool loop of the same kind, and other calls keep their own kind", () => {
  expect(["message", "tool_loop", "wake", "wake_tool_loop", "keepalive", "subagent"].map(continuationOf)).toEqual([
    "tool_loop", "tool_loop", "wake_tool_loop", "wake_tool_loop", "keepalive", "subagent",
  ]);
  expect(["5m", "1h", "1d", undefined].map(cacheTtlSeconds)).toEqual([300, 3600, undefined, undefined]);
});

test("the call observer hears each call that landed, but not one that failed or was cancelled, nor one with no context", () => {
  const errors = silenced("error");
  const path = ledgerPath();
  const heard: unknown[] = [];
  setCallObserver((ctx, model, callType, _request, used) => { heard.push([ctx.character, model, callType, used.output_tokens]); });
  const ctx = context(path);
  recordGenerate(ctx, request(ctx), response({ finish_reason: "error" }));
  recordGenerate(ctx, request(ctx), response({ finish_reason: "cancelled" }));
  recordGenerate(ctx, request(ctx), response({ usage: usage({ output_tokens: 7 }) }));
  recordGenerate(undefined, request(undefined), response());
  expect(heard).toEqual([["ada", "claude-opus-4-6", "message", 7]]);
  expect(rows(path).map((row) => row.finish_reason)).toEqual(["error", "cancelled", "end_turn"]);
  expect(errors()).toEqual([]);
});

function quietSpawn(): () => unknown[] {
  const spawned = spyOn(Bun, "spawn").mockImplementation((() => ({ unref: () => {} })) as unknown as typeof Bun.spawn);
  restores.push(() => spawned.mockRestore());
  return () => spawned.mock.calls.map((args: unknown[]) => args[0]);
}

const WARM = { cache_read_tokens: 1000 };
const DROPPED = { cache_read_tokens: 100, cache_creation_tokens: 5000 };

test("a cache anomaly on a call with a forensics folder raises a desktop notification naming the character and its cache use", () => {
  const spawned = quietSpawn();
  const path = ledgerPath();
  const quiet = context(path, { character: "bo" });
  recordGenerate(quiet, request(quiet), response({ usage: usage(WARM) }));
  recordGenerate(quiet, request(quiet), response({ usage: usage(DROPPED) }));
  const watched = context(path, { forensics_dir: scratch() });
  recordGenerate(watched, request(watched), response({ usage: usage(WARM) }));
  recordGenerate(watched, request(watched), response({ usage: usage(DROPPED) }));
  expect(rows(path).map((row) => row.cache_anomaly)).toEqual([null, "unexpected_write", null, "unexpected_write"]);
  expect(spawned()).toEqual([
    ["notify-send", "--urgency=normal", "--app-name=shore", "shore: cache unexpected_write", "ada (message)\nread=100 write=5000"],
  ]);
});

test("calls without a ledger are not recorded, so they raise no cache alarm", () => {
  const spawned = quietSpawn();
  const ctx = context(undefined, { forensics_dir: scratch() });
  recordGenerate(ctx, request(ctx), response({ usage: usage(WARM) }));
  recordGenerate(ctx, request(ctx), response({ usage: usage(DROPPED) }));
  expect(spawned()).toEqual([]);
});

test("a call whose ledger can't be opened is refused before it starts, and if it lands anyway it is skipped after one complaint", () => {
  const blocker = join(scratch(), "not-a-folder");
  writeFileSync(blocker, "");
  const path = join(blocker, "shore.db");
  const errors = silenced("error");
  const ctx = context(path);
  expect(() => beginCallAttempt(ctx, request(ctx))).toThrow(`refusing LLM call because the usage ledger is unavailable: ${path}`);
  recordGenerate(ctx, request(ctx), response());
  expect(errors().map((line) => line.startsWith(`shore: cannot open or create ledger at ${path}`))).toEqual([true]);
});

test("a call with no ledger in its context is refused, naming its provider and model", () => {
  expect(() => beginCallAttempt(context(undefined), request(undefined))).toThrow(
    "refusing unaccounted LLM call for anthropic/claude-opus-4-6: request context has no ledger",
  );
  expect(() => beginCallAttempt(undefined, request(undefined, { provider_key: "acme" }))).toThrow(
    "refusing unaccounted LLM call for acme/claude-opus-4-6: request context has no ledger",
  );
});

function landed(ledger: Ledger, spends: Array<[model: string, callType: string, cost: number | null]>): void {
  const insert = ledger.database.query(
    `INSERT INTO calls (ts, character, provider, api_key_name, model, call_type, input_tokens, output_tokens,
       cache_read_tokens, cache_write_tokens, total_ms, ttft_ms, finish_reason, thinking_enabled, total_cost)
     VALUES ('2026-03-18T11:00:00Z', 'ada', 'acme', NULL, ?1, ?2, 10, 5, 0, 0, 100, 10, 'end_turn', 0, ?3)`,
  );
  for (const [model, callType, cost] of spends) insert.run(model, callType, cost);
}

test("an attempt is estimated from the recent calls of its kind, else of its model, and not from unpriced or endless costs", () => {
  setSubscriptionProviders(["acme"]);
  const path = ledgerPath();
  landed(required(ledgerFor(path)), [
    ["m", "message", 1], ["m", "message", 3], ["m", "message", 0], ["m", "message", null], ["m", "wake", 10], ["other", "message", 100],
    ["endless", "message", Number.POSITIVE_INFINITY],
  ]);
  const estimate = (model: string, callType: string): unknown => {
    const ctx = context(path, { call_type: callType });
    const attempt = beginCallAttempt(ctx, request(ctx, { provider_key: "acme", model }));
    return attemptRows(path).find((row) => row.id === attempt.id)?.estimated_cost;
  };
  expect(estimate("m", "message")).toBe(2);
  expect(estimate("m", "tool_loop")).toBeCloseTo(14 / 3, 10);
  expect(estimate("unseen", "message")).toBeNull();
  expect(estimate("endless", "message")).toBeNull();
});

test("a call is billed as it stood when it started, even if its provider stops being a subscription while it runs", async () => {
  setSubscriptionProviders(["acme"]);
  const path = ledgerPath();
  const ctx = context(path);
  const req = request(ctx, { provider_key: "acme", model: "m" });
  const attempt = beginCallAttempt(ctx, req);
  setSubscriptionProviders([]);
  await attempt.pricingReady;
  recordGenerate(ctx, req, response(), attempt);
  recordGenerate(ctx, req, response());
  expect(rows(path).map((row) => row.cost_source)).toEqual(["subscription", "pricing_catalog"]);
});

test("a NanoGPT call reads its subscription before it is priced, so a covered model is billed to the subscription", async () => {
  setSystemTime(new Date(T));
  const catalog = spyOn(globalThis, "fetch").mockImplementation((() => Promise.resolve(Response.json({ data: [] }))) as unknown as typeof fetch);
  restores.push(() => catalog.mockRestore());
  const cacheDir = scratch();
  setNanoGptSubscriptionCacheDir(cacheDir);
  setNanoGptSubscription(["covered"], undefined);
  await writeNanoGptSubscription(nanoGptSubscriptionPath(cacheDir), subscription(T - MINUTE, true));
  const path = ledgerPath();
  const ctx = context(path);
  const req = { ...nanoRequest(), context: ctx };
  const attempt = beginCallAttempt(ctx, req);
  await attempt.pricingReady;
  recordGenerate(ctx, req, response(), attempt);
  expect(rows(path).map((row) => [row.cost_source, row.total_cost])).toEqual([["subscription", 0]]);
});

test("a call records thinking as on for the Claude agent and for agy, or when asked for, with how many thinking blocks were dropped", () => {
  const path = ledgerPath();
  const agent = context(path, { thinking_dropped: 2 });
  recordGenerate(agent, request(agent, { sdk: "claude_agent" }), response());
  const plain = context(path);
  recordGenerate(plain, request(plain), response());
  const thinking = context(path, { thinking_enabled: true });
  recordGenerate(thinking, request(thinking), response());
  recordGenerate(plain, request(plain, { sdk: "agy" }), response());
  expect(rows(path).map((row) => [row.thinking_enabled, row.thinking_dropped])).toEqual([[1, 2], [0, 0], [1, 0], [1, 0]]);
});

test("a failed call records how long it ran and why it failed, or a stock reason when it isn't told", () => {
  setSubscriptionProviders(["acme"]);
  const errors = silenced("error");
  const path = ledgerPath();
  const ctx = context(path);
  const req = request(ctx, { provider_key: "acme", model: "m" });
  recordGenerateError(ctx, req, 1000, () => 1250, beginCallAttempt(ctx, req), new Error("upstream said no"));
  recordGenerateError(ctx, req, 1000, () => 1250, beginCallAttempt(ctx, req));
  recordGenerateError(undefined, req, 0);
  expect(rows(path).map((row) => [row.finish_reason, row.total_ms, row.ttft_ms])).toEqual([["error", 250, 0], ["error", 250, 0]]);
  expect(attemptRows(path).map((row) => [row.status, row.error])).toEqual([["error", "Request failed: upstream said no"], ["error", "provider call failed"]]);
  expect(errors()).toEqual([]);
});

test("a call's cache TTL decides how long its cache counts as warm", () => {
  const path = ledgerPath();
  const call = (character: string, ttl: string, at: number, used: Partial<Usage>): void => {
    setSystemTime(new Date(at));
    const ctx = context(path, { character, cache_ttl: ttl });
    recordGenerate(ctx, request(ctx), response({ usage: usage(used) }));
  };
  const rewrite = { cache_creation_tokens: 1000 };
  call("ada", "5m", T, WARM);
  call("ada", "5m", T + 301_000, rewrite);
  call("bo", "1h", T, WARM);
  call("bo", "1h", T + 1_000_000, rewrite);
  call("cy", "1h", T, WARM);
  call("cy", "1h", T + 3_601_000, rewrite);
  expect(rows(path).map((row) => [row.character, row.cache_ttl, row.cache_anomaly])).toEqual([
    ["ada", "5m", null], ["ada", "5m", null],
    ["bo", "1h", null], ["bo", "1h", "unexpected_write"],
    ["cy", "1h", null], ["cy", "1h", null],
  ]);
});

const text = (chars: number): StreamEvent => ({ type: "text", text: "t".repeat(chars) });
const thinking = (chars: number): StreamEvent => ({ type: "thinking", text: "r".repeat(chars) });
const complete = (finish: string, continuation: boolean, used: Usage = usage()): StreamEvent => ({ type: "call_complete", usage: used, timing: TIMING, finish_reason: finish, continuation });
const done = (finish = "end_turn"): StreamEvent => ({ type: "done", content: "", finish_reason: finish, usage: usage(), timing: TIMING });
const failed = (used: Usage, aborted?: boolean): StreamEvent => ({ type: "error", message: "overloaded", usage: used, timing: TIMING, ...(aborted === undefined ? {} : { aborted }) });

async function* events(...list: StreamEvent[]): AsyncGenerator<StreamEvent> {
  for (const event of list) yield await Promise.resolve(event);
}

async function* breaking(error: unknown, ...list: StreamEvent[]): AsyncGenerator<StreamEvent> {
  for (const event of list) yield await Promise.resolve(event);
  throw error;
}

function abortError(): Error {
  const error = new Error("the call was aborted");
  error.name = "AbortError";
  return error;
}

test("a stream with no call context passes its events through unrecorded", async () => {
  const errors = silenced("error");
  const list = [text(3), done()];
  expect(await collect(recordingStream(undefined, request(undefined), events(...list)))).toEqual(list);
  expect(errors()).toEqual([]);
});

function subscribedStream(callType = "message"): { path: string; ctx: CallContext; req: SidecarRequest } {
  setSubscriptionProviders(["acme"]);
  const path = ledgerPath();
  const ctx = context(path, { call_type: callType });
  return { path, ctx, req: request(ctx, { provider_key: "acme", model: "m" }) };
}

test("each round of a tool loop is recorded against an attempt of its own, the later rounds as tool loops", async () => {
  const { path, ctx, req } = subscribedStream("wake");
  const list = [text(3), complete("tool_use", false, usage({ output_tokens: 3 })), complete("end_turn", true, usage({ output_tokens: 4 })), done()];
  expect(await collect(recordingStream(ctx, req, events(...list), beginCallAttempt(ctx, req)))).toEqual(list);
  expect(rows(path).map((row) => [row.call_type, row.output_tokens, row.finish_reason])).toEqual([["wake", 3, "tool_use"], ["wake_tool_loop", 4, "end_turn"]]);
  expect(attemptRows(path).map((row) => [row.call_type, row.status, row.call_id])).toEqual([["wake", "completed", 1], ["wake_tool_loop", "completed", 2]]);

  await collect(recordingStream(ctx, req, events(complete("tool_use", false), complete("end_turn", true))));
  expect(attemptRows(path)).toHaveLength(2);
  expect(rows(path)).toHaveLength(4);
});

test("a reply the model's safeguards refused is recorded as a refusal with what it said, and doesn't count as a call that landed", async () => {
  const { path, ctx, req } = subscribedStream();
  const heard: string[] = [];
  setCallObserver((_ctx, model) => { heard.push(model); });
  await collect(recordingStream(ctx, req, events({ ...failed(usage()), refused: true } as StreamEvent), beginCallAttempt(ctx, req)));
  expect(rows(path).map((row) => row.finish_reason)).toEqual(["refusal"]);
  expect(attemptRows(path).map((row) => [row.status, row.error])).toEqual([["error", "overloaded"]]);
  expect(heard).toEqual([]);
  await collect(recordingStream(ctx, req, events(done("refusal")), beginCallAttempt(ctx, req)));
  expect(attemptRows(path).map((row) => row.status)).toEqual(["error", "completed"]);
  expect(heard).toEqual(["m"]);
});

test("why the model stopped is recorded whole with the call, however the call ended, and left empty when it gave no reason", async () => {
  const { path, ctx, req } = subscribedStream();
  const why = { type: "refusal", category: "cyber", explanation: "It could enable\ncyber harm.", recommended_model: null };
  const refusals = [{ ...failed(usage()), refused: true }, done("refusal"), complete("refusal", false)].map((event) => ({ ...event, stop_details: why } as StreamEvent));
  for (const event of refusals) await collect(recordingStream(ctx, req, events(event), beginCallAttempt(ctx, req)));
  recordGenerate(ctx, req, response({ finish_reason: "refusal", stop_details: why }));
  await collect(recordingStream(ctx, req, events(done()), beginCallAttempt(ctx, req)));
  recordGenerate(ctx, req, response());
  const kept = rows(path).map((row) => [row.finish_reason, row.stop_details === null ? null : JSON.parse(row.stop_details as string) as unknown]);
  expect(kept).toEqual([["refusal", why], ["refusal", why], ["refusal", why], ["refusal", why], ["end_turn", null], ["end_turn", null]]);
});

test("an error mid-stream is recorded with the usage it reports, or with an estimate from the text and thinking streamed so far", async () => {
  const { path, ctx, req } = subscribedStream();
  await collect(recordingStream(ctx, req, events(text(32), thinking(32), failed(usage({ input_tokens: 40, output_tokens: 0 })))));
  await collect(recordingStream(ctx, req, events(text(32), failed(usage({ input_tokens: 40, output_tokens: 7 })))));
  await collect(recordingStream(ctx, req, events(failed(usage({ input_tokens: 40, output_tokens: 0 })))));
  await collect(recordingStream(ctx, req, events(complete("end_turn", false, usage({ input_tokens: 50 })), failed(usage({ input_tokens: 50, output_tokens: 9 })))));
  expect(rows(path).map((row) => [row.finish_reason, row.input_tokens, row.output_tokens, row.output_tokens_estimated])).toEqual([
    ["error", 40, 20, 1],
    ["error", 40, 7, 0],
    ["error", 40, 0, 0],
    ["end_turn", 50, 5, 0],
    ["error", 0, 0, 0],
  ]);
});

test("an error event that says the call was aborted is recorded as cancelled, and any other as failed", async () => {
  const { path, ctx, req } = subscribedStream();
  await collect(recordingStream(ctx, req, events(text(32), failed(usage({ input_tokens: 40, output_tokens: 0 }), true)), beginCallAttempt(ctx, req)));
  await collect(recordingStream(ctx, req, events(failed(usage({ input_tokens: 40, output_tokens: 0 }), false)), beginCallAttempt(ctx, req)));
  expect(rows(path).map((row) => [row.finish_reason, row.output_tokens, row.output_tokens_estimated])).toEqual([["cancelled", 10, 1], ["error", 0, 0]]);
  expect(attemptRows(path).map((row) => [row.status, row.error])).toEqual([["cancelled", null], ["error", "overloaded"]]);
});

test("a stream that breaks before anything is recorded is recorded as failed, or cancelled when aborted, with the output streamed so far", async () => {
  const { path, ctx, req } = subscribedStream();
  expect(await outcomeOf(collect(recordingStream(ctx, req, breaking(new Error("socket closed"), text(32)))))).toThrow("socket closed");
  expect(await outcomeOf(collect(recordingStream(ctx, req, breaking(abortError()))))).toThrow("the call was aborted");
  expect(rows(path).map((row) => [row.finish_reason, row.output_tokens, row.output_tokens_estimated, row.total_ms, row.ttft_ms])).toEqual([
    ["error", 10, 1, 0, 0],
    ["cancelled", 0, 0, 0, 0],
  ]);
});

test("a stream that breaks after a round finished records nothing more, unless the next round had already begun", async () => {
  const { path, ctx, req } = subscribedStream();
  const broken = new Error("socket closed");
  for (const list of [[complete("end_turn", false)], [done()], [failed(usage())], [complete("tool_use", false)]]) {
    expect(await outcomeOf(collect(recordingStream(ctx, req, breaking(broken, ...list), beginCallAttempt(ctx, req))))).toThrow("socket closed");
  }
  expect(rows(path).map((row) => row.finish_reason)).toEqual(["end_turn", "end_turn", "error", "tool_use", "error"]);
  expect(attemptRows(path).map((row) => row.status)).toEqual(["completed", "completed", "error", "completed", "error"]);
});

test("a stream that ends without finishing is recorded as cancelled, with any output streamed so far", async () => {
  const { path, ctx, req } = subscribedStream();
  await collect(recordingStream(ctx, req, events(text(32))));
  await collect(recordingStream(ctx, req, events()));
  expect(rows(path).map((row) => [row.finish_reason, row.output_tokens, row.output_tokens_estimated, row.total_ms, row.ttft_ms])).toEqual([
    ["cancelled", 10, 1, 0, 0],
    ["cancelled", 0, 0, 0, 0],
  ]);
});

function gatedAttempt(path: string): { attempt: CallAttempt; open: () => void } {
  const ledger = required(ledgerFor(path));
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => { open = resolve; });
  const id = ledger.beginAttempt({ provider: "acme", model: "m", call_type: "message", character: "ada" });
  const pricingReady = gate.then(() => {
    ledger.database.query(
      "INSERT OR REPLACE INTO pricing (model_id, input_per_token, output_per_token, cache_read_per_token, cache_write_per_token, fetched_at) VALUES ('acme/m', 0.001, 0.002, 0, 0, ?1)",
    ).run(new Date().toISOString());
  });
  return { attempt: { ledger, id, subscription: false, pricingReady }, open };
}

test("a stream's call is priced only once its pricing is ready, however the stream ends", async () => {
  setSubscriptionProviders([]);
  const streams = [
    events(complete("end_turn", false)),
    events(done()),
    events(failed(usage())),
    breaking(new Error("socket closed"), text(32)),
    events(text(32)),
  ];
  const priced: unknown[] = [];
  for (const source of streams) {
    const path = ledgerPath();
    const ctx = context(path);
    const { attempt, open } = gatedAttempt(path);
    const run = outcomeOf(collect(recordingStream(ctx, request(ctx, { provider_key: "acme", model: "m" }), source, attempt)));
    await turn();
    open();
    await run;
    priced.push(...rows(path).map((row) => [row.finish_reason, row.total_cost]));
  }
  expect(priced).toEqual([["end_turn", 0.02], ["end_turn", 0.02], ["error", 0.02], ["error", 0.02], ["cancelled", 0.02]]);
});
