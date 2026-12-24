import { describe, expect, setSystemTime, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookInput, Options } from "@anthropic-ai/claude-agent-sdk";

import { claudeAccountBusy, claudeAccountInUse } from "../src/ledger/plan_limits.ts";
import { withProviderEvents } from "../src/llm/provider_events.ts";
import { SESSION_BOOK_VERSION, readBook, writeBook } from "../src/llm/providers/agent_sessions.ts";
import { ClaudeAgentProvider, conversationKey, type AgentPrompt } from "../src/llm/providers/claude_agent.ts";
import { nativeHistoryStore } from "../src/llm/providers/claude_agent_history.ts";
import { fakeAgent, type FakeAgent, type FakeScript } from "../src/testing/fake_agent_query.ts";
import type { SidecarRequest, StreamEvent, ToolDefinition, WireMessage } from "../src/llm/types.ts";
import { outcomeOf } from "./support/outcome.ts";

const READ: ToolDefinition = { name: "read", description: "Read a file", input_schema: { type: "object" } };
const LAMP: ToolDefinition = { name: "lamp", description: "Light the lamp", input_schema: { type: "object" } };
const BASH: ToolDefinition = { name: "bash", description: "Run a command", input_schema: { type: "object" }, shell: { timeout_ms: 90_000, output_chars: 1000 } };

function user(text: string): WireMessage {
  return { role: "user", content: [{ type: "text", text }] };
}

function reply(text: string): WireMessage {
  return { role: "assistant", content: [{ type: "text", text }] };
}

function request(callType: string, messages: WireMessage[], overrides: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk: "claude_agent",
    model: "claude-opus-5",
    api_key: "",
    messages,
    max_tokens: 4096,
    reasoning_replay: "all",
    context: { character: "ada", call_type: callType, thinking_enabled: false },
    ...overrides,
  };
}

interface Pinging {
  agent: FakeAgent;
  path: string;
  key: string;
  provider: ClaudeAgentProvider;
}

async function pinging(scripts: FakeScript[]): Promise<Pinging> {
  const dir = await mkdtemp(join(tmpdir(), "shore-agent-keepalive-"));
  const path = join(dir, "sessions.json");
  const agent = fakeAgent(scripts);
  return { agent, path, key: conversationKey(request("keepalive", [])), provider: new ClaudeAgentProvider({ runQuery: agent.query, bookPath: () => path }) };
}

async function replied(ping: Pinging, messages: WireMessage[]): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of ping.provider.stream(request("message", messages))) events.push(event);
  return events;
}

async function promptOf(prompt: AgentPrompt | undefined): Promise<unknown> {
  for await (const message of prompt ?? []) return message.message.content;
  return undefined;
}

const WARM: FakeScript = { rounds: [{ blocks: [{ kind: "text", text: "." }], startUsage: { input_tokens: 10, cache_read_input_tokens: 900 } }] };

describe("a keepalive ping after a turn the book stored", () => {
  test("re-reads the session from its last reply in a fork, sends a single dot, and reports what the cache held", async () => {
    const t0 = Date.parse("2026-03-01T09:00:00Z");
    const ping = await pinging([
      { rounds: [{ blocks: [{ kind: "text", text: "Hi." }] }] },
      { rounds: [{
        ...WARM.rounds[0] ?? { blocks: [] },
        before: async (options) => {
          setSystemTime(new Date(t0 + 70));
          await options.sessionStore?.append({ projectKey: "", sessionId: "session-fake" }, [{ type: "user", uuid: "ping", message: { role: "user", content: "." } }]);
        },
      }] },
    ]);
    await replied(ping, [user("hello")]);
    setSystemTime(new Date(t0));
    try {
      const response = await ping.provider.generate(request("keepalive", [user("hello"), reply("Hi.")]));
      expect(response).toEqual({
        content: "",
        content_blocks: [],
        finish_reason: "keepalive",
        usage: { input_tokens: 10, output_tokens: 0, cache_read_tokens: 900, cache_creation_tokens: 0 },
        timing: { total_ms: 70, time_to_first_token_ms: 70 },
        model: "claude-opus-5",
      });
    } finally {
      setSystemTime();
    }
    const options = ping.agent.calls[1]?.options;
    expect(options?.resume).toBe("session-fake");
    expect(options?.resumeSessionAt).toBe("msg_0_asst_0");
    expect(options?.forkSession).toBe(true);
    expect(await promptOf(ping.agent.calls[1]?.prompt)).toEqual([{ type: "text", text: "." }]);
    expect(await nativeHistoryStore(ping.path, ping.key).load({ projectKey: "", sessionId: "session-fake" })).toBeNull();
  });

  test("forks from the session itself when it holds no reply to fork at", async () => {
    const ping = await pinging([{ rounds: [{ blocks: [] }] }, WARM]);
    await replied(ping, [user("hello")]);
    await ping.provider.generate(request("keepalive", [user("hello")]));
    const options = ping.agent.calls[1]?.options;
    expect(options?.resume).toBe("session-fake");
    expect(options).not.toHaveProperty("resumeSessionAt");
    expect(options?.forkSession).toBe(true);
  });
});

