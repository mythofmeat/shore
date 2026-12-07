import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";

import type { ContentBlock } from "../src/engine/types.ts";
import type { AcpContent } from "../src/llm/acp/types.ts";
import { sessionKey } from "../src/llm/providers/agent_sessions.ts";
import { AgyProvider } from "../src/llm/providers/agy.ts";
import { AgyConnection } from "../src/llm/providers/agy_connection.ts";
import { AGY_NO_TURN, agyPromptWith, agyToolGuide } from "../src/llm/providers/agy_mcp.ts";
import { agentFile, agyPaths } from "../src/llm/providers/agy_profile.ts";
import { agyPrompt } from "../src/llm/providers/agy_prompt.ts";
import { agyAgentHash, agyChain, agyMessageHash, readAgyBook, type AgyBook } from "../src/llm/providers/agy_sessions.ts";
import { AGY_CALL_ABANDONED } from "../src/llm/providers/agy_tools.ts";
import { TOOL_BUDGET_SPENT } from "../src/llm/providers/claude_agent.ts";
import { ToolLoopStop } from "../src/llm/tool_loop_control.ts";
import type { GenerateResponse, SidecarRequest, StreamEvent, ToolDefinition, ToolLoopOptions, WireMessage } from "../src/llm/types.ts";
import { shoreLog } from "../src/log.ts";
import { fakeAcp, type FakeAcp, type FakeAcpScript, type FakeAcpStep, type FakeAcpTool } from "../src/testing/fake_acp_agent.ts";
import type { ToolPhase } from "../src/tools/execute.ts";
import { required } from "../src/util/required.ts";
import { fakeToolServer, noAgyRuns, type FakeToolServer } from "./support/agy.ts";
import { testTmp } from "./support/tmp.ts";

const KEY = sessionKey("ada", "", "side");
const SIDE = { character: "ada", call_type: "message", thinking_enabled: true, thread: "side", workspace_dir: "/w" };
const USAGE = { input_tokens: 1355, output_tokens: 54, cache_read_tokens: 0, cache_creation_tokens: 0 };
const NONE = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };

let folders = 0;

interface World {
  fake: FakeAcp;
  connection: AgyConnection;
  provider: AgyProvider;
  book: () => AgyBook;
  tools: FakeToolServer;
  toolsUrl: () => string;
}

function world(script: FakeAcpScript, answerWithinMs?: number): World {
  folders += 1;
  const root = testTmp(`agy-tool-loop-${String(folders)}`);
  const fake = fakeAcp(script);
  const tools = fakeToolServer();
  const connection = new AgyConnection({ run: noAgyRuns, serve: tools.serve, start: fake.start, root: () => root, env: () => ({}), ...(answerWithinMs === undefined ? {} : { answerWithinMs }) });
  let clock = 0;
  const provider = new AgyProvider({ connection, cancelGraceMs: 200, now: () => (clock += 10) });
  const toolsUrl = (): string => (JSON.parse(readFileSync(agyPaths(root).mcpConfig, "utf8")) as { mcpServers: { shore: { url: string } } }).mcpServers.shore.url;
  return { fake, connection, provider, book: () => readAgyBook(agyPaths(root).sessions), tools, toolsUrl };
}

function tool(name: string): ToolDefinition {
  return { name, description: name, input_schema: { type: "object" } };
}

function user(text: string): WireMessage {
  return { role: "user", content: [{ type: "text", text }] };
}

function request(messages: WireMessage[], over: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk: "agy", model: "gemini-4-hydrogen", api_key: "", messages,
    system: [{ text: "You are Ada.", label: "character" }],
    tools: [tool("bash"), tool("read")],
    max_tokens: 1000, reasoning_replay: "none", context: SIDE,
    ...over,
  };
}

interface Watched {
  log: unknown[];
  turns: GenerateResponse[];
  phase: ToolPhase;
}

function watched(over: Partial<ToolPhase> = {}): Watched {
  const log: unknown[] = [];
  const turns: GenerateResponse[] = [];
  const phase: ToolPhase = {
    messages: [],
    beforeTurn: (req) => {
      log.push(["before", req.messages.length]);
    },
    onTurn: (turn) => {
      turns.push(turn);
      log.push(["turn", turn.finish_reason, turn.content, turn.content_blocks]);
    },
    afterTurn: (turn) => {
      log.push(["after", turn.finish_reason, turn.content]);
    },
    runTool: async (use) => {
      log.push(["run", use.id, use.name, use.input]);
      const ran = await required(use.ran)();
      return { type: "tool_result", tool_use_id: use.id, content: ran.output, is_error: ran.failed };
    },
    recordTurn: (role, blocks) => {
      log.push(["record", role, blocks]);
    },
    ...over,
  };
  return { log, turns, phase };
}

