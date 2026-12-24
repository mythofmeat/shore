import { expect, spyOn, test } from "bun:test";
import { join } from "node:path";

import type { ToolPhase } from "../src/tools/execute.ts";
import { refusingTools } from "../src/llm/aside.ts";
import { AgyProvider } from "../src/llm/providers/agy.ts";
import { AgyConnection } from "../src/llm/providers/agy_connection.ts";
import { TOOL_BUDGET_SPENT, claudeAgentToolLoopEvents, conversationKey, type AgentPrompt } from "../src/llm/providers/claude_agent.ts";
import { readBook } from "../src/llm/providers/agent_sessions.ts";
import { nativeHistoryStore } from "../src/llm/providers/claude_agent_history.ts";
import { agyPaths } from "../src/llm/providers/agy_profile.ts";
import { readAgyStore } from "../src/llm/providers/agy_sessions.ts";
import { ClaudeAgentProvider } from "../src/llm/providers/claude_agent.ts";
import type { SidecarRequest, StreamEvent, ToolDefinition, WireMessage } from "../src/llm/types.ts";
import { shoreLog } from "../src/log.ts";
import { fakeAcp, type FakeAcp, type FakeAcpScript } from "../src/testing/fake_acp_agent.ts";
import { fakeAgent, type FakeAgent, type FakeScript } from "../src/testing/fake_agent_query.ts";
import { agyOnPath, noAgyRuns, noAgyServe } from "./support/agy.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const READ: ToolDefinition = { name: "read", description: "Read a file", input_schema: { type: "object" } };
const NO_TOOLS = "Write the handover.";

const user = (text: string): WireMessage => ({ role: "user", content: [{ type: "text", text }] });
const reply = (text: string): WireMessage => ({ role: "assistant", content: [{ type: "text", text }] });

function request(sdk: "agy" | "claude_agent", callType: string, messages: WireMessage[], over: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk, model: sdk === "agy" ? "gemini-4-hydrogen" : "claude-opus-5", api_key: "", messages, max_tokens: 4096, reasoning_replay: "none",
    system: [{ text: "You are Ada.", label: "character" }],
    context: { character: "ada", thread: "side", call_type: callType, thinking_enabled: false },
    ...over,
  };
}

