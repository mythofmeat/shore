import { describe, expect, test } from "bun:test";

import { EventChannel, genericToolLoopEvents, type ModelCallRetryOptions } from "../src/llm/providers/generic_loop.ts";
import type { ToolPhase } from "../src/tools/execute.ts";
import type { ContentBlock, Role } from "../src/engine/types.ts";
import type { ToolUseEvent } from "../src/engine/tool_loop.ts";
import type {
  SidecarProvider,
  SidecarRequest,
  StreamEvent,
  GenerateResponse,
  Usage,
} from "../src/llm/types.ts";
import { AbortError } from "../src/llm/abort.ts";
import { describeLlmError } from "../src/llm/errors.ts";
import { StreamAccumulator } from "../src/llm/stream.ts";
import { required } from "../src/util/required.ts";
import { collect } from "./support/stream.ts";

type Turn =
  | { kind: "tools"; calls: Array<{ id: string; name: string; input: unknown }> }
  | { kind: "text"; text: string }
  | { kind: "error"; message: string };

const USAGE = { input_tokens: 10, output_tokens: 7, cache_read_tokens: 4, cache_creation_tokens: 0 };

class FakeProvider implements SidecarProvider {
  requests: SidecarRequest[] = [];
  private next = 0;

  constructor(private readonly turns: Turn[]) {}

  async *stream(req: SidecarRequest): AsyncIterable<StreamEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns[this.next++] ?? { kind: "text" as const, text: "(exhausted)" };
    yield { type: "start", model: req.model };
    if (turn.kind === "error") {
      yield { type: "error", message: turn.message, usage: USAGE, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
      return;
    }
    if (turn.kind === "text") yield { type: "text", text: turn.text };
    else for (const call of turn.calls) yield { type: "tool_use", id: call.id, name: call.name, input: call.input };
    yield {
      type: "done",
      content: turn.kind === "text" ? turn.text : "",
      finish_reason: turn.kind === "tools" ? "tool_use" : "end_turn",
      usage: USAGE,
      timing: { total_ms: 5, time_to_first_token_ms: 2 },
    };
  }

  generate(): Promise<GenerateResponse> {
    throw new Error("the loop never calls generate");
  }
}

function fakePhase(output: () => string) {
  const runs: ToolUseEvent[] = [];
  let minted = 0;
  const phase: ToolPhase = {
    messages: [],
    recordTurn: (role: Role, blocks: ContentBlock[]) => {
      minted += 1;
      phase.messages.push({ msg_id: `m_${String(minted)}`, role, content: "", images: [], content_blocks: blocks, timestamp: "2026-01-01T00:00:00-05:00" });
    },
    runTool: async (use: ToolUseEvent): Promise<ContentBlock> => {
      runs.push(use);
      return { type: "tool_result", tool_use_id: use.id, content: output(), is_error: false };
    },
  };
  return { phase, runs };
}

function request(overrides: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk: "deepseek",
    model: "deepseek-chat",
    provider_key: "deepseek",
    api_key: "k",
    messages: [{ role: "user", content: [{ type: "text", text: "read the file" }] }],
    system: [{ text: "you are a character", label: "character" }],
    tools: [{ name: "read", description: "Read a file.", input_schema: { type: "object" } }],
    max_tokens: 1024,
    reasoning_replay: "all",
    ...overrides,
  };
}

type Script = (signal: AbortSignal | undefined) => AsyncIterable<StreamEvent>;

class ScriptedProvider implements SidecarProvider {
  requests: SidecarRequest[] = [];

  constructor(private readonly scripts: Script[]) {}

  stream(req: SidecarRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    this.requests.push(structuredClone(req));
    return required(this.scripts[this.requests.length - 1])(signal);
  }

  generate(): Promise<GenerateResponse> {
    throw new Error("the loop never calls generate");
  }
}

const TIMING = { total_ms: 1, time_to_first_token_ms: 1 };
const FIRST: Usage = { input_tokens: 10, output_tokens: 7, cache_read_tokens: 4, cache_creation_tokens: 2, total_cost_usd: 0.25 };
const SECOND: Usage = { input_tokens: 5, output_tokens: 1, cache_read_tokens: 2, cache_creation_tokens: 1 };

