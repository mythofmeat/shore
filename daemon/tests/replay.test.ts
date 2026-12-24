import { describe, expect, spyOn, test } from "bun:test";

import { shoreLog } from "../src/log.ts";
import { recordExtraThinkingDrops, recordTurnThinkingDrops, replayableMessages, replayableMessagesWithDrops } from "../src/llm/replay.ts";
import type { CallContext, SidecarRequest, WireMessage } from "../src/llm/types.ts";

function req(over: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk: "anthropic",
    model: "claude-opus-4-8",
    provider_key: "anthropic",
    api_key: "k",
    messages: [],
    max_tokens: 64,
    reasoning_replay: "all",
    ...over,
  };
}

function thinkingTurn(block: Record<string, unknown>, provenance: Partial<WireMessage> = {}) {
  return {
    role: "assistant" as const,
    content: [block as never, { type: "text" as const, text: "answer" }],
    ...provenance,
  };
}

const types = (msgs: WireMessage[]): string[][] => msgs.map((m) => m.content.map((b) => b.type));

describe("an opaque block travels only to the model that minted it", () => {
  const uncarried = thinkingTurn({ type: "thinking", thinking: "private chain" });
  const signed = { type: "thinking", thinking: "t", signature: "sig" };

  test("a block carrying nothing opaque survives on every sdk", () => {
    for (const sdk of ["anthropic", "openai", "zai", "deepseek", "moonshot", "gemini"] as const) {
      const out = replayableMessages(
        req({ sdk, model: "m", provider_key: sdk, messages: [uncarried] }),
      );
      expect(types(out), `${sdk} must keep uncarried thinking`).toEqual([["thinking", "text"]]);
    }
  });

  test("thinking minted by the active provider and model travels", () => {
    const out = replayableMessages(
      req({
        messages: [thinkingTurn(signed, { provider_key: "anthropic", model: "claude-opus-4-8" })],
      }),
    );
    expect(types(out)).toEqual([["thinking", "text"]]);
  });

  test("thinking minted by another model of the same provider is dropped", () => {
    const out = replayableMessages(
      req({
        messages: [thinkingTurn(signed, { provider_key: "anthropic", model: "claude-opus-4-6" })],
      }),
    );
    expect(types(out)).toEqual([["text"]]);
  });

  test("thinking minted by another provider is dropped on every sdk", () => {
    for (const sdk of ["anthropic", "openai", "zai", "gemini", "openrouter", "moonshot"] as const) {
      const out = replayableMessages(
        req({
          sdk,
          model: "m",
          provider_key: sdk,
          messages: [thinkingTurn(signed, { provider_key: "somewhere-else", model: "m" })],
        }),
      );
      expect(types(out), `${sdk} must refuse a foreign signature`).toEqual([["text"]]);
    }
  });

  test("a foreign carrier with unknown provenance is dropped", () => {
    const out = replayableMessages(
      req({
        messages: [
          thinkingTurn({ type: "thinking", thinking: "t", reasoning_details: [{ x: 1 }] }),
        ],
      }),
    );
    expect(types(out)).toEqual([["text"]]);
  });

  test("a signed block with no provenance at all is dropped rather than assumed", () => {
    const out = replayableMessages(req({ messages: [thinkingTurn(signed)] }));
    expect(types(out)).toEqual([["text"]]);
  });

  test("an OpenRouter-tagged redacted blob travels only back to OpenRouter", () => {
    const blob = {
      role: "assistant" as const,
      content: [
        { type: "redacted_thinking" as const, data: "openrouter.reasoning:abc" },
        { type: "text" as const, text: "answer" },
      ],
    };
    expect(
      types(replayableMessages(req({ sdk: "openrouter", provider_key: "openrouter", messages: [blob] }))),
    ).toEqual([["redacted_thinking", "text"]]);

    for (const sdk of ["anthropic", "moonshot"] as const) {
      expect(
        types(replayableMessages(req({ sdk, provider_key: sdk, messages: [blob] }))),
        `${sdk} must refuse an OpenRouter blob`,
      ).toEqual([["text"]]);
    }
  });
});

describe("prior-thinking replay setting", () => {
  const history: WireMessage[] = [
    { role: "user", content: [{ type: "text", text: "q1" }] },
    {
      role: "assistant",
      provider_key: "anthropic",
      model: "claude-opus-4-8",
      content: [
        { type: "thinking", thinking: "t1", signature: "s1" },
        { type: "text", text: "a1" },
      ],
    },
    { role: "user", content: [{ type: "text", text: "q2" }] },
  ];

  test("the same history always projects to the same bytes", () => {
    for (const mode of ["all", "none"] as const) {
      const r = req({ messages: history, reasoning_replay: mode });
      expect(JSON.stringify(replayableMessages(r))).toEqual(
        JSON.stringify(replayableMessages(r)),
      );
    }
  });

  test("a request's prefix is stable as turns are appended", () => {
    for (const mode of ["all", "none"] as const) {
      const prev = replayableMessages(req({ messages: history, reasoning_replay: mode }));
      const next = replayableMessages(
        req({
          messages: [...history, { role: "assistant", content: [{ type: "text", text: "a2" }] }],
          reasoning_replay: mode,
        }),
      );
      expect(next.slice(0, prev.length)).toEqual(prev);
    }
  });
});

