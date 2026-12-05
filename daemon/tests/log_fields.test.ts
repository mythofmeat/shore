import { expect, spyOn, test } from "bun:test";
import { shoreLog } from "../src/log.ts";
import type { SidecarProvider, StreamEvent } from "../src/llm/types.ts";
import { reliabilityGeneration } from "./support/reliability_generation.ts";

const usage = { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 };
const timing = { total_ms: 1, time_to_first_token_ms: 1 };

test("what Shore logs during a turn names the character and thread the turn is in", async () => {
  const provider: SidecarProvider = {
    generate: async () => { throw new Error("stream required"); },
    async *stream(): AsyncIterable<StreamEvent> {
      await Promise.resolve();
      shoreLog.warn("shore: said while answering");
      yield { type: "done", content: "done", finish_reason: "end_turn", usage, timing };
    },
  };
  const h = await reliabilityGeneration(provider, "side");
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  try {
    await h.run();
    shoreLog.warn("shore: said after the turn");
    expect(warned.mock.calls.filter((call) => String(call.at(-1)).startsWith("shore: said"))).toEqual([
      ["[ada/side]", "shore: said while answering"],
      ["shore: said after the turn"],
    ]);
  } finally {
    warned.mockRestore();
  }
});
