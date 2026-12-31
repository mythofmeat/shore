import { afterEach, expect, jest, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { resolveShoreDirs } from "../src/config/dirs.ts";
import { readLearnedContextSizes } from "../src/llm/context_sizes.ts";

import { AcpError } from "../src/llm/acp/client.ts";
import { AbortError } from "../src/llm/abort.ts";
import { AGY_CANCEL_GRACE_MS, AgyProvider, type AgyContextSize } from "../src/llm/providers/agy.ts";
import { AgyConnection, AgyUnavailable } from "../src/llm/providers/agy_connection.ts";
import { agentFile, agyPaths } from "../src/llm/providers/agy_profile.ts";
import { AgyStalled } from "../src/llm/providers/agy_stall.ts";
import { DEFAULT_PROVIDERS } from "../src/llm/providers/table.ts";
import type { SidecarRequest, StreamEvent } from "../src/llm/types.ts";
import { fakeAcp, type FakeAcp, type FakeAcpScript } from "../src/testing/fake_acp_agent.ts";
import { agyOnPath, noAgyRuns, noAgyServe } from "./support/agy.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

afterEach(() => {
  jest.useRealTimers();
});

let folders = 0;

interface Opened {
  fake: FakeAcp;
  provider: AgyProvider;
  connection: AgyConnection;
  root: string;
}

interface Extra {
  logReadEveryMs?: number;
  contextSize?: AgyContextSize;
  stallMs?: number;
}

function open(script: FakeAcpScript = {}, now?: () => number, extra: Extra = {}): Opened {
  folders += 1;
  const root = testTmp(`agy-provider-${String(folders)}`);
  const fake = fakeAcp(script);
  const connection = new AgyConnection({
    agy: agyOnPath, run: noAgyRuns, serve: noAgyServe, start: fake.start, root: () => root, env: () => ({}),
    ...(extra.logReadEveryMs === undefined ? {} : { logReadEveryMs: extra.logReadEveryMs }),
  });
  const provider = new AgyProvider({
    connection, cancelGraceMs: 200, ...(now === undefined ? {} : { now }), ...(extra.contextSize === undefined ? {} : { contextSize: extra.contextSize }),
    ...(extra.stallMs === undefined ? {} : { stallMs: extra.stallMs }),
  });
  return { fake, root, connection, provider };
}

function request(over: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk: "agy",
    model: "gemini-4-hydrogen",
    api_key: "",
    messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    system: [{ text: "You are Ada.", label: "character" }, { text: "Be brief.", label: "style" }],
    max_tokens: 1000,
    reasoning_replay: "none",
    ...over,
  };
}

async function events(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const all: StreamEvent[] = [];
  for await (const event of stream) all.push(event);
  return all;
}

function ticking(...times: number[]): () => number {
  return () => {
    const next = times.shift();
    if (next === undefined) throw new Error("the clock was read more often than expected");
    return next;
  };
}

function sentAfterSessions(fake: FakeAcp): unknown[] {
  return fake.received.filter((message) => message.method !== "initialize" && message.method !== "session/new");
}

const ECHO = { name: "manage_task", args: { Action: "list" }, title: "manage_task", ask: true, output: "none" };

test("a turn writes the system prompt as agy's agent with no tools, sends the messages, and streams thinking summaries and text before the totals", async () => {
  const usage = { inputTokens: 2324, outputTokens: 38, cachedReadTokens: 918, cachedWriteTokens: 7, thoughtTokens: 34, totalTokens: 3280 };
  const { fake, provider, root } = open({
    turns: [{
      steps: [
        { update: { sessionUpdate: "session_info_update", title: "Greeting" } },
        { update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "not the reply" } } },
        { thought: "The user greets me.\n\n" },
        { text: "" },
        { text: "Hi " },
        { thought: "Keep it short.\n\n" },
        { text: "there." },
      ],
      stopReason: "max_tokens",
      usage,
    }],
  }, ticking(100, 130, 190));
  expect(await events(provider.stream(request()))).toEqual([
    { type: "start", model: "gemini-4-hydrogen" },
    { type: "thinking", text: "The user greets me.\n\n" },
    { type: "text", text: "Hi " },
    { type: "thinking", text: "Keep it short.\n\n" },
    { type: "text", text: "there." },
    {
      type: "done",
      content: "Hi there.",
      finish_reason: "max_tokens",
      usage: { input_tokens: 2324, output_tokens: 38, cache_read_tokens: 918, cache_creation_tokens: 7 },
      timing: { total_ms: 90, time_to_first_token_ms: 30 },
    },
  ]);
  expect(fake.sessions).toEqual([{ sessionId: "fake-session-1", cwd: agyPaths(root).cwd, agent: agentFile("You are Ada.\n\nBe brief."), loads: [] }]);
  expect(sentAfterSessions(fake)).toEqual([
    { jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: "fake-session-1", prompt: [{ type: "text", text: "hello" }] } },
  ]);
});