function closes(fake: FakeAcp): unknown[] {
  return fake.received.filter((message) => message.method === "session/close").map((message) => message.params?.["sessionId"]);
}

function assistant(text: string): WireMessage {
  return { role: "assistant", content: [{ type: "text", text }] };
}

async function events(provider: AgyProvider, req: SidecarRequest, phase: ToolPhase, signal?: AbortSignal, options?: ToolLoopOptions): Promise<StreamEvent[]> {
  const all: StreamEvent[] = [];
  for await (const event of provider.streamWithTools(req, phase, signal, options)) all.push(event);
  return all;
}

function prompts(fake: FakeAcp): unknown[] {
  return fake.received.filter((message) => message.method === "session/prompt").map((message) => message.params?.["prompt"]);
}

function cancels(fake: FakeAcp): number {
  return fake.received.filter((message) => message.method === "session/cancel").length;
}

function answers(fake: FakeAcp): unknown[] {
  return fake.received.filter((message) => message.method === undefined).map((message) => message.result?.["outcome"]);
}

function said(text: string): AcpContent[] {
  return [{ type: "text", text }];
}

function result(id: string, content: string, failed = false): ContentBlock {
  return { type: "tool_result", tool_use_id: id, content, is_error: failed };
}

const ADA = agyAgentHash({ systemPrompt: "You are Ada.", tools: ["run_command", "read_file"], cwd: "/w" });

function recorded(messages: WireMessage[]): AgyBook {
  return { [KEY]: { sessionId: "fake-session-1", agent: ADA, count: messages.length, chain: agyChain(messages.map(agyMessageHash)) } };
}

const LS: FakeAcpTool = { name: "run_command", args: { CommandLine: "ls", WaitMsBeforeAsync: 5000 }, ask: true, output: { output: "Command exited with code 0.\r\n\r\nCommand output:\r\nnote.txt\r\n", exit_code: 0 } };
const READ: FakeAcpTool = { name: "read_file", args: { Path: "/w/note.txt" }, output: "Showing lines 1-1 of 1\n1: heron 17" };
const LS_SAID = "Command exited with code 0.\n\nCommand output:\nnote.txt\n";
const HOLD: FakeAcpStep = { hold: true };

test("agy runs its own shell and reader in a turn: Shore allows each command when its runner gets to it, and records every call and its result as bash and read", async () => {
  const w = world({
    turns: [{
      steps: [
        { thought: "Look first." }, { text: "Let me look. " }, { text: "" }, { tool: LS },
        { update: { sessionUpdate: "usage_update", used: 1500, size: 1_048_576 } }, { tool: READ },
        { update: { sessionUpdate: "usage_update", used: 900, size: 1_048_576 } }, { text: "It says heron." },
      ],
      stopReason: "max_tokens",
    }],
  });
  const seen: unknown[] = [];
  const { log, turns, phase } = watched();
  const run = phase.runTool;
  phase.runTool = async (use) => {
    await Bun.sleep(20);
    seen.push(answers(w.fake).length);
    return await run(use);
  };
  const req = request([user("what is in the note?")]);
  const all = await events(w.provider, req, phase);
  const round1: ContentBlock[] = [{ type: "thinking", thinking: "Look first." }, { type: "text", text: "Let me look. " }, { type: "tool_use", id: "call_1", name: "bash", input: { command: "ls" } }];
  const round2: ContentBlock[] = [{ type: "tool_use", id: "call_2", name: "read", input: { file_path: "/w/note.txt" } }];
  expect(all).toEqual([
    { type: "start", model: "gemini-4-hydrogen" },
    { type: "thinking", text: "Look first." },
    { type: "text", text: "Let me look. " },
    { type: "tool_use", id: "call_1", name: "bash", input: { command: "ls" } },
    { type: "tool_use", id: "call_2", name: "read", input: { file_path: "/w/note.txt" } },
    { type: "text", text: "It says heron." },
    {
      type: "done", content: "It says heron.", finish_reason: "max_tokens", content_blocks: [{ type: "text", text: "It says heron." }], usage: USAGE,
      context_usage: { ...NONE, input_tokens: 900 },
      timing: { total_ms: 20, time_to_first_token_ms: 10 },
    },
  ]);
  expect(log).toEqual([
    ["before", 1],
    ["turn", "tool_use", "Let me look. ", round1],
    ["record", "assistant", round1],
    ["run", "call_1", "bash", { command: "ls" }],
    ["record", "user", [result("call_1", LS_SAID)]],
    ["after", "tool_use", "Let me look. "],
    ["before", 3],
    ["turn", "tool_use", "", round2],
    ["record", "assistant", round2],
    ["run", "call_2", "read", { file_path: "/w/note.txt" }],
    ["record", "user", [result("call_2", "Showing lines 1-1 of 1\n1: heron 17")]],
    ["after", "tool_use", ""],
    ["before", 5],
    ["turn", "max_tokens", "It says heron.", [{ type: "text", text: "It says heron." }]],
    ["after", "max_tokens", "It says heron."],
  ]);
  expect(turns[0]).toEqual({
    model: "gemini-4-hydrogen", content: "Let me look. ", content_blocks: round1, finish_reason: "tool_use", usage: NONE, timing: { total_ms: 0, time_to_first_token_ms: 0 },
  });
  expect(seen).toEqual([0, 1]);
  expect(answers(w.fake)).toEqual([{ outcome: "selected", optionId: "allow" }]);
  expect(w.fake.sessions.map((session) => [session.cwd, session.agent])).toEqual([["/w", agentFile("You are Ada.", ["run_command", "read_file"])]]);
  expect(prompts(w.fake)).toEqual([said("what is in the note?")]);
  expect(cancels(w.fake)).toBe(0);
  expect(req.messages).toEqual([
    user("what is in the note?"),
    { role: "assistant", content: round1 }, { role: "user", content: [result("call_1", LS_SAID)] },
    { role: "assistant", content: round2 }, { role: "user", content: [result("call_2", "Showing lines 1-1 of 1\n1: heron 17")] },
  ]);
  const whole = [...req.messages, { role: "assistant" as const, content: [{ type: "text" as const, text: "It says heron." }] }];
  expect(w.book()).toEqual(recorded(whole));

  const next = request([...whole, user("and the next line?")]);
  const more = await events(w.provider, next, watched().phase);
  expect(more.at(-1)).toMatchObject({ type: "done", content: "ok", finish_reason: "end_turn" });
  expect(prompts(w.fake)).toEqual([said("what is in the note?"), said("and the next line?")]);
  expect(w.fake.sessions).toHaveLength(1);
});