describe("empty content", () => {
  test("whitespace-only text blocks are removed", () => {
    const out = replayableMessages(
      req({
        messages: [
          {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "tu_1", content: "ok" },
              { type: "text", text: "  " },
            ],
          },
        ],
      }),
    );
    expect(types(out)).toEqual([["tool_result"]]);
  });

  test("a turn left with nothing is dropped rather than sent empty", () => {
    const out = replayableMessages(
      req({
        messages: [
          { role: "user", content: [{ type: "text", text: "hi" }] },
          { role: "assistant", content: [{ type: "text", text: "" }] },
        ],
      }),
    );
    expect(out).toHaveLength(1);
  });
});

describe("what replay keeps and counts", () => {
  const thinking = (extra: Record<string, unknown>) => ({ type: "thinking", thinking: "t", ...extra });

  test("a foreign carrier from the active provider is dropped unless the same model minted it, while a redacted blob from that provider travels", () => {
    const fromProvider = { provider_key: "anthropic" };
    const kept = (block: Record<string, unknown>, provenance: Partial<WireMessage>) => types(replayableMessages(req({ messages: [thinkingTurn(block, provenance)] })));
    expect(kept(thinking({ reasoning_details: [{ text: "x" }] }), fromProvider)).toEqual([["text"]]);
    expect(kept(thinking({ reasoning_content: "x" }), fromProvider)).toEqual([["text"]]);
    expect(kept(thinking({ reasoning_content: "x" }), { provider_key: "anthropic", model: "claude-opus-4-8" })).toEqual([["thinking", "text"]]);
    expect(kept({ type: "redacted_thinking", data: "blob" }, fromProvider)).toEqual([["redacted_thinking", "text"]]);
    expect(kept(thinking({ signature: "sig" }), fromProvider), "a signed block from the active provider, model unknown").toEqual([["thinking", "text"]]);
    expect(kept(thinking({ signature: "sig" }), { provider_key: "zai" })).toEqual([["text"]]);
  });

  test("drops are counted by why they happened", () => {
    const foreign = thinkingTurn(thinking({ signature: "sig" }), { provider_key: "zai", model: "glm" });
    const own = thinkingTurn(thinking({ signature: "sig" }), { provider_key: "anthropic", model: "claude-opus-4-8" });
    expect(replayableMessagesWithDrops(req({ messages: [foreign, foreign] })).drops).toEqual({ strippedByPolicy: 0, unportable: 2 });
    expect(replayableMessagesWithDrops(req({ reasoning_replay: "none", messages: [own] })).drops).toEqual({ strippedByPolicy: 1, unportable: 0 });
    expect(replayableMessagesWithDrops(req({ messages: [own] })).drops).toEqual({ strippedByPolicy: 0, unportable: 0 });
  });

  test("with prior thinking off, a turn that called a tool keeps its thinking for the loop, and other turns lose theirs", () => {
    const plain = thinkingTurn(thinking({ signature: "sig" }), { provider_key: "anthropic", model: "claude-opus-4-8" });
    const calling: WireMessage = { role: "assistant", content: [thinking({ signature: "sig" }) as never, { type: "tool_use", id: "t1", name: "read", input: {} }], provider_key: "anthropic", model: "claude-opus-4-8" };
    const user: WireMessage = { role: "user", content: [{ type: "text", text: "hi" }] };
    expect(types(replayableMessages(req({ reasoning_replay: "none", messages: [user, plain, calling] })))).toEqual([["text"], ["text"], ["thinking", "tool_use"]]);
  });

  test("a turn's transient tail counts only the tail blocks that are kept, and a turn without one gets none", () => {
    const tailed: WireMessage = { role: "user", content: [{ type: "text", text: "a" }, { type: "text", text: "c" }, { type: "text", text: "  " }, { type: "text", text: "d" }], transient_tail: 3 };
    const plain: WireMessage = { role: "user", content: [{ type: "text", text: "e" }] };
    const out = replayableMessages(req({ messages: [tailed, plain] }));
    expect(out[0]).toStrictEqual({ role: "user", content: [{ type: "text", text: "a" }, { type: "text", text: "c" }, { type: "text", text: "d" }], transient_tail: 2 });
    expect(out[1]).toStrictEqual(plain);
  });
});