const done = (finish: string, usage: Usage = SECOND, extra: Partial<Extract<StreamEvent, { type: "done" }>> = {}): StreamEvent =>
  ({ type: "done", content: "", finish_reason: finish, usage, timing: TIMING, ...extra });

const replying = (...events: StreamEvent[]): Script => async function* () {
  yield { type: "start", model: "m" };
  yield* events;
};

const turnOf = async (...events: StreamEvent[]) => {
  const out = await collect(genericToolLoopEvents(new ScriptedProvider([replying(...events)]), request({ tools: [] }), fakePhase(() => "").phase));
  return required(out.at(-1));
};

const blocksOf = async (...events: StreamEvent[]) => {
  const last = await turnOf(...events);
  return last.type === "done" ? last.content_blocks : undefined;
};

const settle = () => new Promise<void>((resolve) => { setImmediate(resolve); });

describe("the channel between the loop and its reader", () => {
  const text = (t: string): StreamEvent => ({ type: "text", text: t });

  test("a reader waiting for an event gets it when it is sent, and the sender goes on once it is taken", async () => {
    const channel = new EventChannel();
    const reader = channel.drain()[Symbol.asyncIterator]();
    let got: unknown;
    void reader.next().then((step) => { got = step.value; });
    await settle();
    let taken = false;
    void channel.send(text("a")).then(() => { taken = true; });
    await settle();
    expect(got).toStrictEqual(text("a"));
    expect(taken).toBe(false);
    void reader.next();
    await settle();
    expect(taken).toBe(true);
  });

  test("a send made while the reader holds the last event is the next one read", async () => {
    const channel = new EventChannel();
    const reader = channel.drain()[Symbol.asyncIterator]();
    void channel.send(text("a"));
    expect((await reader.next()).value).toStrictEqual(text("a"));
    void channel.send(text("b"));
    let got: unknown;
    void reader.next().then((step) => { got = step.value; });
    await settle();
    expect(got).toStrictEqual(text("b"));
  });

  test("a reader waiting when the channel closes is let go", async () => {
    const channel = new EventChannel();
    const reader = channel.drain()[Symbol.asyncIterator]();
    let finished: boolean | undefined;
    void reader.next().then((step) => { finished = step.done; });
    await settle();
    channel.close();
    await settle();
    expect(finished).toBe(true);
  });

  test("closing lets go of a send nobody took and drops its event, and a send after closing goes nowhere at once", async () => {
    const channel = new EventChannel();
    let released = false;
    void channel.send(text("a")).then(() => { released = true; });
    channel.close();
    let late = false;
    void channel.send(text("b")).then(() => { late = true; });
    await settle();
    expect([released, late]).toEqual([true, true]);
    expect(await collect(channel.drain())).toStrictEqual([]);
  });
});

test("a loop over a provider that answers at once ends without waiting on anything else", async () => {
  let events: StreamEvent[] | undefined;
  void collect(genericToolLoopEvents(new ScriptedProvider([replying({ type: "text", text: "hi" }, done("end_turn"))]), request({ tools: [] }), fakePhase(() => "").phase)).then((all) => { events = all; });
  await settle();
  expect(events?.at(-1)).toMatchObject({ type: "done", content: "hi" });
});

test.each([false, true])("cancellation prevents a fresh provider call even when the provider ignores abort (before start: %s)", async (beforeStart) => {
  const controller = new AbortController();
  const provider = new FakeProvider([
    { kind: "tools", calls: [{ id: "cancelled-tool", name: "read", input: {} }] },
    { kind: "text", text: "must not start this call" },
  ]);
  const tools = fakePhase(() => { controller.abort(); return "effect already happened"; });
  if (beforeStart) controller.abort();
  const events = await collect(genericToolLoopEvents(provider, request(), tools.phase, controller.signal));
  expect(provider.requests).toHaveLength(beforeStart ? 0 : 1);
  expect(tools.runs).toHaveLength(beforeStart ? 0 : 1);
  expect(events.at(-1)).toMatchObject({ type: "error", aborted: true });
});

