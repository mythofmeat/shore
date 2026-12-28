import { required } from "../src/util/required.ts";

import { describe, expect, spyOn, test } from "bun:test";
import type { RawMessageStreamEvent } from "@anthropic-ai/sdk/resources/messages";

import {
  anthropicContentEvents,
  anthropicStreamEvents,
  buildAnthropicParams,
  buildAnthropicPlan,
  buildThinkingParams,
  dropUnverifiableThinking,
  mostRecentAssistantTurnStart,
  newTurnAccumulator,
  placeBreakpoints,
  placeContinuationBreakpoints,
} from "../src/llm/providers/anthropic.ts";
import { assistantTurnStart, messageBreakpoints, type PlacementTurn } from "../src/llm/cache_placement.ts";
import type { ProviderOptions, SidecarRequest } from "../src/llm/types.ts";
import { resolvedModelFromParts } from "../src/config/models.ts";
import { settingSchema } from "../src/llm/settings.ts";
import { collect, tickingClock, timedChunks } from "./support/stream.ts";
import { shoreLog } from "../src/log.ts";

function req(over: Partial<SidecarRequest>): SidecarRequest {
  return {
    sdk: "anthropic",
    model: "anthropic/claude-opus-4.8",
    api_key: "k",
    messages: [],
    max_tokens: 8192,
    reasoning_replay: "all",
    ...over,
  };
}

type Rec = Record<string, unknown>;
function blockCC(content: unknown): boolean[] {
  if (!Array.isArray(content)) return [];
  return content.map((b) => (b as Rec)["cache_control"] !== undefined);
}

describe("cache placement (mirrors ts_default_placement)", () => {
  const system = [
    { text: "base", label: "system_base" },
    { text: "mem", label: "memory_index" },
  ];

  test("never exceeds the four-breakpoint provider limit", () => {
    const long: SidecarRequest["messages"] = Array.from({ length: 40 }, (_, i) => ({
      role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: [{ type: "text" as const, text: `m${i}` }],
    }));
    const p = buildAnthropicParams(req({ system, messages: long, provider_options: { cache_ttl: "1h" } }));
    const msgMarkers = (p.messages as Array<{ content: unknown }>).reduce(
      (n, msg) => n + blockCC(msg.content).filter(Boolean).length,
      0,
    );
    const sysMarkers = (p.system as unknown as Rec[]).filter(
      (b) => b["cache_control"] !== undefined,
    ).length;
    expect(msgMarkers).toBe(3);
    expect(sysMarkers).toBe(1);
    expect(msgMarkers + sysMarkers).toBeLessThanOrEqual(4);
  });

  test("a turn of only empty text is dropped, not sent empty", () => {
    const onlyEmpty: SidecarRequest["messages"] = [
      { role: "user", content: [{ type: "text", text: "hi" }] },
      { role: "assistant", content: [{ type: "text", text: "  " }] },
    ];
    const p = buildAnthropicParams(
      req({ system, messages: onlyEmpty, provider_options: { cache_ttl: "1h" } }),
    );
    const m = p.messages as Array<{ content: unknown }>;
    expect(m).toHaveLength(1);
    expect(blockCC(m[0]?.content)).toEqual([true]);
  });
});