test("a turn with no chunks and no usage counts nothing, its first token is its end, and agy runs it in its own empty folder whatever workspace the character has", async () => {
  const { fake, provider, root } = open({ turns: [{ steps: [], noUsage: true }] }, ticking(100, 160));
  expect(await events(provider.stream(request({ context: { character: "ada", call_type: "message", thinking_enabled: true, workspace_dir: "/home/ada/ws" } })))).toEqual([
    { type: "start", model: "gemini-4-hydrogen" },
    {
      type: "done",
      content: "",
      finish_reason: "end_turn",
      usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 },
      timing: { total_ms: 60, time_to_first_token_ms: 60 },
    },
  ]);
  expect(fake.sessions[0]?.cwd).toBe(agyPaths(root).cwd);
});

test("the model and the thinking level are set on the session only when they differ from what it starts with", async () => {
  const { fake, provider } = open();
  const inThread = (thread: string) => ({ character: "ada", call_type: "message", thinking_enabled: true, thread });
  await events(provider.stream(request({ context: inThread("one") })));
  await events(provider.stream(request({ context: inThread("two"), provider_options: { reasoning_effort: "high" } })));
  expect(sentAfterSessions(fake).map((message) => (message as { method: string }).method)).toEqual(["session/prompt", "session/prompt"]);
  await events(provider.stream(request({ context: inThread("three"), model: "gemini-5-helium", provider_options: { reasoning_effort: "low" } })));
  expect(sentAfterSessions(fake).slice(2)).toEqual([
    { jsonrpc: "2.0", id: 7, method: "session/set_config_option", params: { sessionId: "fake-session-3", configId: "model", value: "gemini-5-helium" } },
    { jsonrpc: "2.0", id: 8, method: "session/set_config_option", params: { sessionId: "fake-session-3", configId: "thought_level", value: "low" } },
    { jsonrpc: "2.0", id: 9, method: "session/prompt", params: { sessionId: "fake-session-3", prompt: [{ type: "text", text: "hello" }] } },
  ]);
});

test("an agy that stops answering while the model is chosen fails the turn as unavailable and is stopped, with no prompt sent", async () => {
  const root = testTmp("agy-provider-silent");
  const fake = fakeAcp({ silent: ["session/set_config_option"] });
  const provider = new AgyProvider({ connection: new AgyConnection({ agy: agyOnPath, run: noAgyRuns, serve: noAgyServe, start: fake.start, root: () => root, env: () => ({}), answerWithinMs: 50 }) });
  const error = await rejectionOf(events(provider.stream(request({ model: "gemini-5-helium" }))));
  expect(error).toBeInstanceOf(AgyUnavailable);
  expect((error as Error).message).toBe(`agy did not answer Shore's session/set_config_option request, so Shore starts it afresh. agy's log is at ${agyPaths(root).log}`);
  expect(fake.kills).toBe(1);
  expect(fake.received.map((message) => message.method)).toEqual(["initialize", "session/new", "session/set_config_option"]);
});

test("a reader slower than agy still gets every chunk, the ones that arrived after the turn ended included", async () => {
  const { provider } = open({ turns: [{ steps: [{ text: "one " }, { text: "two" }] }, { steps: [{ text: "one " }, { text: "two " }, { text: "three" }] }] });
  for (const expected of [["one ", "two"], ["one ", "two ", "three"]]) {
    const texts: string[] = [];
    for await (const event of provider.stream(request())) {
      if (event.type !== "text") continue;
      texts.push(event.text);
      if (texts.length === 1) await Bun.sleep(30);
    }
    expect(texts).toEqual(expected);
  }
});