describe("driving a tool loop for a non-Anthropic dialect", () => {
  test("each model call gets a fresh retry budget without replaying a completed tool", async () => {
    const provider = new FakeProvider([
      { kind: "error", message: "initial 429" },
      { kind: "error", message: "initial 429 again" },
      { kind: "tools", calls: [{ id: "tu_1", name: "read", input: {} }] },
      { kind: "error", message: "continuation 429" },
      { kind: "text", text: "done" },
    ]);
    const tools = fakePhase(() => "hello");

    const events = await collect(
      genericToolLoopEvents(provider, request(), tools.phase, undefined, Date.now, {
        settings: { maxRetries: 2, backoffBaseMs: 1 },
        sleep: async () => {},
        random: () => 0,
      }),
    );

    expect(provider.requests).toHaveLength(5);
    expect(tools.runs).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "done", content: "done" });
  });
});

test("a call that fails while a tool call is still being written is tried again, and one that had said something isn't", async () => {
  const attempts = async (...before: StreamEvent[]) => {
    const failing = replying(...before, { type: "error", message: "overloaded", usage: FIRST, timing: TIMING });
    const provider = new ScriptedProvider([failing, replying({ type: "text", text: "done" }, done("end_turn"))]);
    const events = await collect(genericToolLoopEvents(provider, request({ tools: [] }), fakePhase(() => "").phase, undefined, Date.now, { settings: { maxRetries: 1, backoffBaseMs: 1 }, sleep: async () => {} }));
    return events.at(-1)?.type;
  };
  expect(await attempts({ type: "tool_input", id: "t1", name: "read", text: "{" })).toBe("done");
  expect(await attempts({ type: "text", text: "Now" }, { type: "tool_input", id: "t1", name: "read", text: "{" })).toBe("error");
});

describe("what a turn is made of", () => {
  test("everything a turn carries is kept, whatever order the provider sends it in, and each call reaches its tool as the provider gave it", async () => {
    const details = [{ type: "reasoning.text", text: "r" }];
    const first = { type: "tool_use", id: "tu_1", name: "read", input: {}, thought_signature: "ts", input_error: "bad json", input_length: 3 } as const;
    const second = { type: "tool_use", id: "tu_2", name: "read", input: { p: 1 } } as const;
    const provider = new ScriptedProvider([
      replying(
        { type: "reasoning_content", reasoning: "rc" },
        { type: "reasoning_details", details },
        { type: "thinking", text: "a" },
        { type: "thinking_signature", signature: "sig" },
        { type: "text", text: "t" },
        { type: "redacted_thinking", data: "xx" },
        first,
        second,
        done("tool_use"),
      ),
      replying({ type: "text", text: "done" }, done("end_turn")),
    ]);
    const tools = fakePhase(() => "ok");
    await collect(genericToolLoopEvents(provider, request(), tools.phase));
    expect(provider.requests[1]?.messages[1]?.content).toStrictEqual([
      { type: "thinking", thinking: "a", signature: "sig", reasoning_details: details, reasoning_content: "rc" },
      { type: "redacted_thinking", data: "xx" },
      { type: "text", text: "t" },
      { type: "tool_use", id: "tu_1", name: "read", input: {}, thought_signature: "ts" },
      { type: "tool_use", id: "tu_2", name: "read", input: { p: 1 } },
    ]);
    expect(tools.runs).toStrictEqual([first, second]);
  });

  test("a thought's pieces are joined, a one-letter thought counts, and a turn with no thought has no thought block", async () => {
    expect(await blocksOf({ type: "thinking", text: "a" }, { type: "thinking", text: "b" }, done("end_turn"))).toStrictEqual([{ type: "thinking", thinking: "ab" }]);
    expect(await blocksOf({ type: "thinking", text: "a" }, done("end_turn"))).toStrictEqual([{ type: "thinking", thinking: "a" }]);
    expect(await blocksOf({ type: "text", text: "a" }, done("end_turn"))).toStrictEqual([{ type: "text", text: "a" }]);
  });

  test("a signature, reasoning details or reasoning content alone still make a thought block", async () => {
    expect(await blocksOf({ type: "thinking_signature", signature: "sig" }, done("end_turn"))).toStrictEqual([{ type: "thinking", thinking: "", signature: "sig" }]);
    expect(await blocksOf({ type: "reasoning_details", details: [] }, done("end_turn"))).toStrictEqual([{ type: "thinking", thinking: "", reasoning_details: [] }]);
    expect(await blocksOf({ type: "reasoning_content", reasoning: "rc" }, done("end_turn"))).toStrictEqual([{ type: "thinking", thinking: "", reasoning_content: "rc" }]);
  });

  test("a signature ends its thought, so a second thought is a block of its own, even after one with no text", async () => {
    const second = [{ type: "thinking", text: "b" }, { type: "thinking_signature", signature: "sig-2" }] as const;
    expect(await blocksOf({ type: "thinking", text: "a" }, { type: "thinking_signature", signature: "sig-1" }, ...second, done("end_turn"))).toStrictEqual([
      { type: "thinking", thinking: "a", signature: "sig-1" },
      { type: "thinking", thinking: "b", signature: "sig-2" },
    ]);
    expect(await blocksOf({ type: "thinking_signature", signature: "sig-1" }, ...second, done("end_turn"))).toStrictEqual([
      { type: "thinking", thinking: "", signature: "sig-1" },
      { type: "thinking", thinking: "b", signature: "sig-2" },
    ]);
  });

  test("a turn that only calls a tool has no text block", async () => {
    const provider = new ScriptedProvider([
      replying({ type: "tool_use", id: "tu_1", name: "read", input: {} }, done("tool_use")),
      replying(done("end_turn")),
    ]);
    await collect(genericToolLoopEvents(provider, request(), fakePhase(() => "ok").phase));
    expect(provider.requests[1]?.messages[1]?.content).toStrictEqual([{ type: "tool_use", id: "tu_1", name: "read", input: {} }]);
  });

  test("the blocks a provider hands over whole are used, unless it hands over none", async () => {
    const whole = [{ type: "text", text: "from the provider" }];
    expect(await blocksOf({ type: "text", text: "a" }, done("end_turn", SECOND, { content_blocks: whole }))).toStrictEqual(whole);
    expect(await blocksOf({ type: "text", text: "a" }, done("end_turn", SECOND, { content_blocks: [] }))).toStrictEqual([{ type: "text", text: "a" }]);
  });

  test("the reply's text is what streamed, or what the provider says at the end when nothing did", async () => {
    expect(await turnOf(done("end_turn", SECOND, { content: "whole" }))).toMatchObject({ content: "whole", content_blocks: [{ type: "text", text: "whole" }] });
    expect(await turnOf({ type: "text", text: "a" }, done("end_turn", SECOND, { content: "b" }))).toMatchObject({ content: "a" });
  });
});