describe("frozen-region anchor survives a last_turn thinking strip", () => {
  const system = [{ text: "base", label: "system_base" }];

  const stateN: SidecarRequest["messages"] = [
    { role: "user", content: [{ type: "text", text: "q1" }] },
    { role: "assistant", content: [{ type: "text", text: "a1" }] },
    { role: "user", content: [{ type: "text", text: "q2" }] },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "deliberating", signature: "sig3" },
        { type: "tool_use", id: "tu_1", name: "search", input: { q: "x" } },
      ] as never,
    },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_1", content: "found" }] },
    { role: "assistant", content: [{ type: "text", text: "a5" }] },
    { role: "user", content: [{ type: "text", text: "q3" }] },
  ];

  const stateN1: SidecarRequest["messages"] = [
    ...stateN.slice(0, 3),
    {
      role: "assistant",
      content: [{ type: "tool_use", id: "tu_1", name: "search", input: { q: "x" } }] as never,
    },
    ...stateN.slice(4),
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "new", signature: "sig7" },
        { type: "text", text: "a7" },
      ] as never,
    },
    { role: "user", content: [{ type: "text", text: "q4" }] },
  ];

  function anchoredMsgIndices(msgs: SidecarRequest["messages"]): number[] {
    const p = buildAnthropicParams(
      req({ system, messages: msgs, provider_options: { cache_ttl: "1h" } }),
    );
    return (p.messages as Array<{ content: unknown }>)
      .map((m, i) => (blockCC(m.content).some(Boolean) ? i : -1))
      .filter((i) => i >= 0);
  }

  function frozenAnchor(msgs: SidecarRequest["messages"]): number {
    const a = anchoredMsgIndices(msgs);
    expect(a.length).toBeGreaterThanOrEqual(2);
    return required(a[a.length - 2]);
  }

  function prefix(msgs: SidecarRequest["messages"], idx: number): string {
    return JSON.stringify(msgs.slice(0, idx + 1));
  }

  test("request N+1's prev_frozen anchor is an exact hit on request N's frozen anchor", () => {
    const frozenN = frozenAnchor(stateN);
    const anchorsN1 = anchoredMsgIndices(stateN1);
    expect(anchorsN1).toContain(frozenN);
    expect(prefix(stateN1, frozenN)).toEqual(prefix(stateN, frozenN));
  });

  test("prefix through the request-N frozen anchor is byte-identical in N+1", () => {
    const frozen = frozenAnchor(stateN);
    expect(frozen).toBe(2);
    expect(prefix(stateN1, frozen)).toEqual(prefix(stateN, frozen));
  });
});

describe("image blocks", () => {
  const imageMessages: SidecarRequest["messages"] = [
    {
      role: "user",
      content: [
        { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
        { type: "text", text: "what is this?" },
      ] as never,
    },
  ];

  test("image block passes through without throwing and reaches the wire", () => {
    const p = buildAnthropicParams(req({ messages: imageMessages, provider_options: { cache_ttl: "1h" } }));
    const m = p.messages as Array<{ content: unknown }>;
    const content = m[0]?.content as Rec[];
    expect(content[0]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "AAAA" },
    });
    expect(blockCC(content)).toEqual([false, true]);
  });

  test("a sound or video, which Claude doesn't take and Shore leaves out before this, would go as its type alone", () => {
    const p = buildAnthropicParams(req({ messages: [{ role: "user", content: [{ type: "media", source: { type: "base64", media_type: "audio/wav", data: "UklG" } }, { type: "text", text: "hear?" }] }] }));
    const content = (p.messages as Array<{ content: unknown }>)[0]?.content as Rec[] | undefined;
    expect(content?.[0]).toEqual({ type: "text", text: "[audio/wav]" });
  });
});

describe("sampling parameters", () => {
  test("temperature and top_p never reach the wire", () => {
    const p = buildAnthropicParams(req({ temperature: 0.7, top_p: 0.9 })) as unknown as Rec;
    expect(p["temperature"]).toBeUndefined();
    expect(p["top_p"]).toBeUndefined();
  });

  test("a configured temperature or top_p is dropped and not offered", () => {
    const model = resolvedModelFromParts("opus", "anthropic:opus", "chat", "anthropic", "claude-opus-4-8", "anthropic", { sdk: "anthropic", temperature: 0.7, topP: 0.9 });
    expect(model.temperature).toBeUndefined();
    expect(model.topP).toBeUndefined();
    const offered = settingSchema("anthropic").filter((entry) => entry.applicability !== "rejected").map((entry) => entry.key);
    expect(offered).not.toContain("temperature");
    expect(offered).not.toContain("top_p");
    expect(settingSchema("openrouter").find((entry) => entry.key === "temperature")?.applicability).toBe("honored");
  });
});

