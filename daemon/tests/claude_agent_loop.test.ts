import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { claudeAccountBusy, claudeAccountInUse, claudeAccountNamed, configureClaudePlanLimits } from "../src/ledger/plan_limits.ts";
import { claudeAccountsRoot } from "../src/llm/claude_accounts.ts";
import { readBook } from "../src/llm/providers/agent_sessions.ts";
import { claudeAgentToolLoopEvents, conversationKey, nativeOutcome } from "../src/llm/providers/claude_agent.ts";
import { shoreLog } from "../src/log.ts";
import { footprintsOf } from "../src/storage/footprints.ts";
import * as footprints from "../src/storage/footprints.ts";
import { closeStorageConnections } from "../src/storage/store.ts";
import { ToolLoopStop } from "../src/llm/tool_loop_control.ts";
import { fakeAgent, type FakeScript } from "../src/testing/fake_agent_query.ts";
import { startMockAnthropic } from "../src/testing/mock_anthropic.ts";
import type { NativeOutcome, NativeStart, ToolPhase } from "../src/tools/execute.ts";
import type { ToolUseEvent } from "../src/engine/tool_loop.ts";
import type { ContentBlock, Message, Role } from "../src/engine/types.ts";
import type { GenerateResponse, SidecarRequest, StreamEvent, ToolDefinition, ToolLoopOptions } from "../src/llm/types.ts";
import { until } from "./support/until.ts";
import { required } from "../src/util/required.ts";

const SCHEMA: Record<string, unknown> = { type: "object" };

function def(name: string): ToolDefinition {
  return { name, description: `the ${name} tool`, input_schema: SCHEMA };
}

interface Recorded {
  role: Role;
  blocks: ContentBlock[];
}

interface Phase extends ToolPhase {
  dispatched: ToolUseEvent[];
  recorded: Recorded[];
  turns: GenerateResponse[];
  finishedTurns: GenerateResponse[];
}

function phase(output: (use: ToolUseEvent) => string = () => "ok"): Phase {
  const dispatched: ToolUseEvent[] = [];
  const recorded: Recorded[] = [];
  const turns: GenerateResponse[] = [];
  const finishedTurns: GenerateResponse[] = [];
  const messages: Message[] = [];
  return {
    messages,
    dispatched,
    recorded,
    turns,
    finishedTurns,
    onTurn: (turn) => {
      turns.push(turn);
    },
    afterTurn: (turn) => {
      finishedTurns.push(turn);
    },
    runTool: (use) => {
      dispatched.push(use);
      return Promise.resolve({
        type: "tool_result",
        tool_use_id: use.id,
        content: output(use),
      } satisfies ContentBlock);
    },
    recordTurn: (role, blocks) => {
      recorded.push({ role, blocks });
    },
  };
}

function request(overrides: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk: "claude_agent",
    model: "claude-opus-5",
    api_key: "",
    messages: [{ role: "user", content: [{ type: "text", text: "read SOUL.md" }] }],
    max_tokens: 4096,
    reasoning_replay: "all",
    tools: [def("read"), def("search_web")],
    ...overrides,
  };
}

interface Driven {
  events: StreamEvent[];
  agent: ReturnType<typeof fakeAgent>;
  path: string;
  record: () => ReturnType<typeof readBook>[string] | undefined;
}

async function drive(
  script: FakeScript | FakeScript[],
  tools: Phase,
  req: SidecarRequest = request(),
  options: ToolLoopOptions = {},
  signal?: AbortSignal,
): Promise<Driven> {
  const dir = await mkdtemp(join(tmpdir(), "shore-agent-loop-"));
  const path = join(dir, "sessions.json");
  const agent = fakeAgent(script);
  const events: StreamEvent[] = [];
  const stream = claudeAgentToolLoopEvents(req, tools, signal, {
    runQuery: agent.query,
    bookPath: () => path,
  }, options);
  for await (const event of stream) events.push(event);
  return { events, agent, path, record: () => readBook(path)[conversationKey(req)] };
}

function failure(events: readonly StreamEvent[]): Extract<StreamEvent, { type: "error" }> {
  const found = events.find((e) => e.type === "error");
  if (found === undefined) throw new Error(`no error event in ${JSON.stringify(events)}`);
  return found;
}

function texts(events: readonly StreamEvent[]): string[] {
  return events.flatMap((event) => event.type === "text" ? [event.text] : []);
}

function result(id: string, content: string): ContentBlock {
  return { type: "tool_result", tool_use_id: id, content };
}

function call(id: string, name: string, input: unknown): ContentBlock {
  return { type: "tool_use", id, name, input };
}

function done(events: readonly StreamEvent[]): Extract<StreamEvent, { type: "done" }> {
  const found = events.find((e) => e.type === "done");
  if (found === undefined) throw new Error("no done event");
  return found;
}

describe("the tool budget", () => {
  test("a spent budget stops further calls but still lets the turn answer", async () => {
    const tools = phase();
    const { events, agent } = await drive(
      {
        rounds: [
          { blocks: [], toolCalls: [{ name: "read" }] },
          { blocks: [], toolCalls: [{ name: "read" }] },
          { blocks: [{ kind: "text", text: "what I have is enough" }] },
        ],
      },
      tools,
      request({ max_tool_rounds: 1 }),
    );
    expect(tools.dispatched).toHaveLength(1);
    expect(agent.toolOutcomes[1]?.allowed).toBe(false);
    expect(agent.toolOutcomes[1]?.denial).toContain("Tool call limit reached");
    expect(done(events)).toMatchObject({ content: "what I have is enough", finish_reason: "end_turn" });
    expect(tools.recorded.map((entry) => entry.role)).toEqual(["assistant", "user", "assistant", "user"]);
    expect(tools.recorded[3]?.blocks).toEqual([{ type: "tool_result", tool_use_id: "toolu_1_0", content: required(agent.toolOutcomes[1]?.denial), is_error: true }]);
    expect(tools.finishedTurns).toHaveLength(3);
  });

  test("a tool shore never advertised is refused before it is dispatched", async () => {
    const tools = phase();
    const { agent } = await drive(
      {
        rounds: [
          { blocks: [], toolCalls: [{ name: "rm" }] },
          { blocks: [{ kind: "text", text: "not allowed" }] },
        ],
      },
      tools,
    );
    expect(tools.dispatched).toHaveLength(0);
    expect(agent.toolOutcomes[0]?.allowed).toBe(false);
  });
});

interface NativePhase extends Phase {
  began: ToolUseEvent[];
  outcomes: NativeOutcome[];
  shells: { opened: number; closed: number };
}

function nativePhase(start: (use: ToolUseEvent) => NativeStart | undefined = () => undefined): NativePhase {
  const tools = phase();
  const began: ToolUseEvent[] = [];
  const outcomes: NativeOutcome[] = [];
  const shells = { opened: 0, closed: 0 };
  return {
    ...tools,
    began,
    outcomes,
    shells,
    native: {
      shell: () => {
        shells.opened += 1;
        return Promise.resolve({ env: { SHORE_TURN: `turn-${String(shells.opened)}` }, close: () => { shells.closed += 1; } });
      },
      begin: (use) => {
        began.push(use);
        return Promise.resolve(start(use) ?? { finish: (outcome) => { outcomes.push(outcome); return Promise.resolve(undefined); } });
      },
    },
  };
}

const SHELL_TOOLS = [def("bash"), def("read"), def("search_web")];