describe("a keepalive ping with no stored transcript to re-read", () => {
  test.each([
    ["one a book from an older daemon left", { version: SESSION_BOOK_VERSION, sessionId: "older", entries: [] }],
    ["one from another book version", { version: SESSION_BOOK_VERSION - 1, sessionId: "older", entries: [], storedTranscript: true as const }],
  ])("replays the conversation instead of resuming %s", async (_name, record) => {
    const ping = await pinging([WARM]);
    writeBook(ping.path, { [ping.key]: record });
    await ping.provider.generate(request("keepalive", [user("hello"), reply("Hi.")]));
    expect(ping.agent.calls[0]?.options.resume).toBeDefined();
    expect(ping.agent.calls[0]?.options.resume).not.toBe("older");
    expect(readBook(ping.path)[ping.key]).toEqual(record);
  });

  test("of a conversation with nothing but notes in it fails rather than sending a note as the prompt", async () => {
    const ping = await pinging([WARM]);
    expect(await outcomeOf(ping.provider.generate(request("keepalive", [{ role: "system", content: [{ type: "text", text: "It is late." }] }])))).toThrow("native history must end with a user turn");
    expect(ping.agent.calls).toHaveLength(0);
  });

  test("of a conversation that ends with a reply replays it in a throwaway fork and sends a single dot", async () => {
    const ping = await pinging([WARM]);
    await ping.provider.generate(request("keepalive", [user("hello"), reply("Hi.")]));
    const options = ping.agent.calls[0]?.options;
    expect(options?.resume).toBeDefined();
    expect(options?.forkSession).toBe(true);
    expect(await promptOf(ping.agent.calls[0]?.prompt)).toEqual([{ type: "text", text: "." }]);
    expect(readBook(ping.path)[ping.key]).toBeUndefined();
  });

  test("of a conversation waiting on a reply sends its last message, replaying what came before only when there is any", async () => {
    const ping = await pinging([WARM]);
    await ping.provider.generate(request("keepalive", [user("hello")]));
    const alone = ping.agent.calls[0]?.options;
    expect(alone).not.toHaveProperty("resume");
    expect(alone).not.toHaveProperty("forkSession");
    expect(await promptOf(ping.agent.calls[0]?.prompt)).toEqual([{ type: "text", text: "hello" }]);
    await ping.provider.generate(request("keepalive", [user("hello"), reply("Hi."), user("still there?"), { role: "system", content: [{ type: "text", text: "It is late." }] }]));
    const after = ping.agent.calls[1]?.options;
    expect(after?.resume).toBeDefined();
    expect(after?.forkSession).toBe(true);
    expect(await promptOf(ping.agent.calls[1]?.prompt)).toEqual([{ type: "text", text: "still there?" }]);
  });
});

const NO_TOOLS = [undefined, { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "a keepalive ping runs no tools" } }];

async function toolAnswers(options: Options | undefined): Promise<unknown[]> {
  const asked = { hook_event_name: "PreToolUse", tool_name: "Read", tool_input: {}, tool_use_id: "toolu_1" } as unknown as HookInput;
  return await Promise.all((options?.hooks?.PreToolUse ?? []).flatMap(({ matcher, hooks }) =>
    hooks.map(async (hook) => [matcher, await hook(asked, "toolu_1", { signal: new AbortController().signal })])));
}

describe("what a keepalive ping may do", () => {
  test("it may not run tools, and makes one turn whether or not tools are offered", async () => {
    const ping = await pinging([WARM]);
    await ping.provider.generate(request("keepalive", [user("hello")], { tools: [READ, LAMP] }));
    const offered = ping.agent.calls[0]?.options;
    expect(offered?.maxTurns).toBe(1);
    expect(offered?.tools).toEqual(["Read"]);
    expect(Object.keys(offered?.mcpServers ?? {})).toEqual(["shore"]);
    expect(await toolAnswers(offered)).toEqual([NO_TOOLS]);
    await ping.provider.generate(request("keepalive", [user("hello")]));
    const bare = ping.agent.calls[1]?.options;
    expect(bare?.maxTurns).toBe(1);
    expect(bare).not.toHaveProperty("mcpServers");
    expect(bare).not.toHaveProperty("hooks");
  });
});

