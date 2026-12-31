import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";

import Anthropic from "@anthropic-ai/sdk";
import type { MessageCreateParams } from "@anthropic-ai/sdk/resources/messages";

import type { ContentBlock } from "../src/engine/types.ts";
import { shoreLog } from "../src/log.ts";
import { base64ImageDimensions } from "../src/llm/image_dimensions.ts";
import { AnthropicProvider } from "../src/llm/providers/anthropic.ts";
import { withValidThinking } from "../src/llm/providers/thinking_binding.ts";
import type { CallContext, SidecarRequest, WireMessage } from "../src/llm/types.ts";
import { required } from "../src/util/required.ts";
import { rejectionOf } from "./support/outcome.ts";
import { sizedImage } from "./support/sized_image.ts";
import { collect } from "./support/stream.ts";

type Rec = Record<string, unknown>;
interface Body {
  model: string;
  system?: unknown;
  messages: { role: string; content: Rec[] }[];
  thinking?: { type: string; display?: string; budget_tokens?: number; block_binding?: { prefix_mismatch_behavior: string } };
}

const servers: Array<{ stop: (force: boolean) => unknown }> = [];
const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});

afterAll(() => { warned.mockRestore(); });
afterEach(() => {
  for (const server of servers.splice(0)) void server.stop(true);
  warned.mockClear();
});

const REFUSAL = "Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block.";

function prefixSignature(body: Body, before: number): string {
  const prefix = body.messages.slice(0, before).map(({ role, content }) => ({
    role,
    content: content.filter((block) => block["type"] !== "thinking").map(({ cache_control: _, ...block }) => block),
  }));
  return createHash("sha256").update(JSON.stringify([body.system, prefix])).digest("hex");
}