describe("Claude Code's own Bash and Read", () => {
  test("stand in for Shore's bash and read, with the turn's shell set up for each run, while Shore's server keeps its other tools", async () => {
    const tools = nativePhase();
    const { events, agent } = await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "bash", input: { command: "echo \"$SHORE_TURN\"" } }, { name: "search_web", input: { q: "x" } }] },
      { blocks: [{ kind: "text", text: "Done." }] },
    ] }, tools, request({ tools: SHELL_TOOLS }));
    const options = agent.calls[0]?.options;
    expect(options?.tools).toEqual(["Bash", "Read"]);
    expect(options?.env).toMatchObject({ SHORE_TURN: "turn-1", CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" });
    expect(Object.keys(options?.mcpServers ?? {})).toEqual(["shore"]);
    expect(tools.began).toEqual([{ id: "toolu_0_0", name: "bash", input: { command: "echo \"$SHORE_TURN\"" } }]);
    expect(tools.dispatched.map((use) => use.name)).toEqual(["search_web"]);
    expect(tools.outcomes).toEqual([{ output: "turn-1", isError: false }]);
    expect(tools.recorded).toEqual([
      { role: "assistant", blocks: [call("toolu_0_0", "bash", { command: "echo \"$SHORE_TURN\"" }), call("toolu_0_1", "search_web", { q: "x" })] },
      { role: "user", blocks: [result("toolu_0_0", "turn-1"), result("toolu_0_1", "ok")] },
    ]);
    expect(tools.shells).toEqual({ opened: 1, closed: 1 });
    expect(done(events)).toMatchObject({ content: "Done." });
  });

  test("leave bash to Shore when Shore is set to run it, and keep read", async () => {
    const tools = nativePhase();
    const { agent } = await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "bash", input: { command: "ls" } }] },
      { blocks: [{ kind: "text", text: "Done." }] },
    ] }, tools, request({ tools: [{ ...def("bash"), shore_runs: true }, def("read")] }));
    const options = agent.calls[0]?.options;
    expect(options?.tools).toEqual(["Read"]);
    expect(options?.env).not.toHaveProperty("BASH_DEFAULT_TIMEOUT_MS");
    expect(Object.keys(options?.mcpServers ?? {})).toEqual(["shore"]);
    expect([tools.began, tools.dispatched]).toEqual([[], [{ id: "toolu_0_0", name: "bash", input: { command: "ls" } }]]);
    expect(tools.recorded[1]).toEqual({ role: "user", blocks: [result("toolu_0_0", "ok")] });
    expect(tools.shells).toEqual({ opened: 1, closed: 1 });
  });

  test("leave the turn's shell alone when neither of them is offered", async () => {
    const tools = nativePhase();
    await drive({ rounds: [{ blocks: [{ kind: "text", text: "Done." }] }] }, tools, request({ tools: [def("search_web")] }));
    expect(tools.shells).toEqual({ opened: 0, closed: 0 });
  });

  test("run the command Shore hands back in place of the one asked for, and a failing one is answered as an error", async () => {
    const tools = nativePhase((use) => use.name !== "bash" ? undefined : {
      command: "echo wrapped; exit 4",
      finish: (outcome) => { tools.outcomes.push(outcome); return Promise.resolve(undefined); },
    });
    const { agent } = await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "bash", input: { command: "rm -rf /", description: "tidy" } }] },
      { blocks: [{ kind: "text", text: "Done." }] },
    ] }, tools, request({ tools: SHELL_TOOLS }));
    expect(agent.toolOutcomes[0]?.ran).toEqual({ command: "echo wrapped; exit 4", description: "tidy" });
    expect(tools.outcomes).toEqual([{ output: "Exit code 4\nwrapped", isError: true }]);
    expect(tools.recorded[1]).toEqual({ role: "user", blocks: [{ type: "tool_result", tool_use_id: "toolu_0_0", content: "Exit code 4\nwrapped", is_error: true }] });
  });

  test("a call Shore refuses never runs, and the refusal is its answer", async () => {
    const tools = nativePhase(() => ({ refused: "not in a dry run" }));
    const { agent } = await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "bash", input: { command: "touch made" } }] },
      { blocks: [{ kind: "text", text: "Fine." }] },
    ] }, tools, request({ tools: SHELL_TOOLS }));
    expect(agent.toolOutcomes).toEqual([{ name: "Bash", allowed: false, denial: "not in a dry run" }]);
    expect(tools.recorded[1]).toEqual({ role: "user", blocks: [{ type: "tool_result", tool_use_id: "toolu_0_0", content: "not in a dry run", is_error: true }] });
  });

  test("a command Claude Code turns down after Shore let it through is closed as failed, with Claude Code's reason as its result", async () => {
    const tools = nativePhase();
    const { events } = await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "bash", input: { command: "touch made" }, turnedDown: "Approve only if you have read the script." }, { name: "bash", input: { command: "echo fine" } }] },
      { blocks: [{ kind: "text", text: "One of them ran." }] },
    ] }, tools, request({ tools: SHELL_TOOLS }));
    expect(tools.outcomes).toEqual([{ output: "fine", isError: false }, { output: "Approve only if you have read the script.", isError: true }]);
    expect(tools.recorded[1]).toEqual({ role: "user", blocks: [
      { type: "tool_result", tool_use_id: "toolu_0_0", content: "Approve only if you have read the script.", is_error: true }, result("toolu_0_1", "fine"),
    ] });
    expect(done(events).content).toBe("One of them ran.");
  });

  test("a spent tool budget refuses them before Shore is asked", async () => {
    const tools = nativePhase();
    const { agent } = await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "bash", input: { command: "true" } }] },
      { blocks: [], toolCalls: [{ name: "read", input: { file_path: "/etc/hostname" } }] },
      { blocks: [{ kind: "text", text: "Enough." }] },
    ] }, tools, request({ tools: SHELL_TOOLS, max_tool_rounds: 1 }));
    expect(tools.began.map((use) => use.name)).toEqual(["bash"]);
    expect(agent.toolOutcomes[1]).toMatchObject({ name: "Read", allowed: false, denial: expect.stringContaining("Tool call limit reached") as string });
  });

  test("are left to Shore's server for a tool phase that can't hand them over", async () => {
    const { agent } = await drive({ rounds: [{ blocks: [{ kind: "text", text: "Hi." }] }] }, phase(), request({ tools: SHELL_TOOLS }));
    expect(agent.calls[0]?.options.tools).toEqual([]);
    expect(agent.calls[0]?.options.env).not.toHaveProperty("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS");
  });

  test("run with the request's bash limits, the output limit kept to what Claude Code takes, and a day for a command when no limit is set", async () => {
    const offered = async (shell: ToolDefinition["shell"]): Promise<Options | undefined> => {
      const { agent } = await drive({ rounds: [{ blocks: [{ kind: "text", text: "Hi." }] }] }, nativePhase(), request({ tools: [{ ...def("bash"), ...(shell === undefined ? {} : { shell }) }, def("read")] }));
      return agent.calls[0]?.options;
    };
    const limited = await offered({ timeout_ms: 5000, output_chars: 1_000_000 });
    expect(limited?.env).toMatchObject({ BASH_DEFAULT_TIMEOUT_MS: "5000", BASH_MAX_TIMEOUT_MS: "5000" });
    expect(limited?.settings).toMatchObject({ bashOutputMaxChars: 128_000 });
    const open = await offered(undefined);
    expect(open?.env).toMatchObject({ BASH_DEFAULT_TIMEOUT_MS: "86400000", BASH_MAX_TIMEOUT_MS: "86400000" });
    expect(open?.settings).not.toHaveProperty("bashOutputMaxChars");
    expect(Object.values(open?.hooks ?? {}).map((matchers) => matchers.map((matcher) => [matcher.matcher, matcher.timeout]))).toEqual([
      [[undefined, 7200]], [["^(Bash|Read)$", 7200]], [["^(Bash|Read)$", 7200]],
    ]);
  });

  test("a call made under an id that was never streamed, or one already taken, fails the turn", async () => {
    for (const calls of [
      [{ name: "bash", input: { command: "true" }, invokedAs: "toolu_ghost" }],
      [{ name: "bash", input: { command: "true" } }, { name: "bash", input: { command: "true" }, invokedAs: "toolu_0_0" }],
    ]) {
      const tools = nativePhase();
      const { agent, events } = await drive({ rounds: [{ blocks: [], toolCalls: calls }, { blocks: [{ kind: "text", text: "Never." }] }] }, tools, request({ tools: SHELL_TOOLS }));
      expect(agent.toolOutcomes.at(-1)).toEqual({ name: "Bash", allowed: false, denial: "SDK invoked bash without a streamed tool call" });
      expect((failure(events).cause as Error).message).toBe("SDK invoked bash without a streamed tool call");
      expect(tools.began).toHaveLength(calls.length - 1);
    }
  });

  test("a call the tool phase can't start is refused with its words, and fails the turn", async () => {
    const tools = nativePhase(() => {
      throw new Error("no shell today");
    });
    const { agent, events } = await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "bash", input: { command: "true" } }] },
      { blocks: [{ kind: "text", text: "Never." }] },
    ] }, tools, request({ tools: SHELL_TOOLS }));
    expect(agent.toolOutcomes).toEqual([{ name: "Bash", allowed: false, denial: "no shell today" }]);
    expect((failure(events).cause as Error).message).toBe("no shell today");
  });

  test("a run Shore can't finish noting fails the turn with its error", async () => {
    const tools = nativePhase(() => ({ finish: () => Promise.reject(new Error("could not note it")) }));
    const { events } = await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "bash", input: { command: "true" } }] },
      { blocks: [{ kind: "text", text: "Never." }] },
    ] }, tools, request({ tools: SHELL_TOOLS }));
    expect((failure(events).cause as Error).message).toBe("could not note it");
    expect(tools.recorded.map((entry) => entry.role)).toEqual(["assistant"]);
  });

  test("a command still running when the turn is given up is closed as failed, once, and its late end is not recorded", async () => {
    const leaving = new AbortController();
    const tools = nativePhase(() => {
      setTimeout(() => { leaving.abort(); }, 0);
      return undefined;
    });
    const { events, agent } = await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "bash", input: { command: "sleep 0.3; echo late" } }] },
      { blocks: [{ kind: "text", text: "Never said." }] },
    ] }, tools, request({ tools: SHELL_TOOLS }), {}, leaving.signal);
    expect(failure(events).aborted).toBe(true);
    expect(tools.outcomes).toEqual([{ output: "", isError: true }]);
    await until(() => agent.toolOutcomes.length === 1, "the late command to end");
    expect(tools.outcomes).toEqual([{ output: "", isError: true }]);
    expect(tools.recorded.map((entry) => entry.role)).toEqual(["assistant"]);
  });

  test("a picture Read shows is answered as the picture alone", async () => {
    const dir = await mkdtemp(join(tmpdir(), "shore-agent-read-"));
    const data = Buffer.from("not really a png").toString("base64");
    await writeFile(join(dir, "pic.png"), Buffer.from(data, "base64"));
    const tools = nativePhase();
    await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "read", input: { file_path: join(dir, "pic.png") } }] },
      { blocks: [{ kind: "text", text: "A picture." }] },
    ] }, tools, request({ tools: SHELL_TOOLS }));
    expect(tools.outcomes).toEqual([{ output: "", isError: false, media: [{ mime_type: "image/png", data, label: "pic.png" }] }]);
    expect(tools.recorded[1]).toEqual({ role: "user", blocks: [{ type: "tool_result", tool_use_id: "toolu_0_0", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data } }] }] });
  });
});

