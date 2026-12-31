import { describe, expect, test } from "bun:test";
import { getEventListeners } from "node:events";

import { retryToolStream, toolLoopEvents } from "../src/llm/tool_loop.ts";
import type { ModelCallRetryOptions } from "../src/llm/providers/generic_loop.ts";
import type { GenerateResponse, SidecarProvider, SidecarRequest, StreamEvent, ToolLoopOptions } from "../src/llm/types.ts";
import type { ToolPhase } from "../src/tools/execute.ts";
import { until } from "./support/until.ts";

const USAGE = { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 };
const TIMING = { total_ms: 5, time_to_first_token_ms: 2 };
const busy = (): Error => Object.assign(new Error("busy"), { status: 503 });
const DONE: StreamEvent = { type: "done", content: "hi", finish_reason: "end_turn", usage: USAGE, timing: TIMING };

function phase(over: Partial<ToolPhase> = {}): ToolPhase {
  return { messages: [], runTool: (use) => Promise.resolve({ type: "tool_result", tool_use_id: use.id, content: "ran" }), recordTurn: () => {}, ...over };
}

async function drained(events: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  let finished = false;
  const reading = (async () => {
    for await (const event of events) out.push(event);
  })().finally(() => { finished = true; });
  await until(() => finished, "the stream to end", 2000);
  await reading;
  return out;
}

function retrying(over: Partial<ModelCallRetryOptions> = {}): ModelCallRetryOptions {
  return { settings: { maxRetries: 1, backoffBaseMs: 0 }, sleep: () => Promise.resolve(), ...over };
}

const types = (events: StreamEvent[]): string[] => events.map((event) => event.type);

describe("which loop runs a tool call", () => {
  const plain = (): SidecarProvider & { native: Array<ToolLoopOptions | undefined> } => {
    const native: Array<ToolLoopOptions | undefined> = [];
    return {
      native,
      generate: () => Promise.reject(new Error("not used")),
      stream: async function* () {
        yield { type: "start", model: "m" };
        yield { type: "text", text: "hi" };
        yield DONE;
      },
      streamWithTools: async function* (_req, _tools, _signal, options) {
        native.push(options);
        yield { type: "start", model: "m" };
        yield { type: "text", text: "native" };
        yield { ...DONE, content: "native" };
      },
    };
  };
  const request = (tools?: SidecarRequest["tools"]): SidecarRequest => ({
    sdk: "anthropic", model: "m", api_key: "k", max_tokens: 64, reasoning_replay: "all",
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    ...(tools === undefined ? {} : { tools }),
  });
  const look = { name: "look", description: "look around", input_schema: { type: "object" } };

  test("a request with tools goes to the provider's own loop, with the retry it was given and only that", async () => {
    const provider = plain();
    const retry = retrying();
    expect(types(await drained(toolLoopEvents(provider, request([look]), phase(), undefined, retry, { capBehavior: "stop_after_dispatch" })))).toEqual(["start", "text", "done"]);
    await drained(toolLoopEvents(provider, request([look]), phase()));
    expect(provider.native[0]).toEqual({ capBehavior: "stop_after_dispatch", retry });
    expect(provider.native[1]).toStrictEqual({});
  });

  test("a request without tools, or with none listed, runs the shared loop even when the provider has its own", async () => {
    const provider = plain();
    const out = await drained(toolLoopEvents(provider, request(), phase()));
    await drained(toolLoopEvents(provider, request([]), phase()));
    expect(provider.native).toEqual([]);
    expect(out.find((event) => event.type === "text")).toEqual({ type: "text", text: "hi" });
  });
});

