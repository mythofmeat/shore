import { afterEach, expect, jest, mock, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { ContentBlock } from "../src/engine/types.ts";
import type { AcpContent, PermissionOutcome } from "../src/llm/acp/types.ts";
import { sessionKey } from "../src/llm/providers/agent_sessions.ts";
import { AgyProvider, type AgyContextSize } from "../src/llm/providers/agy.ts";
import { AgyConnection } from "../src/llm/providers/agy_connection.ts";
import { AGY_NO_TURN, agyPromptWith, agyToolGuide } from "../src/llm/providers/agy_mcp.ts";
import { AGY_NO_TURN_FOR_CALL } from "../src/llm/providers/agy_hooks.ts";
import { AGY_CALL_ABANDONED, AGY_CALL_REFUSED, AGY_READS_ONLY_ITS_OWN, agyMediaRefusal, agyToolNote } from "../src/llm/providers/agy_tools.ts";
import { agentFile, agyPaths } from "../src/llm/providers/agy_profile.ts";
import { AgyStalled } from "../src/llm/providers/agy_stall.ts";
import { agyOpening } from "../src/llm/providers/agy_prompt.ts";
import { agyAgentHash, agyChain, agyFootprintParts, agyMessageHash, readAgyBook, type AgyBook } from "../src/llm/providers/agy_sessions.ts";
import { TOOL_BUDGET_SPENT } from "../src/llm/providers/claude_agent.ts";
import { ToolLoopStop } from "../src/llm/tool_loop_control.ts";
import type { GenerateResponse, SidecarRequest, StreamEvent, ToolDefinition, ToolLoopOptions, WireMessage } from "../src/llm/types.ts";
import { shoreLog } from "../src/log.ts";
import { footprintsOf } from "../src/storage/footprints.ts";
import { closeStorageConnections } from "../src/storage/store.ts";
import { fakeAcp, type FakeAcp, type FakeAcpScript, type FakeAcpStep, type FakeAcpTool } from "../src/testing/fake_acp_agent.ts";
import { imageBytesCeiling, resultCharsFor, resultMeasure } from "../src/tools/dispatch.ts";
import type { NativeStart, NativeTools, ToolPhase } from "../src/tools/execute.ts";
import { required } from "../src/util/required.ts";
import { agyOnPath, fakeToolServer, noAgyRuns, type FakeToolServer } from "./support/agy.ts";
import { testTmp } from "./support/tmp.ts";

const KEY = sessionKey("ada", "", "side");
const SIDE = { character: "ada", call_type: "message", thinking_enabled: true, thread: "side", workspace_dir: "/w" };
const USAGE = { input_tokens: 1355, output_tokens: 54, cache_read_tokens: 0, cache_creation_tokens: 0 };
const NONE = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };
const ALLOW: PermissionOutcome = { outcome: "selected", optionId: "allow" };
const DENY: PermissionOutcome = { outcome: "selected", optionId: "deny" };
const OPTIONS = [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }];

afterEach(() => {
  jest.useRealTimers();
});

let folders = 0;

interface Collected {
  content: Record<string, unknown>[];
  isError: boolean;
}

interface Net {
  call: (name: string, args?: Record<string, unknown>, over?: Partial<FakeAcpTool>) => FakeAcpTool;
  root: string;
}

interface World {
  fake: FakeAcp;
  connection: AgyConnection;
  provider: AgyProvider;
  root: string;
  book: () => AgyBook;
  tools: FakeToolServer;
  toolsUrl: () => string;
  got: Collected[];
}

function world(script: FakeAcpScript | ((net: Net) => FakeAcpScript), answerWithinMs?: number, contextSize?: AgyContextSize, stallMs?: number): World {
  folders += 1;
  const root = testTmp(`agy-tool-loop-${String(folders)}`);
  const tools = fakeToolServer();
  const got: Collected[] = [];
  const toolsUrl = (): string => (JSON.parse(readFileSync(agyPaths(root).mcpConfig, "utf8")) as { mcpServers: { shore: { url: string } } }).mcpServers.shore.url;
  const net: Net = {
    root,
    call: (name, args = {}, over = {}) => ({
      name: "call_mcp_tool", args: { ServerName: "shore", ToolName: name, Arguments: args }, title: `MCP Tool ${name}`, ask: true, output: "",
      fetched: async (sessionId) => {
        const reply = await tools.ask(toolsUrl(), "tools/call", { name, arguments: args, _meta: { "antigravity.google/conversation_id": sessionId } }) as { result: Collected };
        got.push(reply.result);
        return { output: reply.result.content.map((part) => typeof part["text"] === "string" ? part["text"] : "").join(""), failed: reply.result.isError };
      },
      ...over,
    }),
  };
  const given = typeof script === "function" ? script(net) : script;
  given.hook ??= (payload) => tools.hook(agyPaths(root).hooksFile, payload);
  const fake = fakeAcp(given);
  const connection = new AgyConnection({ agy: agyOnPath, run: noAgyRuns, serve: tools.serve, start: fake.start, root: () => root, env: () => ({}), ...(answerWithinMs === undefined ? {} : { answerWithinMs }) });
  let clock = 0;
  const provider = new AgyProvider({
    connection, cancelGraceMs: 200, now: () => (clock += 10), ...(contextSize === undefined ? {} : { contextSize }), ...(stallMs === undefined ? {} : { stallMs }),
  });
  return { fake, connection, provider, root, book: () => readAgyBook(agyPaths(root).sessions), tools, toolsUrl, got };
}

function tool(name: string): ToolDefinition {
  return { name, description: name, input_schema: { type: "object" } };
}

const TOOLS = [tool("mcp__files__list"), tool("mcp__files__open")];

function user(text: string): WireMessage {
  return { role: "user", content: [{ type: "text", text }] };
}

function request(messages: WireMessage[], over: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk: "agy", model: "gemini-4-hydrogen", api_key: "", messages,
    system: [{ text: "You are Ada.", label: "character" }],
    tools: TOOLS,
    max_tokens: 1000, reasoning_replay: "none", context: SIDE,
    ...over,
  };
}

interface Watched {
  log: unknown[];
  turns: GenerateResponse[];
  phase: ToolPhase;
}

function result(id: string, content: string | ContentBlock[], failed = false): ContentBlock {
  return { type: "tool_result", tool_use_id: id, content, is_error: failed };
}

function watched(over: Partial<ToolPhase> = {}, says: Record<string, ContentBlock> = {}): Watched {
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
    runTool: (use) => {
      log.push(["run", use.id, use.name, use.input]);
      return Promise.resolve(says[use.id] ?? result(use.id, `ran ${use.name}`));
    },
    recordTurn: (role, blocks) => {
      log.push(["record", role, blocks]);
    },
    ...over,
  };
  return { log, turns, phase };
}

interface NativeOver {
  begin?: (use: { id: string; name: string; input: unknown }) => Promise<NativeStart | undefined> | NativeStart | undefined;
  notes?: Record<string, string>;
  media?: Record<string, number>;
}

function natively(over: NativeOver = {}, phaseOver: Partial<ToolPhase> = {}): Watched {
  const w = watched(phaseOver);
  const native: NativeTools = {
    shell: (options) => {
      w.log.push(["shell", options]);
      return Promise.resolve({ env: {}, close: () => { w.log.push(["shell closed"]); } });
    },
    begin: async (use) => {
      w.log.push(["begin", use.id, use.name, use.input]);
      const special = await over.begin?.(use);
      if (special !== undefined) return special;
      const media = over.media?.[use.id];
      return {
        ...(use.name === "bash" ? { command: `wrapped ${(use.input as { command: string }).command}` } : {}),
        ...(media === undefined ? {} : { media }),
        finish: (outcome) => {
          w.log.push(["finish", use.id, outcome]);
          return Promise.resolve(over.notes?.[use.id]);
        },
      };
    },
  };
  w.phase.native = native;
  return w;
}

const STAMPS = "Created At: 2026-12-08T02:06:19Z\nCompleted At: 2026-12-08T02:06:19Z\n";

function exited(output: string, code = 0): string {
  return `${STAMPS}Command exited with code ${String(code)}.\n\n${output === "" ? "No output from the command." : `Command output:\n${output}\r\n`}`;
}

function command(line: string, output: string, over: Partial<FakeAcpTool> = {}): FakeAcpTool {
  return { name: "run_command", args: { CommandLine: line, WaitMsBeforeAsync: 5000, toolSummary: "Run" }, title: line, ask: true, output: { output: exited(output), exit_code: 0 }, ...over };
}

function reading(path: string, output: string, over: Partial<FakeAcpTool> = {}): FakeAcpTool {
  return { name: "read_file", args: { Path: path, toolSummary: "Read" }, kind: "read", ask: true, output: `${STAMPS}${output}`, ...over };
}

const SHELL: ToolDefinition = { ...tool("bash"), shell: { timeout_ms: 20_000, output_chars: 30_000 } };
const OWN = [SHELL, tool("read")];
const OWN_NAMES = ["run_command", "read_file"];
const OWN_PROMPT = agyPromptWith("You are Ada.", [], agyToolNote(OWN_NAMES, 20_000));
const OWN_ADA = agyAgentHash({ systemPrompt: OWN_PROMPT, tools: OWN_NAMES, cwd: "/w" });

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

function heard(text: string, failed = false): Collected {
  return { content: [{ type: "text", text }], isError: failed };
}

function runs(log: unknown[]): unknown[] {
  return log.filter((entry) => (entry as unknown[])[0] === "run");
}

function results(log: unknown[]): unknown[] {
  return log.filter((entry) => (entry as unknown[])[0] === "record" && (entry as unknown[])[1] === "user").map((entry) => (entry as unknown[])[2]);
}

function uses(all: StreamEvent[]): unknown[] {
  return all.map((event) => event.type === "tool_use" ? [event.id, event.name, event.input] : event.type === "text" ? event.text : event.type);
}

const ADA = agyAgentHash({ systemPrompt: agyPromptWith("You are Ada.", TOOLS), tools: ["read_file"], mcp: true });