describe("thinking params per model", () => {

  test('opus-4.8 + literal "adaptive" → adaptive, NO output_config', () => {
    const r = buildThinkingParams({ reasoning_effort: "adaptive" }, "anthropic/claude-opus-4.8", 8192);
    expect(r.thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(r.outputConfig).toBeUndefined();
  });
  test("effort is sent as adaptive + output_config on every model, not a derived budget", () => {
    for (const model of [
      "anthropic/claude-sonnet-4.5",
      "anthropic/claude-haiku-4.5",
      "anthropic/claude-3-opus",
    ]) {
      const r = buildThinkingParams({ reasoning_effort: "high" }, model, 32000);
      expect(r.thinking, model).toEqual({ type: "adaptive", display: "summarized" });
      expect(r.outputConfig, model).toEqual({ effort: "high" });
    }
  });
  test("an explicit budget is the only way to get enabled thinking", () => {
    const r = buildThinkingParams({ reasoning_budget_tokens: 8192 }, "anthropic/claude-haiku-4.5", 32000);
    expect(r.thinking).toEqual({ type: "enabled", budget_tokens: 8192 });
    expect(r.outputConfig).toBeUndefined();
  });
  test("an explicit budget wins over an effort", () => {
    const r = buildThinkingParams(
      { reasoning_effort: "high", reasoning_budget_tokens: 4096 },
      "anthropic/claude-opus-4.8",
      32000,
    );
    expect(r.thinking).toEqual({ type: "enabled", budget_tokens: 4096 });
  });
  test("thinking that isn't wanted is turned off where the model is known to allow it, and isn't mentioned where that isn't known, so that the call can't fail for it", () => {
    const params = (options: ProviderOptions): unknown => buildThinkingParams({ thinking_enabled: false, ...options }, "claude-x", 32000);
    expect([params({ thinking_off: "disabled" }), params({ thinking_off: "between_tools" }), params({}), params({ reasoning_effort: "off" }), params({ reasoning_effort: "off", reasoning_budget_tokens: 4096 })]).toEqual([
      { thinking: { type: "disabled" } }, { thinking: { type: "between_tools" } }, {}, { thinking: { type: "disabled" } }, { thinking: { type: "disabled" } },
    ]);
  });

  test("no thinking opts → nothing", () => {
    expect(buildThinkingParams({}, "anthropic/claude-opus-4.8", 8192)).toEqual({});
  });

  test("a budget with max_tokens too small drops thinking rather than sending a 400", () => {
    const r = buildThinkingParams({ reasoning_budget_tokens: 8192 }, "anthropic/claude-sonnet-4.5", 512);
    expect(r.thinking).toBeUndefined();
  });
});

describe("inline system messages", () => {
  test("role:system turn becomes a user block without changing its text", () => {
    const guidance = "Please check your notes before responding.";
    const p = buildAnthropicParams(
      req({
        messages: [
          { role: "user", content: [{ type: "text", text: "hey" }] },
          { role: "system", content: [{ type: "text", text: guidance }] },
        ],
      }),
    );
    const m = p.messages as Array<{ role: string; content: unknown }>;
    expect(m.every((x) => x.role !== "system")).toBe(true);
    expect((m[0]?.content as Array<{ text?: string }> | undefined)?.[1]?.text).toBe(guidance);
  });
});

function asEvent(e: unknown): RawMessageStreamEvent {
  return e as RawMessageStreamEvent;
}
async function* fakeEvents(arr: unknown[]): AsyncIterable<RawMessageStreamEvent> {
  for (const e of arr) yield asEvent(e);
}

test("maps thinking+signature+text+tool_use SSE to StreamEvents in order", async () => {
  const events = [
    { type: "message_start", message: { usage: { input_tokens: 50, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "reason" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig123" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "answer" } },
    { type: "content_block_stop", index: 1 },
    { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "tu_9", name: "search" } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"q":"x"}' } },
    { type: "content_block_stop", index: 2 },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 30 } },
    { type: "message_stop" },
  ];

  const out = await collect(
    anthropicStreamEvents("anthropic/claude-opus-4.8", fakeEvents(events), tickingClock()),
  );

  expect(out[0]).toEqual({ type: "start", model: "anthropic/claude-opus-4.8" });
  expect(out[1]).toEqual({ type: "thinking", text: "reason" });
  expect(out[2]).toEqual({ type: "thinking_signature", signature: "sig123" });
  expect(out[3]).toEqual({ type: "text", text: "answer" });
  expect(out[4]).toEqual({ type: "tool_input", id: "tu_9", name: "search", text: "" });
  expect(out[5]).toEqual({ type: "tool_input", id: "tu_9", name: "search", text: '{"q":"x"}' });
  expect(out[6]).toEqual({ type: "tool_use", id: "tu_9", name: "search", input: { q: "x" } });

  const done = out[7];
  expect(done?.type).toBe("done");
  if (done?.type === "done") {
    expect(done.content).toBe("answer");
    expect(done.finish_reason).toBe("tool_use");
    expect(done.usage.input_tokens).toBe(50);
    expect(done.usage.output_tokens).toBe(30);
  }
  expect(out.length).toBe(8);
});

describe("where cache anchors go", () => {
  const u: PlacementTurn = { role: "user", toolResultOnly: false };
  const a: PlacementTurn = { role: "assistant", toolResultOnly: false };
  const r: PlacementTurn = { role: "user", toolResultOnly: true };
  const s: PlacementTurn = { role: "system", toolResultOnly: false };

  test("the answer being given starts at the last assistant turn and runs back through its tool loop", () => {
    expect(assistantTurnStart([])).toBe(0);
    expect(assistantTurnStart([u])).toBe(1);
    expect(assistantTurnStart([a])).toBe(0);
    expect(assistantTurnStart([u, a])).toBe(1);
    expect(assistantTurnStart([u, a, r, a])).toBe(1);
    expect(assistantTurnStart([a, r, a, u])).toBe(0);
    expect(assistantTurnStart([u, a, u, a])).toBe(3);
    expect(assistantTurnStart([s, a])).toBe(1);
    expect(assistantTurnStart([u, a, r, r, a])).toBe(1);
  });

  test("anchors sit on the newest turn, the turn before the current answer and the turn before the previous one, oldest first", () => {
    expect(messageBreakpoints([])).toEqual([]);
    expect(messageBreakpoints([u])).toEqual([0]);
    expect(messageBreakpoints([u, u, u])).toEqual([2]);
    expect(messageBreakpoints([u, a, u])).toEqual([0, 2]);
    expect(messageBreakpoints([u, a, u, a, u, a, u])).toEqual([2, 4, 6]);
    expect(messageBreakpoints([u, a, r, a, u])).toEqual([0, 4]);
  });
});

describe("placing cache markers", () => {
  const cc = { type: "ephemeral" } as const;
  type Param = Parameters<typeof placeBreakpoints>[0][number];
  type Sys = Parameters<typeof placeBreakpoints>[1][number];
  const marked = (messages: Param[]): unknown[][] =>
    messages.map((m) => (Array.isArray(m.content) ? m.content.map((b) => "cache_control" in b) : []));

  test("system and message markers are counted, placed on the last block that takes one, and capped at four", () => {
    const messages: Param[] = [
      { role: "user", content: [{ type: "text", text: "a" }] },
      { role: "assistant", content: "plain" },
      { role: "user", content: [{ type: "text", text: "  " }] },
      { role: "user", content: [{ type: "text", text: "b" }, { type: "text", text: "transient" }] },
    ];
    const system: Sys[] = [{ type: "text", text: "s1" }, { type: "text", text: "s2" }];
    expect(placeBreakpoints(messages, system, cc, [3, 2, 1], [0, 1, 5], [0, 0, 0, 1])).toEqual({ requested: 6, placed: 4, droppedNoAnchor: 1, droppedOverLimit: 1 });
    expect(system.map((b) => "cache_control" in b)).toEqual([true, true]);
    expect(marked(messages)).toEqual([[true], [], [false], [true, false]]);
  });

  test("a marker never lands twice on one message, and thinking can't hold one but images and tool blocks can", () => {
    const messages: Param[] = [
      { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "x" } }] },
      { role: "assistant", content: [{ type: "tool_use", id: "t", name: "n", input: {} }, { type: "thinking", thinking: "x", signature: "s" }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }] },
      { role: "assistant", content: [{ type: "redacted_thinking", data: "x" }] },
    ];
    expect(placeBreakpoints(messages, [], cc, [3, 2, 2, 1, 0], [])).toEqual({ requested: 5, placed: 3, droppedNoAnchor: 2, droppedOverLimit: 0 });
    expect(marked(messages)).toEqual([[true], [true, false], [true], [false]]);
  });

  test("system markers past the limit are dropped and counted, and a message marker past the end lands on the last message", () => {
    const system: Sys[] = ["s1", "s2", "s3", "s4", "s5"].map((text) => ({ type: "text" as const, text }));
    expect(placeBreakpoints([], system, cc, [], [0, 1, 2, 3, 4])).toEqual({ requested: 5, placed: 4, droppedNoAnchor: 0, droppedOverLimit: 1 });
    expect(system.map((b) => "cache_control" in b)).toEqual([true, true, true, true, false]);
    const messages: Param[] = [{ role: "user", content: [{ type: "text", text: "a" }] }];
    expect(placeBreakpoints(messages, [], cc, [5], [])).toEqual({ requested: 1, placed: 1, droppedNoAnchor: 0, droppedOverLimit: 0 });
    expect(marked(messages)).toEqual([[true]]);
  });

  test("continuing a loop clears old markers first, and with caching off touches nothing", () => {
    const system: Sys[] = [{ type: "text", text: "s1", cache_control: cc }];
    const messages: Param[] = [
      { role: "user", content: [{ type: "text", text: "a" }] },
      { role: "assistant", content: [{ type: "text", text: "b", cache_control: cc }] },
      { role: "user", content: [{ type: "text", text: "c" }] },
      { role: "assistant", content: "plain" },
    ];
    expect(placeContinuationBreakpoints(messages, system, [{ text: "s1", label: "SOUL.md" }], "")).toEqual({ msgBp: [], sysBp: [] });
    expect(marked(messages)).toEqual([[false], [true], [false], []]);
    expect(system.map((b) => "cache_control" in b)).toEqual([true]);
    const placed = placeContinuationBreakpoints(messages, system, [{ text: "s1", label: "SOUL.md" }], "5m");
    expect(placed).toEqual({ msgBp: [0, 2, 3], sysBp: [0] });
    expect(marked(messages)).toEqual([[true], [false], [true], []]);
  });

  test("the system prompt's marker goes on its last block, and a request with no system prompt gets none", () => {
    const messages: Param[] = [{ role: "user", content: [{ type: "text", text: "a" }] }];
    const system: Sys[] = [{ type: "text", text: "one" }, { type: "text", text: "two" }];
    expect(placeContinuationBreakpoints(messages, system, [{ text: "one", label: "SOUL.md" }, { text: "two", label: "MAP.md" }], "5m").sysBp).toEqual([1]);
    expect(system.map((b) => "cache_control" in b)).toEqual([false, true]);
    expect(placeContinuationBreakpoints([{ role: "user", content: [{ type: "text", text: "a" }] }], [], [], "5m").sysBp).toEqual([]);
  });

  test("the request plan reports how many markers were asked for and where they went", () => {
    const plan = buildAnthropicPlan(req({
      provider_options: { cache_ttl: "1h" },
      system: [{ text: "be kind", label: "soul" }],
      messages: [
        { role: "user", content: [{ type: "text", text: "q" }] },
        { role: "assistant", content: [{ type: "text", text: "a" }] },
        { role: "user", content: [{ type: "text", text: "q2" }] },
      ],
    }));
    expect(plan.placement).toMatchObject({ cache_enabled: true, has_existing_markers: false, msg_count: 3, sys_blocks: 1, breakpoints_dropped_no_anchor: 0, breakpoints_dropped_over_limit: 0 });
    expect(plan.placement.breakpoints_placed).toBe(plan.placement.breakpoints_requested);
    expect(plan.placement.breakpoints_requested).toBe(plan.placement.msg_breakpoints.length + plan.placement.sys_breakpoints.length);
  });
});

