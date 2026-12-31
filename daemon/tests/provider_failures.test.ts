import { afterAll, describe, expect, spyOn, test } from "bun:test";

import { describeError } from "../src/llm/errors.ts";
import { DEFAULT_PROVIDERS } from "../src/llm/providers/table.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { required } from "../src/util/required.ts";

let answer = new Response();
const server = Bun.serve({ port: 0, fetch: () => answer });
afterAll(async () => { await server.stop(true); });

type ApiSdk = "anthropic" | "openai" | "zai" | "nanogpt" | "gemini" | "openrouter" | "deepseek" | "moonshot";

async function reasonFor(sdk: ApiSdk, given: Response): Promise<string> {
  answer = given;
  const request: SidecarRequest = {
    sdk, provider_key: sdk, model: "lamp", api_key: "k", base_url: server.url.origin, max_tokens: 100, reasoning_replay: "none",
    messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
  };
  try {
    for await (const event of required(DEFAULT_PROVIDERS[sdk]).stream(request)) if (event.type === "error") return event.message;
    return "it didn't fail";
  } catch (error) {
    return describeError(error);
  }
}

const PAGE = "<!DOCTYPE html>\n<html>\n<head><title>502 Bad Gateway</title></head>\n<body><center>nginx</center></body>\n</html>\n";
const streamed = (body: string): Response => new Response(body, { headers: { "content-type": "text/event-stream" } });
const event = (name: string | undefined, data: unknown): string => `${name === undefined ? "" : `event: ${name}\n`}data: ${JSON.stringify(data)}\n\n`;
const CUT_OFF: Partial<Record<ApiSdk, string>> = {
  anthropic: [
    { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "lamp", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 3, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Water the" } },
  ].map((data) => event(data.type, data)).join(""),
  gemini: event(undefined, { candidates: [{ content: { role: "model", parts: [{ text: "Water the" }] } }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1 } }),
};
const CUT_OFF_CHUNK = event(undefined, { id: "c", object: "chat.completion.chunk", created: 1, model: "lamp", choices: [{ index: 0, delta: { role: "assistant", content: "Water the" }, finish_reason: null }] });

describe("a provider's failure, as its own library reports it", () => {
  test.each<ApiSdk>(["anthropic", "openai", "zai", "nanogpt", "gemini", "openrouter", "deepseek", "moonshot"])("reads as what %s said", async (sdk) => {
    expect(await reasonFor(sdk, new Response(PAGE, { status: 502, headers: { "content-type": "text/html" } }))).toBe("HTTP 502: Bad gateway");
    expect(await reasonFor(sdk, new Response("no healthy upstream", { status: 503 }))).toBe("HTTP 503: no healthy upstream");
    expect(await reasonFor(sdk, Response.json({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, { status: 529 }))).toBe("HTTP 529: Overloaded");
    expect(await reasonFor(sdk, Response.json({ error: { message: "Provider returned error", code: 400, metadata: { provider_name: "Lamp", raw: '{"error":{"message":"too long"}}' } } }, { status: 400 }))).toBe("HTTP 400: [Lamp] too long");
  });

  test("isn't printed by the library too", async () => {
    using printed = spyOn(console, "error").mockImplementation(() => undefined);
    await reasonFor("openrouter", new Response(PAGE, { status: 502 }));
    expect(printed).not.toHaveBeenCalled();
  });

  test("reads the same when it comes inside the stream", async () => {
    expect(await reasonFor("anthropic", streamed(event("error", { type: "error", error: { type: "overloaded_error", message: "Overloaded" }, request_id: "req_1" })))).toBe("Overloaded");
    expect(await reasonFor("openai", streamed(event(undefined, { error: { message: "The server had an error", type: "server_error" } })))).toBe("The server had an error");
    expect(await reasonFor("gemini", streamed(event(undefined, { error: { code: 503, message: "The model is overloaded.", status: "UNAVAILABLE" } })))).toBe("HTTP 503: The model is overloaded.");
    expect(await reasonFor("openrouter", streamed(event(undefined, { error: { code: 502, message: "Provider disconnected" } })))).toBe("HTTP 502: Provider disconnected");
  });

  test.each<ApiSdk>(["anthropic", "openai", "nanogpt", "gemini", "openrouter", "deepseek", "moonshot"])("is also an answer from %s that ends without saying that it is finished", async (sdk) => {
    for (const body of [CUT_OFF[sdk] ?? CUT_OFF_CHUNK, "", ...(sdk === "gemini" ? [] : [PAGE])]) {
      expect(await reasonFor(sdk, streamed(body))).toBe("The model stream ended unexpectedly before finishing.");
    }
  });
});