function recorded(messages: WireMessage[], agent = ADA): AgyBook {
  return { [KEY]: { sessionId: "fake-session-1", agent, count: messages.length, chain: agyChain(messages.map(agyMessageHash)) } };
}

const NOTE = { file_path: "/w/note.txt" };
const HOLD: FakeAcpStep = { hold: true };

test("Shore runs each call under ceilings in bytes, on its text and on each picture, that keep what it hands agy within what agy gives the model whole, so agy never saves a result to a file of its own", async () => {
  const w = world((net) => ({ turns: [{ steps: [{ tool: net.call("mcp__files__list", { command: "ls" }) }, { text: "Done." }], stopReason: "end_turn" }] }));
  const limits = { max_result_chars: 50_000, timeout_ms: 0 };
  const inside: unknown[] = [];
  const { phase } = watched({
    runTool: (use) => {
      inside.push([resultCharsFor(limits, use.name), resultMeasure(), imageBytesCeiling()]);
      return Promise.resolve(result(use.id, "ok"));
    },
  });
  await events(w.provider, request([user("look")]), phase);
  expect(inside).toEqual([[9_000, "bytes", 9_000]]);
  expect(w.got).toEqual([heard("ok")]);
  expect([resultCharsFor(limits, "mcp__files__list"), resultMeasure(), imageBytesCeiling()]).toEqual([50_000, "chars", undefined]);
});

test("for a character whose file reader is not agy's own, agy's read_file is let into the conversation's own folder, where agy saves the pictures it would not show the model whole, and refused anywhere else with the reason, without being a round of Shore's", async () => {
  const brain = (root: string, id: string) => join(agyPaths(root).profile, "antigravity-cli", "brain", id, ".system_generated", "steps", "2", "media_1.jpg");
  const read = (path: string): FakeAcpStep => ({ tool: { name: "read_file", args: { Path: path }, kind: "read", ask: true, output: "Showing binary file of type image/jpeg" } });
  const script = (net: Net): FakeAcpScript => ({
    uuids: true,
    turns: [{ steps: [read(brain(net.root, "00000000-0000-4000-8000-000000000001")), read(brain(net.root, "00000000-0000-4000-8000-000000000002")), { text: "seen" }], stopReason: "end_turn" }],
  });
  const hooked = world(script);
  const first = watched();
  expect(uses(await events(hooked.provider, request([user("look")]), first.phase))).toEqual(["start", "seen", "done"]);
  expect(answers(hooked.fake)).toEqual([ALLOW]);
  expect(hooked.fake.failed).toEqual([`tool call denied by pre-tool hook: ${AGY_READS_ONLY_ITS_OWN}`]);
  expect(hooked.fake.ran.map((run) => run.name)).toEqual(["read_file"]);
  expect(first.log.filter((entry) => ["run", "record"].includes(String((entry as unknown[])[0])))).toEqual([]);

  const unhooked = world((net) => ({ ...script(net), hooked: [] }));
  const second = watched();
  expect(uses(await events(unhooked.provider, request([user("look")]), second.phase))).toEqual(["start", "done"]);
  expect(answers(unhooked.fake)).toEqual([ALLOW, DENY]);
  expect(second.log.filter((entry) => ["run", "record"].includes(String((entry as unknown[])[0])))).toEqual([]);
});

test("a character with agy's own tools still reads the conversation's own folder freely, and any other tool of agy's is refused, plainly", async () => {
  const brain = (root: string) => join(agyPaths(root).profile, "antigravity-cli", "brain", "00000000-0000-4000-8000-000000000001", ".system_generated", "steps", "2", "media_1.jpg");
  const w = world((net) => ({
    uuids: true,
    turns: [{
      steps: [
        { tool: { name: "read_file", args: { Path: brain(net.root) }, kind: "read", ask: true, output: "Showing binary file of type image/jpeg" } },
        { tool: { name: "search_web", args: { query: "herons" }, ask: true, output: "" } },
        { text: "never said" },
      ],
    }],
  }));
  const { log, phase } = natively();
  expect(uses(await events(w.provider, request([user("look")], { tools: OWN }), phase))).toEqual(["start", "done"]);
  expect(answers(w.fake)).toEqual([ALLOW, DENY]);
  expect(log.filter((entry) => ["begin", "run", "record"].includes(String((entry as unknown[])[0])))).toEqual([]);
});

test("a tool Shore serves reaches agy through its MCP tool: agy asks for it there, Shore runs the call before it lets agy go on, agy collects what came of it, and every call and result is recorded", async () => {
  const w = world((net) => ({
    turns: [{
      steps: [
        { thought: "Look first." }, { text: "Let me look. " }, { text: "" }, { tool: net.call("mcp__files__list", { command: "ls" }) },
        { update: { sessionUpdate: "usage_update", used: 1500, size: 1_048_576 } }, { tool: net.call("mcp__files__open", NOTE) },
        { update: { sessionUpdate: "usage_update", used: 900, size: 1_048_576 } }, { text: "It says heron." },
      ],
      stopReason: "max_tokens",
    }],
  }));
  const seen: unknown[] = [];
  const { log, turns, phase } = watched({}, { call_1: result("call_1", "note.txt"), call_2: result("call_2", "1: heron 17") });
  const run = phase.runTool;
  phase.runTool = async (use) => {
    await Bun.sleep(20);
    seen.push([answers(w.fake).length, w.got.length]);
    return await run(use);
  };
  const req = request([user("what is in the note?")]);
  const all = await events(w.provider, req, phase);
  const round1: ContentBlock[] = [{ type: "thinking", thinking: "Look first." }, { type: "text", text: "Let me look. " }, { type: "tool_use", id: "call_1", name: "mcp__files__list", input: { command: "ls" } }];
  const round2: ContentBlock[] = [{ type: "tool_use", id: "call_2", name: "mcp__files__open", input: NOTE }];
  expect(all).toEqual([
    { type: "start", model: "gemini-4-hydrogen" },
    { type: "thinking", text: "Look first." },
    { type: "text", text: "Let me look. " },
    { type: "tool_use", id: "call_1", name: "mcp__files__list", input: { command: "ls" } },
    { type: "tool_use", id: "call_2", name: "mcp__files__open", input: NOTE },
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
    ["run", "call_1", "mcp__files__list", { command: "ls" }],
    ["record", "user", [result("call_1", "note.txt")]],
    ["after", "tool_use", "Let me look. "],
    ["before", 3],
    ["turn", "tool_use", "", round2],
    ["record", "assistant", round2],
    ["run", "call_2", "mcp__files__open", NOTE],
    ["record", "user", [result("call_2", "1: heron 17")]],
    ["after", "tool_use", ""],
    ["before", 5],
    ["turn", "max_tokens", "It says heron.", [{ type: "text", text: "It says heron." }]],
    ["after", "max_tokens", "It says heron."],
  ]);
  expect(turns[0]).toEqual({
    model: "gemini-4-hydrogen", content: "Let me look. ", content_blocks: round1, finish_reason: "tool_use", usage: NONE, timing: { total_ms: 0, time_to_first_token_ms: 0 },
  });
  expect(seen).toEqual([[0, 0], [1, 1]]);
  expect(answers(w.fake)).toEqual([ALLOW, ALLOW]);
  expect(w.got).toEqual([heard("note.txt"), heard("1: heron 17")]);
  expect(w.fake.sessions.map((session) => [session.cwd, session.agent])).toEqual([[agyPaths(w.root).cwd, agentFile(agyPromptWith("You are Ada.", TOOLS), ["read_file"], true)]]);
  expect(prompts(w.fake)).toEqual([said("what is in the note?")]);
  expect(cancels(w.fake)).toBe(0);
  expect(req.messages).toEqual([
    user("what is in the note?"),
    { role: "assistant", content: round1 }, { role: "user", content: [result("call_1", "note.txt")] },
    { role: "assistant", content: round2 }, { role: "user", content: [result("call_2", "1: heron 17")] },
  ]);
  const whole = [...req.messages, { role: "assistant" as const, content: [{ type: "text" as const, text: "It says heron." }] }];
  expect(w.book()).toEqual(recorded(whole));

  const next = request([...whole, user("and the next line?")]);
  const more = await events(w.provider, next, watched().phase);
  expect(more.at(-1)).toMatchObject({ type: "done", content: "ok", finish_reason: "end_turn" });
  expect(prompts(w.fake)).toEqual([said("what is in the note?"), said("and the next line?")]);
  expect(w.fake.sessions).toHaveLength(1);
});

test("a turn with no tools at all still runs with its hooks, and a call agy makes on its own is no round of Shore's: it is left alone when agy does not ask, and refused when it does", async () => {
  const w = world({
    turns: [{
      steps: [
        { update: { sessionUpdate: "tool_call", toolCallId: "c8", name: "manage_task", rawInput: { Action: "list" }, status: "completed", rawOutput: "no tasks" } },
        { line: JSON.stringify({ jsonrpc: "2.0", id: "77", method: "session/request_permission", params: { sessionId: "fake-session-1", toolCall: { sessionUpdate: "tool_call", toolCallId: "never-seen" }, options: OPTIONS } }) },
        { text: "done" },
        { tool: { name: "run_command", args: { CommandLine: "ls" }, ask: true, output: "note.txt" } },
        { text: "never said" },
      ],
    }, { steps: [{ text: "plain" }], stopReason: "max_tokens" }],
  });
  const { log, phase } = watched();
  const all = await events(w.provider, request([user("go")], { tools: [] }), phase);
  expect(uses(all)).toEqual(["start", "done", "done"]);
  expect(log).toEqual([["before", 1], ["turn", "end_turn", "done", [{ type: "text", text: "done" }]], ["after", "end_turn", "done"]]);
  expect(answers(w.fake)).toEqual([DENY, DENY]);
  expect(w.fake.sessions.map((session) => session.agent)).toEqual([agentFile("You are Ada.")]);
  expect(all.at(-1)).toMatchObject({ type: "done", content: "done", timing: { total_ms: 20, time_to_first_token_ms: 10 } });
  expect(Object.keys(required(all.at(-1)))).not.toContain("context_usage");
  expect(w.book()).toEqual(recorded([user("go"), assistant("done")], agyAgentHash({ systemPrompt: "You are Ada." })));

  const plain = watched();
  const text = await events(w.provider, request([user("other")], { tools: [], context: { ...SIDE, thread: "plain" } }), plain.phase);
  expect(text.at(-1)).toMatchObject({ type: "done", content: "plain", finish_reason: "max_tokens", timing: { total_ms: 20, time_to_first_token_ms: 10 } });
  expect(plain.log).toEqual([["before", 1], ["turn", "max_tokens", "plain", [{ type: "text", text: "plain" }]], ["after", "max_tokens", "plain"]]);
});