test("a tool agy asks about is refused with its own refusal option, or as cancelled when it offers none, and agy ends the turn there", async () => {
  const { fake, provider } = open({
    turns: [
      { steps: [{ tool: ECHO }, { text: "never said" }] },
      { steps: [{ tool: { ...ECHO, options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }] } }, { text: "never said" }] },
    ],
  });
  expect((await events(provider.stream(request()))).map((event) => event.type)).toEqual(["start", "done"]);
  expect((await events(provider.stream(request()))).map((event) => event.type)).toEqual(["start", "done"]);
  expect(fake.received.filter((message) => message.method === undefined)).toEqual([
    { jsonrpc: "2.0", id: "1", result: { outcome: { outcome: "selected", optionId: "deny" } } },
    { jsonrpc: "2.0", id: "2", result: { outcome: { outcome: "cancelled" } } },
  ]);
});

test("aborting the turn cancels it in agy and the stream fails as aborted", async () => {
  const { fake, provider } = open({ turns: [{ steps: [{ text: "partial" }, { hold: true }] }] });
  const abort = new AbortController();
  const seen: StreamEvent[] = [];
  const failed = rejectionOf((async () => {
    for await (const event of provider.stream(request(), abort.signal)) {
      seen.push(event);
      if (event.type === "text") abort.abort();
    }
  })());
  expect(await failed).toBeInstanceOf(AbortError);
  expect(seen).toEqual([{ type: "start", model: "gemini-4-hydrogen" }, { type: "text", text: "partial" }]);
  expect(fake.received.filter((message) => message.method === "session/cancel")).toEqual([
    { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "fake-session-1" } },
  ]);
  expect(fake.kills).toBe(0);
});

test("a turn agy does not stop when asked is ended by stopping agy once the grace is over, and still fails as aborted", async () => {
  const { fake, provider } = open({ turns: [{ steps: [{ text: "partial" }, { hold: true }], ignoreCancel: true }] });
  const abort = new AbortController();
  let abortedAt = 0;
  const error = await rejectionOf((async () => {
    for await (const event of provider.stream(request(), abort.signal)) {
      if (event.type !== "text") continue;
      abortedAt = performance.now();
      abort.abort();
    }
  })());
  expect(error).toBeInstanceOf(AbortError);
  expect(performance.now() - abortedAt).toBeGreaterThanOrEqual(150);
  expect(fake.kills).toBe(1);
});

test("a reader that stops reading the stream cancels the turn", async () => {
  const { fake, provider } = open({ turns: [{ steps: [{ text: "partial" }, { hold: true }] }] });
  for await (const event of provider.stream(request())) {
    if (event.type === "text") break;
  }
  await until(() => fake.received.some((message) => message.method === "session/cancel"), "the cancel to be sent");
  expect(fake.kills).toBe(0);
});

test("a reply that is agy's own warning with no usage fails the turn as unavailable, and a reply that only looks like one is a reply", async () => {
  const warning = "⚠ failed to construct executor: unknown component";
  const { provider } = open({
    turns: [
      { steps: [{ text: "⚠ failed to construct " }, { text: "executor: unknown component" }], noUsage: true },
      { steps: [{ text: warning }] },
      { steps: [{ text: "no warning" }], noUsage: true },
    ],
  });
  const error = await rejectionOf(events(provider.stream(request())));
  expect(error).toBeInstanceOf(AgyUnavailable);
  expect((error as Error).message).toBe(`agy could not run the turn: ${warning}`);
  const shown = await events(provider.stream(request()));
  expect(shown.at(-1)).toMatchObject({ type: "done", content: warning });
  expect(shown.filter((event) => event.type === "text")).toEqual([{ type: "text", text: warning }]);
  expect((await events(provider.stream(request()))).at(-1)).toMatchObject({ type: "done", content: "no warning" });
});

test("agy running out of quota fails the turn even when it reports tokens, whatever came before it, and shows none of the warning", async () => {
  const quota = "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 134h58m51s.";
  const { provider } = open({ turns: [{ steps: [{ text: quota }] }, { steps: [{ text: "Let me look." }, { text: `\n${quota}` }] }] });
  for (const before of [[], ["Let me look."]]) {
    const shown: string[] = [];
    const error = await rejectionOf((async () => {
      for await (const event of provider.stream(request())) if (event.type === "text") shown.push(event.text);
    })());
    expect(error).toBeInstanceOf(AgyUnavailable);
    expect((error as Error).message).toBe(`agy could not finish the turn: ${quota}`);
    expect(shown).toEqual(before);
  }
});