test("a turn with no tools at all still runs with its hooks, and a call agy makes anyway, failed or told in one piece, is recorded under agy's name", async () => {
  const w = world({
    turns: [{
      steps: [
        { update: { sessionUpdate: "tool_call", toolCallId: "c7", name: "read_file", rawInput: { Path: "note.txt" }, status: "in_progress" } },
        { update: { sessionUpdate: "tool_call_update", toolCallId: "c7", status: "failed", rawOutput: "note.txt must be an absolute path" } },
        { update: { sessionUpdate: "tool_call", toolCallId: "c8", name: "manage_task", rawInput: { Action: "list" }, status: "completed", rawOutput: "no tasks" } },
        { line: JSON.stringify({ jsonrpc: "2.0", id: "77", method: "session/request_permission", params: { sessionId: "fake-session-1", toolCall: { sessionUpdate: "tool_call", toolCallId: "never-seen" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] } }) },
        { text: "done" },
      ],
    }, { steps: [{ text: "plain" }], stopReason: "max_tokens" }],
  });
  const { log, phase } = watched();
  const all = await events(w.provider, request([user("go")], { tools: [] }), phase);
  expect(all.map((event) => event.type === "tool_use" ? [event.id, event.name, event.input] : event.type)).toEqual([
    "start", ["c7", "read", { file_path: "note.txt" }], ["c8", "manage_task", { Action: "list" }], "text", "done",
  ]);
  expect(log.filter((entry) => (entry as unknown[])[0] === "record" && (entry as unknown[])[1] === "user")).toEqual([
    ["record", "user", [result("c7", "note.txt must be an absolute path", true)]],
    ["record", "user", [result("c8", "no tasks")]],
  ]);
  expect(answers(w.fake)).toEqual([{ outcome: "selected", optionId: "deny" }]);
  expect(w.fake.sessions.map((session) => session.agent)).toEqual([agentFile("You are Ada.", [])]);
  expect(all.at(-1)).toMatchObject({ type: "done", content: "done", timing: { total_ms: 20, time_to_first_token_ms: 10 } });
  expect(Object.keys(required(all.at(-1)))).not.toContain("context_usage");

  const plain = watched();
  const text = await events(w.provider, request([user("other")], { tools: [], context: { ...SIDE, thread: "plain" } }), plain.phase);
  expect(text.at(-1)).toMatchObject({ type: "done", content: "plain", finish_reason: "max_tokens", timing: { total_ms: 20, time_to_first_token_ms: 10 } });
  expect(plain.log).toEqual([["before", 1], ["turn", "max_tokens", "plain", [{ type: "text", text: "plain" }]], ["after", "max_tokens", "plain"]]);
});