test("at the round cap agy's next call is not run: Shore cancels the turn, tells the model its tool budget is spent, and takes its answer", async () => {
  const w = world((net) => ({
    turns: [
      { steps: [{ tool: net.call("mcp__files__list", { command: "ls" }) }, { tool: net.call("mcp__files__open", NOTE) }, { text: "Two done. " }, { tool: net.call("mcp__files__list", { command: "rm -rf /" }) }, { text: "never said" }] },
      { steps: [{ text: "Here is what I have." }] },
    ],
  }));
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
  expect(runs(log)).toEqual([["run", "call_1", "mcp__files__list", { command: "ls" }], ["run", "call_2", "mcp__files__open", NOTE]]);
  expect(log.slice(-2)).toEqual([["turn", "end_turn", "Two done. Here is what I have.", [{ type: "text", text: "Two done. Here is what I have." }]], ["after", "end_turn", "Two done. Here is what I have."]]);
  expect(prompts(w.fake)).toEqual([said("go"), said(TOOL_BUDGET_SPENT)]);
  expect(answers(w.fake)).toEqual([ALLOW, ALLOW, { outcome: "cancelled" }]);
  expect(w.got).toEqual([heard("ran mcp__files__list"), heard("ran mcp__files__open")]);
  expect([cancels(w.fake), w.fake.kills]).toEqual([1, 0]);
});

test("a model that asks for a tool again after being told its budget is spent is cancelled once more and the turn ends with what it said", async () => {
  const w = world((net) => ({
    turns: [
      { steps: [{ tool: net.call("mcp__files__open", NOTE) }, { tool: net.call("mcp__files__open", NOTE) }, HOLD] },
      { steps: [{ text: "One more look. " }, { tool: net.call("mcp__files__open", NOTE) }, HOLD] },
    ],
  }));
  const { log, phase } = watched();
  const all = await events(w.provider, request([user("go")], { max_tool_rounds: 1 }), phase);
  expect(all.at(-1)).toMatchObject({ type: "done", content: "One more look. ", finish_reason: "end_turn" });
  expect(all.filter((event) => event.type === "tool_use")).toHaveLength(1);
  expect(log.slice(-2)).toEqual([["turn", "end_turn", "One more look. ", [{ type: "text", text: "One more look. " }]], ["after", "end_turn", "One more look. "]]);
  expect(prompts(w.fake)).toEqual([said("go"), said(TOOL_BUDGET_SPENT)]);
  expect(cancels(w.fake)).toBe(2);
});

test("a loop told to stop once its rounds are dispatched cancels the turn there and ends on the tool call, and one that never reaches the cap ends as agy ends it", async () => {
  const stopping = world((net) => ({ turns: [{ steps: [{ tool: net.call("mcp__files__open", NOTE) }, { tool: net.call("mcp__files__open", NOTE) }, HOLD] }] }));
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

  const under = world((net) => ({ turns: [{ steps: [{ tool: net.call("mcp__files__open", NOTE) }, { text: "read it" }] }] }));
  const done = await events(under.provider, request([user("go")], { max_tool_rounds: 2 }), watched().phase, undefined, { capBehavior: "stop_after_dispatch" });
  expect(done.at(-1)).toMatchObject({ type: "done", content: "read it", finish_reason: "end_turn" });
  expect(cancels(under.fake)).toBe(0);
});