test("a turn agy answers with an error fails with that error, and one that can't get a session never sends a prompt", async () => {
  const broken = open({ turns: [{ error: { code: -32603, message: "Internal error" } }] });
  const error = await rejectionOf(events(broken.provider.stream(request())));
  expect(error).toBeInstanceOf(AcpError);
  expect((error as Error).message).toBe("session/prompt: Internal error");
  const signedOut = open({ signedOut: true });
  expect(await rejectionOf(events(signedOut.provider.stream(request())))).toBeInstanceOf(AgyUnavailable);
  expect(sentAfterSessions(signedOut.fake)).toEqual([]);
});

test("a whole reply comes back with its thinking summaries as one block before its text, and each only when there is some", async () => {
  const { provider } = open({
    turns: [
      { steps: [{ thought: "First.\n\n" }, { text: "Hi " }, { thought: "Second.\n\n" }, { text: "there." }], usage: { inputTokens: 5, outputTokens: 2 } },
      { steps: [{ text: "Only text." }] },
      { steps: [{ thought: "Only thinking." }] },
    ],
  }, ticking(100, 130, 190, 200, 210, 220, 300, 310, 320));
  expect(await provider.generate(request())).toEqual({
    content: "Hi there.",
    content_blocks: [{ type: "thinking", thinking: "First.\n\nSecond.\n\n" }, { type: "text", text: "Hi there." }],
    finish_reason: "end_turn",
    usage: { input_tokens: 5, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 },
    timing: { total_ms: 90, time_to_first_token_ms: 30 },
    model: "gemini-4-hydrogen",
  });
  expect((await provider.generate(request())).content_blocks).toEqual([{ type: "text", text: "Only text." }]);
  expect((await provider.generate(request())).content_blocks).toEqual([{ type: "thinking", thinking: "Only thinking." }]);
});

test("a cache keepalive ping is refused without starting agy, since it would be a real turn in the conversation agy holds", async () => {
  const { fake, provider } = open();
  expect(await outcomeOf(provider.generate(request({ context: { character: "ada", call_type: "keepalive", thinking_enabled: true } })))).toThrow(
    "agy holds each conversation itself, so it takes no keepalive ping: one would be a real turn in the conversation",
  );
  expect(fake.started).toEqual([]);
});

test("the daemon's provider table has agy, and a cancelled turn gets ten seconds to stop", () => {
  expect(DEFAULT_PROVIDERS.agy).toBeInstanceOf(AgyProvider);
  expect(AGY_CANCEL_GRACE_MS).toBe(10_000);
});

const NOTICE = "agy's model call failed (no capacity); agy is trying again in 4s";
const START: StreamEvent = { type: "start", model: "gemini-4-hydrogen" };

test("while agy waits to try a model call again the turn says so as a warning, ahead of what agy sends next and without counting as its first token, and stops watching agy's log when it ends", async () => {
  const { provider, connection } = open({ turns: [{ steps: [{ thought: "Hm.\n\n" }, { text: "Hi." }] }] }, ticking(100, 130, 190));
  const unwatch = mock(() => {});
  const watching = spyOn(connection, "watch").mockImplementation((report) => {
    report(NOTICE);
    return unwatch;
  });
  expect(await events(provider.stream(request()))).toEqual([
    START,
    { type: "provider_warning", message: NOTICE },
    { type: "thinking", text: "Hm.\n\n" },
    { type: "text", text: "Hi." },
    {
      type: "done", content: "Hi.", finish_reason: "end_turn",
      usage: { input_tokens: 1355, output_tokens: 54, cache_read_tokens: 0, cache_creation_tokens: 0 },
      timing: { total_ms: 90, time_to_first_token_ms: 30 },
    },
  ]);
  expect(watching).toHaveBeenCalledTimes(1);
  expect(unwatch).toHaveBeenCalledTimes(1);
});