describe("thinking replayed to Anthropic", () => {
  test("a turn whose thinking can't be verified loses all its thinking, and a turn left empty is dropped", () => {
    const { messages, dropped } = dropUnverifiableThinking([
      { role: "assistant", content: [{ type: "thinking", thinking: "unsigned" }, { type: "redacted_thinking", data: "r" }, { type: "text", text: "kept" }] },
      { role: "assistant", content: [{ type: "thinking", thinking: "unsigned" }] },
      { role: "assistant", content: [{ type: "thinking", thinking: "signed", signature: "sig" }, { type: "text", text: "whole" }] },
    ]);
    expect(dropped).toBe(3);
    expect(messages).toEqual([
      { role: "assistant", content: [{ type: "text", text: "kept" }] },
      { role: "assistant", content: [{ type: "thinking", thinking: "signed", signature: "sig" }, { type: "text", text: "whole" }] },
    ]);
  });

  test("redacted thinking and failed tool results reach the wire as they are", () => {
    const params = buildAnthropicParams(req({ provider_key: "anthropic", messages: [
      { role: "assistant", provider_key: "anthropic", model: "anthropic/claude-opus-4.8", content: [{ type: "redacted_thinking", data: "opaque" }, { type: "tool_use", id: "t", name: "n", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "boom", is_error: true }, { type: "tool_result", tool_use_id: "t", content: "fine" }] },
    ] }));
    expect(params.messages).toEqual([
      { role: "assistant", content: [{ type: "redacted_thinking", data: "opaque" }, { type: "tool_use", id: "t", name: "n", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "boom", is_error: true }, { type: "tool_result", tool_use_id: "t", content: "fine" }] },
    ]);
  });
});