test("a loop that is stopped between rounds, or before it starts, cancels agy's turn and ends without a last turn", async () => {
  const w = world((net) => ({ turns: [{ steps: [{ text: "Reading. " }, { tool: net.call("mcp__files__open", NOTE) }, HOLD] }] }));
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

  const dispatched = world((net) => ({ turns: [{ steps: [{ tool: net.call("mcp__files__open", NOTE) }, HOLD] }] }));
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

test("a note the loop adds between rounds reaches the model after the result does: Shore waits for agy to collect the result, then cancels agy's turn and sends the note as the next prompt", async () => {
  const order: string[] = [];
  const w = world((net) => {
    const read = net.call("mcp__files__open", NOTE);
    const fetched = required(read.fetched);
    read.fetched = async (sessionId) => {
      await Bun.sleep(20);
      const reply = await fetched(sessionId);
      order.push("agy has the result");
      return reply;
    };
    return { turns: [{ steps: [{ tool: read }, HOLD] }, { steps: [{ text: "Wrapping up." }] }] };
  });
  let calls = 0;
  const { phase } = watched({
    beforeTurn: (req) => {
      calls += 1;
      order.push(`before turn ${String(calls)}`);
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
  expect(order).toEqual(["before turn 1", "agy has the result", "before turn 2"]);
  expect(w.got).toEqual([heard("ran mcp__files__open")]);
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

test("stopping a turn while Shore runs a call answers agy's question as cancelled, keeps what the run came to in the record, and fails the turn as aborted", async () => {
  const w = world((net) => ({ turns: [{ steps: [{ tool: net.call("mcp__files__list", { command: "ls" }) }, HOLD] }] }));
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
  expect(results(log)).toEqual([[result("call_1", "ran mcp__files__list")]]);
  expect(answers(w.fake)).toEqual([{ outcome: "cancelled" }]);
  expect(w.got).toEqual([]);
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

test("when agy dies while Shore runs a call, what the run came to is still recorded, with a warning that the model never saw it, and the turn fails", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const w = world((net) => ({ turns: [{ steps: [{ tool: net.call("mcp__files__list", { command: "ls" }) }, HOLD] }] }));
    const { log, phase } = watched();
    const run = phase.runTool;
    phase.runTool = async (use) => {
      (await w.connection.client()).close();
      return await run(use);
    };
    const all = await events(w.provider, request([user("go")]), phase);
    expect(all.at(-1)).toMatchObject({ type: "error", message: "the agent process ended with exit code 143" });
    expect(Object.keys(required(all.at(-1)))).not.toContain("aborted");
    expect(results(log)).toEqual([[result("call_1", "ran mcp__files__list")]]);
    expect(w.got).toEqual([]);
    expect(warned.mock.calls).toEqual([["agy: agy did not collect what mcp__files__list returned, so the model did not see it"]]);
    expect(w.book()).toEqual({});
  } finally {
    warned.mockRestore();
  }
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

test("agy running out of quota after some tool calls fails the turn with the tokens it used, and a warning-like text before more of the reply is shown in its place", async () => {
  const quota = "⚠ Individual quota reached. Resets in 3h54m43s.";
  const used = { inputTokens: 711_627, outputTokens: 60_335, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 771_962 };
  const w = world((net) => ({
    turns: [
      { steps: [{ tool: net.call("mcp__files__open", NOTE) }, { text: quota }], usage: used },
      { steps: [{ text: "⚠ careful, " }, { thought: "hm" }, { text: "⚠ again" }, { tool: net.call("mcp__files__open", NOTE) }, { text: "done" }] },
    ],
  }));
  const failed = await events(w.provider, request([user("go")]), watched().phase);
  expect(failed.at(-1)).toMatchObject({ type: "error", message: `agy could not finish the turn: ${quota}`, usage: { input_tokens: 711_627, output_tokens: 60_335 } });
  expect(failed.filter((event) => event.type === "error" || event.type === "done")).toHaveLength(1);
  expect(failed.filter((event) => event.type === "text"), "the warning is not the character's words").toEqual([]);
  const went = await events(w.provider, request([user("go")]), watched().phase);
  expect(went.flatMap((event) => event.type === "text" || event.type === "thinking" ? [event.text] : event.type === "tool_use" ? ["(tool)"] : [])).toEqual(["⚠ careful, ", "hm", "⚠ again", "(tool)", "done"]);
  expect(went.at(-1)).toMatchObject({ type: "done", content: "done" });
});

test("a turn that goes on in a thread's session and fails after agy got it ends that session", async () => {
  const w = world((net) => ({ turns: [{ steps: [{ text: "hi" }] }, { steps: [{ tool: net.call("mcp__files__open", NOTE) }], error: { code: -32603, message: "internal error" } }] }));
  const first = request([user("hello")]);
  await events(w.provider, first, watched().phase);
  expect(Object.keys(w.book())).toEqual([KEY]);
  const next = request([user("hello"), { role: "assistant", content: [{ type: "text", text: "hi" }] }, user("more")]);
  expect((await events(w.provider, next, watched().phase)).at(-1)).toMatchObject({ type: "error", message: "session/prompt: internal error" });
  expect(prompts(w.fake)).toEqual([said("hello"), said("more")]);
  expect(w.book()).toEqual({});
});

test("a turn with tools chooses its model and thinking level in agy before it is sent, and a thread that starts in agy with earlier messages holds them in its system prompt, after the tools", async () => {
  const w = world({
    catalog: [{ value: "gemini-4-hydrogen", name: "Hydrogen", levels: ["low", "high"] }, { value: "gemini-4-helium", name: "Helium", levels: ["low", "high"] }],
  });
  const messages = [user("hello"), assistant("hi"), user("and now?")];
  await events(w.provider, request(messages, { model: "gemini-4-helium", provider_options: { reasoning_effort: "low" } }), watched().phase);
  expect(w.fake.received.flatMap(({ method, params }) => method === "session/set_config_option" ? [[params?.["configId"], params?.["value"]]] : method === "session/prompt" ? [params?.["prompt"]] : [])).toEqual([
    ["model", "gemini-4-helium"],
    ["thought_level", "low"],
    said("and now?"),
  ]);
  expect(w.fake.sessions.map((session) => session.agent)).toEqual([agentFile(`${agyPromptWith("You are Ada.", TOOLS)}\n\n${agyOpening(messages).history}`, ["read_file"], true)]);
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

test("a new session whose turn with tools fails before agy got anything is ended", async () => {
  const w = world({ silent: ["session/set_config_option"] }, 50);
  const ended = spyOn(w.connection, "end");
  expect((await events(w.provider, request([user("hello")], { provider_options: { reasoning_effort: "low" } }), watched().phase)).at(-1)?.type).toBe("error");
  expect(ended.mock.calls).toEqual([["fake-session-1"]]);
  expect(prompts(w.fake)).toEqual([]);
  expect(w.book()).toEqual({});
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
  expect(prompts(w.fake)).toEqual([said("hello"), said("next"), agyOpening(next).prompt]);
  expect([w.fake.sessions.length, closes(w.fake)]).toEqual([2, ["fake-fork-1", "fake-session-2"]]);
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
const GARDEN = [SEND, WATER, tool("mcp__files__list"), tool("mcp__files__open"), PRUNE];
const FERN = { plant: "fern" };

test("every tool Shore serves a character reaches agy through Shore, whichever MCP server it is from: Shore runs each in agy's order, hands on text, pictures and failures as they are, and the next turn in the thread does the same", async () => {
  const w = world((net) => ({
    turns: [
      { steps: [{ text: "Watering. " }, { tool: net.call(WATER.name, FERN) }, { tool: net.call("mcp__files__list", { command: "ls" }) }, { tool: net.call(PRUNE.name) }, { tool: net.call("mcp__files__open", NOTE) }, { text: "Done." }] },
      { steps: [{ tool: net.call(SEND.name, { text: "The garden is tended." }) }, { text: "Again." }] },
    ],
  }));
  const shears = result("call_3", [{ type: "text", text: "no shears" }, { type: "text", text: "find some" }], true);
  const picture = result("call_4", [{ type: "text", text: "A page of the note." }, { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } }]);
  const { log, phase } = watched({}, { call_1: result("call_1", "watered the fern"), call_3: shears, call_4: picture, call_5: result("call_5", "It will be posted when the turn ends.") });
  const req = request([user("tend the garden")], { tools: GARDEN });
  const all = await events(w.provider, req, phase);

  expect(w.fake.sessions.map((session) => [session.cwd, session.agent])).toEqual([[agyPaths(w.root).cwd, agentFile(agyPromptWith("You are Ada.", GARDEN), ["read_file"], true)]]);
  expect(uses(all)).toEqual([
    "start", "Watering. ", ["call_1", WATER.name, FERN], ["call_2", "mcp__files__list", { command: "ls" }], ["call_3", PRUNE.name, {}], ["call_4", "mcp__files__open", NOTE], "Done.", "done",
  ]);
  expect(runs(log)).toEqual([
    ["run", "call_1", WATER.name, FERN], ["run", "call_2", "mcp__files__list", { command: "ls" }], ["run", "call_3", PRUNE.name, {}], ["run", "call_4", "mcp__files__open", NOTE],
  ]);
  expect(w.got).toEqual([
    heard("watered the fern"),
    heard("ran mcp__files__list"),
    { content: [{ type: "text", text: "no shears" }, { type: "text", text: "find some" }], isError: true },
    { content: [{ type: "text", text: "A page of the note." }, { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }], isError: false },
  ]);
  expect(results(log)).toEqual([[result("call_1", "watered the fern")], [result("call_2", "ran mcp__files__list")], [shears], [picture]]);
  expect(answers(w.fake)).toEqual([ALLOW, ALLOW, ALLOW, ALLOW]);
  expect(all.at(-1)).toMatchObject({ type: "done", content: "Done.", finish_reason: "end_turn" });
  const late = { name: WATER.name, arguments: {}, _meta: { "antigravity.google/conversation_id": "fake-session-1" } };
  expect(await w.tools.ask(w.toolsUrl(), "tools/call", late)).toEqual({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: AGY_NO_TURN }], isError: true } });

  const next = request([...req.messages, assistant("Done."), user("tell me when it is done")], { tools: GARDEN });
  const more = await events(w.provider, next, phase);
  expect(more.at(-1)).toMatchObject({ type: "done", content: "Again." });
  expect(w.fake.sessions).toHaveLength(1);
  expect(w.got[4]).toEqual(heard("It will be posted when the turn ends."));
  expect(runs(log).at(-1)).toEqual(["run", "call_5", "send_message", { text: "The garden is tended." }]);
});

test("a call for a tool the conversation does not have is still run through Shore, which answers it; a call for the list of tools is answered at once and is no round; and a call to another server is not Shore's and is refused", async () => {
  const w = world((net) => ({
    turns: [{
      steps: [
        { tool: net.call("mcp__garden__burn", { x: 1 }) },
        { tool: net.call("list_tools") },
        { text: "ok" },
        { tool: net.call(WATER.name, {}, { args: { ServerName: "other", ToolName: WATER.name, Arguments: {} } }) },
        { text: "never said" },
      ],
    }],
  }));
  const refused = result("call_1", "mcp__garden__burn is not a tool you have", true);
  const { log, phase } = watched({}, { call_1: refused });
  const all = await events(w.provider, request([user("go")], { tools: [WATER, PRUNE], max_tool_rounds: 1 }), phase);
  expect(uses(all)).toEqual(["start", ["call_1", "mcp__garden__burn", { x: 1 }], "ok", "done"]);
  expect(runs(log)).toEqual([["run", "call_1", "mcp__garden__burn", { x: 1 }]]);
  expect(results(log)).toEqual([[refused]]);
  expect(w.got).toEqual([heard("mcp__garden__burn is not a tool you have", true), heard(agyToolGuide([WATER, PRUNE]))]);
  expect(answers(w.fake)).toEqual([ALLOW, ALLOW, DENY]);
  expect([prompts(w.fake), cancels(w.fake)]).toEqual([[said("go")], 0]);
  expect(w.fake.sessions.map((session) => session.agent)).toEqual([agentFile(agyPromptWith("You are Ada.", [WATER, PRUNE]), ["read_file"], true)]);
  expect(all.at(-1)).toMatchObject({ type: "done", content: "ok", finish_reason: "end_turn" });
});

test("a result agy never collects is not handed to the next call of the same tool", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const w = world((net) => ({
      turns: [{
        steps: [
          { tool: net.call(WATER.name, FERN, { fetched: () => Promise.resolve({ output: "agy lost the call", failed: true }) }) },
          { tool: net.call(WATER.name, FERN) },
          { text: "ok" },
        ],
      }],
    }));
    const { log, phase } = watched({}, { call_1: result("call_1", "first"), call_2: result("call_2", "second") });
    await events(w.provider, request([user("go")], { tools: [WATER] }), phase);
    expect(w.got).toEqual([heard("second")]);
    expect(results(log)).toEqual([[result("call_1", "first")], [result("call_2", "second")]]);
    expect(warned.mock.calls).toEqual([["agy: agy did not collect what mcp__garden__water_plant returned, so the model did not see it"]]);
  } finally {
    warned.mockRestore();
  }
});

test("a call agy asks to be allowed before it has told Shore of it is still run, once: Shore takes the call from the question itself, even one that does not say what it is", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const bare = { toolCallId: "c9", name: "call_mcp_tool", rawInput: { ServerName: "shore", ToolName: PRUNE.name } };
    const w = world((net) => ({
      turns: [{
        steps: [
          { tool: net.call(WATER.name, FERN, { unannounced: true }) },
          { line: JSON.stringify({ jsonrpc: "2.0", id: "77", method: "session/request_permission", params: { sessionId: "fake-session-1", toolCall: bare, options: OPTIONS } }) },
          { update: { sessionUpdate: "tool_call_update", ...bare, status: "completed" } },
          { text: "Done." },
        ],
      }],
    }));
    const { log, phase } = watched({}, { call_1: result("call_1", "watered the fern") });
    const all = await events(w.provider, request([user("go")], { tools: [WATER, PRUNE] }), phase);
    expect(uses(all)).toEqual(["start", ["call_1", WATER.name, FERN], ["c9", PRUNE.name, {}], "Done.", "done"]);
    expect(runs(log)).toEqual([["run", "call_1", WATER.name, FERN], ["run", "c9", PRUNE.name, {}]]);
    expect(answers(w.fake)).toEqual([ALLOW, ALLOW]);
    expect(w.got).toEqual([heard("watered the fern")]);
    expect(warned.mock.calls).toEqual([["agy: agy did not collect what mcp__garden__prune returned, so the model did not see it"]]);
  } finally {
    warned.mockRestore();
  }
});

for (const staggered of [false, true]) {
  test(`calls agy makes at once, none of which it runs until all are allowed, are all run${staggered ? ", also when it tells Shore of the second only after the first is allowed" : ""}: Shore does not wait for one to finish before it takes the next`, async () => {
    const w = world((net) => ({ turns: [{ steps: [{ together: [net.call(WATER.name, FERN), net.call(PRUNE.name)], staggered }, { text: "Both done." }] }] }));
    const seen: unknown[] = [];
    const { log, phase } = watched({}, { call_1: result("call_1", "watered the fern"), call_2: result("call_2", "pruned") });
    const run = phase.runTool;
    phase.runTool = async (use) => {
      seen.push([answers(w.fake).length, w.got.length]);
      return await run(use);
    };
    const all = await events(w.provider, request([user("go")], { tools: [WATER, PRUNE] }), phase);
    expect(uses(all)).toEqual(["start", ["call_1", WATER.name, FERN], ["call_2", PRUNE.name, {}], "Both done.", "done"]);
    expect(runs(log)).toEqual([["run", "call_1", WATER.name, FERN], ["run", "call_2", PRUNE.name, {}]]);
    expect(seen).toEqual([[0, 0], [1, 0]]);
    expect(w.got).toEqual([heard("watered the fern"), heard("pruned")]);
    expect(results(log)).toEqual([[result("call_1", "watered the fern")], [result("call_2", "pruned")]]);
    expect(answers(w.fake)).toEqual([ALLOW, ALLOW]);
    expect(all.at(-1)).toMatchObject({ type: "done", content: "Both done.", finish_reason: "end_turn" });
  }, 3000);
}

test("a call agy makes without asking is answered once Shore has run it: agy's request for the result waits for the run", async () => {
  const w = world((net) => ({ turns: [{ steps: [{ tool: net.call(WATER.name, FERN, { ask: false }) }, { text: "Done." }] }] }));
  const { log, phase } = watched({}, { call_1: result("call_1", "watered the fern") });
  const run = phase.runTool;
  phase.runTool = async (use) => {
    await Bun.sleep(20);
    return await run(use);
  };
  const all = await events(w.provider, request([user("go")], { tools: [WATER] }), phase);
  expect(uses(all)).toEqual(["start", ["call_1", WATER.name, FERN], "Done.", "done"]);
  expect(runs(log)).toEqual([["run", "call_1", WATER.name, FERN]]);
  expect(w.got).toEqual([heard("watered the fern")]);
  expect(answers(w.fake)).toEqual([]);
  expect(w.fake.sessions.map((session) => session.agent)).toEqual([agentFile(agyPromptWith("You are Ada.", [WATER]), ["read_file"], true)]);
}, 3000);

const RETRY_NOTICE = "agy's model call failed (no capacity); agy is trying again in 4s";

test("a turn with tools says when agy waits to try a model call again, in each stretch agy runs of it, hands on the context size agy reported last, and stops watching agy's log after each stretch", async () => {
  const sizes: unknown[][] = [];
  const w = world((net) => ({
    turns: [
      { steps: [{ tool: net.call("mcp__files__list", { command: "ls" }) }, { text: "One done. " }, { tool: net.call("mcp__files__list", { command: "rm -rf /" }) }] },
      { steps: [{ update: { sessionUpdate: "usage_update", used: 2400, size: 300_000 } }, { text: "Here is what I have." }] },
    ],
  }), undefined, (...reported) => {
    sizes.push(reported);
  });
  const unwatch = mock(() => {});
  const watching = spyOn(w.connection, "watch").mockImplementation((report) => {
    report(RETRY_NOTICE);
    return unwatch;
  });
  const { log, phase } = watched();
  const all = await events(w.provider, request([user("go")], { max_tool_rounds: 1, provider_key: "google" }), phase);
  expect(all.map((event) => event.type === "tool_use" ? event.id : event.type === "text" ? event.text : event.type === "provider_warning" ? event.message : event.type)).toEqual([
    "start", RETRY_NOTICE, "call_1", "One done. ", RETRY_NOTICE, "Here is what I have.", "done",
  ]);
  expect(all.at(-1)).toMatchObject({ type: "done", content: "One done. Here is what I have.", context_usage: { input_tokens: 2400 }, timing: { time_to_first_token_ms: 10 } });
  expect(runs(log)).toEqual([["run", "call_1", "mcp__files__list", { command: "ls" }]]);
  expect([watching.mock.calls.length, unwatch.mock.calls.length]).toEqual([2, 2]);
  expect(sizes).toStrictEqual([["google", "gemini-4-hydrogen", 240_000]]);
});

test("a turn with tools that agy fails stops watching agy's log, and hands on the context size agy had reported by then under agy's own name", async () => {
  const sizes: unknown[][] = [];
  const w = world({ turns: [{ error: { code: -32603, message: "Internal error" } }] }, undefined, (...reported) => {
    sizes.push(reported);
  });
  const unwatch = mock(() => {});
  const watching = spyOn(w.connection, "watch").mockImplementation(() => unwatch);
  expect((await events(w.provider, request([user("go")]), watched().phase)).at(-1)).toMatchObject({ type: "error", message: "session/prompt: Internal error" });
  expect([watching.mock.calls.length, unwatch.mock.calls.length]).toEqual([1, 1]);
  expect(sizes).toStrictEqual([["agy", "gemini-4-hydrogen", 838_860]]);
});

function toolUse(id: string, name: string, input: unknown): ContentBlock {
  return { type: "tool_use", id, name, input };
}

test("a character's shell and file reader on agy are agy's own run_command and read_file: Shore's hook is asked before each call and hands agy the command line to run, takes what the call came to when agy has it, and every call and result is recorded as bash and read", async () => {
  const w = world({
    turns: [{
      steps: [
        { thought: "Look first." }, { text: "Let me look. " }, { tool: command("ls", "note.txt") },
        { tool: reading("/w/note.txt", "1: heron 17") }, { text: "It says heron." },
      ],
      stopReason: "end_turn",
    }],
  });
  const { log, phase } = natively();
  const req = request([user("what is in the note?")], { tools: OWN });
  const all = await events(w.provider, req, phase);
  const round1: ContentBlock[] = [{ type: "thinking", thinking: "Look first." }, { type: "text", text: "Let me look. " }, toolUse("call_1", "bash", { command: "ls" })];
  const round2: ContentBlock[] = [toolUse("call_2", "read", NOTE)];
  const last: ContentBlock[] = [{ type: "text", text: "It says heron." }];
  expect(uses(all)).toEqual(["start", "thinking", "Let me look. ", ["call_1", "bash", { command: "ls" }], ["call_2", "read", NOTE], "It says heron.", "done"]);
  expect(all.at(-1)).toMatchObject({ type: "done", content: "It says heron.", finish_reason: "end_turn", content_blocks: last });
  expect(log).toEqual([
    ["before", 1],
    ["shell", { carried: true, limitMs: 20_000 }],
    ["turn", "tool_use", "Let me look. ", round1], ["record", "assistant", round1],
    ["begin", "call_1", "bash", { command: "ls" }],
    ["finish", "call_1", { output: "note.txt", isError: false }],
    ["record", "user", [{ type: "tool_result", tool_use_id: "call_1", content: "note.txt" }]], ["after", "tool_use", "Let me look. "],
    ["before", 3],
    ["turn", "tool_use", "", round2], ["record", "assistant", round2],
    ["begin", "call_2", "read", NOTE],
    ["finish", "call_2", { output: "1: heron 17", isError: false }],
    ["record", "user", [{ type: "tool_result", tool_use_id: "call_2", content: "1: heron 17" }]], ["after", "tool_use", ""],
    ["before", 5],
    ["turn", "end_turn", "It says heron.", last], ["after", "end_turn", "It says heron."],
    ["shell closed"],
  ]);
  expect(w.fake.ran).toEqual([
    { name: "run_command", args: { CommandLine: "wrapped ls", WaitMsBeforeAsync: 5000, toolSummary: "Run" } },
    { name: "read_file", args: { Path: "/w/note.txt", toolSummary: "Read" } },
  ]);
  expect(answers(w.fake)).toEqual([ALLOW, ALLOW]);
  expect(w.fake.sessions.map((session) => [session.cwd, session.agent])).toEqual([["/w", agentFile(OWN_PROMPT, OWN_NAMES, false)]]);
  expect(req.messages).toEqual([
    user("what is in the note?"),
    { role: "assistant", content: round1 }, { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "note.txt" }] },
    { role: "assistant", content: round2 }, { role: "user", content: [{ type: "tool_result", tool_use_id: "call_2", content: "1: heron 17" }] },
  ]);
  expect(w.book()).toEqual(recorded([...req.messages, assistant("It says heron.")], OWN_ADA));
  expect(w.got).toEqual([]);
  const late = { hookEventName: "PreToolUse", conversationId: w.fake.sessions[0]?.sessionId, toolCall: { id: "late", name: "run_command", args: { CommandLine: "ls" } } };
  expect(await w.tools.hook(agyPaths(w.root).hooksFile, late)).toEqual({ decision: "deny", reason: AGY_NO_TURN_FOR_CALL });
});

test("a note Shore adds when a command ends, such as that prompt files will be reloaded, reaches the model after what the command printed, and the record holds both", async () => {
  const seen: unknown[] = [];
  const w = world({
    turns: [{
      steps: [{ tool: command("echo more >> soul.md", "") }, { tool: command("ls", "note.txt") }, { tool: reading("/w/note.txt", "1: heron 17") }, { text: "Done." }],
    }],
  });
  const { phase } = natively({ notes: { call_1: "Prompt reload queued: soul.md.", call_2: "Prompt reload queued: NOTES.md." } });
  const record = phase.recordTurn;
  phase.recordTurn = (role, blocks) => {
    if (role === "user") seen.push(blocks);
    return record(role, blocks);
  };
  const updates: unknown[] = [];
  const hook = w.tools.hook;
  w.tools.hook = async (file, payload) => {
    const answered = await hook(file, payload);
    updates.push(answered);
    return answered;
  };
  await events(w.provider, request([user("go")], { tools: OWN }), phase);
  expect(seen).toEqual([
    [{ type: "tool_result", tool_use_id: "call_1", content: "Prompt reload queued: soul.md." }],
    [{ type: "tool_result", tool_use_id: "call_2", content: "note.txt\nPrompt reload queued: NOTES.md." }],
    [{ type: "tool_result", tool_use_id: "call_3", content: "1: heron 17" }],
  ]);
  expect(updates).toEqual([
    { decision: "allow", overwrite: { CommandLine: "wrapped echo more >> soul.md" } },
    { overwriteResult: `${exited("")}\n\nPrompt reload queued: soul.md.` },
    { decision: "allow", overwrite: { CommandLine: "wrapped ls" } },
    { overwriteResult: `${exited("note.txt").trimEnd()}\n\nPrompt reload queued: NOTES.md.` },
    { decision: "allow" },
    {},
  ]);
});

test("a call Shore refuses is denied through the hook with Shore's reason, never runs, is recorded as a failed call, and the turn goes on", async () => {
  const w = world({ turns: [{ steps: [{ tool: command("touch made", "") }, { tool: reading("/etc/shadow", "root:x") }, { tool: command("ls", "note.txt") }, { text: "Done." }] }] });
  const { log, phase } = natively({ begin: (called) => called.id === "call_3" ? undefined : { refused: `no ${called.name} in a dry run` } });
  const all = await events(w.provider, request([user("go")], { tools: OWN }), phase);
  expect(uses(all)).toEqual(["start", ["call_1", "bash", { command: "touch made" }], ["call_2", "read", { file_path: "/etc/shadow" }], ["call_3", "bash", { command: "ls" }], "Done.", "done"]);
  expect(w.fake.ran).toEqual([{ name: "run_command", args: { CommandLine: "wrapped ls", WaitMsBeforeAsync: 5000, toolSummary: "Run" } }]);
  expect(answers(w.fake)).toEqual([ALLOW]);
  expect(results(log)).toEqual([
    [{ type: "tool_result", tool_use_id: "call_1", content: "no bash in a dry run", is_error: true }],
    [{ type: "tool_result", tool_use_id: "call_2", content: "no read in a dry run", is_error: true }],
    [{ type: "tool_result", tool_use_id: "call_3", content: "note.txt" }],
  ]);
  expect(log.filter((entry) => (entry as unknown[])[0] === "finish")).toEqual([["finish", "call_3", { output: "note.txt", isError: false }]]);
  expect(w.fake.failed).toEqual(["tool call denied by pre-tool hook: no bash in a dry run", "tool call denied by pre-tool hook: no read in a dry run"]);
});

test("a call of agy's own that agy asks to run without having asked Shore's hook is refused, with a warning, and what agy says of it is the call's failed result", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const refusal = 'permission check failed for unsandboxed "ls": user denied permission to run command:\nls\nDo not attempt to circumvent this denial by rephrasing the command, using alternative tools, or any other method.';
    for (const slowToBegin of [false, true]) {
      warned.mockClear();
      const w = world({ hooked: [], turns: [{ steps: [{ tool: command("ls", "note.txt") }, { text: "never said" }] }] });
      const { log, phase } = natively({
        begin: async () => {
          if (slowToBegin) await Bun.sleep(20);
          return undefined;
        },
      });
      const all = await events(w.provider, request([user("go")], { tools: OWN }), phase);
      expect(all.at(-1)).toMatchObject({ type: "done", content: "" });
      expect(answers(w.fake)).toEqual([DENY]);
      expect(w.fake.ran).toEqual([]);
      expect(warned.mock.calls).toEqual([["agy: agy asked to run run_command without asking Shore's hook first, so Shore refused the call"]]);
      expect(log.filter((entry) => (entry as unknown[])[0] === "finish")).toEqual([["finish", "call_1", { output: refusal, isError: true }]]);
      expect(results(log)).toEqual([[{ type: "tool_result", tool_use_id: "call_1", content: refusal, is_error: true }]]);
    }
  } finally {
    warned.mockRestore();
  }
});

test("a command agy puts in the background is over when agy says so: a call made meanwhile starts at once, and the record keeps the calls in the order agy made them, each with what it came to in the end", async () => {
  const w = world({
    turns: [{
      steps: [
        { text: "Starting. " },
        { background: command("sleep 13; echo slept", "slept"), during: [{ text: "Waiting. " }, { tool: command("echo after", "after") }, { text: "Still waiting. " }] },
        { text: "Both done." },
      ],
    }],
  });
  const { log, phase } = natively();
  const req = request([user("go")], { tools: OWN });
  const all = await events(w.provider, req, phase);
  const first: ContentBlock[] = [{ type: "text", text: "Starting. " }, toolUse("call_1", "bash", { command: "sleep 13; echo slept" })];
  const second: ContentBlock[] = [{ type: "text", text: "Waiting. " }, toolUse("call_2", "bash", { command: "echo after" })];
  expect(uses(all)).toEqual(["start", "Starting. ", ["call_1", "bash", { command: "sleep 13; echo slept" }], "Waiting. ", ["call_2", "bash", { command: "echo after" }], "Still waiting. ", "Both done.", "done"]);
  expect(all.at(-1)).toMatchObject({ type: "done", content: "Still waiting. Both done.", finish_reason: "end_turn" });
  expect(log.filter((entry) => ["begin", "finish", "record", "before"].includes(String((entry as unknown[])[0])))).toEqual([
    ["before", 1],
    ["record", "assistant", first],
    ["begin", "call_1", "bash", { command: "sleep 13; echo slept" }],
    ["begin", "call_2", "bash", { command: "echo after" }],
    ["finish", "call_2", { output: "after", isError: false }],
    ["finish", "call_1", { output: "slept", isError: false }],
    ["record", "user", [{ type: "tool_result", tool_use_id: "call_1", content: "slept" }]],
    ["before", 3],
    ["record", "assistant", second],
    ["record", "user", [{ type: "tool_result", tool_use_id: "call_2", content: "after" }]],
    ["before", 5],
  ]);
  expect(w.fake.ran.map((run) => run.args["CommandLine"])).toEqual(["wrapped echo after", "wrapped sleep 13; echo slept"]);
  expect(req.messages.map((message) => message.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
  expect(w.book()).toEqual(recorded([...req.messages, assistant("Still waiting. Both done.")], OWN_ADA));
});

test("when agy ends a call without asking Shore's hook again, Shore takes what the call came to from agy's own last word on it", async () => {
  const w = world({
    turns: [{ steps: [{ tool: reading("missing.txt", "", { fails: "declaring permissions: failed to parse path: missing.txt must be an absolute path: path is not absolute" }) }, { text: "It is not there." }] }],
  });
  const { log, phase } = natively();
  await events(w.provider, request([user("go")], { tools: OWN }), phase);
  const outcome = { output: "declaring permissions: failed to parse path: missing.txt must be an absolute path: path is not absolute", isError: true };
  expect(log.filter((entry) => (entry as unknown[])[0] === "finish")).toEqual([["finish", "call_1", outcome]]);
  expect(results(log)).toEqual([[{ type: "tool_result", tool_use_id: "call_1", content: outcome.output, is_error: true }]]);
});

test("a call whose record Shore cannot close is still recorded with what it came to, with a warning", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const w = world({ turns: [{ steps: [{ tool: command("ls", "note.txt") }, { text: "Done." }] }] });
    const { log, phase } = natively({ begin: () => ({ command: "wrapped ls", finish: () => Promise.reject(new Error("disk full")) }) });
    const all = await events(w.provider, request([user("go")], { tools: OWN }), phase);
    expect(all.at(-1)).toMatchObject({ type: "done", content: "Done." });
    expect(results(log)).toEqual([[{ type: "tool_result", tool_use_id: "call_1", content: "note.txt" }]]);
    expect(warned.mock.calls).toEqual([["agy: Shore could not close its record of a bash call: disk full"]]);
  } finally {
    warned.mockRestore();
  }
});

test("at the round cap a command agy asks for is denied through the hook and never runs: Shore cancels the turn, tells the model its tool budget is spent, and takes its answer", async () => {
  const w = world({
    turns: [
      { steps: [{ tool: command("ls", "note.txt") }, { text: "One done. " }, { tool: command("rm -rf /", "") }, { text: "never said" }] },
      { steps: [{ text: "Here is what I have." }] },
    ],
  });
  const { log, phase } = natively();
  const all = await events(w.provider, request([user("go")], { tools: OWN, max_tool_rounds: 1 }), phase);
  expect(uses(all)).toEqual(["start", ["call_1", "bash", { command: "ls" }], "One done. ", "Here is what I have.", "done"]);
  expect(w.fake.ran.map((run) => run.args["CommandLine"])).toEqual(["wrapped ls"]);
  expect(w.fake.failed).toEqual([`tool call denied by pre-tool hook: ${AGY_CALL_ABANDONED}`]);
  expect(log.filter((entry) => (entry as unknown[])[0] === "begin")).toEqual([["begin", "call_1", "bash", { command: "ls" }]]);
  expect(prompts(w.fake)).toEqual([said("go"), said(TOOL_BUDGET_SPENT)]);
  expect(log.at(-1)).toEqual(["shell closed"]);
});

test("a command that is still running counts toward the round cap: a call agy asks for beside it at the cap is never run, and the running command is given up with the turn Shore cancels", async () => {
  const w = world({
    turns: [
      { steps: [{ background: command("sleep 600", ""), during: [{ tool: command("echo second", "second") }, HOLD] }] },
      { steps: [{ text: "Here is what I have." }] },
    ],
  });
  const { log, phase } = natively();
  const all = await events(w.provider, request([user("go")], { tools: OWN, max_tool_rounds: 1 }), phase);
  expect(uses(all)).toEqual(["start", ["call_1", "bash", { command: "sleep 600" }], "Here is what I have.", "done"]);
  expect(log.filter((entry) => (entry as unknown[])[0] === "begin")).toEqual([["begin", "call_1", "bash", { command: "sleep 600" }]]);
  expect(w.fake.ran.map((run) => run.args["CommandLine"])).not.toContain("wrapped echo second");
  expect(w.fake.failed).toEqual([`tool call denied by pre-tool hook: ${AGY_CALL_ABANDONED}`]);
  expect(results(log)).toEqual([[{ type: "tool_result", tool_use_id: "call_1", content: AGY_CALL_ABANDONED, is_error: true }]]);
  expect(prompts(w.fake)).toEqual([said("go"), said(TOOL_BUDGET_SPENT)]);
});

test("stopping a turn while agy runs a command ends the command's record with what agy says of it, closes the shell and fails the turn as aborted", async () => {
  const w = world({ turns: [{ steps: [{ background: command("sleep 600", ""), during: [HOLD] }] }] });
  const { log, phase } = natively();
  const stop = new AbortController();
  const begin = required(phase.native).begin;
  required(phase.native).begin = async (called) => {
    const start = await begin(called);
    setTimeout(() => { stop.abort(); }, 20);
    return start;
  };
  const all = await events(w.provider, request([user("go")], { tools: OWN }), phase, stop.signal);
  expect(all.at(-1)).toMatchObject({ type: "error", aborted: true });
  const cancelled = { output: "Command was terminated by signal or canceled.\n\nNo output from the command.", isError: true };
  expect(log.filter((entry) => (entry as unknown[])[0] === "finish")).toEqual([["finish", "call_1", cancelled]]);
  expect(results(log)).toEqual([[{ type: "tool_result", tool_use_id: "call_1", content: cancelled.output, is_error: true }]]);
  expect(log.at(-1)).toEqual(["shell closed"]);
  expect(w.book()).toEqual({});
});

test("when agy dies while it runs a command, the command is recorded as one Shore has no result for, its record is closed, and the turn fails", async () => {
  const w = world({ turns: [{ steps: [{ text: "Running. " }, { background: command("sleep 600", ""), during: [{ tool: command("echo after", "after") }, { exit: 1, stderr: "agy fell over" }] }] }] });
  const { log, phase } = natively();
  const all = await events(w.provider, request([user("go")], { tools: OWN }), phase);
  expect(all.at(-1)).toMatchObject({ type: "error" });
  expect(Object.keys(required(all.at(-1)))).not.toContain("aborted");
  const abandoned = { output: AGY_CALL_ABANDONED, isError: true };
  expect(log.filter((entry) => ["finish", "record"].includes(String((entry as unknown[])[0])))).toEqual([
    ["record", "assistant", [{ type: "text", text: "Running. " }, toolUse("call_1", "bash", { command: "sleep 600" })]],
    ["finish", "call_2", { output: "after", isError: false }],
    ["finish", "call_1", abandoned],
    ["record", "user", [{ type: "tool_result", tool_use_id: "call_1", content: AGY_CALL_ABANDONED, is_error: true }]],
    ["record", "assistant", [toolUse("call_2", "bash", { command: "echo after" })]],
    ["record", "user", [{ type: "tool_result", tool_use_id: "call_2", content: "after" }]],
  ]);
  expect(log.at(-1)).toEqual(["shell closed"]);
});

test("a turn whose loop has no way to follow agy's own calls serves bash and read itself, through agy's MCP tool, and starts agy in its empty folder", async () => {
  const w = world((net) => ({ turns: [{ steps: [{ tool: net.call("bash", { command: "ls" }) }, { text: "Done." }] }] }));
  const { log, phase } = watched();
  const all = await events(w.provider, request([user("go")], { tools: OWN }), phase);
  expect(uses(all)).toEqual(["start", ["call_1", "bash", { command: "ls" }], "Done.", "done"]);
  expect(runs(log)).toEqual([["run", "call_1", "bash", { command: "ls" }]]);
  expect(w.fake.sessions.map((session) => [session.cwd, session.agent])).toEqual([[agyPaths(w.root).cwd, agentFile(agyPromptWith("You are Ada.", OWN), ["read_file"], true)]]);
  expect(w.got).toEqual([heard("ran bash")]);
});

test("a bash Shore is set to run goes through agy's MCP tool to Shore's own, while read stays agy's", async () => {
  const w = world((net) => ({ turns: [{ steps: [{ tool: net.call("bash", { command: "ls" }) }, { text: "Done." }] }] }));
  const { log, phase } = natively();
  const all = await events(w.provider, request([user("go")], { tools: [{ ...tool("bash"), shore_runs: true }, tool("read")] }), phase);
  expect(uses(all)).toEqual(["start", ["call_1", "bash", { command: "ls" }], "Done.", "done"]);
  expect(runs(log)).toEqual([["run", "call_1", "bash", { command: "ls" }]]);
  expect(w.got).toEqual([heard("ran bash")]);
});

test("what agy is given follows what the character has: its own tools for bash and read, Shore's endpoint only when Shore serves a tool, read_file beside the endpoint for what its results name, a shell only with bash, and the character's folder only with a tool of agy's own", async () => {
  const cases: [ToolDefinition[], string[], boolean, string, unknown[]][] = [
    [[SHELL, tool("read"), WATER], OWN_NAMES, true, "/w", [["shell", { carried: true, limitMs: 20_000 }], ["shell closed"]]],
    [[tool("bash"), WATER], ["run_command", "read_file"], true, "/w", [["shell", { carried: true, limitMs: undefined }], ["shell closed"]]],
    [[SHELL], ["run_command"], false, "/w", [["shell", { carried: true, limitMs: 20_000 }], ["shell closed"]]],
    [[tool("read")], ["read_file"], false, "/w", []],
    [[tool("read"), WATER], ["read_file"], true, "/w", []],
    [[{ ...tool("bash"), shore_runs: true }, tool("read")], ["read_file"], true, "/w", []],
    [[WATER], ["read_file"], true, "", []],
    [[], [], false, "", []],
  ];
  for (const [offered, own, mcp, cwd, shells] of cases) {
    const w = world({ turns: [{ steps: [{ text: "ok" }] }] });
    const { log, phase } = natively();
    await events(w.provider, request([user("hello")], { tools: offered }), phase);
    const served = offered.filter((def) => def.name.startsWith("mcp__") || def.shore_runs === true);
    const mine = own.filter((name) => offered.some((def) => (def.name === "bash" && def.shore_runs !== true && name === "run_command") || (def.name === "read" && name === "read_file")));
    const limit = offered.find((def) => def.name === "bash")?.shell?.timeout_ms;
    expect(w.fake.sessions.map((session) => [session.cwd, session.agent])).toEqual([[cwd === "" ? agyPaths(w.root).cwd : cwd, agentFile(agyPromptWith("You are Ada.", served, agyToolNote(mine, limit)), own, mcp)]]);
    expect(log.filter((entry) => String((entry as unknown[])[0]).startsWith("shell"))).toEqual(shells);
  }
});

test("a character with bash but no file reader of its own is refused a read outside the conversation's own folder, with the reason, and its commands still run", async () => {
  const w = world({ turns: [{ steps: [{ tool: reading("/w/note.txt", "1: heron 17") }, { tool: command("ls", "note.txt") }, { text: "Done." }] }] });
  const { log, phase } = natively();
  const all = await events(w.provider, request([user("go")], { tools: [SHELL, WATER] }), phase);
  expect(uses(all)).toEqual(["start", ["call_2", "bash", { command: "ls" }], "Done.", "done"]);
  expect(w.fake.failed).toEqual([`tool call denied by pre-tool hook: ${AGY_READS_ONLY_ITS_OWN}`]);
  expect(w.fake.ran.map((run) => run.name)).toEqual(["run_command"]);
  expect(log.filter((entry) => (entry as unknown[])[0] === "begin")).toEqual([["begin", "call_2", "bash", { command: "ls" }]]);
  expect(AGY_CALL_REFUSED).toBe("Tool call not permitted in this conversation.");
});

test("a turn without agy's own tools has no folder to run in but agy's empty one, even when the request names the character's", async () => {
  const w = world({ turns: [{ steps: [{ text: "ok" }] }] });
  await events(w.provider, request([user("hello")], { tools: [WATER] }), natively().phase);
  await events(w.provider, request([user("hello")], { tools: OWN, context: { character: "ada", call_type: "message", thinking_enabled: true, thread: "other" } }), natively().phase);
  expect(w.fake.sessions.map((session) => session.cwd)).toEqual([agyPaths(w.root).cwd, agyPaths(w.root).cwd]);
});

test("when the loop is stopped as an earlier call's result is recorded, a call agy had already asked for beside it is not run, and is recorded as one Shore has no result for", async () => {
  const w = world((net) => ({ turns: [{ steps: [{ together: [net.call(WATER.name, FERN), net.call(PRUNE.name)] }, { text: "never said" }] }] }));
  let calls = 0;
  const { log, phase } = watched({
    beforeTurn: () => {
      calls += 1;
      if (calls === 2) throw new ToolLoopStop();
    },
  });
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const all = await events(w.provider, request([user("go")], { tools: [WATER, PRUNE] }), phase);
    expect(uses(all)).toEqual(["start", ["call_1", WATER.name, FERN], ["call_2", PRUNE.name, {}], "done"]);
    expect(runs(log)).toEqual([["run", "call_1", WATER.name, FERN]]);
    expect(results(log)).toEqual([
      [result("call_1", `ran ${WATER.name}`)],
      [{ type: "tool_result", tool_use_id: "call_2", content: AGY_CALL_ABANDONED, is_error: true }],
    ]);
    expect(log.filter((entry) => (entry as unknown[])[0] === "record").map((entry) => (entry as unknown[])[1])).toEqual(["assistant", "user", "assistant", "user"]);
    expect(warned.mock.calls).toEqual([[`agy: agy did not collect what ${WATER.name} returned, so the model did not see it`]]);
  } finally {
    warned.mockRestore();
  }
});