describe("what a call is told about thinking it could not send", () => {
  const thinking = (extra: Record<string, unknown>) => ({ type: "thinking", thinking: "t", ...extra });
  const foreign = thinkingTurn(thinking({ signature: "sig" }), { provider_key: "zai", model: "glm" });
  const own = thinkingTurn(thinking({ signature: "sig" }), { provider_key: "anthropic", model: "claude-opus-4-8" });
  const context = (over: Partial<CallContext> = {}): CallContext => ({ character: "c", call_type: "chat", thinking_enabled: true, ...over });

  function warningsFrom(run: () => unknown): string[] {
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      run();
      return warned.mock.calls.map((call) => String(call[0]));
    } finally {
      warned.mockRestore();
    }
  }

  test("the call's context counts every block dropped, whatever the reason", () => {
    const calling: WireMessage = { role: "assistant", content: [thinking({ signature: "sig" }) as never, { type: "tool_use", id: "t1", name: "read", input: {} }], provider_key: "zai", model: "glm" };
    const counted = context();
    replayableMessages(req({ reasoning_replay: "none", messages: [own, own, calling], context: counted }));
    expect(counted.thinking_dropped).toBe(3);
    const none = context({ thinking_dropped: 4 });
    replayableMessages(req({ messages: [own], context: none }));
    expect(none.thinking_dropped).toBe(0);
  });

  test("a turn with no thinking in it is never counted, even with prior thinking off", () => {
    const counted = context();
    const out = replayableMessages(req({ reasoning_replay: "none", messages: [thinkingTurn({ type: "text", text: "plain" })], context: counted }));
    expect(counted.thinking_dropped).toBe(0);
    expect(types(out)).toEqual([["text", "text"]]);
  });

  test("thinking from another model is reported in the log, and thinking dropped by the setting or kept is not", () => {
    expect(warningsFrom(() => replayableMessages(req({ messages: [foreign] })))).toEqual([
      "shore: 1 thinking block(s) were minted by another provider or model and could not travel to anthropic/claude-opus-4-8; the turn goes over the wire stripped",
    ]);
    expect(warningsFrom(() => replayableMessages(req({ reasoning_replay: "none", messages: [own] })))).toEqual([]);
    expect(warningsFrom(() => replayableMessages(req({ messages: [own] })))).toEqual([]);
  });

  test("thinking from another Claude model of the same provider travels when the active model can read it", () => {
    const from = (provider_key: string, model: string) => ({ role: "assistant" as const, content: [{ type: "thinking" as const, thinking: "hm", signature: "sig" }], provider_key, model });
    const unread = (active: string, provider: string, writer: string) => replayableMessagesWithDrops(req({ provider_key: "anthropic", model: active, messages: [from(provider, writer)] })).drops.unportable;
    expect([
      unread("claude-opus-5-6", "anthropic", "claude-opus-5-5"), unread("claude-opus-5-6", "anthropic", "claude-fable-5-2"), unread("claude-opus-5-5", "anthropic", "claude-sonnet-5"),
      unread("claude-fable-5-1", "anthropic", "claude-opus-5-5"), unread("claude-haiku-5-5", "anthropic", "claude-haiku-4-5"),
    ]).toEqual([0, 0, 0, 0, 0]);
    expect([
      unread("claude-opus-5-5", "anthropic", "claude-opus-5-6"), unread("claude-sonnet-5-6", "anthropic", "claude-opus-5-6"), unread("claude-opus-5-6", "anthropic", "claude-fable-5-1"),
      unread("claude-haiku-5-5", "anthropic", "claude-opus-5"), unread("claude-opus-5-6", "claude_agent", "claude-opus-5-6"), unread("claude-opus-5-6", "anthropic", "gpt"), unread("claude-opus-5", "anthropic", "claude-opus-4-8"),
    ]).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });

  test("a turn of several rounds counts the most thinking any one of them lost", () => {
    const counted = context();
    for (const lost of [82, 80, 82]) recordTurnThinkingDrops(req({ context: counted }), lost);
    expect(counted.thinking_dropped).toBe(82);
    expect(() => { recordTurnThinkingDrops(req(), 2); }).not.toThrow();
  });

  test("thinking a provider drops later adds to the count, and dropping none leaves the count as it was", () => {
    const counted = context({ thinking_dropped: 2 });
    recordExtraThinkingDrops(req({ context: counted }), 3);
    expect(counted.thinking_dropped).toBe(5);
    const fresh = context();
    recordExtraThinkingDrops(req({ context: fresh }), 1);
    expect(fresh.thinking_dropped).toBe(1);
    const untouched = context();
    recordExtraThinkingDrops(req({ context: untouched }), 0);
    expect(untouched).not.toHaveProperty("thinking_dropped");
    expect(() => { recordExtraThinkingDrops(req(), 2); }).not.toThrow();
  });
});