function strictAnthropic(options: { refuse?: (body: Body) => string | undefined } = {}) {
  const seen: { body: Body; beta: string | null; status: number }[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: async (incoming) => {
      const body = (await incoming.json()) as Body;
      const beta = incoming.headers.get("anthropic-beta");
      const answer = (status: number, response: Response): Response => {
        seen.push({ body, beta, status });
        return response;
      };
      const invalid = body.messages.flatMap(({ content }, at) => content.flatMap((block, index) =>
        block["type"] === "thinking" && block["signature"] !== prefixSignature(body, at) ? [`messages.${String(at)}.content.${String(index)}`] : []));
      const drops = (beta?.split(",") ?? []).includes("thinking-binding-controls-2026-08-01") && body.thinking?.block_binding?.prefix_mismatch_behavior === "drop_block";
      const off = body.thinking?.type === "disabled" || body.thinking?.type === "between_tools";
      const extra = off ? Object.keys(required(body.thinking)).find((key) => key !== "type") : undefined;
      const refusal = options.refuse?.(body) ??
        (extra === undefined ? undefined : `thinking.${required(body.thinking).type}.${extra}: Extra inputs are not permitted`) ??
        (invalid.length > 0 && !drops ? `${required(invalid[0])}: ${REFUSAL}` : undefined);
      if (refusal !== undefined) {
        return answer(400, Response.json({ type: "error", error: { type: "invalid_request_error", message: refusal } }, { status: 400 }));
      }
      const transformations = [
        ...invalid.map((path) => ({ type: "thinking_dropped", path, reason: "prefix_binding_mismatch" })),
        { type: "thinking_mismatch_allowed", path: "messages.99.content.0", reason: "prefix_binding_mismatch" },
        { type: "thinking_mismatch_allowed", path: "messages.101.content.0", reason: "prefix_binding_mismatch" },
      ];
      const events: Rec[] = [
        { type: "message_start", message: { id: "msg", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, ...(drops ? { input_transformations: transformations } : {}) } },
        { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hm" } },
        { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: prefixSignature(body, body.messages.length) } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hello" } },
        { type: "content_block_stop", index: 1 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } },
        { type: "message_stop" },
      ];
      return answer(200, new Response(events.map((event) => `event: ${String(event["type"])}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } }));
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${String(server.port)}`, seen, statuses: () => seen.map(({ status }) => status) };
}

let threads = 0;
function context(over: Partial<CallContext> = {}): CallContext {
  threads += 1;
  return { character: "ada", thread: `thread-${String(threads)}`, call_type: "message", thinking_enabled: true, ...over };
}

function request(url: string, messages: WireMessage[], over: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk: "anthropic", provider_key: "anthropic", model: "claude-opus-5-6", api_key: "k", base_url: url, max_tokens: 4096, reasoning_replay: "all",
    provider_options: { reasoning_effort: "high" }, messages, ...over,
  };
}

const said = (text: string): WireMessage => ({ role: "user", content: [{ type: "text", text }] });

async function reply(req: SidecarRequest): Promise<WireMessage> {
  const response = await new AnthropicProvider().generate(req);
  return { role: "assistant", provider_key: "anthropic", model: req.model, content: response.content_blocks };
}

async function changedHistory(url: string, over: Partial<SidecarRequest> = {}): Promise<SidecarRequest> {
  const first = await reply(request(url, [said("before")], over));
  return request(url, [said("after"), first, said("and now?")], over);
}

describe("a conversation whose past changed under Claude's thinking", () => {
  test("is not one that has only gained its twenty-first picture", async () => {
    const server = strictAnthropic();
    const wide = (await sizedImage(2576, 8)).toString("base64");
    const pictures = (count: number): ContentBlock[] => Array.from({ length: count }, () => ({ type: "image", source: { type: "base64", media_type: "image/png", data: wide } }));
    const ctx = context();
    const start: WireMessage = { role: "user", content: [...pictures(20), { type: "text", text: "look" }] };
    const first = await reply(request(server.url, [start], { context: ctx }));

    const events = await collect(new AnthropicProvider().stream(request(server.url, [start, first, { role: "user", content: [...pictures(1), { type: "text", text: "and this" }] }], { context: ctx })));

    const widths = server.seen.map(({ body }) => base64ImageDimensions(String((required(required(body.messages[0]).content[0])["source"] as Rec)["data"]))?.width);
    expect(widths).toEqual([2576, 2576]);
    expect(server.statuses()).toEqual([200, 200]);
    expect(events.at(-1)).toMatchObject({ type: "done", content: "Hello" });
    expect(ctx.thinking_dropped).toBe(0);
  });

  test("is sent once more with the invalid thinking left to the API to drop, and the log says what the API found", async () => {
    const server = strictAnthropic();
    const ctx = context();
    const changed = await changedHistory(server.url, { context: ctx });
    warned.mockClear();
    const response = await new AnthropicProvider().generate(changed);

    expect(response.content).toBe("Hello");
    expect(server.statuses()).toEqual([200, 400, 200]);
    const [, refused, sent] = server.seen;
    expect(required(refused).beta).toBeNull();
    expect(required(refused).body.thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(required(sent).body).toEqual({ ...required(refused).body, thinking: { type: "adaptive", display: "summarized", block_binding: { prefix_mismatch_behavior: "drop_block" } } });
    expect(ctx.thinking_dropped).toBe(1);
    expect(warned.mock.calls).toHaveLength(1);
    expect(String(warned.mock.calls[0]?.[0])).toStartWith("shore: the conversation before some earlier thinking changed, so claude-opus-5-6 no longer accepts that thinking; sending again without it: 400 ");
    expect(String(warned.mock.calls[0]?.[0])).toContain("messages.1.content.0");
    const streamed = context();
    await collect(new AnthropicProvider().stream({ ...changed, context: streamed }));
    expect(streamed.thinking_dropped).toBe(1);
  });

  test("keeps its own thinking settings, and thinks as the model does by default when it has none", async () => {
    const server = strictAnthropic();
    await new AnthropicProvider().generate(await changedHistory(server.url, { provider_options: { reasoning_budget_tokens: 2048 } }));
    expect(server.seen.at(-1)?.body.thinking).toEqual({ type: "enabled", budget_tokens: 2048, block_binding: { prefix_mismatch_behavior: "drop_block" } });
    await new AnthropicProvider().generate(await changedHistory(server.url, { provider_options: {} }));
    expect(server.seen.at(-1)?.body.thinking).toEqual({ type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } });
  });

  test("is sent once more without any earlier thinking when thinking is off, since the API can't be asked to drop it then", async () => {
    for (const type of ["disabled", "between_tools"] as const) {
      const server = strictAnthropic();
      const ctx = context();
      const first = await reply(request(server.url, [said("before")], { context: ctx }));
      const onlyThought: WireMessage = { ...first, content: first.content.filter((block) => block.type !== "text") };
      const hidden: WireMessage = { ...first, content: [{ type: "redacted_thinking", data: "opaque" }, { type: "text", text: "Hm." }] };
      const changed = request(server.url, [said("after"), first, said("and?"), onlyThought, hidden, said("and now?")], { context: ctx, provider_options: { thinking_enabled: false, thinking_off: type } });

      expect((await new AnthropicProvider().generate(changed)).content).toBe("Hello");
      expect(server.statuses()).toEqual([200, 400, 200]);
      const sent = required(server.seen.at(-1));
      expect([sent.beta, sent.body.thinking]).toEqual([null, { type }]);
      expect(sent.body.messages.map(({ role, content }) => [role, content.map((block) => block["text"])])).toEqual([
        ["user", ["after"]], ["assistant", ["Hello"]], ["user", ["and?"]], ["assistant", ["Hm."]], ["user", ["and now?"]],
      ]);
      expect(ctx.thinking_dropped).toBe(3);

      await new AnthropicProvider().generate(changed);
      expect(server.statuses()).toEqual([200, 400, 200, 200]);
      await new AnthropicProvider().generate({ ...changed, provider_options: { reasoning_effort: "high" } });
      expect(server.seen.at(-1)).toMatchObject({ beta: "thinking-binding-controls-2026-08-01", status: 200, body: { thinking: { type: "adaptive" } } });
    }
  });

  test("keeps its messages of plain text as they are when thinking is off", async () => {
    const sent: MessageCreateParams[] = [];
    const params: MessageCreateParams = {
      model: "claude-opus-5-6", max_tokens: 4096, thinking: { type: "disabled" },
      messages: [{ role: "user", content: "after" }, { role: "assistant", content: [{ type: "thinking", thinking: "hm", signature: "s" }, { type: "text", text: "Hello" }] }, { role: "user", content: "and now?" }],
    };
    await withValidThinking(request("", [], { context: context() }), params, async (attempt) => {
      sent.push(attempt);
      if (sent.length === 1) throw new Anthropic.BadRequestError(400, undefined, REFUSAL, new Headers());
      return await Promise.resolve();
    });
    expect(sent).toEqual([params, { ...params, messages: [{ role: "user", content: "after" }, { role: "assistant", content: [{ type: "text", text: "Hello" }] }, { role: "user", content: "and now?" }] }]);
  });

  test("isn't refused again on later requests, while other threads and models start out as usual", async () => {
    const server = strictAnthropic();
    const ctx = context();
    const changed = await changedHistory(server.url, { context: ctx });
    await new AnthropicProvider().generate(changed);
    await collect(new AnthropicProvider().stream(changed));
    expect(server.statuses()).toEqual([200, 400, 200, 200]);
    expect(warned.mock.calls).toHaveLength(1);
    expect(server.seen.at(-1)?.beta).toBe("fine-grained-tool-streaming-2025-05-14,thinking-binding-controls-2026-08-01");
    await collect(new AnthropicProvider().stream(request(server.url, [said("hi")], { context: context() })));
    expect(server.seen.at(-1)?.beta).toBe("fine-grained-tool-streaming-2025-05-14");

    for (const other of [{ context: context() }, { context: { ...ctx, character: "bea" } }, { context: { ...ctx, ledger: "/elsewhere" } }, { context: ctx, model: "claude-sonnet-5-6" }]) {
      await reply(request(server.url, [said("hi")], other));
      expect(server.seen.at(-1)).toMatchObject({ beta: null, status: 200 });
    }
  });

  test("on the main thread is the same conversation whether or not the thread is named", async () => {
    const server = strictAnthropic();
    const { thread: _, ...unnamed } = context({ character: "main-only" });
    await new AnthropicProvider().generate(await changedHistory(server.url, { context: unnamed }));
    await reply(request(server.url, [said("hi")], { context: { ...unnamed, thread: "main" } }));
    expect(server.seen.at(-1)?.beta).toBe("thinking-binding-controls-2026-08-01");
  });

  test("with no conversation named, is recovered each time and remembered for nobody", async () => {
    const server = strictAnthropic();
    const changed = await changedHistory(server.url);
    await new AnthropicProvider().generate(changed);
    await new AnthropicProvider().generate(changed);
    expect(server.statuses()).toEqual([200, 400, 200, 400, 200]);
  });
});

describe("a conversation that can't be recovered this way", () => {
  test("a different refusal comes straight back", async () => {
    const server = strictAnthropic({ refuse: () => "max_tokens: too large" });
    const refused = await rejectionOf(new AnthropicProvider().generate(request(server.url, [said("hi")], { context: context() })));
    expect((refused as Error).message).toContain("max_tokens: too large");
    expect(server.statuses()).toEqual([400]);
    expect(warned).not.toHaveBeenCalled();
  });

  test("the same refusal after dropping is reported, not tried for ever", async () => {
    const server = strictAnthropic({ refuse: () => REFUSAL });
    const refused = await rejectionOf(collect(new AnthropicProvider().stream(request(server.url, [said("hi")], { context: context() }))));
    expect((refused as Error).message).toContain("bound to a different conversation");
    expect(server.statuses()).toEqual([400, 400]);
  });
});