describe("counting and timing a loop", () => {
  test("each call is timed from where the last one ended, the whole loop from its start, and usage and cost add up", async () => {
    let t = 100;
    const now = () => t;
    const provider = new ScriptedProvider([
      async function* () {
        yield { type: "start", model: "m" };
        t = 110;
        yield { type: "thinking_signature", signature: "sig" };
        t = 120;
        yield { type: "text", text: "x" };
        t = 130;
        yield { type: "text", text: "y" };
        yield { type: "tool_use", id: "tu_1", name: "read", input: {} };
        t = 140;
        yield done("tool_use", FIRST);
      },
      async function* () {
        yield { type: "start", model: "m" };
        t = 170;
        yield { type: "text", text: "z" };
        t = 175;
        yield { type: "text", text: "!" };
        t = 200;
        yield done("end_turn", SECOND);
      },
    ]);
    const turns: GenerateResponse[] = [];
    const tools = fakePhase(() => "ok");
    const events = await collect(genericToolLoopEvents(provider, request(), { ...tools.phase, onTurn: (turn) => { turns.push(turn); } }, undefined, now));
    expect(events[0]).toStrictEqual({ type: "start", model: "deepseek-chat" });
    expect(events.filter((e) => e.type === "text")).toStrictEqual([{ type: "text", text: "x" }, { type: "text", text: "y" }, { type: "text", text: "z" }, { type: "text", text: "!" }]);
    expect(events.filter((e) => e.type === "call_complete")).toStrictEqual([
      { type: "call_complete", usage: FIRST, timing: { total_ms: 40, time_to_first_token_ms: 20 }, finish_reason: "tool_use", continuation: false },
      { type: "call_complete", usage: SECOND, timing: { total_ms: 60, time_to_first_token_ms: 30 }, finish_reason: "end_turn", continuation: true },
    ]);
    expect(turns.map((turn) => turn.timing)).toStrictEqual([{ total_ms: 40, time_to_first_token_ms: 20 }, { total_ms: 60, time_to_first_token_ms: 30 }]);
    expect(events.at(-1)).toStrictEqual({
      type: "done",
      content: "xyz!",
      finish_reason: "end_turn",
      content_blocks: [{ type: "text", text: "z!" }],
      usage: { input_tokens: 15, output_tokens: 8, cache_read_tokens: 6, cache_creation_tokens: 3, total_cost_usd: 0.25 },
      context_usage: SECOND,
      timing: { total_ms: 100, time_to_first_token_ms: 20 },
    });
  });

  test("a loop with no visible output is timed to its end, and costs only what was reported", async () => {
    let t = 100;
    const provider = new ScriptedProvider([
      async function* () {
        yield { type: "start", model: "m" };
        t = 110;
        yield { type: "thinking_signature", signature: "sig" };
        t = 150;
        yield done("end_turn", SECOND);
      },
    ]);
    const turns: GenerateResponse[] = [];
    const events = await collect(genericToolLoopEvents(provider, request(), { ...fakePhase(() => "").phase, onTurn: (turn) => { turns.push(turn); } }, undefined, () => t));
    expect(events.find((e) => e.type === "call_complete")).toMatchObject({ timing: { total_ms: 50, time_to_first_token_ms: 50 } });
    expect(turns.map((turn) => turn.timing)).toStrictEqual([{ total_ms: 50, time_to_first_token_ms: 50 }]);
    expect(events.at(-1)).toMatchObject({ type: "done", usage: SECOND, timing: { total_ms: 50, time_to_first_token_ms: 50 } });
    expect(events.at(-1)).not.toHaveProperty("usage.total_cost_usd");
  });
});

