import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { AnthropicProvider } from "../src/llm/providers/anthropic.ts";
import { genericToolLoopEvents } from "../src/llm/providers/generic_loop.ts";
import { base64ImageDimensions } from "../src/llm/image_dimensions.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import type { ToolPhase } from "../src/tools/execute.ts";
import { collect } from "./support/stream.ts";
import { rejectionOf } from "./support/outcome.ts";
import { sizedImage } from "./support/sized_image.ts";
import { testTmp } from "./support/tmp.ts";

type Rec = Record<string, unknown>;

const servers: Array<{ stop: (force: boolean) => unknown }> = [];
afterEach(() => {
  for (const server of servers.splice(0)) void server.stop(true);
});

function fakeAnthropic(reply: (call: number) => Response | Promise<Response>) {
  const bodies: Rec[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: async (incoming) => {
      bodies.push((await incoming.json()) as Rec);
      return reply(bodies.length);
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${String(server.port)}/v1`, bodies };
}

const sse = (events: readonly Rec[]): Response =>
  new Response(events.map((e) => `event: ${String(e["type"])}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });

const REPLY: readonly Rec[] = [
  { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-test", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 1, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 } } },
  { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "pondering" } },
  { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-1" } },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hello" } },
  { type: "content_block_stop", index: 1 },
  { type: "content_block_start", index: 2, content_block: { type: "redacted_thinking", data: "opaque" } },
  { type: "content_block_stop", index: 2 },
  { type: "content_block_start", index: 3, content_block: { type: "tool_use", id: "toolu_1", name: "look", input: {} } },
  { type: "content_block_delta", index: 3, delta: { type: "input_json_delta", partial_json: '{"at":"sky"}' } },
  { type: "content_block_stop", index: 3 },
  { type: "content_block_start", index: 4, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 4, delta: { type: "text_delta", text: " again" } },
  { type: "content_block_stop", index: 4 },
  { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 9 } },
  { type: "message_stop" },
];

const USAGE = { input_tokens: 12, output_tokens: 9, cache_read_tokens: 3, cache_creation_tokens: 4 };

