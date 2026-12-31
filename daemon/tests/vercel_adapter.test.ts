import { required } from "../src/util/required.ts";

import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { Texts } from "../src/texts/texts.ts";
import { generateText, type LanguageModel } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import type { LanguageModelV3CallOptions, LanguageModelV3GenerateResult } from "@ai-sdk/provider";

import { isAbortError } from "../src/llm/abort.ts";
import { buildCall, turnToVercel, VercelProvider } from "../src/llm/providers/vercel.ts";
import type { SidecarRequest, StreamEvent, TurnMessage } from "../src/llm/types.ts";
import { rejectionOf } from "./support/outcome.ts";
import { collect } from "./support/stream.ts";
import { ONE_PIXEL_GIF } from "./support/test_images.ts";

describe("turnToVercel", () => {
  const names = new Map<string, string>([["tc_1", "search"]]);
  const conv = (t: TurnMessage) => turnToVercel(t, names);

  test("tool_result with unknown tool_use_id throws (no empty toolName)", () => {
    expect(() =>
      conv({
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "tc_missing", content: "result" }],
      }),
    ).toThrow(/unknown tool_use_id: tc_missing/);
  });
});

describe("buildCall against the ai SDK's own prompt validation", () => {
  const conversation: SidecarRequest = {
    sdk: "moonshot",
    model: "kimi-k2-thinking",
    api_key: "sk-test",
    system: [{ type: "text", text: "You are Frank." }],
    messages: [
      { role: "user", content: [{ type: "text", text: "hi" }] },
      { role: "assistant", content: [{ type: "text", text: "hello" }] },
      { role: "system", content: [{ type: "text", text: "be brief" }] },
      { role: "user", content: [{ type: "text", text: "how are you" }] },
    ],
    max_tokens: 1024,
    reasoning_replay: "all",
  } as unknown as SidecarRequest;

  async function promptSeenByProvider(sidecarRequest: SidecarRequest): Promise<unknown> {
    let seen: unknown;
    const model = new MockLanguageModelV3({
      doGenerate: async (
        options: LanguageModelV3CallOptions,
      ): Promise<LanguageModelV3GenerateResult> => {
        seen = options.prompt;
        return {
          finishReason: { unified: "stop", raw: "stop" },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          content: [{ type: "text", text: "ok" }],
          warnings: [],
        };
      },
    });
    const call = buildCall(sidecarRequest);
    await generateText({ ...call, model: model as unknown as LanguageModel });
    return seen;
  }

  test("the character's system prompt travels as instructions, not a message", () => {
    const call = buildCall(conversation);
    expect(call.instructions).toBe("You are Frank.");
    expect(call.messages?.map((m) => m.role)).toEqual(["user", "assistant", "system", "user"]);
  });

  test("generateText accepts the call: system prompt first, inline note in place", async () => {
    expect(await promptSeenByProvider(conversation)).toEqual([
      { role: "system", content: "You are Frank." },
      { role: "user", content: [{ type: "text", text: "hi" }] },
      { role: "assistant", content: [{ type: "text", text: "hello" }] },
      { role: "system", content: "be brief" },
      { role: "user", content: [{ type: "text", text: "how are you" }] },
    ]);
  });

  test("a request with no system prompt still validates", async () => {
    const { system: _system, ...rest } = conversation;
    const bare: SidecarRequest = { ...rest, messages: [required(conversation.messages[0])] };
    expect(await promptSeenByProvider(bare)).toEqual([
      { role: "user", content: [{ type: "text", text: "hi" }] },
    ]);
  });
});