test("a turn that fails stops watching agy's log all the same, and one that never reaches agy never watches it", async () => {
  const failing = open({ turns: [{ error: { code: -32603, message: "Internal error" } }] });
  const unwatch = mock(() => {});
  const watching = spyOn(failing.connection, "watch").mockImplementation(() => unwatch);
  expect(await rejectionOf(events(failing.provider.stream(request())))).toBeInstanceOf(AcpError);
  expect([watching.mock.calls.length, unwatch.mock.calls.length]).toEqual([1, 1]);
  const signedOut = open({ signedOut: true });
  const never = spyOn(signedOut.connection, "watch");
  expect(await rejectionOf(events(signedOut.provider.stream(request())))).toBeInstanceOf(AgyUnavailable);
  expect(never).not.toHaveBeenCalled();
});

test("a line agy writes in its log about trying a model call again reaches the reader of the turn while the turn still waits", async () => {
  const line = "I1207 16:09:57.135611     374 run.go:308] Run: attempt 1 failed (no capacity), retrying in 4s";
  const { provider } = open({ turns: [{ steps: [{ log: line }, { hold: true }] }] }, undefined, { logReadEveryMs: 5 });
  const stop = new AbortController();
  const seen: StreamEvent[] = [];
  const reading = (async () => {
    for await (const event of provider.stream(request(), stop.signal)) {
      seen.push(event);
      if (event.type === "provider_warning") stop.abort();
    }
  })();
  expect(await rejectionOf(reading)).toBeInstanceOf(AbortError);
  expect(seen).toEqual([START, { type: "provider_warning", message: NOTICE }]);
});

test("a turn hands on how much of the context size agy reports for its model agy fills before it compacts, under the name its provider has in Shore, by the last size agy reported, and none when agy reported none", async () => {
  const sizes: unknown[][] = [];
  const contextSize: AgyContextSize = (...reported) => {
    sizes.push(reported);
  };
  const { provider } = open({
    turns: [
      { steps: [{ text: "one" }] },
      { steps: [{ update: { sessionUpdate: "usage_update", used: 12, size: 300_000 } }, { text: "two" }, { update: { sessionUpdate: "session_info_update", title: "Sizes" } }] },
    ],
  }, undefined, { contextSize });
  await events(provider.stream(request()));
  await events(provider.stream(request({ provider_key: "google", model: "gemini-4-neon" })));
  expect(sizes).toStrictEqual([["agy", "gemini-4-hydrogen", 838_860], ["google", "gemini-4-neon", 240_000]]);
  const signedOut = open({ signedOut: true }, undefined, { contextSize });
  await rejectionOf(events(signedOut.provider.stream(request())));
  expect(sizes.slice(2)).toStrictEqual([["agy", "gemini-4-hydrogen", undefined]]);
});

test("left to itself, a provider keeps the context size agy fills before it compacts where Shore reads it for the turns after", async () => {
  const { provider } = open({ turns: [{ steps: [{ text: "hi" }] }] });
  const key = `agy-sizes-${randomUUID()}`;
  await events(provider.stream(request({ provider_key: key })));
  expect(readLearnedContextSizes(resolveShoreDirs().cache, key)).toStrictEqual({ "gemini-4-hydrogen": 838_860 });
});

function cancels(fake: FakeAcp): unknown[] {
  return fake.received.filter((message) => message.method === "session/cancel");
}

async function settle(holds: () => boolean): Promise<void> {
  for (let turn = 0; turn < 100_000 && !holds(); turn += 1) await new Promise<void>((resolve) => { setImmediate(resolve); });
  expect(holds()).toBe(true);
}

test("a turn agy goes silent on is cancelled and agy is stopped once the stall limit passes, its log is kept where the error says, and the next turn starts agy afresh", async () => {
  const { fake, provider, root } = open({ turns: [{ steps: [{ hold: true }] }] }, undefined, { stallMs: 50 });
  const error = await rejectionOf(events(provider.stream(request())));
  expect(error).toBeInstanceOf(AgyStalled);
  const paths = agyPaths(root);
  expect((error as Error).message).toBe(new AgyStalled(50, paths.stalledLog).message);
  expect(cancels(fake)).toEqual([{ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "fake-session-1" } }]);
  expect(fake.kills).toBe(1);
  expect(readFileSync(paths.stalledLog, "utf8")).toContain("fake agy started");
  expect((await events(provider.stream(request()))).at(-1)).toMatchObject({ type: "done", content: "ok" });
  expect(fake.started).toHaveLength(2);
});