describe("a thinking budget", () => {
  test("is raised to the 1,024-token minimum, kept under max_tokens, and dropped when it can't fit", () => {
    const budget = (reasoning_budget_tokens: number, maxTokens: number): unknown => buildThinkingParams({ reasoning_budget_tokens, reasoning_effort: "high" }, "anthropic/claude-opus-4.8", maxTokens);
    expect(budget(500, 4096)).toEqual({ thinking: { type: "enabled", budget_tokens: 1024 } });
    expect(budget(1024, 1100)).toEqual({ thinking: { type: "enabled", budget_tokens: 1024 } });
    expect(budget(5000, 3000)).toEqual({ thinking: { type: "enabled", budget_tokens: 2999 } });
    expect(budget(2000, 1025)).toEqual({ thinking: { type: "enabled", budget_tokens: 1024 } });
    expect(budget(2000, 1024)).toEqual({});
  });
});

const stream = (events: unknown[]) => anthropicContentEvents((async function* () { for (const e of events) yield e as RawMessageStreamEvent; })(), newTurnAccumulator());

describe("streamed content", () => {
  test("redacted thinking is passed on, and a thinking block that never got a signature sends none", async () => {
    expect(await collect(stream([
      { type: "content_block_start", index: 0, content_block: { type: "redacted_thinking", data: "opaque" } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "thinking", thinking: "", signature: "" } },
      { type: "content_block_delta", index: 1, delta: { type: "thinking_delta", thinking: "hm" } },
      { type: "content_block_stop", index: 1 },
    ]))).toEqual([{ type: "redacted_thinking", data: "opaque" }, { type: "thinking", text: "hm" }]);
  });

  test("a delta that doesn't match its block, or has no block, changes nothing", async () => {
    expect(await collect(stream([
      { type: "content_block_delta", index: 9, delta: { type: "text_delta", text: "stray" } },
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "not thinking" } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{}" } },
      { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t", name: "n" } },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "nope" } },
      { type: "content_block_delta", index: 1, delta: { type: "signature_delta", signature: "nope" } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"a":1}' } },
      { type: "content_block_stop", index: 1 },
      { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 2, delta: { type: "thinking_delta", thinking: "nope" } },
      { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "yes" } },
      { type: "content_block_stop", index: 2 },
    ]))).toEqual([
      { type: "thinking_signature", signature: "sig" },
      { type: "tool_input", id: "t", name: "n", text: "" },
      { type: "tool_input", id: "t", name: "n", text: '{"a":1}' },
      { type: "tool_use", id: "t", name: "n", input: { a: 1 } },
      { type: "text", text: "yes" },
    ]);
  });
});