describe("turns as the ai SDK takes them", () => {
  const names = new Map<string, string>([["tc_1", "search"], ["tc_2", "look"]]);
  const details = [{ type: "reasoning.text", text: "x" }];
  const gif = { type: "base64" as const, media_type: "image/gif", data: ONE_PIXEL_GIF };
  const tiff = { ...gif, media_type: "image/tiff" };

  test("an assistant turn sends its thought, unless OpenRouter carries it, then its text and calls", () => {
    const turn: TurnMessage = { role: "assistant", content: [
      { type: "thinking", thinking: "p" },
      { type: "text", text: "answer" },
      { type: "tool_use", id: "tc_1", name: "search", input: { q: "x" } },
    ] };
    const call = { type: "tool-call" as const, toolCallId: "tc_1", toolName: "search", input: { q: "x" } };
    expect(turnToVercel(turn, names, "moonshot")).toStrictEqual([{ role: "assistant", content: [{ type: "reasoning", text: "p" }, { type: "text", text: "answer" }, call] }]);
    expect(turnToVercel(turn, names, "openrouter")).toStrictEqual([{ role: "assistant", content: [{ type: "text", text: "answer" }, call] }]);
  });

  test("an empty thought sends nothing, and a turn left empty is dropped unless OpenRouter has reasoning details for it", () => {
    const empty: TurnMessage = { role: "assistant", content: [{ type: "thinking", thinking: "" }] };
    const carried: TurnMessage = { role: "assistant", content: [{ type: "thinking", thinking: "", reasoning_details: details }] };
    expect(turnToVercel(empty, names, "moonshot")).toStrictEqual([]);
    expect(turnToVercel(empty, names, "openrouter")).toStrictEqual([]);
    expect(turnToVercel(carried, names, "moonshot")).toStrictEqual([]);
    expect(turnToVercel(carried, names, "openrouter")).toStrictEqual([{ role: "assistant", content: [], providerOptions: { openrouter: { reasoning_details: details } } }]);
  });

  test("reasoning details ride along only to OpenRouter, and only when there are some", () => {
    const turn: TurnMessage = { role: "assistant", content: [{ type: "thinking", thinking: "plan", reasoning_details: details }, { type: "text", text: "hi" }] };
    expect(turnToVercel(turn, names, "moonshot")).toStrictEqual([{ role: "assistant", content: [{ type: "reasoning", text: "plan" }, { type: "text", text: "hi" }] }]);
    expect(turnToVercel(turn, names, "openrouter")).toStrictEqual([{ role: "assistant", content: [{ type: "text", text: "hi" }], providerOptions: { openrouter: { reasoning_details: details } } }]);
    expect(turnToVercel({ role: "assistant", content: [{ type: "text", text: "hi" }] }, names, "openrouter")).toStrictEqual([{ role: "assistant", content: [{ type: "text", text: "hi" }] }]);
  });

  test("each tool's sound and video follow the results as files, each under a label, as do those in a message", () => {
    const media = (media_type: string) => ({ type: "media" as const, source: { type: "base64" as const, media_type, data: "T2dn" } });
    const turn: TurnMessage = { role: "user", content: [
      { type: "tool_result", tool_use_id: "tc_1", content: [{ type: "text", text: "heard" }, media("audio/ogg")] },
      { type: "tool_result", tool_use_id: "tc_2", content: [media("video/mp4")] },
      media("audio/wav"),
    ] };
    expect(turnToVercel(turn, names)).toStrictEqual([
      { role: "tool", content: [
        { type: "tool-result", toolCallId: "tc_1", toolName: "search", output: { type: "text", value: "heard" } },
        { type: "tool-result", toolCallId: "tc_2", toolName: "look", output: { type: "text", value: "" } },
      ] },
      { role: "user", content: [
        { type: "text", text: "Audio from tool search (tool_call_id: tc_1):" },
        { type: "file", data: "T2dn", mediaType: "audio/ogg" },
        { type: "text", text: "Video from tool look (tool_call_id: tc_2):" },
        { type: "file", data: "T2dn", mediaType: "video/mp4" },
        { type: "file", data: "T2dn", mediaType: "audio/wav" },
      ] },
    ]);
    const unnamed = new Map([...names, ["tc_3", "read"]]);
    expect(turnToVercel({ role: "user", content: [{ type: "tool_result", tool_use_id: "tc_3", content: [media("audio/ogg")] }] }, unnamed, "openrouter", Texts.from({ media_from_tool: "" }))[1]).toStrictEqual(
      { role: "user", content: [{ type: "file", data: "T2dn", mediaType: "audio/ogg" }] },
    );
  });

  test("each tool's pictures follow the results under a header, and a picture that can't go becomes a notice", () => {
    const turn: TurnMessage = { role: "user", content: [
      { type: "tool_result", tool_use_id: "tc_1", content: [{ type: "text", text: "found" }, { type: "image", source: gif }] },
      { type: "tool_result", tool_use_id: "tc_2", content: [{ type: "image", source: tiff }] },
      { type: "text", text: "and this" },
      { type: "image", source: gif },
      { type: "image", source: tiff },
    ] };
    expect(turnToVercel(turn, names)).toStrictEqual([
      { role: "tool", content: [
        { type: "tool-result", toolCallId: "tc_1", toolName: "search", output: { type: "text", value: "found" } },
        { type: "tool-result", toolCallId: "tc_2", toolName: "look", output: { type: "text", value: "" } },
      ] },
      { role: "user", content: [
        { type: "text", text: "Images from tool search (tool_call_id: tc_1):" },
        { type: "image", image: ONE_PIXEL_GIF, mediaType: "image/gif" },
        { type: "text", text: "Images from tool look (tool_call_id: tc_2):" },
        { type: "text", text: "[image omitted: a tool result image: image/tiff is not a supported format]" },
        { type: "text", text: "and this" },
        { type: "image", image: ONE_PIXEL_GIF, mediaType: "image/gif" },
        { type: "text", text: "[image omitted: an attached image: image/tiff is not a supported format]" },
      ] },
    ]);
  });

  test("a result finds the name of the call an earlier turn made", () => {
    const call = buildCall({ sdk: "moonshot", model: "kimi-k2-thinking", api_key: "sk-test", max_tokens: 1024, reasoning_replay: "all", messages: [
      { role: "user", content: [{ type: "text", text: "find it" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "tc_9", name: "search", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "tc_9", content: "found" }] },
    ] });
    expect(call.messages?.at(-1)).toStrictEqual({ role: "tool", content: [{ type: "tool-result", toolCallId: "tc_9", toolName: "search", output: { type: "text", value: "found" } }] });
  });
});