test("a call that ends while agy says nothing more is recorded as soon as Shore has closed its record, however long that takes, without waiting for agy's next word", async () => {
  const w = world({ turns: [{ steps: [{ tool: reading("missing.txt", "", { fails: "path is not absolute" }) }, HOLD] }] });
  let turns = 0;
  const { log, phase } = natively({
    begin: (called) => ({
      finish: async (outcome) => {
        await Bun.sleep(20);
        log.push(["finish", called.id, outcome]);
        return undefined;
      },
    }),
  }, {
    beforeTurn: () => {
      turns += 1;
      if (turns === 2) throw new ToolLoopStop();
    },
  });
  const all = await events(w.provider, request([user("go")], { tools: OWN }), phase);
  expect(all.at(-1)).toMatchObject({ type: "done", content: "", finish_reason: "end_turn" });
  expect(log.filter((entry) => ["finish", "record"].includes(String((entry as unknown[])[0])))).toEqual([
    ["record", "assistant", [toolUse("call_1", "read", { file_path: "missing.txt" })]],
    ["finish", "call_1", { output: "path is not absolute", isError: true }],
    ["record", "user", [{ type: "tool_result", tool_use_id: "call_1", content: "path is not absolute", is_error: true }]],
  ]);
  expect([turns, cancels(w.fake)]).toEqual([2, 1]);
}, 3000);

