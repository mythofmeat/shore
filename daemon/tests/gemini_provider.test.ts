import { afterEach, describe, expect, test } from "bun:test";

import { GeminiProvider } from "../src/llm/providers/gemini.ts";
import { base64ImageDimensions } from "../src/llm/image_dimensions.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { collect } from "./support/stream.ts";
import { rejectionOf } from "./support/outcome.ts";
import { sizedImage } from "./support/sized_image.ts";

type Rec = Record<string, unknown>;

const servers: Array<{ stop: (force: boolean) => unknown }> = [];
afterEach(() => {
  for (const server of servers.splice(0)) void server.stop(true);
});

function fakeGoogle(reply: (call: number, streaming: boolean) => Response | Promise<Response>) {
  const bodies: Rec[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: async (incoming) => {
      bodies.push((await incoming.json()) as Rec);
      return reply(bodies.length, new URL(incoming.url).pathname.endsWith(":streamGenerateContent"));
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${String(server.port)}/`, bodies };
}

const RESPONSE = {
  candidates: [{
    content: {
      role: "model",
      parts: [
        { text: "weighing it", thought: true, thoughtSignature: "sig-a" },
        { text: "It is a tree." },
        { functionCall: { name: "look", args: { at: "sky" } } },
      ],
    },
    finishReason: "STOP",
    index: 0,
  }],
  usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 5, cachedContentTokenCount: 2 },
};

const answer = (streaming: boolean): Response => streaming
  ? new Response(`data: ${JSON.stringify(RESPONSE)}\r\n\r\n`, { headers: { "content-type": "text/event-stream" } })
  : Response.json(RESPONSE);

function request(url: string, over: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk: "gemini",
    provider_key: "gemini",
    model: "gemini-2.5-flash",
    api_key: "k",
    base_url: url,
    max_tokens: 256,
    reasoning_replay: "all",
    messages: [{ role: "user", content: [{ type: "text", text: "what is it" }] }],
    ...over,
  };
}

describe("a reply from Gemini", () => {
  test("fetched whole keeps its thought, text and call, with the stop reason and usage", async () => {
    const server = fakeGoogle((_call, streaming) => answer(streaming));
    const reply = await new GeminiProvider().generate(request(server.url));
    expect(reply.content).toBe("It is a tree.");
    expect(reply.content_blocks).toStrictEqual([
      { type: "thinking", thinking: "weighing it", signature: "sig-a" },
      { type: "text", text: "It is a tree." },
      { type: "tool_use", id: "gemini_call_0", name: "look", input: { at: "sky" } },
    ]);
    expect(reply.finish_reason).toBe("tool_use");
    expect(reply.usage).toStrictEqual({ input_tokens: 10, output_tokens: 5, cache_read_tokens: 2, cache_creation_tokens: 0 });
    expect(reply.model).toBe("gemini-2.5-flash");
    expect(reply.timing.time_to_first_token_ms).toBe(reply.timing.total_ms);
    expect(reply.timing.total_ms).toBeGreaterThanOrEqual(0);
    expect(reply.timing.total_ms).toBeLessThan(60_000);
  });

  test("a refusal comes straight back rather than being retried inside the client, so Shore's own retry decides", async () => {
    const server = fakeGoogle((call, streaming) => call === 1
      ? Response.json({ error: { code: 503, message: "overloaded", status: "UNAVAILABLE" } }, { status: 503 })
      : answer(streaming));
    const refused = await rejectionOf(collect(new GeminiProvider().stream(request(server.url))));
    expect(String(refused)).toContain("overloaded");
    expect(server.bodies).toHaveLength(1);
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
    const contents = body?.["contents"] as Array<{ parts: Array<{ inlineData?: { data: string } }> }>;
    return base64ImageDimensions(contents[0]?.parts[0]?.inlineData?.data ?? "")?.width;
  };

  test("an image wider than the API takes is narrowed before it is sent", async () => {
    const server = fakeGoogle((_call, streaming) => answer(streaming));
    await collect(new GeminiProvider().stream(request(server.url, { messages: await wideImage() })));
    await new GeminiProvider().generate(request(server.url, { messages: await wideImage() }));
    expect(server.bodies.map(sentWidth)).toEqual([8000, 8000]);
  });

  test("a call cancelled while it waits for the reply stops instead of finishing", async () => {
    for (const how of ["stream", "generate"] as const) {
      let arrived = (): void => {};
      const arrival = new Promise<void>((resolve) => { arrived = resolve; });
      let release = (): void => {};
      const released = new Promise<void>((resolve) => { release = resolve; });
      const server = fakeGoogle(async (_call, streaming) => {
        arrived();
        await released;
        return answer(streaming);
      });
      const controller = new AbortController();
      const provider = new GeminiProvider();
      const call = how === "stream"
        ? collect(provider.stream(request(server.url), controller.signal))
        : provider.generate(request(server.url), controller.signal);
      await arrival;
      controller.abort();
      release();
      expect(String(await rejectionOf(call)), how).toContain("abort");
    }
  });
});
