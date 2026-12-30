import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelUsage } from "@anthropic-ai/claude-agent-sdk";

import { claudeAccountBusy, claudeAccountInUse, claudeLogins, configureClaudePlanLimits } from "../src/ledger/plan_limits.ts";
import type { ClaudePlanUsageQuery } from "../src/llm/claude_plan_limits.ts";
import type { ClaudeSignInQuery } from "../src/llm/claude_sign_in.ts";
import { providerEventIteration } from "../src/llm/provider_events.ts";
import { ClaudeAgentProvider, claudeAgentEnvironment, reportedContextWindow, type ClaudeAgentContextSize } from "../src/llm/providers/claude_agent.ts";
import { readLearnedContextSizes } from "../src/llm/context_sizes.ts";
import { AbortError } from "../src/llm/abort.ts";
import { resolveShoreDirs } from "../src/config/dirs.ts";
import { fakeAgent, type FakeScript } from "../src/testing/fake_agent_query.ts";
import type { SidecarRequest, StreamEvent } from "../src/llm/types.ts";
import { restoreTestEnv, setTestEnv, unsetTestEnv } from "./support/env.ts";
import { outcomeOf } from "./support/outcome.ts";

async function bookDir(): Promise<string> {
  return await mkdtemp(join(tmpdir(), "shore-agent-book-"));
}

function request(overrides: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk: "claude_agent",
    model: "claude-opus-5",
    api_key: "",
    messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    max_tokens: 4096,
    reasoning_replay: "all",
    ...overrides,
  };
}

async function collect(
  script: FakeScript | FakeScript[],
  req: SidecarRequest = request(),
  signal?: AbortSignal,
): Promise<{ events: StreamEvent[]; agent: ReturnType<typeof fakeAgent>; path: string }> {
  const dir = await bookDir();
  const path = join(dir, "sessions.json");
  const agent = fakeAgent(script);
  const provider = new ClaudeAgentProvider({ runQuery: agent.query, bookPath: () => path });
  const events: StreamEvent[] = [];
  for await (const event of provider.stream(req, signal)) events.push(event);
  return { events, agent, path };
}

describe("the options the SDK is run with", () => {
  test("every built-in tool and skill is off, and the harness cannot compact", async () => {
    const { agent } = await collect({ rounds: [{ blocks: [{ kind: "text", text: "hi" }] }] });
    const options = agent.calls[0]?.options;
    expect(options?.tools).toEqual([]);
    expect(options?.skills).toEqual([]);
    expect(options?.settings).toEqual({ autoCompactEnabled: false });
    expect(options?.settingSources).toEqual([]);
    expect(options?.strictMcpConfig).toBe(true);
    expect(options?.disallowedTools).toContain("Task");
    expect(options?.disallowedTools).toContain("Agent");
  });

  test("tool calls run in bypass mode, with no one asked about them and no classifier model", async () => {
    const { agent } = await collect({ rounds: [{ blocks: [{ kind: "text", text: "hi" }] }] });
    expect(agent.calls[0]?.options).toMatchObject({ permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true });
    expect(agent.calls[0]?.options).not.toHaveProperty("canUseTool");
  });
});

describe("the environment the subprocess is given", () => {
  async function envOf(req: SidecarRequest): Promise<Record<string, string>> {
    const { agent } = await collect({ rounds: [{ blocks: [{ kind: "text", text: "hi" }] }] }, req);
    return (agent.calls[0]?.options.env ?? {}) as Record<string, string>;
  }

  test("the daemon's own Anthropic key is not inherited, so a subscription turn stays one", async () => {
    setTestEnv("ANTHROPIC_API_KEY", "sk-ant-daemon-key");
    try {
      expect(await envOf(request({ api_key: "" }))).not.toHaveProperty("ANTHROPIC_API_KEY");
    } finally {
      restoreTestEnv();
    }
  });

  test("a key the request actually carries is passed on", async () => {
    expect((await envOf(request({ api_key: "sk-ant-asked-for" }))).ANTHROPIC_API_KEY).toBe(
      "sk-ant-asked-for",
    );
  });

  test.each(["/shared/claude", ""])("the credential-store override is preserved exactly: %j", async (directory) => {
    setTestEnv("CLAUDE_SECURESTORAGE_CONFIG_DIR", directory);
    try {
      expect((await envOf(request())).CLAUDE_SECURESTORAGE_CONFIG_DIR).toBe(directory);
    } finally {
      restoreTestEnv();
    }
  });

  test.each(["/shared/claude", undefined])("session restore keeps the original credential store: %j", async (directory) => {
    if (directory === undefined) unsetTestEnv("CLAUDE_CONFIG_DIR");
    else setTestEnv("CLAUDE_CONFIG_DIR", directory);
    unsetTestEnv("CLAUDE_SECURESTORAGE_CONFIG_DIR");
    try {
      expect((await envOf(request())).CLAUDE_SECURESTORAGE_CONFIG_DIR).toBe(directory ?? "");
    } finally {
      restoreTestEnv();
    }
  });

  test("the CLI is told not to turn an omitted thinking display into updates", async () => {
    expect((await envOf(request())).CLAUDE_CODE_THINKING_DISPLAY_UPDATES).toBe("0");
  });

  test("nothing else of the daemon's environment leaks in", async () => {
    setTestEnv("SHORE_SECRET_FIXTURE", "do-not-forward");
    try {
      expect(Object.keys(await envOf(request()))).not.toContain("SHORE_SECRET_FIXTURE");
    } finally {
      restoreTestEnv();
    }
  });
});