describe("how a loop fails", () => {
  const failing = async (script: Script, retry?: ModelCallRetryOptions) => {
    const provider = new ScriptedProvider([script, replying({ type: "text", text: "recovered" }, done("end_turn"))]);
    const events = await collect(genericToolLoopEvents(provider, request({ tools: [] }), fakePhase(() => "").phase, undefined, Date.now, retry));
    return { last: required(events.at(-1)), calls: provider.requests.length };
  };

  test("a provider's error ends the loop with its own message, what it cost, and when to try again", async () => {
    const { last } = await failing(replying({ type: "error", message: "overloaded", usage: FIRST, timing: TIMING, retry_after_ms: 1500 }));
    expect(last).toMatchObject({ type: "error", message: "overloaded", usage: FIRST, retry_after_ms: 1500 });
    expect(last).not.toHaveProperty("aborted");
    expect(last).not.toHaveProperty("timeout");
  });

  test("an error the provider marks as aborted ends the loop as aborted, is not retried, and is told as cancelled once", async () => {
    const { last, calls } = await failing(replying({ type: "error", message: "stopped", usage: SECOND, timing: TIMING, aborted: true }), {
      settings: { maxRetries: 2, backoffBaseMs: 1 },
      sleep: async () => {},
    });
    expect(calls).toBe(1);
    expect(last).toMatchObject({ type: "error", message: "stopped", usage: SECOND, aborted: true });
    const step = new StreamAccumulator().handle(last, false, () => {});
    expect(step).toStrictEqual({ kind: "error", error: { kind: "aborted", message: "stopped" } });
    if (step.kind === "error") expect(describeLlmError(step.error)).toBe("Request cancelled: stopped");
  });

  test("an error that follows the caller's cancellation ends the loop as aborted", async () => {
    const stop = new AbortController();
    const provider = new ScriptedProvider([async function* () {
      yield { type: "start", model: "m" };
      yield { type: "text", text: "a" };
      throw new Error("connection reset");
    }]);
    const events: StreamEvent[] = [];
    for await (const event of genericToolLoopEvents(provider, request({ tools: [] }), fakePhase(() => "").phase, stop.signal)) {
      events.push(event);
      if (event.type === "text") stop.abort();
    }
    expect(events.at(-1)).toMatchObject({ type: "error", message: "connection reset", aborted: true });
  });

  test("a failure the provider throws in shore's own terms is told in shore's words", async () => {
    const { last } = await failing(async function* () {
      yield { type: "start", model: "m" };
      throw { kind: "http_status", status: 400, body: "bad request" };
    });
    expect(last).toMatchObject({ type: "error", message: "HTTP 400: bad request" });
  });

  test("a provider that gives up on its own abort ends the loop as aborted", async () => {
    const { last } = await failing(async function* () {
      yield { type: "start", model: "m" };
      throw new AbortError();
    });
    expect(last).toMatchObject({ type: "error", aborted: true });
  });

  test("a call that times out says so, whether the provider throws a timeout or a stream error marked as one", async () => {
    const timeout = Object.assign(new Error("took too long"), { name: "TimeoutError" });
    const thrown = await failing(async function* () {
      yield { type: "start", model: "m" };
      throw timeout;
    });
    expect(thrown.last).toMatchObject({ type: "error", message: "took too long", timeout: true });
    const marked = await failing(async function* () {
      yield { type: "start", model: "m" };
      throw { kind: "stream_errored", message: "slow", usage: SECOND, timing: TIMING, timeout: true };
    });
    expect(marked.last).toMatchObject({ type: "error", message: "slow", timeout: true });
  });

  test("a call that already showed output is not retried", async () => {
    for (const type of ["text", "thinking"] as const) {
      const { last, calls } = await failing(replying({ type, text: "partial" }, { type: "error", message: "dropped", usage: SECOND, timing: TIMING }), {
        settings: { maxRetries: 2, backoffBaseMs: 1 },
        sleep: async () => {},
      });
      expect([type, calls]).toEqual([type, 1]);
      expect(last).toMatchObject({ type: "error", message: "dropped" });
    }
  });

  test("a stop while it waits to try a call again ends the loop at once, and the call isn't made again", async () => {
    const stop = new AbortController();
    const provider = new ScriptedProvider([replying({ type: "error", message: "overloaded", usage: SECOND, timing: TIMING }), replying({ type: "text", text: "recovered" }, done("end_turn"))]);
    let last: StreamEvent | undefined;
    void collect(genericToolLoopEvents(provider, request({ tools: [] }), fakePhase(() => "").phase, stop.signal, Date.now, {
      settings: { maxRetries: 2, backoffBaseMs: 1 },
      sleep: () => new Promise<void>(() => { setImmediate(() => { stop.abort(); }); }),
    })).then((events) => { last = events.at(-1); });
    await settle();
    expect([provider.requests.length, last]).toEqual([1, undefined]);
    await settle();
    expect(last).toMatchObject({ type: "error", aborted: true });
    expect(provider.requests).toHaveLength(1);
  });

  test("a retry waits as long as the caller's jitter says, and the caller hears of it", async () => {
    const waits: number[] = [];
    const heard: Array<[string, number, number]> = [];
    const { last, calls } = await failing(replying({ type: "error", message: "overloaded", usage: SECOND, timing: TIMING }), {
      settings: { maxRetries: 1, backoffBaseMs: 100 },
      sleep: async (ms) => { waits.push(ms); },
      random: () => 0,
      onRetry: (error, attempt, delayMs) => { heard.push([error.kind, attempt, delayMs]); },
    });
    expect(calls).toBe(2);
    expect(last).toMatchObject({ type: "done", content: "recovered" });
    expect(waits).toEqual([100]);
    expect(heard).toEqual([["stream_errored", 0, 100]]);
  });
});