test("at the round cap agy's next call is not run: Shore cancels the turn, tells the model its tool budget is spent, and takes its answer", async () => {
  const w = world({
    turns: [
      { steps: [{ tool: LS }, { tool: READ }, { text: "Two done. " }, { tool: { ...LS, args: { CommandLine: "rm -rf /" } } }, { text: "never said" }] },
      { steps: [{ text: "Here is what I have." }] },
    ],
  });
  const { log, phase } = watched();
  const all = await events(w.provider, request([user("go")], { max_tool_rounds: 2 }), phase);
  expect(all.map((event) => event.type === "tool_use" ? event.id : event.type === "text" ? event.text : event.type)).toEqual([
    "start", "call_1", "call_2", "Two done. ", "Here is what I have.", "done",
  ]);
  expect(all.at(-1)).toMatchObject({
    type: "done", content: "Two done. Here is what I have.", finish_reason: "end_turn",
    content_blocks: [{ type: "text", text: "Two done. Here is what I have." }],
    usage: { input_tokens: 2710, output_tokens: 108, cache_read_tokens: 0, cache_creation_tokens: 0 },
  });
  expect(log.filter((entry) => (entry as unknown[])[0] === "run")).toEqual([["run", "call_1", "bash", { command: "ls" }], ["run", "call_2", "read", { file_path: "/w/note.txt" }]]);
  expect(log.slice(-2)).toEqual([["turn", "end_turn", "Two done. Here is what I have.", [{ type: "text", text: "Two done. Here is what I have." }]], ["after", "end_turn", "Two done. Here is what I have."]]);
  expect(prompts(w.fake)).toEqual([said("go"), said(TOOL_BUDGET_SPENT)]);
  expect(answers(w.fake)).toEqual([{ outcome: "selected", optionId: "allow" }, { outcome: "cancelled" }]);
  expect([cancels(w.fake), w.fake.kills]).toEqual([1, 0]);
});

test("a model that asks for a tool again after being told its budget is spent is cancelled once more and the turn ends with what it said", async () => {
  const w = world({
    turns: [
      { steps: [{ tool: READ }, { tool: READ }, HOLD] },
      { steps: [{ text: "One more look. " }, { tool: READ }, HOLD] },
    ],
  });
  const { log, phase } = watched();
  const all = await events(w.provider, request([user("go")], { max_tool_rounds: 1 }), phase);
  expect(all.at(-1)).toMatchObject({ type: "done", content: "One more look. ", finish_reason: "end_turn" });
  expect(all.filter((event) => event.type === "tool_use")).toHaveLength(1);
  expect(log.slice(-2)).toEqual([["turn", "end_turn", "One more look. ", [{ type: "text", text: "One more look. " }]], ["after", "end_turn", "One more look. "]]);
  expect(prompts(w.fake)).toEqual([said("go"), said(TOOL_BUDGET_SPENT)]);
  expect(cancels(w.fake)).toBe(2);
});

test("a loop told to stop once its rounds are dispatched cancels the turn there and ends on the tool call, and one that never reaches the cap ends as agy ends it", async () => {
  const stopping = world({ turns: [{ steps: [{ tool: READ }, { tool: READ }, HOLD] }] });
  const first = watched();
  const req = request([user("go")], { max_tool_rounds: 2 });
  const all = await events(stopping.provider, req, first.phase, undefined, { capBehavior: "stop_after_dispatch" });
  expect(all.at(-1)).toEqual({
    type: "done", content: "", finish_reason: "tool_use", content_blocks: [], usage: USAGE,
    timing: { total_ms: 20, time_to_first_token_ms: 10 },
  });
  expect(first.log.map((entry) => (entry as unknown[])[0])).toEqual([
    "before", "turn", "record", "run", "record", "after", "before", "turn", "record", "run", "record", "after",
  ]);
  expect([cancels(stopping.fake), prompts(stopping.fake).length]).toEqual([1, 1]);
  expect(stopping.book()).toEqual(recorded(req.messages));
  expect(req.messages).toHaveLength(5);

  const under = world({ turns: [{ steps: [{ tool: READ }, { text: "read it" }] }] });
  const done = await events(under.provider, request([user("go")], { max_tool_rounds: 2 }), watched().phase, undefined, { capBehavior: "stop_after_dispatch" });
  expect(done.at(-1)).toMatchObject({ type: "done", content: "read it", finish_reason: "end_turn" });
  expect(cancels(under.fake)).toBe(0);
});