describe("what the options carry", () => {
  const once: FakeScript = { rounds: [{ blocks: [{ kind: "text", text: "hi" }] }] };

  test("the config folder and base URL are passed on only when there are any", async () => {
    unsetTestEnv("CLAUDE_CONFIG_DIR");
    try {
      expect((await collect(once)).agent.calls[0]?.options.env ?? {}).not.toHaveProperty("CLAUDE_CONFIG_DIR");
      const bare = claudeAgentEnvironment();
      expect(bare).not.toHaveProperty("CLAUDE_CONFIG_DIR");
      expect(bare).not.toHaveProperty("ANTHROPIC_BASE_URL");
      const given = claudeAgentEnvironment("https://proxy.example", "", "/claude/login");
      expect(given.CLAUDE_CONFIG_DIR).toBe("/claude/login");
      expect(given.ANTHROPIC_BASE_URL).toBe("https://proxy.example");
      setTestEnv("CLAUDE_CONFIG_DIR", "/claude/config");
      expect(((await collect(once)).agent.calls[0]?.options.env ?? {}).CLAUDE_CONFIG_DIR).toBe("/claude/config");
    } finally {
      restoreTestEnv();
    }
  });

  test("the system prompt goes as a custom prompt that is not snapshotted, the cache lifetime only when set, partial messages on, and one turn without tools", async () => {
    const plain = (await collect(once)).agent.calls[0]?.options;
    expect(plain?.settings).toStrictEqual({ autoCompactEnabled: false });
    expect(plain?.includePartialMessages).toBe(true);
    expect(plain?.maxTurns).toBe(1);
    expect(plain).not.toHaveProperty("systemPrompt");
    expect(plain?.env ?? {}).not.toHaveProperty("MAX_MCP_OUTPUT_TOKENS");
    const shaped = (await collect(once, request({ system: [{ text: "be kind", label: "soul" }], provider_options: { cache_ttl: "1h" } }))).agent.calls[0]?.options;
    expect(shaped?.systemPrompt).toStrictEqual({ type: "custom", prompt: "be kind", snapshot: false });
    expect(shaped?.settings).toStrictEqual({ autoCompactEnabled: false, promptCacheTtl: "1h" });
  });

  test("thinking is adaptive and summarised unless asked otherwise, and only an effort the SDK knows is passed on", async () => {
    const plain = (await collect(once)).agent.calls[0]?.options;
    expect(plain?.thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(plain).not.toHaveProperty("effort");
    const asked = (await collect(once, request({ provider_options: { thinking_display: "omitted", reasoning_effort: "xhigh" } }))).agent.calls[0]?.options;
    expect(asked?.thinking).toEqual({ type: "adaptive", display: "omitted" });
    expect(asked?.effort).toBe("xhigh");
    for (const effort of ["off", "turbo"]) {
      expect((await collect(once, request({ provider_options: { reasoning_effort: effort } }))).agent.calls[0]?.options).not.toHaveProperty("effort");
    }
  });

  test("a system message in the conversation is not part of what the SDK is handed", async () => {
    const { agent } = await collect(once, request({ messages: [
      { role: "user", content: [{ type: "text", text: "hello" }] },
      { role: "system", content: [{ type: "text", text: "It is late." }] },
    ] }));
    expect(agent.calls[0]?.options).not.toHaveProperty("resume");
    const prompt: unknown[] = [];
    for await (const message of agent.calls[0]?.prompt ?? []) prompt.push(message.message.content);
    expect(prompt).toEqual([[{ type: "text", text: "hello" }]]);
  });

  test("a regenerated reply forks the session at the reply before it, while a new turn just continues", async () => {
    const dir = await bookDir();
    const path = join(dir, "sessions.json");
    const agent = fakeAgent({ rounds: [{ blocks: [{ kind: "text", text: "first" }] }, { blocks: [{ kind: "text", text: "second" }] }, { blocks: [{ kind: "text", text: "again" }] }] });
    const provider = new ClaudeAgentProvider({ runQuery: agent.query, bookPath: () => path });
    const run = async (messages: SidecarRequest["messages"]): Promise<string> => {
      let text = "";
      for await (const event of provider.stream(request({ messages }))) if (event.type === "text") text += event.text;
      return text;
    };
    const ask = { role: "user" as const, content: [{ type: "text" as const, text: "hello" }] };
    const first = await run([ask]);
    const then = { role: "user" as const, content: [{ type: "text" as const, text: "and then?" }] };
    await run([ask, { role: "assistant", content: [{ type: "text", text: first }] }, then]);
    await run([ask, { role: "assistant", content: [{ type: "text", text: first }] }, then]);
    const [, continued, regenerated] = agent.calls.map((call) => call.options);
    expect(continued?.resume).toBeDefined();
    expect(continued).not.toHaveProperty("forkSession");
    expect(continued).not.toHaveProperty("resumeSessionAt");
    expect(regenerated?.forkSession).toBe(true);
    expect(typeof regenerated?.resumeSessionAt).toBe("string");
  });
});

const SESSION = "session-fake";

interface Tokens {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

function streamFrame(event: Record<string, unknown>): Record<string, unknown> {
  return { type: "stream_event", event, parent_tool_use_id: null, uuid: crypto.randomUUID(), session_id: SESSION };
}

function messageStart(id: string): Record<string, unknown> {
  return streamFrame({ type: "message_start", message: { id, type: "message", role: "assistant", model: "claude-opus-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } });
}

function callStart(index: number, id: string): Record<string, unknown> {
  return streamFrame({ type: "content_block_start", index, content_block: { type: "tool_use", id, name: "read", input: {} } });
}

function wholeMessage(id: string, content: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "assistant",
    message: { id, type: "message", role: "assistant", model: "claude-opus-5", content, stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } },
    parent_tool_use_id: null,
    uuid: `${id}_whole_${crypto.randomUUID()}`,
    session_id: SESSION,
    ...extra,
  };
}

function finished(events: readonly StreamEvent[]): Extract<StreamEvent, { type: "done" }> {
  const found = events.find((event) => event.type === "done");
  if (found === undefined) throw new Error(`no done event in ${JSON.stringify(events)}`);
  return found;
}

function failure(events: readonly StreamEvent[]): Extract<StreamEvent, { type: "error" }> {
  const found = events.find((event) => event.type === "error");
  if (found === undefined) throw new Error(`no error event in ${JSON.stringify(events)}`);
  return found;
}

function pieces(events: readonly StreamEvent[]): unknown[] {
  return events.flatMap((event): unknown[] => event.type === "done" || event.type === "error" ? [event.type] : [event]);
}

const MIXED: FakeScript["rounds"][number]["blocks"] = [
  { kind: "thinking", text: "ponder", signature: "sig-1" },
  { kind: "text", text: "Hello" },
  { kind: "redacted_thinking", data: "opaque" },
  { kind: "thinking", text: "more" },
  { kind: "text", text: " again" },
];

const MIXED_EVENTS: unknown[] = [
  { type: "start", model: "claude-opus-5" },
  { type: "thinking", text: "ponder" },
  { type: "thinking_signature", signature: "sig-1" },
  { type: "text", text: "Hello" },
  { type: "redacted_thinking", data: "opaque" },
  { type: "thinking", text: "more" },
  { type: "text", text: " again" },
  "done",
];

const MIXED_BLOCKS: unknown[] = [
  { type: "thinking", thinking: "ponder", signature: "sig-1" },
  { type: "text", text: "Hello" },
  { type: "redacted_thinking", data: "opaque" },
  { type: "thinking", thinking: "more" },
  { type: "text", text: " again" },
];

describe("what a reply looks like to the caller", () => {
  test("a streamed reply arrives once, piece by piece, and its blocks keep their order and their own signatures", async () => {
    const { events } = await collect({ rounds: [{ blocks: MIXED }] });
    expect(pieces(events)).toEqual(MIXED_EVENTS);
    expect(finished(events).content).toBe("Hello again");
    expect(finished(events).content_blocks).toEqual(MIXED_BLOCKS);
  });

  test("a reply the SDK hands over whole, without streaming it, arrives the same way", async () => {
    const { events } = await collect({ rounds: [{ blocks: MIXED, unstreamed: true }] });
    expect(pieces(events)).toEqual(MIXED_EVENTS);
    expect(finished(events).content_blocks).toEqual(MIXED_BLOCKS);
  });

  test("each block is closed off when the next kind begins, and thinking keeps only its own signature", async () => {
    const blocks: FakeScript["rounds"][number]["blocks"] = [
      { kind: "thinking", text: "ponder", signature: "sig-1" },
      { kind: "redacted_thinking", data: "opaque" },
      { kind: "text", text: "Hello" },
      { kind: "thinking", text: "more" },
      { kind: "text", text: " again" },
    ];
    for (const unstreamed of [false, true]) {
      const { events } = await collect({ rounds: [{ blocks, unstreamed }] });
      expect(finished(events).content_blocks).toEqual([
        { type: "thinking", thinking: "ponder", signature: "sig-1" },
        { type: "redacted_thinking", data: "opaque" },
        { type: "text", text: "Hello" },
        { type: "thinking", thinking: "more" },
        { type: "text", text: " again" },
      ]);
    }
  });

  test("two thinking blocks in a row, like reasoning and then a note before a call, stay two, each with its own signature", async () => {
    const blocks: FakeScript["rounds"][number]["blocks"] = [
      { kind: "thinking", text: "ponder", signature: "sig-1" },
      { kind: "thinking", text: "The bed is dry.", signature: "sig-2" },
      { kind: "text", text: "Done." },
    ];
    for (const unstreamed of [false, true]) {
      const { events } = await collect({ rounds: [{ blocks, unstreamed }] });
      expect(finished(events).content_blocks).toEqual([
        { type: "thinking", thinking: "ponder", signature: "sig-1" },
        { type: "thinking", thinking: "The bed is dry.", signature: "sig-2" },
        { type: "text", text: "Done." },
      ]);
    }
  });

  test("a reply that ends in thinking keeps that thinking", async () => {
    const { events } = await collect({ rounds: [{ blocks: [{ kind: "text", text: "Hmm." }, { kind: "thinking", text: "still thinking", signature: "sig-2" }] }] });
    expect(finished(events).content_blocks).toEqual([
      { type: "text", text: "Hmm." },
      { type: "thinking", thinking: "still thinking", signature: "sig-2" },
    ]);
  });

  test("text the CLI made up itself never reaches the caller", async () => {
    const { events } = await collect({ rounds: [{ blocks: [{ kind: "text", text: "No response requested." }], synthetic: true }] });
    expect(pieces(events)).toEqual([{ type: "start", model: "claude-opus-5" }, "done"]);
  });

  test("an attempt the SDK abandoned is replaced by the reply that followed it, streamed or whole", async () => {
    for (const unstreamed of [false, true]) {
      const { events } = await collect({ rounds: [{ abandoned: [{ kind: "text", text: "Half a th" }], blocks: [{ kind: "text", text: "A whole thought." }], unstreamed }] });
      expect(finished(events).content).toBe("A whole thought.");
      expect(finished(events).content_blocks).toEqual([{ type: "text", text: "A whole thought." }]);
    }
  });

  test("frames from an agent the SDK ran on its own are left out, with one warning however many there are", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { events } = await collect({ rounds: [
        { blocks: [{ kind: "text", text: "inner" }], nested: true },
        { blocks: [{ kind: "text", text: "deeper" }], nested: true, unstreamed: true },
        { blocks: [{ kind: "text", text: "outer" }] },
      ] });
      expect(finished(events).content).toBe("outer");
      expect(events.filter((event) => event.type === "text")).toEqual([{ type: "text", text: "outer" }]);
      expect(warn.mock.calls.filter((call) => String(call[0]).includes("nested frames"))).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  test("a call the SDK sends whole twice, after streaming its start, is reported once with its full input", async () => {
    const call = { type: "tool_use", id: "toolu_x", name: "read", input: { path: "a" } };
    const { events } = await collect({ rounds: [], frames: [
      messageStart("m1"),
      callStart(0, "toolu_x"),
      streamFrame({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{\"pa" } }),
      streamFrame({ type: "content_block_stop", index: 0 }),
      wholeMessage("m1", [call]),
      wholeMessage("m1", [{ type: "text", text: "" }, call]),
      streamFrame({ type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: {} }),
      streamFrame({ type: "message_stop" }),
    ] });
    expect(events.filter((event) => event.type === "tool_use")).toEqual([{ type: "tool_use", id: "toolu_x", name: "read", input: { path: "a" } }]);
    expect(finished(events).finish_reason).toBe("tool_use");
  });

  test("a call an abandoned attempt started is not released by a later message, streamed or whole", async () => {
    const call = { type: "tool_use", id: "toolu_x", name: "read", input: { path: "a" } };
    const later = await collect({ rounds: [], frames: [
      messageStart("m1"),
      callStart(0, "toolu_x"),
      messageStart("m2"),
      wholeMessage("m2", [{ type: "text", text: "On second thought." }, call]),
    ] });
    expect(later.events.filter((event) => event.type === "tool_use")).toEqual([]);
    const whole = await collect({ rounds: [], frames: [
      messageStart("m1"),
      callStart(0, "toolu_x"),
      wholeMessage("m2", [call]),
    ] });
    expect(whole.events.filter((event) => event.type === "tool_use")).toEqual([{ type: "tool_use", id: "toolu_x", name: "read", input: { path: "a" } }]);
  });

  test("a block of a kind Shore doesn't take is passed over in a reply handed over whole", async () => {
    const { events } = await collect({ rounds: [], frames: [wholeMessage("m1", [
      { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "weather" } },
      { type: "text", text: "Found it." },
    ])] });
    expect(finished(events).content_blocks).toEqual([{ type: "text", text: "Found it." }]);
  });

  test("a whole message the SDK sends again is not reported again", async () => {
    const again = wholeMessage("m1", [{ type: "text", text: "Once." }]);
    const { events } = await collect({ rounds: [], frames: [again, again] });
    expect(events.filter((event) => event.type === "text")).toEqual([{ type: "text", text: "Once." }]);
  });
});

describe("what a turn says about the model turning it down", () => {
  const dropped = (...paths: string[]) => paths.map((path) => ({ type: "thinking_dropped", path, reason: "end_user_binding_mismatch" }));

  test("earlier thinking the model couldn't read is counted once a block, as the most any round of the turn left out", async () => {
    const context = { character: "ada", ledger: "", call_type: "message", thinking_enabled: true };
    const req = request({ context: { ...context } });
    await collect({ rounds: [
      { blocks: [{ kind: "text", text: "Looking." }], inputTransformations: dropped("messages.1.content.0", "messages.1.content.0", "messages.3.content.0") },
      { blocks: [{ kind: "text", text: "Done." }], inputTransformations: [...dropped("messages.1.content.0"), { type: "other", path: "messages.5" }] },
    ] }, req);
    expect(req.context?.thinking_dropped).toBe(2);
    const whole = request({ context: { ...context } });
    await collect({ rounds: [{ blocks: [{ kind: "text", text: "Done." }] }] }, whole);
    expect(whole.context?.thinking_dropped).toBe(0);
  });

  test("a failure after the model refused is marked as a refusal, and any other isn't", async () => {
    const ending = async (stopReason: string) => {
      const { events } = await collect({ rounds: [{ blocks: [{ kind: "text", text: "" }], stopReason }], throwOn: new Error("API Error: Opus 5.6's safeguards flagged this message.") });
      return events.flatMap((event) => event.type === "error" ? [[event.message, event.refused]] : []);
    };
    expect(await ending("refusal")).toEqual([["API Error: Opus 5.6's safeguards flagged this message.", true]]);
    expect(await ending("end_turn")).toEqual([["API Error: Opus 5.6's safeguards flagged this message.", undefined]]);
  });
});

describe("why a reply was refused", () => {
  const why = { type: "refusal", category: "cyber", explanation: "It could enable cyber harm." };
  const refusedWith = async (stopDetails: Record<string, unknown> | undefined, throwOn: unknown) => {
    const { events } = await collect({ rounds: [{ blocks: [{ kind: "text", text: "Well" }], stopReason: "refusal", ...(stopDetails === undefined ? {} : { stopDetails }) }], ...(throwOn === undefined ? {} : { throwOn }) });
    const last = events.at(-1);
    return last?.type === "error" ? [last.message, last.stop_details] : last?.type === "done" ? [last.finish_reason, last.stop_details] : [];
  };

  test("is kept with the failure and opens what it says, as Claude Code's own text leaves the explanation out", async () => {
    expect(await refusedWith(why, new Error("API Error: flagged. Details: `[cyber]`"))).toEqual(["It could enable cyber harm.\n\nAPI Error: flagged. Details: `[cyber]`", why]);
    expect(await refusedWith(why, new Error("API Error: It could enable cyber harm."))).toEqual(["API Error: It could enable cyber harm.", why]);
    const unexplained = { ...why, explanation: null };
    expect(await refusedWith(unexplained, new Error("API Error: flagged."))).toEqual(["API Error: flagged.", unexplained]);
    expect(await refusedWith(undefined, new Error("API Error: flagged."))).toEqual(["API Error: flagged.", undefined]);
    expect((await refusedWith(why, new AbortError("stopped by the user")))[0], "a reply that was stopped has no failure to explain").not.toContain(why.explanation);
  });

  test("is kept with a turn that ends without failing, however the reply came", async () => {
    expect(await refusedWith(why, undefined)).toEqual(["refusal", why]);
    const { events } = await collect({ rounds: [{ blocks: [{ kind: "text", text: "Well" }], stopReason: "refusal", stopDetails: why, unstreamed: true }] });
    expect(finished(events).stop_details).toEqual(why);
  });
});

describe("how a turn ends", () => {
  test.each([
    ["the stream's stop reason wins over the result's", { rounds: [{ blocks: [{ kind: "text", text: "cut" }], stopReason: "max_tokens" }], resultStopReason: "end_turn" }, "max_tokens"],
    ["a whole reply's stop reason wins over the result's", { rounds: [{ blocks: [{ kind: "text", text: "cut" }], stopReason: "max_tokens", unstreamed: true }], resultStopReason: "end_turn" }, "max_tokens"],
    ["with nothing streamed, the result's stop reason is used", { rounds: [], resultStopReason: "refusal" }, "refusal"],
    ["a stream that never gave a stop reason defers to the result", { rounds: [{ blocks: [{ kind: "text", text: "paused" }], stopReason: null }], resultStopReason: "pause_turn" }, "pause_turn"],
    ["with no stop reason anywhere the turn ended normally", { rounds: [] }, "end_turn"],
    ["a run the SDK cut short says how", { rounds: [{ blocks: [{ kind: "text", text: "and" }] }], subtype: "error_max_turns", resultStopReason: "end_turn" }, "error_max_turns"],
  ] satisfies [string, FakeScript, string][])("%s", async (_name, script, reason) => {
    const { events } = await collect(script);
    expect(finished(events).finish_reason).toBe(reason);
  });

  const started: [string, Tokens][] = [
    ["fresh input", { input_tokens: 3, cache_read_input_tokens: 3 }],
    ["cached input", { cache_read_input_tokens: 2, cache_creation_input_tokens: 2 }],
    ["one token", { input_tokens: 1 }],
  ];

  test.each(started)("the turn's usage is the result's, and its context is what the last round started with: %s", async (_name, startUsage) => {
    const { events } = await collect({
      rounds: [{ blocks: [{ kind: "text", text: "ok" }], startUsage, deltaUsage: { output_tokens: 5 } }],
      resultUsage: { input_tokens: 7, output_tokens: 9 },
    });
    expect(finished(events).usage).toEqual({ input_tokens: 7, output_tokens: 9, cache_read_tokens: 0, cache_creation_tokens: 0 });
    expect(finished(events).context_usage).toEqual({
      input_tokens: startUsage.input_tokens ?? 0,
      output_tokens: 5,
      cache_read_tokens: startUsage.cache_read_input_tokens ?? 0,
      cache_creation_tokens: startUsage.cache_creation_input_tokens ?? 0,
    });
  });

  test("a result that leaves out token counts counts them as none, and a round that read no input reports no context", async () => {
    const { events } = await collect({ rounds: [{ blocks: [{ kind: "text", text: "ok" }] }], resultUsage: { cache_read_input_tokens: 4, cache_creation_input_tokens: 6 } });
    expect(finished(events).usage).toEqual({ input_tokens: 0, output_tokens: 0, cache_read_tokens: 4, cache_creation_tokens: 6 });
    expect(finished(events)).not.toHaveProperty("context_usage");
  });

  test("timing runs from the call to the first piece of the reply and to the end", async () => {
    const t0 = Date.parse("2026-03-01T09:00:00Z");
    setSystemTime(new Date(t0));
    try {
      const { events } = await collect({
        rounds: [
          { blocks: [{ kind: "text", text: "first" }], before: () => { setSystemTime(new Date(t0 + 100)); } },
          { blocks: [{ kind: "text", text: "second" }], before: () => { setSystemTime(new Date(t0 + 200)); } },
        ],
        beforeResult: () => { setSystemTime(new Date(t0 + 250)); },
      });
      expect(finished(events).timing).toEqual({ total_ms: 250, time_to_first_token_ms: 100 });
      setSystemTime(new Date(t0));
      const silent = await collect({ rounds: [], beforeResult: () => { setSystemTime(new Date(t0 + 40)); } });
      expect(finished(silent.events).timing).toEqual({ total_ms: 40, time_to_first_token_ms: 40 });
    } finally {
      setSystemTime();
    }
  });

  test("a request that carries tools is refused, since only the tool loop can run them", async () => {
    const { events, agent } = await collect({ rounds: [] }, request({ tools: [{ name: "read", description: "Read a file", input_schema: { type: "object" } }] }));
    expect(failure(events).message).toBe("Tool-capable generation requires a tool executor; use the shared tool loop");
    expect(agent.calls).toHaveLength(0);
  });

  test("a turn the SDK compacts partway through fails, since its history no longer matches Shore's", async () => {
    const { events } = await collect({ rounds: [{ blocks: [{ kind: "text", text: "so" }] }], compactMidTurn: true });
    expect(failure(events).message).toBe("claude_agent: the SDK compacted mid-turn, so its history no longer matches shore's");
  });

  test("a turn whose history the SDK could not store fails, saying why", async () => {
    const { events } = await collect({ rounds: [], frames: [{ type: "system", subtype: "mirror_error", error: "disk full", session_id: SESSION, uuid: "m-1" }] });
    expect(failure(events).message).toBe("claude_agent: failed to persist native history: disk full");
  });
});

describe("an account that refuses the call", () => {
  beforeEach(async () => {
    const home = await bookDir();
    configureClaudePlanLimits({ home, cacheDir: home });
  });

  afterEach(() => {
    configureClaudePlanLimits();
  });

  test.each([
    ["rate_limit", "You've hit your limit.", 429, "rate_limit_error", "usage limit reached: You've hit your limit."],
    ["billing_error", undefined, 402, "billing_error", "payment required"],
    ["authentication_failed", "Please sign in.", 401, "authentication_error", "authentication failed: Please sign in."],
  ])("a %s refusal ends the turn with an error that says so and carries the API's status", async (apiError, said, status, type, reason) => {
    const { events } = await collect({ rounds: [{ blocks: said === undefined ? [] : [{ kind: "text", text: said }], apiError }] });
    const error = failure(events);
    expect(error.message).toBe(`HTTP ${String(status)}: ${reason}`);
    expect(error.cause).toMatchObject({ name: "ClaudeAccountRefusal", status, body: JSON.stringify({ type: "error", error: { type, message: reason } }) });
    expect(events.filter((event) => event.type === "text")).toEqual([]);
  });

  test("an account whose sign-in failed is marked signed out, and one that is only limited is not", async () => {
    await collect({ rounds: [{ blocks: [], apiError: "rate_limit" }] });
    expect(claudeLogins().map((login) => login.signed_out)).toEqual([false]);
    await collect({ rounds: [{ blocks: [], apiError: "authentication_failed" }] });
    expect(claudeLogins().map((login) => login.signed_out)).toEqual([true]);
  });

  test("an error that is not the account's doesn't fail the turn", async () => {
    const { events } = await collect({ rounds: [{ blocks: [{ kind: "text", text: "Overloaded." }], apiError: "overloaded" }, { blocks: [{ kind: "text", text: "Here you go." }] }] });
    expect(finished(events).content).toBe("Here you go.");
  });

  test("a refusal that comes after a call started streaming does not release that call", async () => {
    const { events } = await collect({ rounds: [], frames: [
      messageStart("m1"),
      callStart(0, "toolu_x"),
      wholeMessage("m1", [{ type: "tool_use", id: "toolu_x", name: "read", input: {} }], { error: "rate_limit" }),
    ] });
    expect(events.filter((event) => event.type === "tool_use")).toEqual([]);
    expect(failure(events).message).toBe("HTTP 429: usage limit reached");
  });
});

describe("what the SDK reports along the way", () => {
  test("rate limits, the start of the session and the result are recorded as provider events, and nothing else is", async () => {
    const rateLimit = { type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.25 }, uuid: "r-1", session_id: SESSION };
    const init = { type: "system", subtype: "init", session_id: SESSION, uuid: "i-1", model: "claude-opus-5", claude_code_version: "9.9.9", apiKeySource: "none", cwd: "/tmp", tools: [] };
    const other = { type: "system", subtype: "hook_response", session_id: SESSION, uuid: "h-1" };
    const recorded: unknown[] = [];
    const dir = await bookDir();
    const agent = fakeAgent({ rounds: [{ blocks: [{ kind: "text", text: "hi" }] }], frames: [rateLimit, init, other] });
    const provider = new ClaudeAgentProvider({ runQuery: agent.query, bookPath: () => join(dir, "sessions.json") });
    const events: StreamEvent[] = [];
    for await (const event of providerEventIteration((provided) => recorded.push(provided.event), () => provider.stream(request()))) events.push(event);
    expect(events.at(-1)?.type).toBe("done");
    expect(recorded).toEqual([
      rateLimit,
      { type: "system", subtype: "init", session_id: SESSION, model: "claude-opus-5", claude_code_version: "9.9.9", apiKeySource: "none" },
      {
        type: "result", subtype: "success", session_id: SESSION, uuid: "result-1",
        usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        modelUsage: {}, total_cost_usd: 0, num_turns: 1, duration_ms: 1, duration_api_ms: 1,
      },
    ]);
  });
});

describe("the run behind a turn", () => {
  test("a caller that already gave up, or gives up partway, stops the run", async () => {
    const gone = new AbortController();
    gone.abort();
    const before = await collect({ rounds: [{ blocks: [{ kind: "text", text: "never" }] }] }, request(), gone.signal);
    expect(failure(before.events).aborted).toBe(true);
    const leaving = new AbortController();
    const partway = await collect({ rounds: [
      { blocks: [{ kind: "text", text: "so" }] },
      { blocks: [{ kind: "text", text: "never" }], before: () => { leaving.abort(); } },
    ] }, request(), leaving.signal);
    expect(failure(partway.events).aborted).toBe(true);
    expect(partway.events.filter((event) => event.type === "text")).toEqual([{ type: "text", text: "so" }]);
  });

  test("the account is held while the run goes and let go after, and a failed run is stopped", async () => {
    const busy: boolean[] = [];
    const { events, agent } = await collect({ rounds: [{ blocks: [], before: () => { busy.push(claudeAccountBusy(claudeAccountInUse())); } }], throwOn: new Error("the CLI fell over") });
    expect(failure(events).message).toBe("the CLI fell over");
    expect(busy).toEqual([true]);
    expect(claudeAccountBusy(claudeAccountInUse())).toBe(false);
    expect(agent.calls[0]?.options.abortController?.signal.aborted).toBe(true);
  });

  test("generate gives the finished reply, or throws the turn's error", async () => {
    const dir = await bookDir();
    const t0 = Date.parse("2026-03-01T09:00:00Z");
    setSystemTime(new Date(t0));
    try {
      const agent = fakeAgent([
        { rounds: [{ blocks: [{ kind: "text", text: "Hi there." }], before: () => { setSystemTime(new Date(t0 + 10)); } }], resultUsage: { input_tokens: 4, output_tokens: 2 }, beforeResult: () => { setSystemTime(new Date(t0 + 30)); } },
        { rounds: [], throwOn: new Error("the CLI fell over") },
      ]);
      const provider = new ClaudeAgentProvider({ runQuery: agent.query, bookPath: () => join(dir, "sessions.json") });
      expect(await provider.generate(request())).toEqual({
        content: "Hi there.",
        content_blocks: [{ type: "text", text: "Hi there." }],
        finish_reason: "end_turn",
        usage: { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 },
        timing: { total_ms: 30, time_to_first_token_ms: 10 },
        model: "claude-opus-5",
      });
      expect(await outcomeOf(provider.generate(request()))).toThrow("the CLI fell over");
    } finally {
      setSystemTime();
    }
  });
});

describe("what a provider can do beyond replying", () => {
  test("plan limits are read through the login asked about, or are unavailable without a way to ask", async () => {
    const asked: Record<string, string>[] = [];
    const planQuery = ((params: { options?: { env?: Record<string, string> } }) => {
      asked.push(params.options?.env ?? {});
      return {
        accountInfo: () => Promise.resolve({ email: "ada@example.com" }),
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () => Promise.resolve({
          subscription_type: "max", rate_limits_available: true,
          rate_limits: { five_hour: { utilization: 40, resets_at: null }, seven_day: null },
        }),
        close: () => {},
      };
    }) as unknown as ClaudePlanUsageQuery;
    const account = { name: "ada", configDir: "/claude/ada" };
    expect(await new ClaudeAgentProvider().planLimits(account)).toEqual({ status: "unavailable" });
    expect(await new ClaudeAgentProvider({ planQuery }).planLimits(account)).toEqual({
      status: "ok", email: "ada@example.com",
      poll: { subscription_type: "max", five_hour: { percent_used: 0.4, resets_at: null }, seven_day: null },
    });
    expect(asked.map((env) => env.CLAUDE_CONFIG_DIR)).toEqual(["/claude/ada"]);
  });

  test("a sign-in runs in the login's own folder, or is refused without a way to run one", async () => {
    const asked: Record<string, string>[] = [];
    const signInQuery = ((params: { options?: { env?: Record<string, string> } }) => {
      asked.push(params.options?.env ?? {});
      return {
        claudeAuthenticate: () => Promise.resolve({ manualUrl: "https://claude.ai/oauth/authorize?state=st-1" }),
        claudeOAuthCallback: () => Promise.resolve({ account: { email: "ada@example.com" } }),
        close: () => {},
      };
    }) as unknown as ClaudeSignInQuery;
    expect(await outcomeOf(new ClaudeAgentProvider().signIn("/claude/ada"))).toThrow("this daemon can't sign Claude logins in");
    const flow = await new ClaudeAgentProvider({ signInQuery }).signIn("/claude/ada");
    expect([flow.url, flow.state]).toEqual(["https://claude.ai/oauth/authorize?state=st-1", "st-1"]);
    flow.close();
    expect(asked.map((env) => env.CLAUDE_CONFIG_DIR)).toEqual(["/claude/ada"]);
  });
});

function used(contextWindow: number, tokens: Partial<Pick<ModelUsage, "inputTokens" | "outputTokens" | "cacheReadInputTokens" | "cacheCreationInputTokens">> = {}): ModelUsage {
  return {
    inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0,
    webSearchRequests: 0, costUSD: 0, contextWindow, maxOutputTokens: 128_000, ...tokens,
  };
}

describe("the context window Claude Code reports", () => {
  test("is the one of the model that used the most tokens, counting every kind, the first of a tie, and none when no model was used", () => {
    const fields = ["inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens"] as const;
    expect(fields.map((field) => reportedContextWindow({ small: used(200_000), main: used(1_000_000, { [field]: 10 }) }))).toEqual([1_000_000, 1_000_000, 1_000_000, 1_000_000]);
    expect(reportedContextWindow({ main: used(1_000_000, { inputTokens: 5, outputTokens: 5 }), small: used(200_000, { cacheReadInputTokens: 9 }) })).toBe(1_000_000);
    expect(reportedContextWindow({ first: used(1_000_000, { inputTokens: 4 }), second: used(200_000, { outputTokens: 4 }) })).toBe(1_000_000);
    expect([reportedContextWindow({}), reportedContextWindow(undefined)]).toEqual([undefined, undefined]);
  });

  test("is handed on after a turn under the model's name and its provider's name in Shore, as reported, none and 0 included, and only a real size is kept", async () => {
    const sizes: unknown[][] = [];
    const contextSize: ClaudeAgentContextSize = (...reported) => {
      sizes.push(reported);
    };
    const path = join(await bookDir(), "sessions.json");
    const turn = (modelUsage: Record<string, ModelUsage>): FakeScript => ({ rounds: [{ blocks: [{ kind: "text", text: "hi" }] }], modelUsage });
    const agent = fakeAgent([
      turn({ "claude-haiku-4-5": used(200_000, { inputTokens: 3 }), "claude-fable-5-2": used(1_000_000, { inputTokens: 90 }) }),
      turn({ "claude-opus-5": used(500_000, { outputTokens: 1 }) }),
      turn({}),
      turn({ "claude-opus-5": used(0, { outputTokens: 1 }) }),
    ]);
    const provider = new ClaudeAgentProvider({ runQuery: agent.query, bookPath: () => path, contextSize });
    const events: StreamEvent[] = [];
    for (const req of [request({ model: "claude-fable-5-2[1m]" }), request({ provider_key: "work" }), request(), request()]) {
      for await (const event of provider.stream(req)) events.push(event);
    }
    expect(events.filter((event) => event.type === "done")).toHaveLength(4);
    expect(sizes).toStrictEqual([
      ["claude_agent", "claude-fable-5-2[1m]", 1_000_000], ["work", "claude-opus-5", 500_000], ["claude_agent", "claude-opus-5", undefined], ["claude_agent", "claude-opus-5", 0],
    ]);
  });

  test("left to itself, a provider keeps the reported window where Shore reads it for the turns after, and a window of 0 or none leaves it as it was", async () => {
    const key = `claude-sizes-${randomUUID()}`;
    const turn = async (modelUsage: Record<string, ModelUsage>): Promise<void> => {
      await collect({ rounds: [{ blocks: [{ kind: "text", text: "hi" }] }], modelUsage }, request({ provider_key: key }));
    };
    await turn({ "claude-opus-5": used(1_000_000, { inputTokens: 1 }) });
    await turn({ "claude-opus-5": used(0, { inputTokens: 1 }) });
    await turn({});
    expect(readLearnedContextSizes(resolveShoreDirs().cache, key)).toStrictEqual({ "claude-opus-5": 1_000_000 });
  });
});