test("a turn agy goes silent on ends alone: a reply in another thread is finished on the same agy, which is stopped after it", async () => {
  const more = Promise.withResolvers<void>();
  const { fake, provider } = open({
    turns: [{ steps: [{ hold: true }] }, { steps: [{ text: "Still " }, { pause: more.promise }, { text: "here." }] }],
  }, undefined, { stallMs: 1000 });
  const prompted = (count: number) => (): boolean => fake.received.filter((message) => message.method === "session/prompt").length === count;
  jest.useFakeTimers();
  const silent = rejectionOf(events(provider.stream(request())));
  await settle(prompted(1));
  jest.advanceTimersByTime(500);
  const seen: StreamEvent[] = [];
  const other = (async () => {
    for await (const event of provider.stream(request({ messages: [{ role: "user", content: [{ type: "text", text: "and you?" }] }] }))) seen.push(event);
  })();
  await settle(() => seen.some((event) => event.type === "text"));
  jest.advanceTimersByTime(500);
  expect(await silent).toBeInstanceOf(AgyStalled);
  expect(fake.kills).toBe(0);
  more.resolve();
  await other;
  expect(seen.at(-1)).toMatchObject({ type: "done", content: "Still here." });
  expect(fake.kills).toBe(1);
  expect(fake.started).toHaveLength(1);
});

test("a silent turn agy does not stop when asked is ended by stopping agy once the grace is over, and still fails as stalled", async () => {
  const { fake, provider } = open({ turns: [{ steps: [{ hold: true }], ignoreCancel: true }] }, undefined, { stallMs: 50 });
  expect(await rejectionOf(events(provider.stream(request())))).toBeInstanceOf(AgyStalled);
  expect(fake.kills).toBe(1);
});

test("left to itself, a provider gives agy ten seconds to end a reply the user stopped before it stops agy, and ten minutes of silence before it gives a reply up", async () => {
  const { fake, connection } = open({ turns: [{ steps: [{ hold: true }], ignoreCancel: true }, { steps: [{ hold: true }] }] });
  const provider = new AgyProvider({ connection });
  const prompted = (count: number) => (): boolean => fake.received.filter((message) => message.method === "session/prompt").length === count;
  jest.useFakeTimers();
  const stop = new AbortController();
  const stopped = rejectionOf(events(provider.stream(request(), stop.signal)));
  await settle(prompted(1));
  stop.abort();
  jest.advanceTimersByTime(9_999);
  expect([cancels(fake).length, fake.kills]).toEqual([1, 0]);
  jest.advanceTimersByTime(1);
  expect(fake.kills).toBe(1);
  expect(await stopped).toBeInstanceOf(AbortError);

  const silent = rejectionOf(events(provider.stream(request())));
  await settle(prompted(2));
  jest.advanceTimersByTime(599_999);
  expect(cancels(fake)).toHaveLength(1);
  jest.advanceTimersByTime(1);
  expect(cancels(fake)).toHaveLength(2);
  expect(await silent).toBeInstanceOf(AgyStalled);
  expect(fake.kills).toBe(2);
});

test("each word from agy, a note in its log that it is trying a model call again included, gives the turn the whole stall limit again", async () => {
  const gate = Promise.withResolvers<void>();
  const { fake, provider, connection } = open({ turns: [{ steps: [{ pause: gate.promise }, { text: "Hi." }, { hold: true }] }] }, undefined, { stallMs: 1000 });
  let report: (notice: string) => void = () => {};
  spyOn(connection, "watch").mockImplementation((given) => {
    report = given;
    return () => {};
  });
  jest.useFakeTimers();
  const seen: StreamEvent[] = [];
  const failed = rejectionOf((async () => {
    for await (const event of provider.stream(request())) seen.push(event);
  })());
  await settle(() => fake.received.some((message) => message.method === "session/prompt"));
  jest.advanceTimersByTime(999);
  gate.resolve();
  await settle(() => seen.some((event) => event.type === "text"));
  jest.advanceTimersByTime(999);
  report(NOTICE);
  jest.advanceTimersByTime(999);
  expect(cancels(fake)).toEqual([]);
  jest.advanceTimersByTime(1);
  expect(cancels(fake)).toHaveLength(1);
  expect(await failed).toBeInstanceOf(AgyStalled);
  expect(seen).toEqual([START, { type: "text", text: "Hi." }, { type: "provider_warning", message: NOTICE }]);
});