describe("a tool call being written", () => {
  const start = (id: string) => ({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name: "bash" } });
  const piece = (partial_json: string) => ({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json } });
  const seen = async (events: unknown[]) => (await collect(stream(events))).map((event) => event.type === "tool_input" ? `${event.id}:${event.text}` : event.type);

  test("is passed on piece by piece, leaving out empty pieces, even when it is never finished", async () => {
    expect(await seen([start("t1"), piece('{"a'), piece(""), piece('":1')])).toEqual(["t1:", 't1:{"a', 't1:":1']);
  });

  test("isn't passed on again when the same call is sent whole after its pieces, while another call in its place is", async () => {
    expect(await seen([start("t1"), piece('{"a":'), start("t1"), piece('{"a":1}'), { type: "content_block_stop", index: 0 }])).toEqual(["t1:", 't1:{"a":', "tool_use"]);
    expect(await seen([start("t1"), piece("{}"), { type: "content_block_stop", index: 0 }, start("t2"), piece("{}")])).toEqual(["t1:", "t1:{}", "tool_use", "t2:", "t2:{}"]);
  });
});

describe("timing a streamed reply", () => {
  test("the first token is the first thing the model says, not a signature that came before it", async () => {
    const { clock, chunks } = timedChunks<RawMessageStreamEvent>(100, [
      [110, { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "early" } }],
      [120, { type: "content_block_stop", index: 0 }],
      [130, { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }],
      [140, { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "hi" } }],
      [150, { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: " there" } }],
      [160, { type: "content_block_stop", index: 1 }],
    ], 200);
    const out = await collect(anthropicStreamEvents("m", chunks, clock));
    expect(out.map((event) => event.type)).toEqual(["start", "thinking_signature", "text", "text", "done"]);
    expect(out.at(-1)).toMatchObject({ timing: { total_ms: 100, time_to_first_token_ms: 40 } });
  });

  test("a reply that says nothing counts its whole time to the first token, and usage it never reported is zero", async () => {
    const zero = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };
    const silent = timedChunks<RawMessageStreamEvent>(100, [[110, { type: "message_start", message: { usage: {} } }]], 160);
    expect(await collect(anthropicStreamEvents("m", silent.chunks, silent.clock))).toStrictEqual([
      { type: "start", model: "m" },
      { type: "done", content: "", finish_reason: "end_turn", usage: zero, timing: { total_ms: 60, time_to_first_token_ms: 60 } },
    ]);
    const empty = timedChunks<RawMessageStreamEvent>(100, [], 130);
    expect((await collect(anthropicStreamEvents("m", empty.chunks, empty.clock))).at(-1)).toStrictEqual(
      { type: "done", content: "", finish_reason: "end_turn", usage: zero, timing: { total_ms: 30, time_to_first_token_ms: 30 } },
    );
  });

  test("a stream that breaks ends with an error carrying what was used and when, and nothing after it", async () => {
    let time = 100;
    async function* breaking(after: "text" | "nothing"): AsyncIterable<RawMessageStreamEvent> {
      time = 110;
      yield { type: "message_start", message: { usage: { input_tokens: 5, output_tokens: 1 } } } as unknown as RawMessageStreamEvent;
      if (after === "text") {
        time = 120;
        yield { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } as unknown as RawMessageStreamEvent;
        time = 130;
        yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "par" } } as unknown as RawMessageStreamEvent;
      }
      time = 170;
      throw new Error("socket closed");
    }
    const usage = { input_tokens: 5, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 };
    time = 100;
    expect(await collect(anthropicStreamEvents("m", breaking("text"), () => time))).toStrictEqual([
      { type: "start", model: "m" },
      { type: "text", text: "par" },
      { type: "error", message: "socket closed", usage, timing: { total_ms: 70, time_to_first_token_ms: 30 } },
    ]);
    time = 100;
    expect(await collect(anthropicStreamEvents("m", breaking("nothing"), () => time))).toStrictEqual([
      { type: "start", model: "m" },
      { type: "error", message: "socket closed", usage, timing: { total_ms: 70, time_to_first_token_ms: 0 } },
    ]);
  });
});