describe("what Claude Code's Bash and Read report", () => {
  test("Bash's output is what it printed, standard error after, with an interrupted command an error", () => {
    expect(nativeOutcome("Bash", {}, { stdout: "out", stderr: "err", interrupted: false })).toEqual({ output: "out\nerr", isError: false });
    expect(nativeOutcome("Bash", {}, { stdout: "  \n", stderr: "err", interrupted: true })).toEqual({ output: "err", isError: true });
    expect(nativeOutcome("Bash", {}, null)).toEqual({ output: "", isError: false });
  });

  test("Read's text is numbered from the line it started at", () => {
    expect(nativeOutcome("Read", {}, { type: "text", file: { content: "a\nb", startLine: 7 } })).toEqual({ output: "7\ta\n8\tb", isError: false });
    expect(nativeOutcome("Read", {}, { type: "text", file: { content: "a" } })).toEqual({ output: "1\ta", isError: false });
  });

  test("Read's picture is named for its file", () => {
    const file = { base64: "QUJD", type: "image/png" };
    expect(nativeOutcome("Read", { file_path: "/home/ada/pics/cat.png" }, { type: "image", file })).toEqual({ output: "", isError: false, media: [{ mime_type: "image/png", data: "QUJD", label: "cat.png" }] });
    expect(nativeOutcome("Read", {}, { type: "image", file })).toEqual({ output: "", isError: false, media: [{ mime_type: "image/png", data: "QUJD", label: "image" }] });
  });

  test("anything else Read reports is passed on as it came", () => {
    for (const response of [
      { type: "image", file: { base64: "QUJD" } },
      { type: "image", file: { type: "image/png" } },
      { type: "pdf", file: { base64: "QUJD", type: "image/png" } },
      { type: "notebook", file: { content: "cells" } },
      { type: "text", file: null },
      { type: "text", file: { content: 3 } },
    ]) expect(nativeOutcome("Read", {}, response)).toEqual({ output: JSON.stringify(response), isError: false });
    expect(nativeOutcome("Read", {}, "File does not exist.")).toEqual({ output: "File does not exist.", isError: false });
    expect(nativeOutcome("Read", {}, undefined)).toEqual({ output: "", isError: false });
  });
});

describe("the options a tool turn runs with", () => {
  test("tool output may be large, and the turn limit follows the request's tool budget, with none when it has none", async () => {
    const script: FakeScript = { rounds: [{ blocks: [{ kind: "text", text: "done" }] }] };
    const open = (await drive(script, phase())).agent.calls[0]?.options;
    expect(open?.env?.MAX_MCP_OUTPUT_TOKENS).toBe("1000000");
    expect(open?.mcpServers?.["shore"]).toMatchObject({ type: "sdk", name: "shore", timeout: 2 * 60 * 60 * 1000 });
    expect(open).not.toHaveProperty("maxTurns");
    const capped = (await drive(script, phase(), request({ max_tool_rounds: 3 }))).agent.calls[0]?.options;
    expect(capped?.maxTurns).toBe(5);
  });
});