test("calls that are over at the same moment are all recorded then, each followed by the loop's check between rounds, without waiting for agy's next word", async () => {
  const lost = "the command's process is gone";
  const w = world({
    turns: [{ steps: [{ background: command("sleep 13; echo slept", "", { fails: lost }), during: [{ tool: reading("/w/note.txt", "water the fern") }] }, HOLD] }],
  });
  let turns = 0;
  const { log, phase } = natively({
    begin: (called) => ({
      finish: async (outcome) => {
        if (called.id === "call_1") await Bun.sleep(20);
        log.push(["finish", called.id, outcome]);
        return undefined;
      },
    }),
  }, {
    beforeTurn: () => {
      turns += 1;
      if (turns === 3) throw new ToolLoopStop();
    },
  });
  const all = await events(w.provider, request([user("go")], { tools: OWN }), phase);
  expect(all.at(-1)).toMatchObject({ type: "done", content: "", finish_reason: "end_turn" });
  expect(log.filter((entry) => ["finish", "record"].includes(String((entry as unknown[])[0])))).toEqual([
    ["record", "assistant", [toolUse("call_1", "bash", { command: "sleep 13; echo slept" })]],
    ["finish", "call_2", { output: "water the fern", isError: false }],
    ["finish", "call_1", { output: lost, isError: true }],
    ["record", "user", [{ type: "tool_result", tool_use_id: "call_1", content: lost, is_error: true }]],
    ["record", "assistant", [toolUse("call_2", "read", { file_path: "/w/note.txt" })]],
    ["record", "user", [{ type: "tool_result", tool_use_id: "call_2", content: "water the fern" }]],
  ]);
  expect([turns, cancels(w.fake)]).toEqual([3, 1]);
}, 3000);