async function all(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

interface Claude {
  agent: FakeAgent;
  path: string;
  plain: (request: SidecarRequest) => Promise<StreamEvent[]>;
  looped: (request: SidecarRequest, tools?: ToolPhase) => Promise<StreamEvent[]>;
}

const says = (text: string): FakeScript => ({ rounds: [{ blocks: [{ kind: "text", text }] }] });

function claude(scripts: FakeScript[]): Claude {
  const path = join(testTmp(`aside-claude-${crypto.randomUUID()}`), "sessions.json");
  const agent = fakeAgent(scripts);
  const deps = { runQuery: agent.query, bookPath: () => path };
  return {
    agent, path,
    plain: (req) => all(new ClaudeAgentProvider(deps).stream(req)),
    looped: (req, tools = refusingTools(NO_TOOLS)) => all(claudeAgentToolLoopEvents(req, tools, undefined, deps, {})),
  };
}

async function promptOf(prompt: AgentPrompt | undefined): Promise<unknown> {
  for await (const message of prompt ?? []) return message.message.content;
  return undefined;
}

test.each(["plain", "looped"] as const)("a handover written by a Claude plan (%s) is asked for in a copy of the thread's session, which goes on afterwards as if it had never been asked", async (way) => {
  const recorded: unknown[] = [];
  const w = claude([says("Hi."), {
    rounds: [{
      blocks: [{ kind: "text", text: "Ada said hi." }],
      before: async (options) => {
        recorded.push(options.sessionStore !== undefined);
        await options.sessionStore?.append({ projectKey: "", sessionId: "session-fake" }, [{ type: "user", uuid: "aside", message: { role: "user", content: "Write it." } }]);
      },
    }],
  }, says("Yes.")]);
  const tools = way === "looped" ? { tools: [READ] } : {};
  await w[way](request("claude_agent", "message", [user("hello")], tools));
  const before = readBook(w.path);
  const asked = await w[way](request("claude_agent", "compaction", [user("hello"), reply("Hi."), user("Write it.")], tools));
  expect(asked.at(-1)).toMatchObject({ type: "done", content: "Ada said hi." });
  const options = w.agent.calls[1]?.options;
  expect([options?.resume, options?.resumeSessionAt, options?.forkSession]).toEqual(["session-fake", "msg_0_asst_0", true]);
  expect(await promptOf(w.agent.calls[1]?.prompt)).toEqual([{ type: "text", text: "Write it." }]);
  expect(readBook(w.path)).toEqual(before);
  expect(recorded).toEqual([true]);
  const key = conversationKey(request("claude_agent", "message", []));
  expect(JSON.stringify(await nativeHistoryStore(w.path, key).load({ projectKey: "", sessionId: "session-fake" }))).not.toContain("aside");
  await w[way](request("claude_agent", "message", [user("hello"), reply("Hi."), user("still there?")], tools));
  const after = w.agent.calls[2]?.options;
  expect([after?.resume, after?.resumeSessionAt, after?.forkSession]).toEqual(["session-fake", "msg_0_asst_0", undefined]);
});

test("a handover for a thread a Claude plan holds no session of reads the conversation into one that is thrown away, and one of a single turn needs none", async () => {
  const w = claude([says("Ada said hi."), says("Ada heard hello.")]);
  await w.plain(request("claude_agent", "compaction", [user("hello"), reply("Hi."), user("Write it.")]));
  const options = w.agent.calls[0]?.options;
  expect([typeof options?.resume, options?.forkSession]).toEqual(["string", true]);
  expect(await promptOf(w.agent.calls[0]?.prompt)).toEqual([{ type: "text", text: "Write it." }]);
  await w.plain(request("claude_agent", "compaction", [user("hello")]));
  const alone = w.agent.calls[1]?.options;
  expect([alone?.resume, alone?.forkSession]).toEqual([undefined, undefined]);
  expect(readBook(w.path)).toEqual({});
});

interface Agy {
  fake: FakeAcp;
  store: () => ReturnType<typeof readAgyStore>;
  plain: (request: SidecarRequest) => Promise<StreamEvent[]>;
  looped: (request: SidecarRequest) => Promise<StreamEvent[]>;
}

function agy(script: FakeAcpScript, answerWithinMs?: number): Agy {
  const root = testTmp(`aside-agy-${crypto.randomUUID()}`);
  const fake = fakeAcp(script);
  const connection = new AgyConnection({ agy: agyOnPath, run: noAgyRuns, serve: noAgyServe, start: fake.start, root: () => root, env: () => ({}), ...(answerWithinMs === undefined ? {} : { answerWithinMs }) });
  const provider = new AgyProvider({ connection, cancelGraceMs: 200 });
  return {
    fake, store: () => readAgyStore(agyPaths(root).sessions),
    plain: (req) => all(provider.stream(req)),
    looped: (req) => all(provider.streamWithTools(req, refusingTools(NO_TOOLS))),
  };
}

const prompts = (fake: FakeAcp): unknown[] => fake.received.filter((message) => message.method === "session/prompt").map((message) => {
  const params = message.params as { sessionId: string; prompt: { text?: string }[] };
  return [params.sessionId, params.prompt.map((part) => part.text).join("|")];
});

const HELLO = [user("hello")];
const WRITE = [...HELLO, reply("Hi."), user("Write it.")];

test.each(["plain", "looped"] as const)("a handover written by a Google plan (%s) is asked for in a copy of the thread's session, which is closed, and the thread goes on in its own", async (way) => {
  const w = agy({ turns: [{ steps: [{ text: "Hi." }] }, { steps: [{ text: "Ada said hi." }] }, { steps: [{ text: "Yes." }] }] });
  const tools = way === "looped" ? { tools: [READ] } : {};
  await w[way](request("agy", "message", HELLO, tools));
  const before = w.store();
  expect(Object.values(before.threads).map((thread) => thread.sessionId)).toEqual(["fake-session-1"]);
  const copies = w.fake.forks.length;
  expect((await w[way](request("agy", "compaction", WRITE, tools))).at(-1)).toMatchObject({ type: "done", content: "Ada said hi." });
  const copy = w.fake.forks[copies];
  expect([w.fake.forks.length, copy?.from]).toEqual([copies + 1, "fake-session-1"]);
  expect(prompts(w.fake)[1]).toEqual([copy?.sessionId, "Write it."]);
  expect(w.store()).toEqual(before);
  expect(w.fake.received.filter((message) => message.method === "session/close").map((message) => (message.params as { sessionId: string }).sessionId)).toContain(copy?.sessionId ?? "");
  await w[way](request("agy", "message", [...HELLO, reply("Hi."), user("still there?")], tools));
  expect(prompts(w.fake)[2]).toEqual(["fake-session-1", "still there?"]);
});

test("a handover whose session can't be copied, or that a Google plan holds no session for, reads the conversation in a new one, and the thread keeps its own", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const w = agy({ turns: [{ steps: [{ text: "Hi." }] }, { steps: [{ text: "Ada said hi." }] }], forkError: { code: -32000, message: "no copies today" } });
    await w.plain(request("agy", "message", HELLO));
    const before = w.store();
    warned.mockClear();
    expect((await w.plain(request("agy", "compaction", WRITE))).at(-1)).toMatchObject({ type: "done", content: "Ada said hi." });
    expect(warned.mock.calls).toEqual([["agy: could not copy this thread's session (session/fork: no copies today), so a new one reads the conversation instead"]]);
    expect([w.fake.sessions.length, w.store()]).toEqual([2, before]);
    const fresh = agy({ turns: [{ steps: [{ text: "Ada said hi." }] }, { steps: [{ text: "Changed." }] }] });
    await fresh.plain(request("agy", "compaction", WRITE));
    expect([fresh.fake.sessions.length, fresh.fake.forks, fresh.store()]).toEqual([1, [], { threads: {}, snapshots: {} }]);
  } finally {
    warned.mockRestore();
  }
});