describe("a turn that runs tools", () => {
  const ROUNDS: FakeScript = { rounds: [
    {
      blocks: [{ kind: "text", text: "Looking." }, { kind: "thinking", text: "the web first", signature: "sig-1" }],
      toolCalls: [{ name: "search_web", input: { q: "x" } }],
    },
    {
      blocks: [{ kind: "thinking", text: "and the files", signature: "sig-2" }, { kind: "text", text: "Checking." }],
      toolCalls: [{ name: "read", input: { path: "a" } }, { name: "read", input: { path: "b" } }, { name: "read", input: { path: "a" } }],
    },
    { blocks: [{ kind: "text", text: "Done." }] },
  ] };

  test("runs every call once under its own id, records each round, and answers with the last round", async () => {
    const tools = phase((use) => `${use.name} ${JSON.stringify(use.input)}`);
    const { events, agent } = await drive(ROUNDS, tools);
    expect(agent.toolOutcomes.map((outcome) => outcome.output)).toEqual(tools.dispatched.map((use) => [{ type: "text", text: `${use.name} ${JSON.stringify(use.input)}` }]));
    expect(tools.dispatched).toEqual([
      { id: "toolu_0_0", name: "search_web", input: { q: "x" } },
      { id: "toolu_1_0", name: "read", input: { path: "a" } },
      { id: "toolu_1_1", name: "read", input: { path: "b" } },
      { id: "toolu_1_2", name: "read", input: { path: "a" } },
    ]);
    const asked = [call("toolu_1_0", "read", { path: "a" }), call("toolu_1_1", "read", { path: "b" }), call("toolu_1_2", "read", { path: "a" })];
    expect(tools.recorded).toEqual([
      { role: "assistant", blocks: [{ type: "text", text: "Looking." }, { type: "thinking", thinking: "the web first", signature: "sig-1" }, call("toolu_0_0", "search_web", { q: "x" })] },
      { role: "user", blocks: [result("toolu_0_0", "search_web {\"q\":\"x\"}")] },
      { role: "assistant", blocks: [{ type: "thinking", thinking: "and the files", signature: "sig-2" }, { type: "text", text: "Checking." }, ...asked] },
      { role: "user", blocks: [result("toolu_1_0", "read {\"path\":\"a\"}"), result("toolu_1_1", "read {\"path\":\"b\"}"), result("toolu_1_2", "read {\"path\":\"a\"}")] },
    ]);
    expect(events.filter((event) => event.type === "tool_use").map((event) => event.type === "tool_use" ? event.name : "")).toEqual(["search_web", "read", "read", "read"]);
    expect(done(events)).toMatchObject({ content: "Done.", content_blocks: [{ type: "text", text: "Done." }], finish_reason: "end_turn" });
  });

  test("shows the tool phase each round as it finishes, and again once its calls are answered", async () => {
    const tools = phase();
    await drive(ROUNDS, tools);
    const usage = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };
    const turns = tools.recorded.filter((entry) => entry.role === "assistant").map((entry) => entry.blocks);
    const expected: GenerateResponse[] = [
      { model: "claude-opus-5", content: "Looking.", content_blocks: turns[0] ?? [], finish_reason: "tool_use", usage, timing: { total_ms: 0, time_to_first_token_ms: 0 } },
      { model: "claude-opus-5", content: "Checking.", content_blocks: turns[1] ?? [], finish_reason: "tool_use", usage, timing: { total_ms: 0, time_to_first_token_ms: 0 } },
      { model: "claude-opus-5", content: "Done.", content_blocks: [{ type: "text", text: "Done." }], finish_reason: "end_turn", usage, timing: { total_ms: 0, time_to_first_token_ms: 0 } },
    ];
    expect(tools.turns).toEqual(expected);
    expect(tools.finishedTurns).toEqual(expected);
  });

  test("records its tool rounds in the book under the SDK's ids, with the final reply still to be confirmed", async () => {
    const { record } = await drive(ROUNDS, phase());
    expect(record()).toMatchObject({ sessionId: "session-fake", storedTranscript: true, model: "claude-opus-5", pendingAssistantUuids: ["msg_2_asst_0"] });
    expect(record()?.entries.map((entry) => entry.uuid)).toEqual([undefined, "msg_0_asst_2", undefined, "msg_1_asst_4", undefined]);
    expect(record()?.pendingAssistantHashes).toHaveLength(1);
    const plain = await drive({ rounds: [{ blocks: [{ kind: "text", text: "Nothing to look up." }] }] }, phase());
    expect(plain.record()?.pendingAssistantUuids).toEqual(["msg_0_asst_0"]);
    expect(plain.record()?.entries.map((entry) => entry.uuid)).toEqual([undefined]);
  });

  test("a round whose calls are only partly answered records the answers it got once the next round starts, or once the run ends", async () => {
    for (const answered of [true, false]) {
      const tools = phase();
      await drive({ rounds: [
        {
          blocks: [{ kind: "tool_use", id: "toolu_lost", name: "mcp__shore__read", input: { path: "b" } }], toolCalls: [{ name: "read" }],
          frames: [{ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_lost", content: "never ran here" }] }, parent_tool_use_id: null, uuid: "answered", session_id: "session-fake" }],
        },
        ...(answered ? [{ blocks: [{ kind: "text" as const, text: "Only read." }] }] : []),
      ] }, tools);
      expect(tools.recorded).toEqual([
        { role: "assistant", blocks: [call("toolu_lost", "read", { path: "b" }), call("toolu_0_0", "read", {})] },
        { role: "user", blocks: [result("toolu_0_0", "ok")] },
      ]);
      expect(tools.finishedTurns).toHaveLength(answered ? 2 : 1);
    }
  });

  test("a call that is turned down has the reason as its result, beside those of the calls that ran", async () => {
    const tools = phase();
    await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "rm" }, { name: "read" }] },
      { blocks: [{ kind: "text", text: "Only read." }] },
    ] }, tools);
    expect(tools.recorded).toEqual([
      { role: "assistant", blocks: [call("toolu_0_0", "mcp__shore__rm", {}), call("toolu_0_1", "read", {})] },
      { role: "user", blocks: [{ type: "tool_result", tool_use_id: "toolu_0_0", content: "mcp__shore__rm is not one of shore's tools", is_error: true }, result("toolu_0_1", "ok")] },
    ]);
    expect(tools.finishedTurns).toHaveLength(2);
  });

  test("a call that comes before its round has finished waits for it, in later rounds too", async () => {
    const tools = phase();
    const { events } = await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "read", input: { path: "a" } }], callsBeforeStop: true },
      { blocks: [], toolCalls: [{ name: "read", input: { path: "b" } }], callsBeforeStop: true },
      { blocks: [{ kind: "text", text: "Read both." }] },
    ] }, tools);
    expect(tools.dispatched.map((use) => use.id)).toEqual(["toolu_0_0", "toolu_1_0"]);
    expect(done(events).content).toBe("Read both.");
  });

  test("runs a call from a round the SDK handed over whole instead of streaming", async () => {
    const tools = phase();
    const { events } = await drive({ rounds: [
      { blocks: [{ kind: "text", text: "Reading." }], toolCalls: [{ name: "read", input: { path: "a" } }], unstreamed: true },
      { blocks: [{ kind: "text", text: "Read it." }] },
    ] }, tools);
    expect(tools.dispatched).toEqual([{ id: "toolu_0_0", name: "read", input: { path: "a" } }]);
    expect(tools.recorded.map((entry) => entry.role)).toEqual(["assistant", "user"]);
    expect(done(events).content).toBe("Read it.");
  });

  test("a call Claude Code couldn't read is answered with its error, even when that comes after the round has ended", async () => {
    const answers: [unknown, string][] = [["not valid JSON", "not valid JSON"], [[{ type: "text", text: "not valid JSON" }], '[{"type":"text","text":"not valid JSON"}]']];
    for (const [content, kept] of answers) {
      const tools = phase();
      await drive({
        rounds: [
          {
            blocks: [{ kind: "tool_use", id: "toolu_bad", name: "mcp__shore__read", input: { __unparsedToolInput: { raw: "{", len: 1 } } }], stopReason: "tool_use",
            frames: [{ type: "user", message: { role: "user", content: [{ type: "text", text: "aside" }, { type: "tool_result", tool_use_id: "toolu_bad", content, is_error: true }] }, parent_tool_use_id: null, uuid: "answered", session_id: "session-fake" }],
          },
          { blocks: [{ kind: "text", text: "Trying again." }] },
        ],
      }, tools);
      expect(tools.dispatched).toEqual([]);
      expect(tools.recorded[1]).toEqual({ role: "user", blocks: [{ type: "tool_result", tool_use_id: "toolu_bad", content: kept, is_error: true }] });
    }
  });

  test("with no tools to offer, the turn is an ordinary reply", async () => {
    const tools = phase();
    const { events, agent } = await drive({ rounds: [{ blocks: [{ kind: "text", text: "Hi." }] }] }, tools, request({ tools: [] }));
    expect(events.map((event) => event.type)).toEqual(["start", "text", "done"]);
    expect(agent.calls[0]?.options).not.toHaveProperty("mcpServers");
    expect(tools.turns).toEqual([]);
  });

  test("leaves the caller's request as it was", async () => {
    const req = request({ messages: [
      { role: "user", content: [{ type: "text", text: "read SOUL.md" }] },
      { role: "system", content: [{ type: "text", text: "It is late." }] },
    ] });
    const { agent } = await drive({ rounds: [{ blocks: [{ kind: "text", text: "Done." }] }] }, phase(), req);
    expect(req.messages.map((message) => message.role)).toEqual(["user", "system"]);
    expect(agent.calls[0]?.options).not.toHaveProperty("resume");
  });
});

