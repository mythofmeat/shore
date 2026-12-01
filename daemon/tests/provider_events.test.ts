import { expect, test } from "bun:test";

import { recordProviderEvent, withProviderEvents, type ProviderEvent } from "../src/llm/provider_events.ts";

test("a provider event recorded while a sink listens reaches that sink, and one recorded with no sink or into a failing one goes nowhere", () => {
  const seen: ProviderEvent[] = [];

  withProviderEvents((event) => seen.push(event), () => {
    recordProviderEvent("claude_agent", { type: "rate_limit_event" });
  });
  recordProviderEvent("claude_agent", { type: "unheard" });
  withProviderEvents(() => {
    throw new Error("the sink broke");
  }, () => {
    recordProviderEvent("claude_agent", { type: "dropped" });
  });

  expect(seen).toEqual([{ type: "provider_event", provider: "claude_agent", event: { type: "rate_limit_event" } }]);
});