test("a Google plan that stops answering while its session is being copied fails the handover, rather than starting over", async () => {
  const w = agy({ turns: [{ steps: [{ text: "Hi." }] }, { steps: [{ text: "Ada said hi." }] }], silent: ["session/fork"] }, 50);
  await w.plain(request("agy", "message", HELLO));
  const before = w.store();
  expect(String(await rejectionOf(w.plain(request("agy", "compaction", WRITE))))).toContain("agy did not answer Shore's session/fork request");
  expect([w.fake.sessions.length, w.store()]).toEqual([1, before]);
});

test("a Claude plan that reaches for a tool while it writes is told there are none, and once too often that its budget is spent", async () => {
  const w = claude([{ rounds: [{ blocks: [], toolCalls: [{ name: "read" }] }, { blocks: [], toolCalls: [{ name: "read" }] }, { blocks: [{ kind: "text", text: "Ada said hi." }] }] }]);
  const events = await w.looped(request("claude_agent", "compaction", HELLO, { tools: [READ], max_tool_rounds: 1 }));
  expect(events.at(-1)).toMatchObject({ type: "done", content: "Ada said hi." });
  expect(JSON.stringify(w.agent.toolOutcomes[0])).toContain(NO_TOOLS);
  expect(w.agent.toolOutcomes[1]?.denial).toContain(TOOL_BUDGET_SPENT.slice(0, 20));
});