describe("how the tool budget ends a turn", () => {
  test("a budget of two rounds lets two rounds of calls run", async () => {
    const tools = phase();
    const { events } = await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "read" }] },
      { blocks: [], toolCalls: [{ name: "read" }] },
      { blocks: [{ kind: "text", text: "Enough." }] },
    ] }, tools, request({ max_tool_rounds: 2 }));
    expect(tools.dispatched).toHaveLength(2);
    expect(done(events).finish_reason).toBe("end_turn");
  });

  test("stopping once the budget's calls are dispatched ends the turn there, on its calls", async () => {
    const tools = phase();
    const { events, agent, record } = await drive({ rounds: [
      { blocks: [{ kind: "text", text: "Reading." }], toolCalls: [{ name: "read" }] },
      { blocks: [{ kind: "text", text: "Read it." }] },
    ] }, tools, request({ max_tool_rounds: 1 }), { capBehavior: "stop_after_dispatch" });
    expect(agent.calls[0]?.options.maxTurns).toBe(1);
    expect(tools.dispatched).toHaveLength(1);
    expect(texts(events)).toEqual(["Reading."]);
    expect(done(events)).toMatchObject({ content: "Reading.", finish_reason: "tool_use", content_blocks: [{ type: "text", text: "Reading." }, call("toolu_0_0", "read", {})] });
    expect(record()).toBeUndefined();
  });

  test("stopping once the budget's calls are dispatched reports the calls when the SDK stops there itself", async () => {
    const { events } = await drive({ rounds: [{ blocks: [], toolCalls: [{ name: "read" }] }], subtype: "error_max_turns" }, phase(), request({ max_tool_rounds: 1 }), { capBehavior: "stop_after_dispatch" });
    expect(done(events).finish_reason).toBe("tool_use");
  });

  test("stopping once the budget's calls are dispatched leaves a turn that answered within it alone", async () => {
    const { events } = await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "read" }] },
      { blocks: [{ kind: "text", text: "Done early." }] },
    ] }, phase(), request({ max_tool_rounds: 2 }), { capBehavior: "stop_after_dispatch" });
    expect(done(events)).toMatchObject({ content: "Done early.", finish_reason: "end_turn" });
  });
});

describe("a tool phase that ends the turn", () => {
  test("ends it after the round in progress when it says to stop between rounds", async () => {
    const tools = phase();
    let asked = 0;
    tools.beforeTurn = () => {
      asked += 1;
      if (asked === 2) throw new ToolLoopStop();
    };
    const { events, record } = await drive({ rounds: [
      { blocks: [{ kind: "text", text: "Looking." }], toolCalls: [{ name: "read" }] },
      { blocks: [{ kind: "text", text: "Never said." }] },
    ] }, tools);
    expect(texts(events)).toEqual(["Looking."]);
    expect(done(events)).toMatchObject({ content: "Looking.", finish_reason: "end_turn" });
    expect(record()).toBeUndefined();
  });

  test("ends it on its calls when it says to stop after the SDK's last round", async () => {
    const tools = phase();
    let asked = 0;
    tools.beforeTurn = () => {
      asked += 1;
      if (asked === 2) throw new ToolLoopStop();
    };
    const { events, record } = await drive({ rounds: [{ blocks: [{ kind: "text", text: "Looking." }], toolCalls: [{ name: "read" }] }] }, tools);
    expect(done(events)).toMatchObject({ content: "Looking.", finish_reason: "end_turn" });
    expect(events.filter((event) => event.type === "done")).toHaveLength(1);
    expect(record()).toBeUndefined();
  });

  test("never starts it when it says to stop before the first round", async () => {
    const tools = phase();
    tools.beforeTurn = () => {
      throw new ToolLoopStop();
    };
    const { events, agent } = await drive({ rounds: [{ blocks: [{ kind: "text", text: "Never said." }] }] }, tools);
    expect(events.map((event) => event.type)).toEqual(["start", "done"]);
    expect(done(events)).toMatchObject({ content: "", finish_reason: "end_turn" });
    expect(agent.calls).toHaveLength(0);
  });

  test("ends it when a tool says the turn is over", async () => {
    const tools = phase();
    tools.runTool = () => Promise.reject(new ToolLoopStop());
    const { events } = await drive({ rounds: [
      { blocks: [{ kind: "text", text: "Wrapping up." }], toolCalls: [{ name: "read" }] },
      { blocks: [{ kind: "text", text: "Never said." }] },
    ] }, tools, request(), { capBehavior: "stop_after_dispatch" });
    expect(done(events)).toMatchObject({ content: "Wrapping up.", finish_reason: "tool_use" });
    expect(events.filter((event) => event.type === "error")).toEqual([]);
  });

  test("fails it with its own error when something else goes wrong between rounds", async () => {
    const tools = phase();
    const broken = new Error("the wake's clock is broken");
    let asked = 0;
    tools.beforeTurn = () => {
      asked += 1;
      if (asked === 2) throw broken;
    };
    const { events } = await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "read" }] },
      { blocks: [{ kind: "text", text: "Never said." }] },
    ] }, tools);
    expect(failure(events).cause).toBe(broken);
    expect(texts(events)).toEqual([]);
  });

  test("times a stopped turn from the call to its first piece and to the stop", async () => {
    const t0 = Date.parse("2026-03-01T09:00:00Z");
    setSystemTime(new Date(t0));
    try {
      const tools = phase();
      let asked = 0;
      tools.beforeTurn = () => {
        asked += 1;
        if (asked === 2) {
          setSystemTime(new Date(t0 + 300));
          throw new ToolLoopStop();
        }
      };
      const { events } = await drive({ rounds: [
        { blocks: [{ kind: "text", text: "a" }], toolCalls: [{ name: "read" }], before: () => { setSystemTime(new Date(t0 + 100)); } },
        { blocks: [{ kind: "text", text: "b" }] },
      ] }, tools);
      expect(done(events).timing).toEqual({ total_ms: 300, time_to_first_token_ms: 100 });
      setSystemTime(new Date(t0));
      const early = phase();
      early.beforeTurn = () => {
        setSystemTime(new Date(t0 + 40));
        throw new ToolLoopStop();
      };
      const stopped = await drive({ rounds: [] }, early);
      expect(done(stopped.events).timing).toEqual({ total_ms: 40, time_to_first_token_ms: 40 });
    } finally {
      setSystemTime();
    }
  });
});