test("a loop that is stopped between rounds, or before it starts, cancels agy's turn and ends without a last turn", async () => {
  const w = world({ turns: [{ steps: [{ text: "Reading. " }, { tool: READ }, HOLD] }] });
  let calls = 0;
  const { log, phase } = watched({
    beforeTurn: () => {
      calls += 1;
      if (calls === 2) throw new ToolLoopStop();
    },
  });
  const all = await events(w.provider, request([user("go")]), phase);
  expect(all.at(-1)).toMatchObject({ type: "done", content: "", finish_reason: "end_turn", content_blocks: [] });
  expect(log.map((entry) => (entry as unknown[])[0])).toEqual(["turn", "record", "run", "record", "after"]);
  expect([cancels(w.fake), prompts(w.fake).length]).toEqual([1, 1]);

  const dispatched = world({ turns: [{ steps: [{ tool: READ }, HOLD] }] });
  calls = 0;
  const stopped = await events(dispatched.provider, request([user("go")]), phase, undefined, { capBehavior: "stop_after_dispatch" });
  expect(stopped.at(-1)).toMatchObject({ type: "done", content: "", finish_reason: "tool_use" });

  const never = world({});
  const early = await events(never.provider, request([user("go")]), watched({
    beforeTurn: () => {
      throw new ToolLoopStop();
    },
  }).phase);
  expect(early).toEqual([
    { type: "start", model: "gemini-4-hydrogen" },
    { type: "done", content: "", finish_reason: "end_turn", content_blocks: [], usage: NONE, timing: { total_ms: 10, time_to_first_token_ms: 10 } },
  ]);
  expect([never.fake.started.length, never.book()]).toEqual([0, {}]);
});

test("a note the loop adds between rounds reaches the model: Shore cancels agy's turn and sends the note as the next prompt", async () => {
  const w = world({ turns: [{ steps: [{ tool: READ }, HOLD] }, { steps: [{ text: "Wrapping up." }] }] });
  let calls = 0;
  const { phase } = watched({
    beforeTurn: (req) => {
      calls += 1;
      if (calls !== 2) return;
      required(req.messages.at(-1)).content.push({ type: "text", text: "Time is nearly up." }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } });
      req.messages.push({ role: "user", content: [{ type: "text", text: "Finish now." }] });
    },
  });
  const all = await events(w.provider, request([user("go")]), phase);
  expect(all.at(-1)).toMatchObject({
    type: "done", content: "Wrapping up.", finish_reason: "end_turn",
    usage: { input_tokens: 2710, output_tokens: 108, cache_read_tokens: 0, cache_creation_tokens: 0 },
  });
  expect(prompts(w.fake)).toEqual([said("go"), said("Time is nearly up.\nFinish now.")]);
  expect(cancels(w.fake)).toBe(1);
});

test("a hook that fails before the turn starts fails the turn and leaves the thread free for the next one", async () => {
  const w = world({});
  const failed = await events(w.provider, request([user("go")]), watched({
    beforeTurn: () => {
      throw new Error("no budget left");
    },
  }).phase);
  expect(failed.at(-1)).toMatchObject({ type: "error", message: "no budget left" });
  const req = request([user("go")]);
  expect((await events(w.provider, req, watched().phase)).at(-1)).toMatchObject({ type: "done", content: "ok" });
  expect(w.book()).toEqual(recorded([user("go"), { role: "assistant", content: [{ type: "text", text: "ok" }] }]));
});

test("stopping a turn while agy waits to be allowed answers it as cancelled, records that the call has no result, and fails the turn as aborted", async () => {
  const w = world({ turns: [{ steps: [{ tool: LS }, HOLD] }] });
  const stop = new AbortController();
  const { log, phase } = watched();
  const run = phase.runTool;
  phase.runTool = async (use) => {
    stop.abort();
    await Bun.sleep(10);
    return await run(use);
  };
  const all = await events(w.provider, request([user("go")]), phase, stop.signal);
  expect(all.at(-1)).toMatchObject({ type: "error", aborted: true });
  expect(log.filter((entry) => (entry as unknown[])[1] === "user")).toEqual([["record", "user", [result("call_1", AGY_CALL_ABANDONED, true)]]]);
  expect(answers(w.fake)).toEqual([{ outcome: "cancelled" }]);
  expect([cancels(w.fake), w.fake.kills]).toEqual([1, 0]);
  expect(w.book()).toEqual({});
});

test("an agy that ignores the cancel is stopped and the turn still fails as aborted, and a turn agy reports as cancelled fails the same way", async () => {
  const w = world({ turns: [{ steps: [{ text: "partial" }, HOLD], ignoreCancel: true }] });
  const stop = new AbortController();
  const running = events(w.provider, request([user("go")]), watched().phase, stop.signal);
  await Bun.sleep(30);
  stop.abort();
  expect((await running).at(-1)).toMatchObject({ type: "error", aborted: true });
  expect(w.fake.kills).toBe(1);

  const told = world({ turns: [{ steps: [{ text: "partial" }], stopReason: "cancelled" }] });
  expect((await events(told.provider, request([user("go")]), watched().phase)).at(-1)).toMatchObject({ type: "error", aborted: true });
});

