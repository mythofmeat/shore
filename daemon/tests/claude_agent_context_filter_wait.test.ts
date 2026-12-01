import { expect, test } from "bun:test";
import { contextFilterEnvironment } from "../src/llm/providers/claude_agent_injections.ts";
import { required } from "../src/util/required.ts";

test("a reply the upstream is quiet about for several seconds still reaches the CLI whole", async () => {
  let abandoned = false;
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      await new Promise<void>((resolve) => {
        const thinking = setTimeout(resolve, 5_000);
        request.signal.addEventListener("abort", () => {
          abandoned = true;
          clearTimeout(thinking);
          resolve();
        });
      });
      return new Response("the whole reply");
    },
  });
  try {
    const base = required(contextFilterEnvironment(`http://127.0.0.1:${String(upstream.port)}`).ANTHROPIC_BASE_URL);
    const reply = await fetch(`${base}/v1/models`).then(response => response.text(), (error: unknown) => String(error));
    expect(reply).toBe("the whole reply");
    expect(abandoned).toBe(false);
  } finally {
    await upstream.stop(true);
  }
}, 20_000);