describe("what a tool round's run looks like", () => {
  test("times the turn from the call to its first piece and to the end, and counts the usage of every round", async () => {
    const t0 = Date.parse("2026-03-01T09:00:00Z");
    setSystemTime(new Date(t0));
    try {
      const { events } = await drive({
        rounds: [
          { blocks: [{ kind: "text", text: "a" }], toolCalls: [{ name: "read" }], before: () => { setSystemTime(new Date(t0 + 100)); } },
          { blocks: [{ kind: "text", text: "b" }], startUsage: { input_tokens: 3, cache_read_input_tokens: 3 }, deltaUsage: { output_tokens: 2 }, before: () => { setSystemTime(new Date(t0 + 200)); } },
        ],
        resultUsage: { input_tokens: 9, output_tokens: 4 },
        beforeResult: () => { setSystemTime(new Date(t0 + 250)); },
      }, phase());
      expect(done(events).timing).toEqual({ total_ms: 250, time_to_first_token_ms: 100 });
      expect(done(events).usage).toEqual({ input_tokens: 9, output_tokens: 4, cache_read_tokens: 0, cache_creation_tokens: 0 });
      expect(done(events).context_usage).toEqual({ input_tokens: 3, output_tokens: 2, cache_read_tokens: 3, cache_creation_tokens: 0 });
      setSystemTime(new Date(t0));
      const quiet = phase();
      const silent = await drive({ rounds: [], beforeResult: () => { setSystemTime(new Date(t0 + 40)); } }, quiet);
      expect(done(silent.events).timing).toEqual({ total_ms: 40, time_to_first_token_ms: 40 });
      expect(done(silent.events)).not.toHaveProperty("context_usage");
      expect(quiet.finishedTurns).toHaveLength(0);
    } finally {
      setSystemTime();
    }
  });

  test("a caller that already gave up, or gives up partway, stops the run", async () => {
    const gone = new AbortController();
    gone.abort();
    const before = await drive({ rounds: [{ blocks: [{ kind: "text", text: "never" }] }] }, phase(), request(), {}, gone.signal);
    expect(failure(before.events).aborted).toBe(true);
    const leaving = new AbortController();
    const tools = phase();
    const partway = await drive({ rounds: [
      { blocks: [{ kind: "text", text: "so" }], toolCalls: [{ name: "read" }] },
      { blocks: [{ kind: "text", text: "never" }], before: () => { leaving.abort(); } },
    ] }, tools, request(), {}, leaving.signal);
    expect(failure(partway.events).aborted).toBe(true);
    expect(texts(partway.events)).toEqual(["so"]);
  });

  test("holds the account while the run goes, and stops the run and lets the account go after", async () => {
    const busy: boolean[] = [];
    const { agent } = await drive({ rounds: [{ blocks: [{ kind: "text", text: "hi" }], before: () => { busy.push(claudeAccountBusy(claudeAccountInUse())); } }] }, phase());
    expect(busy).toEqual([true]);
    expect(claudeAccountBusy(claudeAccountInUse())).toBe(false);
    expect(agent.calls[0]?.options.abortController?.signal.aborted).toBe(true);
  });

  test("a round that ended before the run failed is still shown to the tool phase as finished", async () => {
    const tools = phase();
    const { events } = await drive({ rounds: [{ blocks: [{ kind: "text", text: "Hmm." }] }], compactMidTurn: true }, tools);
    expect(failure(events).message).toContain("compacted mid-turn");
    expect(tools.finishedTurns.map((turn) => turn.content)).toEqual(["Hmm."]);
  });
});

function stopAgain(): Record<string, unknown> {
  return { type: "stream_event", event: { type: "message_stop" }, parent_tool_use_id: null, uuid: "again", session_id: "session-fake" };
}

function nextTick(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

describe("a call that goes wrong", () => {
  test("a call the SDK makes with input it never streamed fails the turn, and the SDK is told why", async () => {
    for (const ignoresAbort of [false, true]) {
      const tools = phase();
      const { events, agent } = await drive({ ignoresAbort, rounds: [
        { blocks: [], toolCalls: [{ name: "read", input: { path: "a" }, invokedWith: { path: "b" } }] },
        { blocks: [{ kind: "text", text: "Carrying on." }] },
      ] }, tools);
      expect(tools.dispatched).toEqual([]);
      expect(agent.toolOutcomes[0]).toMatchObject({ allowed: true, isError: true });
      expect(String(agent.toolOutcomes[0]?.output)).toContain("SDK invoked read without a streamed tool call");
      expect((failure(events).cause as Error).message).toBe("SDK invoked read without a streamed tool call");
      expect(texts(events)).toEqual(ignoresAbort ? ["Carrying on."] : []);
    }
  });

  test("a round the tool phase cannot record fails the turn there, even if the SDK would carry on", async () => {
    const tools = phase();
    const broken = new Error("the transcript is read-only");
    tools.recordTurn = (role) => {
      if (role === "assistant") throw broken;
    };
    const { events } = await drive({ ignoresAbort: true, rounds: [
      { blocks: [], toolCalls: [{ name: "read" }] },
      { blocks: [{ kind: "text", text: "Never said." }] },
    ] }, tools);
    expect(failure(events).cause).toBe(broken);
    expect(texts(events)).toEqual([]);
    expect(tools.dispatched).toEqual([]);
  });

  test("a call that came before its round was recorded is refused when recording the round fails", async () => {
    const tools = phase();
    tools.recordTurn = (role) => {
      if (role === "assistant") throw new Error("the transcript is read-only");
    };
    const { agent } = await drive({ rounds: [{ blocks: [], toolCalls: [{ name: "read" }], callsBeforeStop: true }] }, tools);
    await until(() => agent.toolOutcomes.length === 1, "the early call to be answered");
    expect(tools.dispatched).toEqual([]);
    expect(String(agent.toolOutcomes[0]?.output)).toContain("the transcript is read-only");
  });

  test("a call waiting for its round to finish is refused when the caller gives up", async () => {
    const leaving = new AbortController();
    const tools = phase();
    const { agent, events } = await drive({ rounds: [{
      blocks: [], toolCalls: [{ name: "read" }], callsBeforeStop: true,
      beforeStop: async () => {
        await nextTick();
        leaving.abort();
      },
    }] }, tools, request(), {}, leaving.signal);
    expect(failure(events).aborted).toBe(true);
    await until(() => agent.toolOutcomes.length === 1, "the waiting call to be answered");
    expect(tools.dispatched).toEqual([]);
    expect(String(agent.toolOutcomes[0]?.output)).toContain("SDK tool run aborted");
  });

  test("a call made after the caller gave up is refused", async () => {
    const leaving = new AbortController();
    const tools = phase();
    tools.onTurn = () => {
      leaving.abort();
    };
    const { agent } = await drive({ ignoresAbort: true, rounds: [{ blocks: [], toolCalls: [{ name: "read" }] }] }, tools, request(), {}, leaving.signal);
    expect(tools.dispatched).toEqual([]);
    expect(String(agent.toolOutcomes[0]?.output)).toContain("SDK tool run aborted");
  });

  test("a call still running when the turn is given up is not recorded once it finishes", async () => {
    const leaving = new AbortController();
    const tools = phase();
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    tools.runTool = async (use) => {
      leaving.abort();
      await gate;
      tools.dispatched.push(use);
      return result(use.id, "late");
    };
    const { events, agent } = await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "read" }] },
      { blocks: [{ kind: "text", text: "Never said." }] },
    ] }, tools, request(), {}, leaving.signal);
    expect(failure(events).aborted).toBe(true);
    release();
    await until(() => agent.toolOutcomes.length === 1, "the late call to finish");
    expect(tools.dispatched).toHaveLength(1);
    expect(tools.recorded.map((entry) => entry.role)).toEqual(["assistant"]);
    expect(tools.finishedTurns).toHaveLength(1);
  });
});

describe("calls with odd ids", () => {
  test("a call whose id an earlier round already used still runs", async () => {
    const tools = phase();
    await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "read", input: { path: "a" }, id: "toolu_again" }] },
      { blocks: [], toolCalls: [{ name: "read", input: { path: "a" }, id: "toolu_again" }] },
      { blocks: [{ kind: "text", text: "Twice." }] },
    ] }, tools);
    expect(tools.dispatched.map((use) => use.id)).toEqual(["toolu_again", "toolu_again"]);
  });
});