test("a turn agy ends without having said or reported anything ends the way agy ended it: with agy's reason, or as aborted when agy calls it cancelled", async () => {
  const short = world({ turns: [{ noSize: true, stopReason: "max_tokens" }] });
  expect((await events(short.provider, request([user("go")]), watched().phase)).at(-1)).toMatchObject({ type: "done", content: "", finish_reason: "max_tokens" });
  for (const steps of [[], [{ text: "⚠ agent not found" }]]) {
    const told = world({ turns: [{ steps, noSize: true, noUsage: true, stopReason: "cancelled" }] });
    expect((await events(told.provider, request([user("go")]), watched().phase)).at(-1)).toMatchObject({ type: "error", aborted: true });
  }
});

async function settle(holds: () => boolean): Promise<void> {
  for (let turn = 0; turn < 100_000 && !holds(); turn += 1) await new Promise<void>((resolve) => { setImmediate(resolve); });
  expect(holds()).toBe(true);
}

test("a turn agy goes silent on while no tool runs is cancelled and agy stopped once the stall limit passes, the turn fails as stalled, the call it finished before keeps its record, and the thread's session is let go", async () => {
  const w = world({ turns: [{ steps: [{ tool: command("ls", "note.txt") }, { text: "Thinking. " }, HOLD] }] }, undefined, undefined, 1000);
  const { log, phase } = natively();
  jest.useFakeTimers();
  const all: StreamEvent[] = [];
  const streamed = (async () => {
    for await (const event of w.provider.streamWithTools(request([user("go")], { tools: OWN }), phase)) all.push(event);
  })();
  await settle(() => all.some((event) => event.type === "text"));
  jest.advanceTimersByTime(999);
  expect(cancels(w.fake)).toBe(0);
  jest.advanceTimersByTime(1);
  await streamed;
  expect(all.at(-1)).toMatchObject({ type: "error", message: new AgyStalled(1000, agyPaths(w.root).stalledLog).message });
  expect(Object.keys(required(all.at(-1)))).not.toContain("aborted");
  expect(results(log)).toEqual([[{ type: "tool_result", tool_use_id: "call_1", content: "note.txt" }]]);
  expect(cancels(w.fake)).toBe(1);
  expect(w.fake.kills).toBe(1);
  expect(w.book()).toEqual({});
});