describe("what goes on the wire", () => {
  const tool = { name: "look", description: "look around", input_schema: { type: "object" as const } };

  test("a request without a system prompt, tools, thinking or caching sends only the model, limit and messages, and plans no cache markers", () => {
    const plan = buildAnthropicPlan(req({ messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] }));
    expect(Object.keys(plan.params)).toEqual(["model", "max_tokens", "messages"]);
    expect(plan.placement).toStrictEqual({
      msg_breakpoints: [],
      sys_breakpoints: [],
      msg_count: 1,
      sys_blocks: 0,
      cache_enabled: false,
      has_existing_markers: false,
      breakpoints_requested: 0,
      breakpoints_placed: 0,
      breakpoints_dropped_no_anchor: 0,
      breakpoints_dropped_over_limit: 0,
    });
  });

  test("a single tool, an effort and a system prompt all reach the wire", () => {
    const params = buildAnthropicParams(req({
      system: [{ text: "be kind", label: "soul" }],
      tools: [tool],
      provider_options: { reasoning_effort: "high" },
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    }));
    expect(params.system).toEqual([{ type: "text", text: "be kind" }]);
    expect(params.tools).toEqual([tool]);
    expect(params.thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(params.output_config).toEqual({ effort: "high" });
  });

  test("an OpenRouter provider order is sent without fallbacks unless it says otherwise, and anything that isn't a routing table is left off", () => {
    const routed = (openrouter_routing: unknown): unknown => buildAnthropicParams(req({ provider_options: { openrouter_routing } })).provider;
    expect(routed({ order: ["anthropic"] })).toEqual({ order: ["anthropic"], allow_fallbacks: false });
    expect(routed({ order: ["anthropic"], allow_fallbacks: true })).toEqual({ order: ["anthropic"], allow_fallbacks: true });
    expect(routed({ sort: "price" })).toEqual({ sort: "price" });
    expect(routed("anthropic")).toBeUndefined();
    expect(routed(undefined)).toBeUndefined();
  });

  test("a cache TTL the sdk can't carry is cleared from the call's context, and one it can is kept", () => {
    const context = () => ({ character: "ada", call_type: "message", thinking_enabled: false, cache_ttl: "1h" });
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      const carried = req({ provider_options: { cache_ttl: "1h" }, context: context() });
      buildAnthropicPlan(carried);
      expect(carried.context?.cache_ttl).toBe("1h");
      const dropped = req({ sdk: "openai", provider_options: { cache_ttl: "1h" }, context: context() });
      expect(buildAnthropicPlan(dropped).placement.cache_enabled).toBe(false);
      expect(dropped.context).not.toHaveProperty("cache_ttl");
    } finally {
      warned.mockRestore();
    }
  });
});