describe("retrying a provider's own tool loop", () => {
  function starting(attempts: Array<(tools: ToolPhase, signal: AbortSignal) => AsyncIterable<StreamEvent>>) {
    const signals: AbortSignal[] = [];
    let calls = 0;
    const start = (tools: ToolPhase, signal: AbortSignal): AsyncIterable<StreamEvent> => {
      signals.push(signal);
      const attempt = attempts[Math.min(calls, attempts.length - 1)];
      calls += 1;
      if (attempt === undefined) throw new Error("no attempt scripted");
      return attempt(tools, signal);
    };
    return { start, signals, calls: () => calls };
  }

  const replying = async function* (): AsyncIterable<StreamEvent> {
    yield { type: "start", model: "m" };
    yield { type: "text", text: "hi" };
    yield DONE;
  };

  test("without retry settings the loop runs once and passes its events on", async () => {
    const run = starting([replying]);
    expect(types(await drained(retryToolStream(run.start, phase(), undefined, undefined)))).toEqual(["start", "text", "done"]);
    expect(run.calls()).toBe(1);
  });

  test("a failure before anything is shown is retried, waiting as the settings say and announcing it", async () => {
    const waits: number[] = [];
    const announced: unknown[] = [];
    const refusal = busy();
    const run = starting([
      async function* () {
        yield { type: "start", model: "m" };
        yield { type: "provider_warning", message: "slow" };
        yield { type: "ping" };
        throw refusal;
      },
      replying,
    ]);
    const retry = retrying({
      settings: { maxRetries: 1, backoffBaseMs: 100 },
      sleep: (ms) => { waits.push(ms); return Promise.resolve(); },
      random: () => 0,
      onRetry: (error, attempt, delay) => announced.push([error, attempt, delay]),
    });
    const out = await drained(retryToolStream(run.start, phase(), undefined, retry));
    expect(run.calls()).toBe(2);
    expect(types(out)).toEqual(["start", "provider_warning", "ping", "start", "text", "done"]);
    expect(waits).toEqual([100]);
    expect(announced).toEqual([[refusal, 0, 100]]);
  });

  test("a failure after text, a turn, a tool run or a run of the harness's own tool is not retried, and the turn and tools still reach the caller's phase", async () => {
    const turns: unknown[] = [];
    const ran: string[] = [];
    const began: string[] = [];
    const turn = { content: "", content_blocks: [], finish_reason: "tool_use", usage: USAGE, timing: TIMING, model: "m" } satisfies GenerateResponse;
    const failures: Array<(tools: ToolPhase) => AsyncIterable<StreamEvent>> = [
      async function* () {
        yield { type: "text", text: "partial" };
        throw busy();
      },
      async function* (tools) {
        await tools.onTurn?.(turn);
        if (turns.length > 5) yield { type: "ping" };
        throw busy();
      },
      async function* (tools) {
        expect(await tools.runTool({ id: "t1", name: "look", input: {} })).toEqual({ type: "tool_result", tool_use_id: "t1", content: "ran" });
        if (ran.length > 5) yield { type: "ping" };
        throw busy();
      },
      async function* (tools) {
        expect(await tools.native?.begin({ id: "t2", name: "bash", input: {} })).toEqual({ refused: "no" });
        if (began.length > 5) yield { type: "ping" };
        throw busy();
      },
    ];
    const tools = phase({
      onTurn: (seen) => { turns.push(seen); },
      runTool: (use) => { ran.push(use.id); return Promise.resolve({ type: "tool_result", tool_use_id: use.id, content: "ran" }); },
      native: { shell: () => Promise.resolve({ env: {}, close: () => {} }), begin: (use) => { began.push(use.id); return Promise.resolve({ refused: "no" }); } },
    });
    for (const failure of failures) {
      const run = starting([failure, replying]);
      const out = await drained(retryToolStream(run.start, tools, undefined, retrying()));
      expect(run.calls()).toBe(1);
      expect(out.at(-1)).toMatchObject({ type: "error", message: "HTTP 503: busy" });
    }
    expect(turns).toEqual([turn]);
    expect(ran).toEqual(["t1"]);
    expect(began).toEqual(["t2"]);
  });

  test("an error the loop reports is passed on as it was, and when the retries run out the last failure is the one reported", async () => {
    const reported: StreamEvent = { type: "error", message: "overloaded", usage: USAGE, timing: TIMING };
    const once = starting([async function* () {
      yield { type: "start", model: "m" };
      yield reported;
    }]);
    expect((await drained(retryToolStream(once.start, phase(), undefined, undefined))).at(-1)).toBe(reported);

    const twice = starting([
      async function* () {
        yield reported;
      },
      async function* () {
        if (twice.calls() > 5) yield { type: "ping" };
        throw new Error("socket closed");
      },
    ]);
    const out = await drained(retryToolStream(twice.start, phase(), undefined, retrying()));
    expect(twice.calls()).toBe(2);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: "error", message: "socket closed", usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 } });
    const timing = (out[0] as Extract<StreamEvent, { type: "error" }>).timing;
    expect(timing.time_to_first_token_ms).toBe(0);
    expect(timing.total_ms).toBeGreaterThanOrEqual(0);
    expect(timing.total_ms).toBeLessThan(60_000);
  });

  test("a stop the caller already made reaches the loop at once, one made later reaches it then, and the caller's signal is let go", async () => {
    const stopped = new AbortController();
    stopped.abort();
    const stoppedAtStart: boolean[] = [];
    const early = starting([async function* (_tools, signal) {
      stoppedAtStart.push(signal.aborted);
      yield* replying();
    }]);
    await drained(retryToolStream(early.start, phase(), stopped.signal, undefined));
    expect(stoppedAtStart).toEqual([true]);

    const later = new AbortController();
    const mid = starting([replying]);
    const events = retryToolStream(mid.start, phase(), later.signal, undefined)[Symbol.asyncIterator]();
    expect((await events.next()).value).toEqual({ type: "start", model: "m" });
    expect(getEventListeners(later.signal, "abort")).toHaveLength(1);
    later.abort();
    expect(mid.signals[0]?.aborted).toBe(true);
    expect(getEventListeners(later.signal, "abort")).toHaveLength(0);
    const rest: StreamEvent[] = [];
    for (let next = await events.next(); next.done !== true; next = await events.next()) rest.push(next.value);
    expect(types(rest)).toEqual(["text", "done"]);

    const kept = new AbortController();
    const whole = starting([replying]);
    await drained(retryToolStream(whole.start, phase(), kept.signal, undefined));
    expect(getEventListeners(kept.signal, "abort")).toHaveLength(0);
  });

  test("a stop while it waits to try again ends the wait at once, and the loop isn't started again", async () => {
    const stop = new AbortController();
    const run = starting([async function* () {
      yield { type: "start", model: "m" };
      throw busy();
    }, replying]);
    const out = await drained(retryToolStream(run.start, phase(), stop.signal, retrying({
      sleep: () => new Promise<void>(() => { setImmediate(() => { stop.abort(); }); }),
    })));
    expect(run.calls()).toBe(1);
    expect(types(out)).toEqual(["start", "error"]);
    expect(out.at(-1)).toMatchObject({ aborted: true });
  });

  test("a caller that stops reading stops the loop, and waits for it to wind down", async () => {
    let wound = false;
    const run = starting([async function* () {
      try {
        yield { type: "start", model: "m" };
        yield { type: "text", text: "one" };
        yield { type: "text", text: "two" };
      } finally {
        await new Promise((resolve) => { setImmediate(resolve); });
        wound = true;
      }
    }]);
    let finished = false;
    const reading = (async () => {
      for await (const event of retryToolStream(run.start, phase(), undefined, undefined)) {
        if (event.type === "start") break;
      }
      return wound;
    })().finally(() => { finished = true; });
    await until(() => finished, "the reader to stop", 2000);
    expect(await reading).toBe(true);
    expect(run.signals[0]?.aborted).toBe(true);
  });
});