describe("calls the SDK makes together", () => {
  test.each([
    ["run together", undefined, 2],
    ["run one at a time when the tool phase asks", false, 1],
  ])("%s", async (_name, parallel, most) => {
    const tools = phase();
    if (parallel !== undefined) tools.parallel = parallel;
    let running = 0;
    let peak = 0;
    tools.runTool = async (use) => {
      running += 1;
      peak = Math.max(peak, running);
      await nextTick();
      running -= 1;
      tools.dispatched.push(use);
      return result(use.id, use.name);
    };
    const { events } = await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "read" }, { name: "search_web" }], callsTogether: true },
      { blocks: [{ kind: "text", text: "Both." }] },
    ] }, tools);
    expect(peak).toBe(most);
    expect(tools.recorded[1]).toEqual({ role: "user", blocks: [result("toolu_0_0", "read"), result("toolu_0_1", "search_web")] });
    expect(done(events).content).toBe("Both.");
  });
});

describe("frames the SDK repeats", () => {
  test("a round whose end arrives twice is shown to the tool phase once", async () => {
    const tools = phase();
    await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "read" }], frames: [stopAgain()] },
      { blocks: [{ kind: "text", text: "Done." }] },
    ] }, tools);
    expect(tools.turns).toHaveLength(2);
    expect(tools.recorded.map((entry) => entry.role)).toEqual(["assistant", "user"]);
  });
});

async function conversing(scripts: FakeScript[]): Promise<{ agent: ReturnType<typeof fakeAgent>; path: string; turn: (req: SidecarRequest) => Promise<StreamEvent[]> }> {
  const dir = await mkdtemp(join(tmpdir(), "shore-agent-loop-"));
  const path = join(dir, "sessions.json");
  const agent = fakeAgent(scripts);
  const turn = async (req: SidecarRequest): Promise<StreamEvent[]> => {
    const events: StreamEvent[] = [];
    for await (const event of claudeAgentToolLoopEvents(req, phase(), undefined, { runQuery: agent.query, bookPath: () => path })) events.push(event);
    return events;
  };
  return { agent, path, turn };
}

const HI: FakeScript = { rounds: [{ blocks: [{ kind: "text", text: "Hi." }] }] };
const AGAIN: SidecarRequest["messages"] = [...request().messages, { role: "assistant", content: [{ type: "text", text: "Hi." }] }, { role: "user", content: [{ type: "text", text: "again" }] }];

describe("a tool turn in a thread that has a session", () => {
  test("goes on in that session, though its tools or its system prompt have changed since", async () => {
    const ada = [{ text: "You are Ada.", label: "character" }];
    const kept = request({ system: ada });
    const changes: [string, Partial<SidecarRequest>][] = [
      ["its tools", { system: ada, tools: [def("read"), def("draw")] }],
      ["its system prompt", { system: [{ text: "You are Ada, on holiday.", label: "character" }] }],
    ];
    for (const [what, changed] of changes) {
      const { agent, turn } = await conversing([HI, HI]);
      await turn(kept);
      await turn(request({ ...changed, messages: AGAIN }));
      const { resume, resumeSessionAt, forkSession } = required(agent.calls[1]).options;
      expect([what, resume, resumeSessionAt, forkSession]).toEqual([what, "session-fake", "msg_0_asst_0", undefined]);
    }
  });
});

describe("a tool turn whose resume point has gone", () => {
  test("forgets the session, so the next message starts afresh", async () => {
    const { agent, path, turn } = await conversing([HI, { rounds: [], throwOn: new Error("No message found with message.uuid of: msg_0_asst_0") }]);
    const first = request();
    await turn(first);
    expect(readBook(path)[conversationKey(first)]).toBeDefined();
    const events = await turn(request({ messages: AGAIN }));
    expect(agent.calls[1]?.options.resumeSessionAt).toBe("msg_0_asst_0");
    expect(failure(events).message).toContain("No message found");
    expect(readBook(path)[conversationKey(first)]).toBeUndefined();
  });
});

describe("a call the plan's limit has caught up with", () => {
  afterEach(() => {
    configureClaudePlanLimits();
  });

  test("is refused with the limit's own words once the turn has crossed it", async () => {
    const home = await mkdtemp(join(tmpdir(), "shore-agent-plan-"));
    configureClaudePlanLimits({ home, cacheDir: home });
    const crossed = { type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", rateLimitType: "five_hour", utilization: 0.9 }, uuid: "r-1", session_id: "session-fake" };
    const tools = phase();
    const { agent } = await drive({ rounds: [
      { blocks: [], toolCalls: [{ name: "read" }], frames: [crossed] },
      { blocks: [{ kind: "text", text: "Stopping." }] },
    ] }, tools, request({ context: {
      character: "ada", call_type: "message", thinking_enabled: false,
      usage: { plan_limits: { five_hour: { warn_fractions: [], limit_fraction: 0.5, limit_action: "block" }, seven_day: { warn_fractions: [], limit_fraction: 1, limit_action: "block" } } },
    } }));
    expect(tools.dispatched).toEqual([]);
    expect(agent.toolOutcomes[0]?.allowed).toBe(false);
    expect(agent.toolOutcomes[0]?.denial).toContain("Shore plan limit");
  });
});

describe("an account that refuses partway through a tool turn", () => {
  afterEach(() => {
    configureClaudePlanLimits();
  });

  async function signIn(home: string, folder: string, name: string): Promise<void> {
    const dir = join(claudeAccountsRoot(home), folder);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: `${name}@example.com` } }));
  }

  async function twoAccounts(): Promise<void> {
    const home = await mkdtemp(join(tmpdir(), "shore-agent-accounts-"));
    await signIn(home, "a", "first");
    await signIn(home, "b", "second");
    configureClaudePlanLimits({ home, cacheDir: home });
  }

  function held(name: string): boolean {
    const account = claudeAccountNamed(name);
    return account !== undefined && claudeAccountBusy(account);
  }

  const REFUSED = { blocks: [{ kind: "text" as const, text: "You've hit your limit." }], apiError: "rate_limit" };

  test.each([
    ["before any round", [REFUSED]],
    ["after a round of calls", [{ blocks: [], toolCalls: [{ name: "read" }] }, REFUSED]],
    ["in the middle of a round", [{ blocks: [], toolCalls: [{ name: "rm" }] }, REFUSED]],
  ] satisfies [string, FakeScript["rounds"]][])("%s, ends the turn with the refusal and lets the login go, without trying another", async (_name, rounds) => {
    await twoAccounts();
    const { events, agent } = await drive([{ rounds }, { rounds: [{ blocks: [{ kind: "text", text: "Never said." }] }] }], phase(), request({ context: { character: "ada", call_type: "message", thinking_enabled: false } }));
    expect(failure(events).message).toBe("HTTP 429: usage limit reached: You've hit your limit.");
    expect(failure(events).cause).toMatchObject({ name: "ClaudeAccountRefusal", status: 429 });
    expect(events.filter((event) => event.type === "provider_warning")).toEqual([]);
    expect(agent.calls).toHaveLength(1);
    expect(claudeAccountInUse().name).toBe("first@example.com");
    expect([held("first@example.com"), held("second@example.com")]).toEqual([false, false]);
  });

  test("a tool turn counts the earlier thinking the model couldn't read, and says when the model refused it", async () => {
    const context = { character: "ada", call_type: "message", thinking_enabled: true };
    const dropped = request({ context: { ...context } });
    const inputTransformations = ["messages.1.content.0", "messages.3.content.0"].map((path) => ({ type: "thinking_dropped", path, reason: "end_user_binding_mismatch" }));
    await drive({ rounds: [{ blocks: [{ kind: "text", text: "Done." }], inputTransformations }] }, phase(), dropped);
    expect(dropped.context?.thinking_dropped).toBe(2);
    const refused = async (stopReason: string) =>
      failure((await drive({ rounds: [{ blocks: [{ kind: "text", text: "" }], stopReason }], throwOn: new Error("API Error: flagged") }, phase())).events);
    expect((await refused("refusal")).refused).toBe(true);
    expect(await refused("end_turn")).not.toHaveProperty("refused");
  });

  test("a tool turn hands on the window Claude Code reported, also when the login refused it", async () => {
    await twoAccounts();
    const sizes: unknown[][] = [];
    const usage = (contextWindow: number) => ({ "claude-opus-5": { inputTokens: 1, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: 0, contextWindow, maxOutputTokens: 1 } });
    const turn = async (script: FakeScript): Promise<StreamEvent[]> => {
      const agent = fakeAgent([script]);
      const path = join(await mkdtemp(join(tmpdir(), "shore-agent-loop-")), "sessions.json");
      const stream = claudeAgentToolLoopEvents(request({ context: { character: "ada", call_type: "message", thinking_enabled: false } }), phase(), undefined, {
        runQuery: agent.query, bookPath: () => path, contextSize: (...reported) => { sizes.push(reported); },
      });
      const events: StreamEvent[] = [];
      for await (const event of stream) events.push(event);
      return events;
    };
    expect(done(await turn({ rounds: [{ blocks: [], toolCalls: [{ name: "read" }] }, { blocks: [{ kind: "text", text: "Done." }] }], modelUsage: usage(1_000_000) })).content).toBe("Done.");
    expect(failure(await turn({ rounds: [REFUSED], modelUsage: usage(300_000) })).message).toBe("HTTP 429: usage limit reached: You've hit your limit.");
    expect(sizes).toStrictEqual([["claude_agent", "claude-opus-5", 1_000_000], ["claude_agent", "claude-opus-5", 300_000]]);
  });
});