describe("the tools a keepalive ping offers", () => {
  test("are Claude Code's Bash and Read set up as a real turn's are, with no shore server when nothing else is offered, so the prompt it warms is the same", async () => {
    const ping = await pinging([WARM]);
    await ping.provider.generate(request("keepalive", [user("hello")], { tools: [BASH, READ] }));
    const offered = ping.agent.calls[0]?.options;
    expect(offered?.tools).toEqual(["Bash", "Read"]);
    expect(offered).not.toHaveProperty("mcpServers");
    expect(offered?.env).toMatchObject({ BASH_DEFAULT_TIMEOUT_MS: "90000", BASH_MAX_TIMEOUT_MS: "90000", CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" });
    expect(offered?.settings).toMatchObject({ bashOutputMaxChars: 4000 });
    expect(await toolAnswers(offered)).toEqual([NO_TOOLS]);
  });
});

describe("what a keepalive ping reports", () => {
  test("the usage of the first round that is its own, not one an agent of the SDK's ran", async () => {
    const rateLimit = { type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.5 }, uuid: "r-1", session_id: "session-fake" };
    const ping = await pinging([{ rounds: [
      { blocks: [{ kind: "text", text: "inner" }], nested: true, startUsage: { input_tokens: 99 }, frames: [rateLimit] },
      { blocks: [{ kind: "text", text: "." }], startUsage: { input_tokens: 10, cache_creation_input_tokens: 5 } },
    ] }]);
    const recorded: unknown[] = [];
    const response = await withProviderEvents((event) => recorded.push(event.event), () => ping.provider.generate(request("keepalive", [user("hello")])));
    expect(response.usage).toEqual({ input_tokens: 10, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 5 });
    expect(recorded).toEqual([rateLimit]);
  });

  test("the result's usage when nothing was streamed", async () => {
    const ping = await pinging([{ rounds: [{ blocks: [{ kind: "text", text: "." }], unstreamed: true }], resultUsage: { input_tokens: 12, cache_read_input_tokens: 800 } }]);
    const response = await ping.provider.generate(request("keepalive", [user("hello")]));
    expect(response.usage).toEqual({ input_tokens: 12, output_tokens: 0, cache_read_tokens: 800, cache_creation_tokens: 0 });
  });

  test.each([
    ["a run that failed", { rounds: [], subtype: "error_during_execution" }, "claude_agent: keepalive ping failed (error_during_execution)"],
    ["a run that never reported usage", { rounds: [], noResult: true }, "claude_agent: keepalive ping ended before the API reported usage"],
    ["a run that fell over", { rounds: [], throwOn: new Error("the CLI fell over") }, "the CLI fell over"],
    ["a CLI that could not start", { rounds: [], throwOn: new Error("Native CLI binary for linux-x64 not found") }, "Claude Code could not start: Native CLI binary for linux-x64 not found"],
  ] satisfies [string, FakeScript, string][])("an error for %s", async (_name, script, message) => {
    const ping = await pinging([script]);
    expect(await outcomeOf(ping.provider.generate(request("keepalive", [user("hello")])))).toThrow(message);
  });
});

describe("the run behind a keepalive ping", () => {
  test("holds the account while it goes, and is stopped and lets go once the ping has its answer", async () => {
    const busy: boolean[] = [];
    const ping = await pinging([{ rounds: [{ ...WARM.rounds[0] ?? { blocks: [] }, before: () => { busy.push(claudeAccountBusy(claudeAccountInUse())); } }] }]);
    await ping.provider.generate(request("keepalive", [user("hello")]));
    expect(busy).toEqual([true]);
    expect(claudeAccountBusy(claudeAccountInUse())).toBe(false);
    expect(ping.agent.calls[0]?.options.abortController?.signal.aborted).toBe(true);
  });

  test("stops when the caller has already given up or gives up partway", async () => {
    const gone = new AbortController();
    gone.abort();
    const before = await pinging([WARM]);
    expect(await outcomeOf(before.provider.generate(request("keepalive", [user("hello")]), gone.signal))).toThrow("aborted");
    const leaving = new AbortController();
    const partway = await pinging([{ rounds: [{ ...WARM.rounds[0] ?? { blocks: [] }, before: () => { leaving.abort(); } }] }]);
    expect(await outcomeOf(partway.provider.generate(request("keepalive", [user("hello")]), leaving.signal))).toThrow("aborted");
  });
});