let logs = 0;
function forensicsDir(): string {
  logs += 1;
  const dir = testTmp(`anthropic-forensics-${String(logs)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function logged(dir: string): Rec[] {
  let text = "";
  try {
    text = readFileSync(join(dir, "cache_forensics.jsonl"), "utf8");
  } catch {
    return [];
  }
  return text.trim().split("\n").map((line) => JSON.parse(line) as Rec);
}

function request(url: string, over: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk: "anthropic",
    provider_key: "anthropic",
    model: "claude-test",
    api_key: "k",
    base_url: url,
    max_tokens: 256,
    reasoning_replay: "all",
    system: [{ text: "be kind", label: "soul" }],
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    provider_options: { cache_ttl: "1h" },
    ...over,
  };
}

const PLACEMENT = {
  msg_breakpoints: [0],
  sys_breakpoints: [0],
  msg_count: 1,
  sys_blocks: 1,
  cache_enabled: true,
  has_existing_markers: false,
  breakpoints_requested: 2,
  breakpoints_placed: 2,
  breakpoints_dropped_no_anchor: 0,
  breakpoints_dropped_over_limit: 0,
};

describe("a streamed reply", () => {
  test("arrives as events in the order the blocks came, and is written to the cache log once, when it is done", async () => {
    const server = fakeAnthropic(() => sse(REPLY));
    const dir = forensicsDir();
    const events = await collect(new AnthropicProvider().stream(request(server.url, { context: { character: "ada", call_type: "message", thinking_enabled: false, forensics_dir: dir } })));

    expect(events.slice(0, -1)).toEqual([
      { type: "start", model: "claude-test" },
      { type: "thinking", text: "pondering" },
      { type: "thinking_signature", signature: "sig-1" },
      { type: "text", text: "Hello" },
      { type: "redacted_thinking", data: "opaque" },
      { type: "tool_input", id: "toolu_1", name: "look", text: "" },
      { type: "tool_input", id: "toolu_1", name: "look", text: '{"at":"sky"}' },
      { type: "tool_use", id: "toolu_1", name: "look", input: { at: "sky" } },
      { type: "text", text: " again" },
    ]);
    expect(events.at(-1)).toMatchObject({ type: "done", content: "Hello again", finish_reason: "tool_use", usage: USAGE });
    const rows = logged(dir);
    expect(rows.map((row) => row["outcome"])).toEqual(["done"]);
    expect(rows[0]).toMatchObject({ character: "ada", call_type: "message", model: "claude-test", ...PLACEMENT, ...USAGE });
    expect(server.bodies[0]).toMatchObject({ model: "claude-test", max_tokens: 256, stream: true });
  });

  test("a refusal comes straight back rather than being retried inside the client, so Shore's own retry decides", async () => {
    const server = fakeAnthropic((call) => call === 1
      ? Response.json({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, { status: 529, headers: { "retry-after-ms": "1" } })
      : sse(REPLY));
    const refused = await rejectionOf(collect(new AnthropicProvider().stream(request(server.url))));
    expect((refused as { status?: number }).status).toBe(529);
    expect(server.bodies).toHaveLength(1);
  });
});

test("why a reply was refused comes with it, streamed, fetched whole or in a tool loop, and a reply that wasn't refused has nothing to say", async () => {
  const why = { type: "refusal", category: "cyber", explanation: "It could enable cyber harm.", recommended_model: null };
  const refused = REPLY.flatMap((event) => event["type"] === "message_delta" ? [{ ...event, delta: { stop_reason: "refusal", stop_sequence: null, stop_details: why } }]
    : String(event["type"]).startsWith("content_block") ? [] : [event]);
  const server = fakeAnthropic(() => sse(refused));
  const provider = new AnthropicProvider();
  const phase: ToolPhase = { messages: [], recordTurn: () => {}, runTool: () => Promise.reject(new Error("no tool was called")) };
  expect((await collect(provider.stream(request(server.url)))).at(-1)).toMatchObject({ type: "done", finish_reason: "refusal", stop_details: why });
  expect(await provider.generate(request(server.url))).toMatchObject({ finish_reason: "refusal", stop_details: why });
  expect((await collect(genericToolLoopEvents(provider, request(server.url), phase))).slice(-2)).toMatchObject([
    { type: "call_complete", finish_reason: "refusal", stop_details: why }, { type: "done", finish_reason: "refusal", stop_details: why },
  ]);
  const plain = fakeAnthropic(() => sse(REPLY));
  expect((await collect(provider.stream(request(plain.url)))).at(-1)).not.toHaveProperty("stop_details");
  expect(await provider.generate(request(plain.url))).not.toHaveProperty("stop_details");
});

describe("a reply fetched whole", () => {
  test("keeps every kind of block in order, with its text, stop reason and usage, and is written to the cache log", async () => {
    const server = fakeAnthropic(() => sse(REPLY));
    const dir = forensicsDir();
    const reply = await new AnthropicProvider().generate(request(server.url, { context: { character: "ada", call_type: "summary", thinking_enabled: false, forensics_dir: dir } }));

    expect(reply.content).toBe("Hello again");
    expect(reply.content_blocks).toStrictEqual([
      { type: "thinking", thinking: "pondering", signature: "sig-1" },
      { type: "text", text: "Hello" },
      { type: "redacted_thinking", data: "opaque" },
      { type: "tool_use", id: "toolu_1", name: "look", input: { at: "sky" } },
      { type: "text", text: " again" },
    ]);
    expect(reply.finish_reason).toBe("tool_use");
    expect(reply.usage).toStrictEqual(USAGE);
    expect(reply.model).toBe("claude-test");
    expect(reply.timing.time_to_first_token_ms).toBe(reply.timing.total_ms);
    expect(reply.timing.total_ms).toBeGreaterThanOrEqual(0);
    expect(reply.timing.total_ms).toBeLessThan(60_000);
    const rows = logged(dir);
    expect(rows.map((row) => row["outcome"])).toEqual(["generate"]);
    expect(rows[0]).toMatchObject({ character: "ada", call_type: "summary", ...PLACEMENT, ...USAGE });
  });
});

describe("either way", () => {
  const wideImage = async (): Promise<SidecarRequest["messages"]> => [{
    role: "user",
    content: [
      { type: "image", source: { type: "base64", media_type: "image/png", data: (await sizedImage(8001, 2)).toString("base64") } },
      { type: "text", text: "what is it" },
    ],
  }];
  const sentWidth = (body: Rec | undefined): number | undefined => {
    const messages = body?.["messages"] as Array<{ content: Array<{ source?: { data: string } }> }>;
    const data = messages[0]?.content[0]?.source?.data ?? "";
    return base64ImageDimensions(data)?.width;
  };

  test("an image wider than the API takes is narrowed before it is sent", async () => {
    const server = fakeAnthropic(() => sse(REPLY));
    await collect(new AnthropicProvider().stream(request(server.url, { messages: await wideImage() })));
    await new AnthropicProvider().generate(request(server.url, { messages: await wideImage() }));
    expect(server.bodies.map(sentWidth)).toEqual([3000, 3000]);
  });

  test("a call cancelled while it waits for the reply stops instead of finishing", async () => {
    for (const how of ["stream", "generate"] as const) {
      let arrived = (): void => {};
      const arrival = new Promise<void>((resolve) => { arrived = resolve; });
      let release = (): void => {};
      const released = new Promise<void>((resolve) => { release = resolve; });
      const server = fakeAnthropic(async () => {
        arrived();
        await released;
        return sse(REPLY);
      });
      const controller = new AbortController();
      const provider = new AnthropicProvider();
      const call = how === "stream"
        ? collect(provider.stream(request(server.url), controller.signal))
        : provider.generate(request(server.url), controller.signal);
      await arrival;
      controller.abort();
      release();
      expect(String(await rejectionOf(call)), how).toContain("aborted");
    }
  });
});