describe("running a turn's tools", () => {
  const twoRounds = (parallel: boolean | undefined) => {
    const provider = new ScriptedProvider([
      replying({ type: "tool_use", id: "tu_1", name: "read", input: {} }, { type: "tool_use", id: "tu_2", name: "read", input: {} }, done("tool_use")),
      replying({ type: "tool_use", id: "tu_3", name: "read", input: {} }, done("tool_use")),
      replying(done("end_turn")),
    ]);
    let running = 0;
    let most = 0;
    const tools = fakePhase(() => "ok");
    const phase: ToolPhase = {
      ...tools.phase,
      ...(parallel === undefined ? {} : { parallel }),
      runTool: async (use) => {
        running += 1;
        most = Math.max(most, running);
        await Promise.resolve();
        running -= 1;
        return { type: "tool_result", tool_use_id: use.id, content: use.id, is_error: false };
      },
    };
    return { provider, phase, most: () => most };
  };

  test("tools run side by side unless the phase says they must take turns, and each round sends back only its own results", async () => {
    const together = twoRounds(undefined);
    await collect(genericToolLoopEvents(together.provider, request(), together.phase));
    const inTurn = twoRounds(false);
    await collect(genericToolLoopEvents(inTurn.provider, request(), inTurn.phase));
    expect([together.most(), inTurn.most()]).toEqual([2, 1]);
    const ids = (req: SidecarRequest | undefined) => req?.messages.filter((m) => m.role === "user").map((m) => m.content.map((b) => b.type === "tool_result" ? b.tool_use_id : b.type));
    expect(ids(inTurn.provider.requests[2])).toEqual([["text"], ["tu_1", "tu_2"], ["tu_3"]]);
    expect(ids(together.provider.requests[2])).toEqual([["text"], ["tu_1", "tu_2"], ["tu_3"]]);
  });

  test("each call is shown the request first, each turn is recorded, and a tool turn is finished once its results are in", async () => {
    const provider = new ScriptedProvider([
      replying({ type: "tool_use", id: "tu_1", name: "read", input: {} }, done("tool_use")),
      replying({ type: "text", text: "cut" }, done("max_tokens")),
    ]);
    const tools = fakePhase(() => "ok");
    const shown: number[] = [];
    const finished: string[] = [];
    const events = await collect(genericToolLoopEvents(provider, request(), {
      ...tools.phase,
      beforeTurn: (req) => { shown.push(req.messages.length); },
      afterTurn: (turn) => { finished.push(`${turn.finish_reason}:${String(tools.phase.messages.length)}`); },
    }));
    expect(shown).toEqual([1, 3]);
    expect(tools.phase.messages.map((m) => m.role)).toEqual(["assistant", "user"]);
    expect(finished).toEqual(["tool_use:2", "max_tokens:2"]);
    expect(events.at(-1)).toMatchObject({ type: "done", finish_reason: "max_tokens", content: "cut" });
  });

  test("a reply that has gone back to its tools as often as it may is asked once more, for its answer, and a tool it still asks for there isn't run", async () => {
    const asking = (id: string): StreamEvent => ({ type: "tool_use", id, name: "read", input: {} });
    const provider = new ScriptedProvider([
      replying(asking("tu_1"), done("tool_use")),
      replying(asking("tu_2"), done("tool_use")),
      replying({ type: "text", text: "This is what I have." }, asking("tu_3"), done("tool_use")),
    ]);
    const tools = fakePhase(() => "ok");
    const events = await collect(genericToolLoopEvents(provider, request({ max_tool_rounds: 2 }), tools.phase));
    expect(tools.runs.map((run) => run.id)).toEqual(["tu_1", "tu_2"]);
    expect(events.at(-1)).toMatchObject({ type: "done", content: "This is what I have." });
  });

  test("a turn that says it wants tools but names none is finished", async () => {
    const provider = new ScriptedProvider([replying({ type: "text", text: "hm" }, done("tool_use"))]);
    const finished: GenerateResponse[] = [];
    await collect(genericToolLoopEvents(provider, request(), { ...fakePhase(() => "").phase, afterTurn: (turn) => { finished.push(turn); } }));
    expect(finished.map((turn) => [turn.content, turn.finish_reason])).toEqual([["hm", "tool_use"]]);
  });
});

describe("a caller that stops listening", () => {
  test("stops the loop: the provider's call is aborted, and by the time the caller is done the provider has finished", async () => {
    let aborted: boolean | undefined;
    let finished = false;
    const provider = new ScriptedProvider([
      async function* (signal) {
        try {
          yield { type: "start", model: "m" };
          yield { type: "text", text: "a" };
          yield { type: "text", text: "b" };
          yield done("end_turn");
        } finally {
          aborted = signal?.aborted;
          finished = true;
        }
      },
    ]);
    const events = genericToolLoopEvents(provider, request(), fakePhase(() => "").phase)[Symbol.asyncIterator]();
    expect((await events.next()).value).toStrictEqual({ type: "start", model: "deepseek-chat" });
    expect((await events.next()).value).toStrictEqual({ type: "text", text: "a" });
    let finishedFirst: boolean | undefined;
    void events.return?.(undefined).then(() => { finishedFirst = finished; });
    await settle();
    expect(finishedFirst).toBe(true);
    expect(aborted).toBe(true);
  });
});