describe("where an answer starts", () => {
  const user = (content: unknown) => ({ role: "user" as const, content: content as never });
  const assistant = { role: "assistant" as const, content: [{ type: "text" as const, text: "a" }] };

  test("a user turn of plain text, or with no blocks, starts a new answer, while one of tool results continues the last", () => {
    const opening = user([{ type: "text", text: "q" }]);
    expect(mostRecentAssistantTurnStart([opening, assistant, user("plain"), assistant])).toBe(3);
    expect(mostRecentAssistantTurnStart([opening, assistant, user([]), assistant])).toBe(3);
    expect(mostRecentAssistantTurnStart([opening, assistant, user([{ type: "tool_result", tool_use_id: "t", content: "ok" }]), assistant])).toBe(1);
  });
});

describe("markers that can't all be placed", () => {
  const cc = { type: "ephemeral" } as const;

  function warningsFrom(run: () => unknown): string[] {
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      run();
      return warned.mock.calls.map((call) => String(call[0]));
    } finally {
      warned.mockRestore();
    }
  }

  test("are reported with how many were dropped and why, and a request that placed them all says nothing", () => {
    const system = ["s1", "s2", "s3", "s4", "s5"].map((text) => ({ type: "text" as const, text }));
    expect(warningsFrom(() => placeBreakpoints([], system, cc, [], [0, 1, 2, 3, 4, 9]))).toEqual([
      "shore: dropped 2 cache breakpoint(s) of 6 requested — 1 had no block that would take a marker, 1 exceeded the 4 the API allows per request",
    ]);
    expect(warningsFrom(() => placeBreakpoints([], [{ type: "text", text: "s" }], cc, [], [0]))).toEqual([]);
  });

  test("an old system marker is cleared before a continuation places the new one", () => {
    const system = [{ type: "text" as const, text: "one", cache_control: cc }, { type: "text" as const, text: "two" }];
    placeContinuationBreakpoints([{ role: "user", content: [{ type: "text", text: "a" }] }], system, [{ text: "one", label: "SOUL.md" }, { text: "two", label: "MAP.md" }], "5m");
    expect(system.map((block) => "cache_control" in block)).toEqual([false, true]);
  });
});

describe("thinking that can't be verified", () => {
  test("a block that carries reasoning details or reasoning content of its own stays, and only a bare one goes", () => {
    const turn = (block: Record<string, unknown>) => ({ role: "assistant" as const, content: [block as never, { type: "text" as const, text: "a" }] });
    const { messages, dropped } = dropUnverifiableThinking([
      turn({ type: "thinking", thinking: "d", reasoning_details: [{ type: "reasoning.text" }] }),
      turn({ type: "thinking", thinking: "c", reasoning_content: "why" }),
      turn({ type: "thinking", thinking: "s", signature: "sig" }),
      turn({ type: "thinking", thinking: "bare" }),
    ]);
    expect(dropped).toBe(1);
    expect(messages.map((m) => m.content.length)).toEqual([2, 2, 2, 1]);
  });

  test("is counted on the call's context and warned about once, and a request with none says nothing", () => {
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      const unsigned = req({
        provider_key: "anthropic",
        context: { character: "ada", call_type: "message", thinking_enabled: false },
        messages: [
          { role: "user", content: [{ type: "text", text: "q" }] },
          { role: "assistant", content: [{ type: "thinking", thinking: "bare" }, { type: "text", text: "a" }] },
          { role: "user", content: [{ type: "text", text: "q2" }] },
        ],
      });
      buildAnthropicPlan(unsigned);
      expect(unsigned.context?.thinking_dropped).toBe(1);
      buildAnthropicPlan(req({ messages: [{ role: "user", content: [{ type: "text", text: "q" }] }] }));
      expect(warned.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("thinking block"))).toEqual([
        "shore: 1 thinking block(s) carried no signature this account can verify and could not travel to anthropic/anthropic/claude-opus-4.8; the turn goes over the wire stripped",
      ]);
    } finally {
      warned.mockRestore();
    }
  });
});