test("when agy dies while a command runs, the call is recorded as having no result and the turn fails", async () => {
  const w = world({ turns: [{ steps: [{ tool: LS }, HOLD] }] });
  const { log, phase } = watched();
  const run = phase.runTool;
  phase.runTool = async (use) => {
    (await w.connection.client()).close();
    return await run(use);
  };
  const all = await events(w.provider, request([user("go")]), phase);
  expect(all.at(-1)).toMatchObject({ type: "error", message: "the agent process ended with exit code 143" });
  expect(Object.keys(required(all.at(-1)))).not.toContain("aborted");
  expect(log.filter((entry) => (entry as unknown[])[1] === "user")).toEqual([["record", "user", [result("call_1", AGY_CALL_ABANDONED, true)]]]);
  expect(w.book()).toEqual({});
});

test("a reply that is agy's own warning with no usage fails the turn, and a warning-like reply with usage or a plain one without is a reply", async () => {
  const w = world({
    turns: [
      { steps: [{ text: "⚠ agent not found" }], noUsage: true },
      { steps: [{ text: "⚠ careful" }] },
      { steps: [{ text: "fine" }], noUsage: true },
    ],
  });
  expect((await events(w.provider, request([user("go")]), watched().phase)).at(-1)).toMatchObject({ type: "error", message: "agy could not run the turn: ⚠ agent not found" });
  expect((await events(w.provider, request([user("go")]), watched().phase)).at(-1)).toMatchObject({ type: "done", content: "⚠ careful" });
  expect((await events(w.provider, request([user("go")]), watched().phase)).at(-1)).toMatchObject({ type: "done", content: "fine", usage: NONE });
});

test("a turn that goes on in a thread's session and fails after agy got it ends that session", async () => {
  const w = world({ turns: [{ steps: [{ text: "hi" }] }, { steps: [{ tool: READ }], error: { code: -32603, message: "internal error" } }] });
  const first = request([user("hello")]);
  await events(w.provider, first, watched().phase);
  expect(Object.keys(w.book())).toEqual([KEY]);
  const next = request([user("hello"), { role: "assistant", content: [{ type: "text", text: "hi" }] }, user("more")]);
  expect((await events(w.provider, next, watched().phase)).at(-1)).toMatchObject({ type: "error", message: "session/prompt: internal error" });
  expect(prompts(w.fake)).toEqual([said("hello"), said("more")]);
  expect(w.book()).toEqual({});
});

test("a turn with tools chooses its model and thinking level in agy before it is sent, and a thread that starts in agy with earlier messages carries them in its first prompt", async () => {
  const w = world({
    catalog: [{ value: "gemini-4-hydrogen", name: "Hydrogen", levels: ["low", "high"] }, { value: "gemini-4-helium", name: "Helium", levels: ["low", "high"] }],
  });
  const messages = [user("hello"), assistant("hi"), user("and now?")];
  await events(w.provider, request(messages, { model: "gemini-4-helium", provider_options: { reasoning_effort: "low" } }), watched().phase);
  expect(w.fake.received.flatMap(({ method, params }) => method === "session/set_config_option" ? [[params?.["configId"], params?.["value"]]] : method === "session/prompt" ? [params?.["prompt"]] : [])).toEqual([
    ["model", "gemini-4-helium"],
    ["thought_level", "low"],
    agyPrompt(messages),
  ]);
});

test("a turn with tools that fails before agy got anything leaves the thread's session as it was", async () => {
  const script: FakeAcpScript = {};
  const w = world(script, 50);
  await events(w.provider, request([user("hello")]), watched().phase);
  const before = w.book();
  expect(Object.keys(before)).toEqual([KEY]);
  script.silent = ["session/set_config_option"];
  const next = request([user("hello"), assistant("ok"), user("next")], { provider_options: { reasoning_effort: "low" } });
  expect((await events(w.provider, next, watched().phase)).at(-1)?.type).toBe("error");
  expect(prompts(w.fake)).toHaveLength(1);
  expect(w.book()).toEqual(before);
});

test("a second turn with tools in a thread whose turn is still running gets a session of its own that is closed after it, and the thread's own is untouched", async () => {
  const w = world({ turns: [{ steps: [{ text: "ok" }] }, { steps: [{ text: "slow" }, HOLD] }, { steps: [{ text: "quick" }] }] });
  const next = [user("hello"), assistant("ok"), user("next")];
  await events(w.provider, request([user("hello")]), watched().phase);
  const before = w.book();
  const stop = new AbortController();
  const slow = w.provider.streamWithTools(request(next), watched().phase, stop.signal)[Symbol.asyncIterator]();
  await slow.next();
  expect(await slow.next()).toEqual({ done: false, value: { type: "text", text: "slow" } });
  expect((await events(w.provider, request(next), watched().phase)).at(-1)).toMatchObject({ type: "done", content: "quick" });
  expect(prompts(w.fake)).toEqual([said("hello"), said("next"), agyPrompt(next)]);
  expect([w.fake.sessions.length, closes(w.fake)]).toEqual([2, ["fake-session-2"]]);
  expect(w.book()).toEqual(before);
  stop.abort();
  expect((await slow.next()).value).toMatchObject({ type: "error", aborted: true });
  expect(w.book()).toEqual({});
});