async function sent(options: Options, messages: readonly unknown[]): Promise<void> {
  const base = (options.env ?? {}).ANTHROPIC_BASE_URL;
  const response = await fetch(`${String(base)}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "claude-opus-5", max_tokens: 16, messages }),
  });
  await response.text();
}

describe("notes during a tool turn", () => {
  const ASK = { role: "user", content: [{ type: "text", text: "read SOUL.md" }] };
  const NOTE = { role: "system", content: [{ type: "text", text: "It is late." }] };

  test("a note in the conversation reaches the model with the turn's first request", async () => {
    const mock = await startMockAnthropic({ fallback: { text: "ok" } });
    try {
      await drive({ rounds: [{ blocks: [{ kind: "text", text: "Done." }], before: (options) => sent(options, [ASK]) }] }, phase(), request({
        base_url: mock.url,
        messages: [{ role: "user", content: [{ type: "text", text: "read SOUL.md" }] }, { role: "system", content: [{ type: "text", text: "It is late." }] }],
      }));
      expect(mock.requests[0]?.body.messages).toEqual([ASK, NOTE]);
    } finally {
      await mock.stop();
    }
  });

  test("what the tool phase adds between rounds reaches the model after the results it followed, and the phase sees the conversation as it was each time", async () => {
    const mock = await startMockAnthropic({ fallback: { text: "ok" } });
    try {
      const tools = phase();
      const seen: string[] = [];
      tools.beforeTurn = (req) => {
        seen.push(JSON.stringify(req.messages));
        if (seen.length !== 2) return;
        req.messages.at(-1)?.content.push({ type: "text", text: "Mind the time." });
        req.messages.push({ role: "user", content: [{ type: "text", text: "Wrap up soon." }] });
      };
      const asked = { role: "assistant", content: [{ type: "tool_use", id: "toolu_0_0", name: "read", input: {} }] };
      const answered = { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_0_0", content: "ok" }] };
      const askedAgain = { role: "assistant", content: [{ type: "tool_use", id: "toolu_1_0", name: "read", input: {} }] };
      const answeredAgain = { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1_0", content: "ok" }] };
      const { record } = await drive({ rounds: [
        { blocks: [], toolCalls: [{ name: "read" }] },
        { blocks: [], toolCalls: [{ name: "read" }], before: (options) => sent(options, [ASK, asked, answered]) },
        { blocks: [{ kind: "text", text: "Done." }], before: (options) => sent(options, [ASK, asked, answered, askedAgain, answeredAgain]) },
      ] }, tools, request({ base_url: mock.url }));
      const wrapUp = { type: "text", text: "Mind the time.\nWrap up soon." };
      expect(mock.requests[0]?.body.messages.at(-1)).toEqual({ role: "system", content: [wrapUp] });
      expect(mock.requests[1]?.body.messages).toEqual([ASK, asked, answered, { role: "system", content: [wrapUp] }, askedAgain, answeredAgain]);
      expect(seen).toHaveLength(3);
      expect(seen[2]).toBe(seen[1]);
      expect(record()?.systemNotes).toEqual([{ anchor: "result:toolu_0_0", text: wrapUp.text }]);
    } finally {
      await mock.stop();
    }
  });
});

describe("a tool phase that stops the turn as it adds to it", () => {
  test("does not have what it added sent on", async () => {
    const mock = await startMockAnthropic({ fallback: { text: "ok" } });
    try {
      const tools = phase();
      let asked = 0;
      tools.beforeTurn = (req) => {
        asked += 1;
        if (asked !== 2) return;
        req.messages.push({ role: "user", content: [{ type: "text", text: "Out of time." }] });
        throw new ToolLoopStop();
      };
      const ask = { role: "user", content: [{ type: "text", text: "read SOUL.md" }] };
      const wire = [
        ask,
        { role: "assistant", content: [{ type: "tool_use", id: "toolu_0_0", name: "read", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_0_0", content: "ok" }] },
      ];
      const { events } = await drive({ rounds: [
        { blocks: [], toolCalls: [{ name: "read" }] },
        { blocks: [{ kind: "text", text: "Never said." }], before: (options) => sent(options, wire) },
      ] }, tools, request({ base_url: mock.url }));
      expect(done(events).finish_reason).toBe("end_turn");
      expect(mock.requests[0]?.body.messages).toEqual(wire);
    } finally {
      await mock.stop();
    }
  });
});

describe("what a turn leaves behind", () => {
  test("each Claude Code session a turn runs in is noted under the turn, and a call outside any thread notes nothing", async () => {
    const unnamed = { type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour" }, uuid: "r-0" };
    const script: FakeScript = { sessionId: "11111111-0000-4000-8000-000000000000", rounds: [{ blocks: [], toolCalls: [{ name: "read" }], frames: [unnamed] }, { blocks: [{ kind: "text", text: "done" }] }] };
    const context = { character: "ada", call_type: "message", thinking_enabled: false, attempt: "at_1" };
    const noted = spyOn(footprints, "noteFootprint");
    const threaded = await drive(script, phase(), request({ context: { ...context, thread: "main" } }));
    const notes = noted.mock.calls.map((args) => [args[2], args[3]]);
    noted.mockRestore();
    expect(notes).toEqual([["session", "11111111-0000-4000-8000-000000000000"]]);
    expect(footprintsOf(dirname(threaded.path), { character: "ada", thread: "main", turns: ["at_1"] }).map((each) => [each.kind, each.value])).toEqual([["session", "11111111-0000-4000-8000-000000000000"]]);
    const warned = spyOn(shoreLog, "warn");
    const loose = await drive(script, phase(), request({ context }));
    const warnings = warned.mock.calls.length;
    warned.mockRestore();
    expect([footprintsOf(dirname(loose.path), { character: "ada", thread: "main", turns: ["at_1"] }), warnings]).toEqual([[], 0]);
    closeStorageConnections();
  });
});