test("a silent turn agy does not stop when asked is ended by stopping agy once the grace is over, and still fails as stalled", async () => {
  const w = world({ turns: [{ steps: [HOLD], ignoreCancel: true }] }, undefined, undefined, 50);
  const all = await events(w.provider, request([user("go")]), watched().phase);
  expect(all.at(-1)).toMatchObject({ type: "error", message: new AgyStalled(50, agyPaths(w.root).stalledLog).message });
  expect(w.fake.kills).toBe(1);
});

test("a command or one of Shore's tools that runs past the stall limit is no stall: agy is silent while it waits for a call", async () => {
  const w = world((net) => ({ turns: [{ steps: [{ tool: command("sleep 5", "") }, { tool: net.call("mcp__files__list") }, { text: "Done." }] }] }), undefined, undefined, 1000);
  const { phase } = natively(
    { begin: () => { jest.advanceTimersByTime(5000); return undefined; } },
    { runTool: (use) => { jest.advanceTimersByTime(5000); return Promise.resolve(result(use.id, "a.txt")); } },
  );
  jest.useFakeTimers();
  const all = await events(w.provider, request([user("go")], { tools: [...OWN, ...TOOLS] }), phase);
  expect(all.at(-1)).toMatchObject({ type: "done", content: "Done.", finish_reason: "end_turn" });
  expect(cancels(w.fake)).toBe(0);
});

test("each word from agy gives a turn with tools the whole stall limit again", async () => {
  const gate = Promise.withResolvers<void>();
  const w = world({ turns: [{ steps: [{ pause: gate.promise }, { text: "Hi." }, HOLD] }] }, undefined, undefined, 1000);
  jest.useFakeTimers();
  const seen: StreamEvent[] = [];
  const streamed = (async () => {
    for await (const event of w.provider.streamWithTools(request([user("go")]), watched().phase)) seen.push(event);
  })();
  await settle(() => prompts(w.fake).length === 1);
  jest.advanceTimersByTime(999);
  gate.resolve();
  await settle(() => seen.some((event) => event.type === "text"));
  jest.advanceTimersByTime(999);
  expect(cancels(w.fake)).toBe(0);
  jest.advanceTimersByTime(1);
  expect(cancels(w.fake)).toBe(1);
  await streamed;
  expect(seen.at(-1)).toMatchObject({ type: "error", message: new AgyStalled(1000, agyPaths(w.root).stalledLog).message });
});

const SHOWN_VIDEO = "Showing binary file of type video/mp4";

test("a turn may open 10 MB of media, and a call that opens none counts for nothing: a read that would take it past that is refused through the hook and recorded with why, and the reads that fit run", async () => {
  const w = world({
    turns: [{ steps: [{ tool: command("ls", "clip.mp4") }, { tool: reading("/w/clip.mp4", SHOWN_VIDEO) }, { tool: reading("/w/song.ogg", "never read") }, { tool: reading("/w/still.png", "Showing binary file of type image/png") }, { text: "Done." }] }],
  });
  const { log, phase } = natively({ media: { call_2: 6_000_000, call_3: 5_000_000, call_4: 4_000_000 } });
  const all = await events(w.provider, request([user("look")], { tools: OWN }), phase);
  expect(all.at(-1)).toMatchObject({ type: "done", content: "Done." });
  const refusal = agyMediaRefusal(5_000_000, 6_000_000);
  expect(w.fake.ran.map((run) => run.args["Path"] ?? run.args["CommandLine"])).toEqual(["wrapped ls", "/w/clip.mp4", "/w/still.png"]);
  expect(w.fake.failed).toEqual([`tool call denied by pre-tool hook: ${refusal}`]);
  expect(log.filter((entry) => (entry as unknown[])[0] === "finish" && (entry as unknown[])[1] === "call_3")).toEqual([["finish", "call_3", { output: refusal, isError: true }]]);
  expect(results(log)[2]).toEqual([{ type: "tool_result", tool_use_id: "call_3", content: refusal, is_error: true }]);
});

test("a turn in which read_file showed the model media keeps the thread's agy session, so the next turn goes on in it", async () => {
  const w = world({ turns: [{ steps: [{ tool: reading("/w/clip.mp4", SHOWN_VIDEO) }, { text: "A cat." }] }, { steps: [{ text: "Still a cat." }] }] });
  const req = request([user("look")], { tools: OWN });
  await events(w.provider, req, natively({ media: { call_1: 2_000_000 } }).phase);
  expect(w.book()[KEY]?.sessionId).toBe("fake-session-1");
  const next = request([...req.messages, assistant("A cat."), user("and now?")], { tools: OWN });
  expect((await events(w.provider, next, natively().phase)).at(-1)).toMatchObject({ type: "done", content: "Still a cat." });
  expect(w.fake.sessions.map((session) => session.sessionId)).toEqual(["fake-session-1"]);
  expect([w.fake.forks, closes(w.fake), w.book()[KEY]?.sessionId]).toEqual([[{ sessionId: "fake-fork-1", from: "fake-session-1", agent: w.fake.sessions[0]?.agent }], ["fake-fork-1"], "fake-session-1"]);
});

test("a turn with tools notes its thread's session and how many messages came before it", async () => {
  const data = testTmp(`agy-tool-footprints-${crypto.randomUUID()}`);
  const ledger = join(data, "ledger.jsonl");
  const w = world({ turns: [{ steps: [{ text: "Hello." }], stopReason: "end_turn" }] });
  await events(w.provider, request([user("hi"), { role: "assistant", content: [{ type: "text", text: "yes?" }] }, user("look")], { context: { ...SIDE, ledger, attempt: "at_5" } }), watched().phase);
  expect(footprintsOf(data, { character: "ada", thread: "side", turns: ["at_5"] }).map((each) => [each.kind, agyFootprintParts(each.value)])).toEqual([["agy", { key: sessionKey("ada", ledger, "side"), before: 2 }]]);
  closeStorageConnections();
});