const WATER: ToolDefinition = {
  name: "mcp__garden__water_plant", description: "Water one plant in the walled garden.",
  input_schema: { type: "object", properties: { plant: { type: "string" } }, required: ["plant"] },
};
const PRUNE: ToolDefinition = { name: "mcp__garden__prune", description: "Cut a plant back.", input_schema: { type: "object", properties: {} } };
const SEND: ToolDefinition = {
  name: "send_message", description: "Send a message to the user.", input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
};
const GARDEN = [SEND, WATER, tool("bash"), tool("read"), PRUNE];

interface Collected {
  content: { type: string; text: string }[];
  isError: boolean;
}

function collects(w: World, name: string, got: Collected[]): NonNullable<FakeAcpTool["fetched"]> {
  return async (sessionId) => {
    const reply = await w.tools.ask(w.toolsUrl(), "tools/call", { name, arguments: {}, _meta: { "antigravity.google/conversation_id": sessionId } }) as { result: Collected };
    got.push(reply.result);
    return { output: reply.result.content.map((part) => part.text).join(""), failed: reply.result.isError };
  };
}

function viaMcp(w: World, name: string, args: Record<string, unknown>, got: Collected[], server = "shore"): FakeAcpTool {
  return { name: "call_mcp_tool", args: { ServerName: server, ToolName: name, Arguments: args }, title: `MCP Tool ${name}`, ask: true, output: "", fetched: collects(w, name, got) };
}

function shoreRuns(w: World, log: unknown[], shoreSays: ContentBlock[]): ToolPhase["runTool"] {
  return async (use) => {
    log.push(["run", use.id, use.name, use.input, use.ran === undefined ? "shore" : "agy", answers(w.fake).length]);
    if (use.ran === undefined) return required(shoreSays.shift());
    const ran = await use.ran();
    return { type: "tool_result", tool_use_id: use.id, content: ran.output, is_error: ran.failed };
  };
}

function runs(log: unknown[]): unknown[] {
  return log.filter((entry) => (entry as unknown[])[0] === "run");
}

function results(log: unknown[]): unknown[] {
  return log.filter((entry) => (entry as unknown[])[0] === "record" && (entry as unknown[])[1] === "user").map((entry) => (entry as unknown[])[2]);
}

test("a tool agy does not run itself, Shore's own or one from an MCP server, is run by Shore before agy is allowed to go on, agy collects Shore's result through its MCP tool, and the next turn in the thread does the same", async () => {
  const got: Collected[] = [];
  const first: FakeAcpStep[] = [];
  const second: FakeAcpStep[] = [];
  const w = world({ turns: [{ steps: first }, { steps: second }] });
  first.push(...[
    { text: "Watering. " }, { tool: viaMcp(w, WATER.name, { plant: "fern" }, got) }, { tool: LS }, { tool: viaMcp(w, PRUNE.name, {}, got) }, { text: "Done." },
  ] satisfies FakeAcpStep[]);
  second.push({ tool: viaMcp(w, SEND.name, { text: "The garden is tended." }, got) }, { text: "Again." });
  const shears: ContentBlock = { type: "tool_result", tool_use_id: "call_3", is_error: true, content: [{ type: "text", text: "no shears" }, { type: "text", text: "find some" }] };
  const { log, phase } = watched();
  phase.runTool = shoreRuns(w, log, [result("call_1", "watered the fern"), shears, { type: "tool_result", tool_use_id: "call_4", content: "It will be posted when the turn ends." }]);
  const req = request([user("tend the garden")], { tools: GARDEN });
  const all = await events(w.provider, req, phase);

  expect(w.fake.sessions.map((session) => session.agent)).toEqual([agentFile(agyPromptWith("You are Ada.", [SEND, WATER, PRUNE]), ["run_command", "read_file"], true)]);
  expect(all.map((event) => event.type === "tool_use" ? [event.id, event.name, event.input] : event.type)).toEqual([
    "start", "text", ["call_1", WATER.name, { plant: "fern" }], ["call_2", "bash", { command: "ls" }], ["call_3", PRUNE.name, {}], "text", "done",
  ]);
  expect(runs(log)).toEqual([
    ["run", "call_1", WATER.name, { plant: "fern" }, "shore", 0],
    ["run", "call_2", "bash", { command: "ls" }, "agy", 1],
    ["run", "call_3", PRUNE.name, {}, "shore", 2],
  ]);
  expect(got).toEqual([
    { content: [{ type: "text", text: "watered the fern" }], isError: false },
    { content: [{ type: "text", text: "no shears\n\nfind some" }], isError: true },
  ]);
  expect(results(log)).toEqual([[result("call_1", "watered the fern")], [result("call_2", LS_SAID)], [shears]]);
  expect(answers(w.fake)).toEqual([{ outcome: "selected", optionId: "allow" }, { outcome: "selected", optionId: "allow" }, { outcome: "selected", optionId: "allow" }]);
  expect(all.at(-1)).toMatchObject({ type: "done", content: "Done.", finish_reason: "end_turn" });
  const late = { name: WATER.name, arguments: {}, _meta: { "antigravity.google/conversation_id": "fake-session-1" } };
  expect(await w.tools.ask(w.toolsUrl(), "tools/call", late)).toEqual({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: AGY_NO_TURN }], isError: true } });

  const next = request([...req.messages, assistant("Done."), user("tell me when it is done")], { tools: GARDEN });
  const more = await events(w.provider, next, phase);
  expect(more.at(-1)).toMatchObject({ type: "done", content: "Again." });
  expect(w.fake.sessions).toHaveLength(1);
  expect(got[2]).toEqual({ content: [{ type: "text", text: "It will be posted when the turn ends." }], isError: false });
  expect(runs(log).at(-1)).toEqual(["run", "call_4", "send_message", { text: "The garden is tended." }, "shore", 3]);
});