interface Sent {
  readonly url: string;
  readonly body: Record<string, unknown>;
}

const T0 = 1_700_000_000_000;
const CLOSED_PORT = "http://127.0.0.1:9/v1";
const USAGE = { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13, prompt_tokens_details: { cached_tokens: 4, cache_write_tokens: 2 } };
const COUNTED = { input_tokens: 4, output_tokens: 3, cache_read_tokens: 4, cache_creation_tokens: 2 };
const NOTHING_COUNTED = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };
const SEARCH = { name: "search", description: "look it up", input_schema: { type: "object" } };
const encoder = new TextEncoder();

const at = (ms: number): void => {
  setSystemTime(new Date(T0 + ms));
};

const chunk = (delta: Record<string, unknown>, finish: string | null = null, usage?: Record<string, unknown>) => ({
  id: "r1", object: "chat.completion.chunk", created: 0, model: "m",
  choices: [{ index: 0, delta, finish_reason: finish }],
  ...(usage === undefined ? {} : { usage }),
});

const toolCall = (id: string, args: string) => chunk({ tool_calls: [{ index: 0, id, type: "function", function: { name: "search", arguments: args } }] });

const sse = (...chunks: readonly unknown[]): Response =>
  new Response(`${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });

const completion = (message: Record<string, unknown>, finish: string, usage: Record<string, unknown> = USAGE): Response =>
  Response.json({ id: "r1", object: "chat.completion", created: 0, model: "m", choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finish }], usage });

const refusal = (): Response => Response.json({ error: { message: "slow down" } }, { status: 429, headers: { "retry-after-ms": "0" } });

function fakeProvider(...replies: ReadonlyArray<() => Response>) {
  const sent: Sent[] = [];
  const fetcher = async (url: string, init?: RequestInit): Promise<Response> => {
    init?.signal?.throwIfAborted();
    const body = init?.body;
    sent.push({ url, body: JSON.parse(typeof body === "string" ? body : "null") as Record<string, unknown> });
    return required(replies[Math.min(sent.length, replies.length) - 1])();
  };
  return { vercel: new VercelProvider(fetcher as unknown as typeof fetch), sent };
}

function heldReply() {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } });
  const write = (text: string) => required(controller).enqueue(encoder.encode(text));
  return {
    reply: () => new Response(body, { headers: { "content-type": "text/event-stream" } }),
    send: (data: unknown) => write(`data: ${JSON.stringify(data)}\n\n`),
    end: () => {
      write("data: [DONE]\n\n");
      required(controller).close();
    },
  };
}

async function next(events: AsyncIterator<StreamEvent>): Promise<StreamEvent | undefined> {
  const step = await events.next();
  return step.done === true ? undefined : step.value;
}

async function remaining(events: AsyncIterator<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for (let event = await next(events); event !== undefined; event = await next(events)) out.push(event);
  return out;
}

function ask(overrides: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk: "moonshot",
    model: "kimi-k2",
    api_key: "sk-test",
    base_url: CLOSED_PORT,
    max_tokens: 64,
    reasoning_replay: "all",
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    ...overrides,
  };
}

describe("a call through the ai SDK, with the provider stood in for at the fetch", () => {
  beforeEach(() => {
    at(0);
  });
  afterEach(() => {
    setSystemTime();
  });

  test("each SDK goes to its own endpoint unless the character names one, always through the fetch it was given", async () => {
    const reply = () => sse(chunk({ content: "ok" }, "stop", USAGE));
    const named = fakeProvider(reply);
    await collect(named.vercel.stream(ask()));
    expect(named.sent.map((s) => s.url)).toEqual([`${CLOSED_PORT}/chat/completions`]);
    const defaults = fakeProvider(reply);
    for (const sdk of ["moonshot", "deepseek", "openrouter"] as const) {
      const { base_url: _named, ...unnamed } = ask({ sdk });
      await collect(defaults.vercel.stream(unnamed));
    }
    expect(defaults.sent.map((s) => s.url)).toEqual([
      "https://api.moonshot.ai/v1/chat/completions",
      "https://api.deepseek.com/chat/completions",
      "https://openrouter.ai/api/v1/chat/completions",
    ]);
  });

  test("only the sampling settings and tools asked for are sent, and pictures go within the provider's limits", async () => {
    const picture: SidecarRequest["messages"] = [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/gif", data: ONE_PIXEL_GIF } }, { type: "text", text: "what is it" }] }];
    const streamed = fakeProvider(() => sse(chunk({ content: "ok" }, "stop", USAGE)));
    await collect(streamed.vercel.stream(ask({ temperature: 0.3, top_p: 0.8, tools: [SEARCH], messages: picture })));
    await collect(streamed.vercel.stream(ask()));
    const whole = fakeProvider(() => completion({ content: "ok" }, "stop"));
    await whole.vercel.generate(ask({ messages: picture }));
    const [tuned, plain] = streamed.sent;
    expect(tuned?.body).toMatchObject({ temperature: 0.3, top_p: 0.8, tools: [{ type: "function", function: { name: "search", description: "look it up", parameters: { type: "object" } } }] });
    for (const key of ["temperature", "top_p", "tools"]) expect(plain?.body).not.toHaveProperty(key);
    for (const sent of [tuned, whole.sent[0]]) {
      const wire = JSON.stringify(sent?.body["messages"]);
      expect(wire).toContain("data:image/png;base64,");
      expect(wire).not.toContain("image/gif");
    }
  });

  test("a refusal fails the call at once, since shore does its own retrying", async () => {
    const streamed = fakeProvider(refusal, () => sse(chunk({ content: "late" }, "stop", USAGE)));
    expect(String(await rejectionOf(collect(streamed.vercel.stream(ask()))))).toContain("slow down");
    const whole = fakeProvider(refusal, () => completion({ content: "late" }, "stop"));
    expect(String(await rejectionOf(whole.vercel.generate(ask())))).toContain("slow down");
    expect([streamed.sent.length, whole.sent.length]).toEqual([1, 1]);
  });

  test("a call stopped before it starts fails as aborted, streamed or whole, with nothing passed on", async () => {
    const stopped = new AbortController();
    stopped.abort();
    const provider = fakeProvider(() => sse(chunk({ content: "too late" }, "stop", USAGE)));
    const events = provider.vercel.stream(ask(), stopped.signal)[Symbol.asyncIterator]();
    expect(await next(events)).toStrictEqual({ type: "start", model: "kimi-k2" });
    expect(isAbortError(await rejectionOf(next(events)))).toBe(true);
    expect(isAbortError(await rejectionOf(provider.vercel.generate(ask(), stopped.signal)))).toBe(true);
  });

  test("OpenRouter's reasoning details go once, as the thought ends, and an empty piece of thought is skipped", async () => {
    const details = [{ type: "reasoning.text", text: "hm", signature: "sig", format: "anthropic-claude-v1" }];
    const provider = fakeProvider(() => sse(
      chunk({ reasoning_details: [{ type: "reasoning.text", text: "", signature: "sig", format: "anthropic-claude-v1" }, { type: "reasoning.text", text: "hm" }] }),
      chunk({ content: "ok" }),
      chunk({}, "stop", { ...USAGE, cost: 0.5 }),
    ));
    expect(await collect(provider.vercel.stream(ask({ sdk: "openrouter" })))).toStrictEqual([
      { type: "start", model: "kimi-k2" },
      { type: "thinking", text: "hm" },
      { type: "reasoning_details", details },
      { type: "text", text: "ok" },
      { type: "done", content: "ok", finish_reason: "end_turn", usage: { ...COUNTED, total_cost_usd: 0.5 }, timing: { total_ms: 0, time_to_first_token_ms: 0 } },
    ]);
  });

  test("OpenRouter's reasoning details still go when nothing came before the end of the reply", async () => {
    const provider = fakeProvider(() => sse(chunk({}, "stop", USAGE)));
    expect(await collect(provider.vercel.stream(ask({ sdk: "openrouter" })))).toStrictEqual([
      { type: "start", model: "kimi-k2" },
      { type: "reasoning_details", details: [] },
      { type: "done", content: "", finish_reason: "end_turn", usage: COUNTED, timing: { total_ms: 0, time_to_first_token_ms: 0 } },
    ]);
  });

  test("other providers' one-letter thoughts, text and tool calls come through, with no reasoning details", async () => {
    const provider = fakeProvider(() => sse(chunk({ reasoning_content: "h" }), chunk({ content: "i" }), toolCall("c1", "{}"), chunk({}, "tool_calls", USAGE)));
    expect(await collect(provider.vercel.stream(ask({ sdk: "deepseek", tools: [SEARCH] })))).toStrictEqual([
      { type: "start", model: "kimi-k2" },
      { type: "thinking", text: "h" },
      { type: "text", text: "i" },
      { type: "tool_use", id: "c1", name: "search", input: {} },
      { type: "done", content: "i", finish_reason: "tool_use", usage: { input_tokens: 6, output_tokens: 3, cache_read_tokens: 4, cache_creation_tokens: 0 }, timing: { total_ms: 0, time_to_first_token_ms: 0 } },
    ]);
  });

  test("finish reasons are put in shore's words, and one it has no word for is passed on", async () => {
    const finishing = async (reason: string) => {
      const [, done] = await collect(fakeProvider(() => sse(chunk({}, reason, USAGE))).vercel.stream(ask()));
      return done?.type === "done" ? done.finish_reason : undefined;
    };
    expect(await finishing("length")).toBe("max_tokens");
    expect(await finishing("content_filter")).toBe("content-filter");
    expect(await finishing("bored")).toBe("other");
  });

  test("a whole reply gives its thought, text and calls in order, timed by the call", async () => {
    const provider = fakeProvider(() => {
      at(40);
      return completion({ content: "hi", reasoning_content: "h", tool_calls: [{ id: "c1", type: "function", function: { name: "search", arguments: '{"q":"x"}' } }] }, "tool_calls");
    });
    expect(await provider.vercel.generate(ask({ tools: [SEARCH] }))).toStrictEqual({
      content: "hi",
      content_blocks: [
        { type: "thinking", thinking: "h" },
        { type: "text", text: "hi" },
        { type: "tool_use", id: "c1", name: "search", input: { q: "x" } },
      ],
      finish_reason: "tool_use",
      usage: COUNTED,
      timing: { total_ms: 40, time_to_first_token_ms: 40 },
      model: "kimi-k2",
    });
  });

  test("a whole reply from OpenRouter keeps reasoning details with no thought text, and its cost", async () => {
    const details = [{ type: "reasoning.encrypted", data: "xyz" }];
    const provider = fakeProvider(() => completion({ content: "", reasoning_details: details }, "stop", { ...USAGE, cost: 0.25 }));
    expect(await provider.vercel.generate(ask({ sdk: "openrouter" }))).toStrictEqual({
      content: "",
      content_blocks: [{ type: "thinking", thinking: "", reasoning_details: details }],
      finish_reason: "end_turn",
      usage: { ...COUNTED, total_cost_usd: 0.25 },
      timing: { total_ms: 0, time_to_first_token_ms: 0 },
      model: "kimi-k2",
    });
  });

  test("a whole reply with no thought is just its text", async () => {
    const provider = fakeProvider(() => completion({ content: "ok" }, "length"));
    const reply = await provider.vercel.generate(ask({ sdk: "deepseek" }));
    expect(reply.content_blocks).toStrictEqual([{ type: "text", text: "ok" }]);
    expect(reply.finish_reason).toBe("max_tokens");
  });

  test("a streamed reply is passed on as it arrives and timed from its first thought", async () => {
    const held = heldReply();
    const events = fakeProvider(held.reply).vercel.stream(ask({ tools: [SEARCH] }))[Symbol.asyncIterator]();
    expect(await next(events)).toStrictEqual({ type: "start", model: "kimi-k2" });
    at(10);
    held.send(chunk({ reasoning_content: "h" }));
    expect(await next(events)).toStrictEqual({ type: "thinking", text: "h" });
    at(30);
    held.send(chunk({ content: "i" }));
    expect(await next(events)).toStrictEqual({ type: "text", text: "i" });
    at(60);
    held.send(toolCall("c1", '{"q":"x"}'));
    held.send(chunk({}, "tool_calls", USAGE));
    held.end();
    expect(await remaining(events)).toStrictEqual([
      { type: "tool_use", id: "c1", name: "search", input: { q: "x" } },
      { type: "done", content: "i", finish_reason: "tool_use", usage: COUNTED, timing: { total_ms: 60, time_to_first_token_ms: 10 } },
    ]);
  });

  test("a reply that starts with text is timed from the text, and one that reports no usage counts nothing", async () => {
    const held = heldReply();
    const events = fakeProvider(held.reply).vercel.stream(ask({ sdk: "deepseek" }))[Symbol.asyncIterator]();
    expect(await next(events)).toStrictEqual({ type: "start", model: "kimi-k2" });
    at(20);
    held.send(chunk({ content: "a" }));
    expect(await next(events)).toStrictEqual({ type: "text", text: "a" });
    at(50);
    held.send(chunk({}, "stop"));
    held.end();
    expect(await remaining(events)).toStrictEqual([
      { type: "done", content: "a", finish_reason: "end_turn", usage: NOTHING_COUNTED, timing: { total_ms: 50, time_to_first_token_ms: 20 } },
    ]);
  });

  test("a reply that only calls a tool is timed from the call, with OpenRouter's reasoning details just before it and its cost", async () => {
    const held = heldReply();
    const events = fakeProvider(held.reply).vercel.stream(ask({ sdk: "openrouter", tools: [SEARCH] }))[Symbol.asyncIterator]();
    expect(await next(events)).toStrictEqual({ type: "start", model: "kimi-k2" });
    at(40);
    held.send(toolCall("c1", "{}"));
    expect(await next(events)).toStrictEqual({ type: "reasoning_details", details: [] });
    expect(await next(events)).toStrictEqual({ type: "tool_use", id: "c1", name: "search", input: {} });
    at(90);
    held.send(chunk({}, "tool_calls", { ...USAGE, cost: 0.25 }));
    held.end();
    expect(await remaining(events)).toStrictEqual([
      { type: "done", content: "", finish_reason: "tool_use", usage: { ...COUNTED, total_cost_usd: 0.25 }, timing: { total_ms: 90, time_to_first_token_ms: 40 } },
    ]);
  });

  test("a call stopped once the model has asked for a tool passes the call on, then fails as aborted", async () => {
    const held = heldReply();
    const stop = new AbortController();
    const events = fakeProvider(held.reply).vercel.stream(ask({ sdk: "openrouter", tools: [SEARCH] }), stop.signal)[Symbol.asyncIterator]();
    expect(await next(events)).toStrictEqual({ type: "start", model: "kimi-k2" });
    held.send(toolCall("c1", "{}"));
    expect(await next(events)).toStrictEqual({ type: "reasoning_details", details: [] });
    stop.abort();
    expect(await next(events)).toStrictEqual({ type: "tool_use", id: "c1", name: "search", input: {} });
    expect(isAbortError(await rejectionOf(next(events)))).toBe(true);
  });
});

describe("thinking settings as each SDK takes them", () => {
  const options = (sdk: SidecarRequest["sdk"], provider_options?: SidecarRequest["provider_options"]) =>
    buildCall(ask({ sdk, ...(provider_options === undefined ? {} : { provider_options }) })).providerOptions;

  test("thinking turned off says so, whatever else is set", () => {
    expect(options("deepseek", { thinking_enabled: false, reasoning_effort: "high", reasoning_budget_tokens: 2048 })).toStrictEqual({ deepseek: { thinking: { type: "disabled" } } });
    expect(options("moonshot", { thinking_enabled: false })).toStrictEqual({ moonshotai: { thinking: { type: "disabled" } } });
  });

  test("an effort goes as is, and a thinking budget only to Moonshot", () => {
    expect(options("deepseek", { thinking_enabled: true, reasoning_effort: "high", reasoning_budget_tokens: 2048 })).toStrictEqual({ deepseek: { reasoningEffort: "high" } });
    expect(options("moonshot", { reasoning_effort: "high", reasoning_budget_tokens: 1 })).toStrictEqual({ moonshotai: { reasoningEffort: "high", thinking: { type: "enabled", budgetTokens: 1 } } });
  });

  test("an effort of off, a budget of nothing, no settings at all, or OpenRouter sends no options", () => {
    expect(options("moonshot", { reasoning_effort: "off", reasoning_budget_tokens: 0 })).toBeUndefined();
    expect(options("moonshot")).toBeUndefined();
    expect(options("openrouter", { reasoning_effort: "high" })).toBeUndefined();
  });

  test("the options reach the provider", async () => {
    const provider = fakeProvider(() => sse(chunk({ content: "ok" }, "stop", USAGE)));
    await collect(provider.vercel.stream(ask({ sdk: "deepseek", provider_options: { reasoning_effort: "high" } })));
    expect(provider.sent[0]?.body).toMatchObject({ reasoning_effort: "high" });
  });
});

describe("what OpenRouter is told about reasoning and routing", () => {
  const sentTo = async (provider_options: NonNullable<SidecarRequest["provider_options"]>) => {
    const provider = fakeProvider(() => sse(chunk({}, "stop", USAGE)));
    await collect(provider.vercel.stream(ask({ sdk: "openrouter", provider_options })));
    const body = required(provider.sent[0]).body;
    return { reasoning: body["reasoning"], provider: body["provider"] };
  };

  test("thinking off, or an effort of off, asks for no reasoning", async () => {
    expect((await sentTo({ thinking_enabled: false, reasoning_effort: "high" })).reasoning).toStrictEqual({ effort: "none" });
    expect((await sentTo({ reasoning_effort: "off" })).reasoning).toStrictEqual({ effort: "none" });
  });

  test("an effort wins over a budget, and a budget is sent as a token cap", async () => {
    expect((await sentTo({ thinking_enabled: true, reasoning_effort: "x", reasoning_budget_tokens: 2048 })).reasoning).toStrictEqual({ effort: "x" });
    expect((await sentTo({ reasoning_effort: "", reasoning_budget_tokens: 1 })).reasoning).toStrictEqual({ max_tokens: 1 });
  });

  test("no effort and no budget asks for nothing", async () => {
    expect((await sentTo({ reasoning_budget_tokens: 0 })).reasoning).toBeUndefined();
    expect((await sentTo({})).reasoning).toBeUndefined();
  });

  test("routing preferences go in OpenRouter's snake case, all the way down", async () => {
    const routing = { allowFallbacks: false, order: ["a", "b"], maxPrice: { promptTokens: 1 }, sort: null, dataCollection: "deny" };
    expect((await sentTo({ openrouter_routing: routing })).provider).toStrictEqual({ allow_fallbacks: false, order: ["a", "b"], max_price: { prompt_tokens: 1 }, sort: null, data_collection: "deny" });
  });

  test("routing that is not a set of preferences is left out", async () => {
    expect((await sentTo({ openrouter_routing: "fastest" })).provider).toBeUndefined();
    expect((await sentTo({ openrouter_routing: ["a"] })).provider).toBeUndefined();
    expect((await sentTo({ openrouter_routing: null })).provider).toBeUndefined();
  });
});