test("a call through agy's MCP tool that names no tool of the conversation is left to agy and answered by Shore's endpoint, and one to another server stays agy's own", async () => {
  const got: Collected[] = [];
  const steps: FakeAcpStep[] = [];
  const w = world({ turns: [{ steps }] });
  steps.push(
    { tool: viaMcp(w, "mcp__garden__burn", { x: 1 }, got) },
    { tool: viaMcp(w, "list_tools", {}, got) },
    { tool: { ...viaMcp(w, WATER.name, {}, got, "other"), fetched: () => Promise.resolve({ output: "no server named other", failed: true }) } },
    { text: "ok" },
  );
  const { log, phase } = watched();
  phase.runTool = shoreRuns(w, log, []);
  const all = await events(w.provider, request([user("go")], { tools: [WATER, PRUNE] }), phase);
  const unknown = "mcp__garden__burn is not a tool Shore gives this conversation. The tools it gives are: mcp__garden__water_plant, mcp__garden__prune";
  expect(runs(log)).toEqual([
    ["run", "call_1", "mcp__garden__burn", { x: 1 }, "agy", 0],
    ["run", "call_2", "list_tools", {}, "agy", 1],
    ["run", "call_3", "call_mcp_tool", { ServerName: "other", ToolName: WATER.name, Arguments: {} }, "agy", 2],
  ]);
  expect(got).toEqual([
    { content: [{ type: "text", text: unknown }], isError: true },
    { content: [{ type: "text", text: agyToolGuide([WATER, PRUNE]) }], isError: false },
  ]);
  expect(results(log)).toEqual([
    [result("call_1", unknown, true)], [result("call_2", agyToolGuide([WATER, PRUNE]))], [result("call_3", "no server named other", true)],
  ]);
  expect(w.fake.sessions.map((session) => session.agent)).toEqual([agentFile(agyPromptWith("You are Ada.", [WATER, PRUNE]), [], true)]);
  expect(all.at(-1)).toMatchObject({ type: "done", content: "ok" });
});

test("a result agy never collects is not handed to the next call of the same tool", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const got: Collected[] = [];
    const steps: FakeAcpStep[] = [];
    const w = world({ turns: [{ steps }] });
    const lost: FakeAcpTool = { ...viaMcp(w, WATER.name, { plant: "fern" }, got), fetched: () => Promise.resolve({ output: "agy lost the call", failed: true }) };
    steps.push({ tool: lost }, { tool: viaMcp(w, WATER.name, { plant: "fern" }, got) }, { text: "ok" });
    const { log, phase } = watched();
    phase.runTool = shoreRuns(w, log, [result("call_1", "first"), result("call_2", "second")]);
    await events(w.provider, request([user("go")], { tools: [WATER] }), phase);
    expect(got).toEqual([{ content: [{ type: "text", text: "second" }], isError: false }]);
    expect(w.fake.sessions.map((session) => session.agent)).toEqual([agentFile(agyPromptWith("You are Ada.", [WATER]), [], true)]);
    expect(results(log)).toEqual([[result("call_1", "first")], [result("call_2", "second")]]);
    expect(warned.mock.calls).toEqual([["agy: agy did not collect what mcp__garden__water_plant returned, so the model did not see it"]]);
  } finally {
    warned.mockRestore();
  }
});
