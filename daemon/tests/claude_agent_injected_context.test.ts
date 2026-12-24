import { describe, expect, test } from "bun:test";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultAppConfig } from "../src/config/app.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { closeLedgers, ledgerFor } from "../src/ledger/record.ts";
import { runGeneration } from "../src/llm/generate.ts";
import { ClaudeAgentProvider } from "../src/llm/providers/claude_agent.ts";
import type { AnthropicRequestRecord } from "../src/testing/mock_anthropic.ts";
import { startMockAnthropic } from "../src/testing/mock_anthropic.ts";
import { required } from "../src/util/required.ts";
import type { ContentBlock } from "../src/engine/types.ts";
import type { WrittenCall } from "../src/llm/stream.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { toolResultText, type SidecarRequest, type WireMessage } from "../src/llm/types.ts";
import { toolPhase } from "../src/tools/execute.ts";
import { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import { noisePng } from "./support/test_images.ts";
import { Texts } from "../src/texts/texts.ts";

const EMAIL = "someone.private@example.com";
const SDK_IDENTITY = "You are a Claude agent, built on Anthropic's Claude Agent SDK.";
const WHY = { type: "refusal", category: "cyber", explanation: "This request was declined because it could enable cyber harm." };
const SOUL = "# YOU ARE HEIDI\nYou are a companion, not a coding agent.";

function blocksOf(message: unknown): unknown {
  const { role, content } = message as { role: string; content: unknown };
  const blocks = typeof content === "string" ? [{ type: "text", text: content }] : content;
  return JSON.stringify({ role, blocks }, (key, value: unknown) => key === "cache_control" ? undefined : value);
}

function keepsCachedPrefix(earlier: AnthropicRequestRecord, later: AnthropicRequestRecord): boolean {
  const before = earlier.body.messages.map(blocksOf);
  const after = later.body.messages.map(blocksOf);
  return before.every((message, index) => message === after[index]);
}

test("the model sees only what Shore sent, plus the SDK identity line subscription logins require, across tool loops, follow-ups, model switches and images", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shore-agent-injected-"));
  const workspace = join(dir, "heidi");
  await mkdir(workspace);
  await Bun.$`git -C ${workspace} init -q && git -C ${workspace} -c user.email=a@b -c user.name=a commit -q --allow-empty -m init`.quiet();
  await writeFile(join(workspace, "CLAUDE.md"), "PROJECT INSTRUCTIONS MARKER");
  await writeFile(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: {
    emailAddress: EMAIL, accountUuid: "00000000-0000-4000-8000-000000000001",
    organizationUuid: "00000000-0000-4000-8000-000000000002",
  } }));
  const memory = join(dir, "projects", workspace.replace(/[^a-zA-Z0-9]/g, "-"), "memory");
  await mkdir(memory, { recursive: true });
  await writeFile(join(memory, "MEMORY.md"), "- [AUTO MEMORY MARKER](note.md)");
  const mock = await startMockAnthropic({ script: [
    { toolUses: [{ id: "toolu_look", name: "bash", input: { command: "ls" } }] },
    { text: "First answer." }, { text: "Second answer." }, { text: "Third answer." },
  ] });
  const provider = new ClaudeAgentProvider({
    bookPath: () => join(dir, "sessions.json"),
    runQuery: params => query({ ...params, options: { ...params.options, env: {
      ...params.options.env, HOME: dir, CLAUDE_CONFIG_DIR: dir,
      CLAUDE_SECURESTORAGE_CONFIG_DIR: dir, CLAUDE_CODE_OAUTH_TOKEN: "test-oauth-token",
    } } }),
  });
  const deps = {
    config: {
      app: defaultAppConfig(), models: emptyCatalog(), providers: ProviderRegistry.empty(), rawTable: undefined,
      dirs: { config: dir, data: dir, cache: dir, runtime: dir },
    },
    providers: { claude_agent: provider }, retry: { maxRetries: 0, backoffBaseMs: 0 },
  };
  const image: ContentBlock = { type: "image", source: {
    type: "base64", media_type: "image/png", data: (await noisePng(8, 8)).toString("base64"),
  } };
  const history: WireMessage[] = [];
  const turn = async (model: string, content: ContentBlock[]) => {
    history.push({ role: "user", content });
    const { result } = await runGeneration({
      sdk: "claude_agent", api_key: "", base_url: mock.url, model,
      system: [{ label: "soul", text: SOUL }],
      tools: [{ name: "bash", description: "Run a shell command", input_schema: {
        type: "object", properties: { command: { type: "string" } }, required: ["command"],
      } }],
      context: { character: "heidi", workspace_dir: workspace, thinking_enabled: false, call_type: "message" },
      provider_options: { reasoning_effort: "max" },
      max_tokens: 1024, reasoning_replay: "all", messages: [...history],
    }, { providerKey: "claude-code" }, deps, {
      signal: AbortSignal.timeout(30_000), sink: () => {},
      tools: { messages: [], recordTurn: () => {}, runTool: (use: { id: string }) =>
        Promise.resolve({ type: "tool_result" as const, tool_use_id: use.id, content: "notes.txt" }) },
    });
    history.push({ role: "assistant", content: [{ type: "text", text: result.content }] });
  };
  try {
    await turn("opus", [{ type: "text", text: "What is in your room?" }]);
    await turn("opus", [{ type: "text", text: "Tell me more." }]);
    await turn("sonnet", [{ type: "text", text: "Look at this." }, image]);

    expect(mock.requests).toHaveLength(4);
    for (const sent of mock.requests) {
      expect(sent.body.messages).toContainEqual({ role: "system", content: [], output_config: { effort: "max" } });
    }
    const authored = new Set(["What is in your room?", "Tell me more.", "Look at this.", "First answer.", "Second answer."]);
    for (const sent of mock.requests) {
      const wire = JSON.stringify(sent.body);
      for (const leak of [EMAIL, "<system-reminder>", "PROJECT INSTRUCTIONS MARKER", "AUTO MEMORY MARKER",
        workspace, "x-anthropic-billing-header", "The exact model ID is", "Today's date is", "[Image: source:"]) {
        expect(wire).not.toContain(leak);
      }
      expect((sent.body.system as { text: string }[]).map(block => block.text)).toEqual([SDK_IDENTITY, SOUL]);
      for (const message of sent.body.messages as WireMessage[]) {
        if ((message.role as string) === "system") {
          expect(message.content.filter(block => block.type === "text")).toEqual([]);
          continue;
        }
        expect(["user", "assistant"]).toContain(message.role);
        for (const block of message.content) {
          if (block.type === "text") expect(authored).toContain(block.text);
          else expect(["tool_use", "tool_result", "image"]).toContain(block.type);
        }
      }
    }
    const [loopStart, loopEnd] = [required(mock.requests[0]), required(mock.requests[1])];
    expect(keepsCachedPrefix(loopStart, loopEnd)).toBe(true);
    expect(loopEnd.usage.cache_read_input_tokens).toBeGreaterThan(0);
    expect(keepsCachedPrefix(loopStart, required(mock.requests[2]))).toBe(true);
    expect(required(mock.requests[2]).usage.cache_read_input_tokens).toBeGreaterThan(0);
  } finally {
    await mock.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);

test("a long result from a tool Shore runs reaches the model as Shore made it, whole or cut once, and a long tool description arrives whole", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shore-agent-results-"));
  const workspace = join(dir, "heidi");
  await mkdir(workspace);
  const mock = await startMockAnthropic({ script: [
    { toolUses: [{ id: "toolu_long", name: "bash", input: { command: "seq 1 30000" } }] },
    { toolUses: [{ id: "toolu_longer", name: "bash", input: { command: "head -c 300000 /dev/zero | tr '\\0' x" } }] },
    { text: "Done." },
  ] });
  const provider = new ClaudeAgentProvider({
    bookPath: () => join(dir, "sessions.json"),
    runQuery: params => query({ ...params, options: { ...params.options, env: {
      ...params.options.env, HOME: dir, CLAUDE_CONFIG_DIR: dir,
      CLAUDE_SECURESTORAGE_CONFIG_DIR: dir, CLAUDE_CODE_OAUTH_TOKEN: "test-oauth-token",
    } } }),
  });
  const deps = {
    config: {
      app: defaultAppConfig(), models: emptyCatalog(), providers: ProviderRegistry.empty(), rawTable: undefined,
      dirs: { config: dir, data: dir, cache: dir, runtime: dir },
    },
    providers: { claude_agent: provider }, retry: { maxRetries: 0, backoffBaseMs: 0 },
  };
  const { native: _claudeCodeRunsIt, ...phase } = toolPhase({
    ctx: {
      texts: new Texts(), userName: "eve",
      workspaceDir: workspace, characterName: "heidi", characterDataDir: dir,
      conversationDir: dir, historyDbPath: join(dir, "history.db"), configDir: dir,
    },
    sendDirect: () => {}, limits: { max_result_chars: 0, timeout_ms: 20_000 },
    now: () => new Date().toISOString(), newMessageId: () => "unused",
  });
  const description = `Run a shell command. ${"Every word of this must arrive. ".repeat(200)}The end.`;
  try {
    await runGeneration({
      sdk: "claude_agent", api_key: "", base_url: mock.url, model: "opus",
      system: [{ label: "soul", text: SOUL }],
      tools: [{ name: "bash", description, input_schema: {
        type: "object", properties: { command: { type: "string" } }, required: ["command"],
      } }],
      context: { character: "heidi", workspace_dir: workspace, thinking_enabled: false, call_type: "message" },
      max_tokens: 1024, reasoning_replay: "all",
      messages: [{ role: "user", content: [{ type: "text", text: "Count for me." }] }],
    }, { providerKey: "claude-code" }, deps, { signal: AbortSignal.timeout(60_000), sink: () => {}, tools: phase });

    const sent = required(mock.requests.at(-1));
    const tools = sent.body.tools as { name: string; description: string }[];
    expect(description.length).toBeGreaterThan(6_000);
    expect(required(tools.find(tool => tool.name === "bash")).description).toBe(description);

    const results = (sent.body.messages as WireMessage[]).flatMap(message => message.content)
      .flatMap(block => block.type === "tool_result" ? [toolResultText(block.content)] : []);
    const [long, longer] = [required(results[0]), required(results[1])];
    expect(results).toHaveLength(2);
    expect(long.length).toBeGreaterThan(168_000);
    expect(long.endsWith("\n29999\n30000")).toBe(true);
    expect(long).not.toContain("[truncated:");
    expect(longer.match(/\[truncated:/g)).toHaveLength(1);
    expect(longer).toContain("showing first 144,000 and last 96,000 characters");
    expect(longer.endsWith("x".repeat(96_000))).toBe(true);
    expect(JSON.stringify(sent.body)).not.toContain("persisted-output");
  } finally {
    await mock.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);

test("the character's bash and read are Claude Code's own, run in the workspace with the turn's shore command, recorded as the model saw them, and a prompt file a command changes is reloaded with a note the model sees", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shore-agent-native-"));
  const workspace = join(dir, "heidi");
  await mkdir(workspace);
  await writeFile(join(workspace, "notes.txt"), "line one\nline two\n");
  await writeFile(join(workspace, "soul.md"), "You are Heidi.\n");
  const mock = await startMockAnthropic({ script: [
    { toolUses: [
      { id: "toolu_look", name: "Bash", input: { command: "pwd; echo \"logs=$SHORE_CHAT_LOGS turn=${SHORE_TURN:+set}\"; command -v shore" } },
      { id: "toolu_read", name: "Read", input: { file_path: join(workspace, "notes.txt") } },
    ] },
    { toolUses: [{ id: "toolu_soul", name: "Bash", input: { command: "echo Be kind. >> soul.md; exit 3" } }] },
    { text: "Done." },
  ] });
  const provider = new ClaudeAgentProvider({
    bookPath: () => join(dir, "sessions.json"),
    runQuery: params => query({ ...params, options: { ...params.options, env: {
      ...params.options.env, HOME: dir, CLAUDE_CONFIG_DIR: dir,
      CLAUDE_SECURESTORAGE_CONFIG_DIR: dir, CLAUDE_CODE_OAUTH_TOKEN: "test-oauth-token",
    } } }),
  });
  const deps = {
    config: {
      app: defaultAppConfig(), models: emptyCatalog(), providers: ProviderRegistry.empty(), rawTable: undefined,
      dirs: { config: dir, data: dir, cache: dir, runtime: dir },
    },
    providers: { claude_agent: provider }, retry: { maxRetries: 0, backoffBaseMs: 0 },
  };
  const frames: { type: string; tool_name?: string; output?: string; is_error?: boolean }[] = [];
  const recorded: ContentBlock[][] = [];
  const phase = toolPhase({
    ctx: {
      texts: new Texts(), userName: "eve",
      workspaceDir: workspace, characterName: "heidi", characterDataDir: dir,
      conversationDir: dir, historyDbPath: join(dir, "history.db"), configDir: dir, cacheDir: dir,
      historyIndexPath: join(dir, "chat_logs.db"), workspace: new CharacterWorkspace(workspace, undefined, ["soul.md"]),
    },
    sendDirect: (frame) => { frames.push(frame); }, limits: { max_result_chars: 0, timeout_ms: 20_000 },
    now: () => new Date().toISOString(), newMessageId: () => "unused",
    onRecordTurn: (message) => { recorded.push(message.content_blocks ?? []); },
  });
  let rounds = 0;
  const noting = { ...phase, beforeTurn: (request: SidecarRequest) => {
    rounds += 1;
    if (rounds === 3) request.messages.at(-1)?.content.push({ type: "text", text: "Two minutes left." });
  } };
  try {
    await runGeneration({
      sdk: "claude_agent", api_key: "", base_url: mock.url, model: "opus",
      system: [{ label: "soul", text: SOUL }],
      tools: [
        { name: "bash", description: "Run a command", input_schema: { type: "object" }, shell: { timeout_ms: 20_000 } },
        { name: "read", description: "Read a file", input_schema: { type: "object" } },
      ],
      context: { character: "heidi", workspace_dir: workspace, thinking_enabled: false, call_type: "message" },
      max_tokens: 1024, reasoning_replay: "all",
      messages: [{ role: "user", content: [{ type: "text", text: "Look around." }] }],
    }, { providerKey: "claude-code" }, deps, { signal: AbortSignal.timeout(60_000), sink: () => {}, tools: noting });

    expect((required(mock.requests[0]).body.tools as { name: string }[]).map(tool => tool.name).filter(name => name !== "DeferredToolPlaceholder")).toEqual(["Bash", "Read"]);
    const look = `${workspace}\nlogs=${join(dir, "chat_logs.db")} turn=set\n${join(dir, "bin", "shore")}`;
    const numbered = "1\tline one\n2\tline two\n3\t";
    expect(recorded).toEqual([
      [
        { type: "tool_use", id: "toolu_look", name: "bash", input: { command: expect.stringContaining("pwd") as string } },
        { type: "tool_use", id: "toolu_read", name: "read", input: { file_path: join(workspace, "notes.txt") } },
      ],
      [{ type: "tool_result", tool_use_id: "toolu_look", content: look }, { type: "tool_result", tool_use_id: "toolu_read", content: numbered }],
      [{ type: "tool_use", id: "toolu_soul", name: "bash", input: { command: "echo Be kind. >> soul.md; exit 3" } }],
      [{ type: "tool_result", tool_use_id: "toolu_soul", content: "Exit code 3\nPrompt reload queued: soul.md.", is_error: true }],
    ]);
    expect(frames.filter(frame => frame.type === "tool_result").map(frame => [frame.tool_name, frame.output, frame.is_error])).toEqual([
      ["bash", look, false], ["read", numbered, false], ["bash", "Exit code 3\nPrompt reload queued: soul.md.", true],
    ]);
    const last = required(mock.requests.at(-1)).body.messages as { role: string; content: { type: string; text?: string; content?: unknown }[] }[];
    expect(last.flatMap(message => message.content).flatMap(block => block.type === "tool_result" ? [block.content] : [])).toEqual([look, numbered, "Exit code 3"]);
    expect(last.at(-1)).toEqual({ role: "system", content: [{ type: "text", text: "Prompt reload queued: soul.md." }, { type: "text", text: "Two minutes left." }] });
  } finally {
    await mock.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);

test("a refused reply ends the turn with the refusal and why, both kept in the call record, instead of a hidden retry, nudge or model switch", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shore-agent-refusal-"));
  const mock = await startMockAnthropic({
    script: [{ text: "Partial reply before the stop", stopReason: "refusal", stopDetails: WHY }],
    fallback: { text: "A retried answer." },
  });
  const provider = new ClaudeAgentProvider({
    bookPath: () => join(dir, "sessions.json"),
    runQuery: params => query({ ...params, options: { ...params.options, env: {
      ...params.options.env, HOME: dir, CLAUDE_CONFIG_DIR: dir,
      CLAUDE_SECURESTORAGE_CONFIG_DIR: dir, CLAUDE_CODE_OAUTH_TOKEN: "test-oauth-token",
    } } }),
  });
  try {
    const turn = runGeneration({
      sdk: "claude_agent", api_key: "", base_url: mock.url, model: "opus",
      system: [{ label: "soul", text: SOUL }],
      messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      context: { character: "heidi", workspace_dir: dir, thinking_enabled: false, call_type: "message", ledger: join(dir, "shore.db") },
      max_tokens: 1024, reasoning_replay: "all",
    }, { providerKey: "claude-code" }, {
      config: {
        app: defaultAppConfig(), models: emptyCatalog(), providers: ProviderRegistry.empty(), rawTable: undefined,
        dirs: { config: dir, data: dir, cache: dir, runtime: dir },
      },
      providers: { claude_agent: provider }, retry: { maxRetries: 0, backoffBaseMs: 0 },
    }, { signal: AbortSignal.timeout(30_000), sink: () => {} });
    const failure = await turn.then(() => "", (error: unknown) => (error as { message?: string }).message ?? String(error));
    expect(failure).toStartWith(`${WHY.explanation}\n\n`);
    expect(failure).toContain("safeguards flagged this message");
    const recorded = required(ledgerFor(join(dir, "shore.db"))).database.query("SELECT finish_reason, stop_details FROM calls").all() as { finish_reason: string; stop_details: string }[];
    expect(recorded.map((row) => [row.finish_reason, JSON.parse(row.stop_details) as unknown])).toEqual([["refusal", WHY]]);
    expect(mock.requests).toHaveLength(1);
    expect(JSON.stringify(mock.requests[0]?.body)).not.toContain("safety classifier");
  } finally {
    closeLedgers();
    await mock.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

describe("a command that never finished", () => {
  const written = '{"command":"echo MARKER > a.txt\\nprint(1';

  async function afterStarting(first: NonNullable<Parameters<typeof startMockAnthropic>[0]>["script"]) {
    const dir = await mkdtemp(join(tmpdir(), "shore-agent-cut-"));
    const workspace = join(dir, "heidi");
    await mkdir(workspace);
    const mock = await startMockAnthropic({ script: [...(first ?? []), { text: "Next answer." }], fallback: { text: "Later." } });
    const provider = new ClaudeAgentProvider({
      bookPath: () => join(dir, "sessions.json"),
      runQuery: params => query({ ...params, options: { ...params.options, env: {
        ...params.options.env, HOME: dir, CLAUDE_CONFIG_DIR: dir,
        CLAUDE_SECURESTORAGE_CONFIG_DIR: dir, CLAUDE_CODE_OAUTH_TOKEN: "test-oauth-token",
      } } }),
    });
    const recorded: ContentBlock[][] = [];
    const frames: ServerMessage[] = [];
    let cut: WrittenCall[] = [];
    const say = (messages: WireMessage[]) => runGeneration({
      sdk: "claude_agent", api_key: "", base_url: mock.url, model: "opus",
      system: [{ label: "soul", text: SOUL }],
      tools: [{ name: "bash", description: "Run a command", input_schema: { type: "object" }, shell: { timeout_ms: 20_000 } }],
      context: { character: "heidi", workspace_dir: workspace, thinking_enabled: false, call_type: "message" },
      max_tokens: 1024, reasoning_replay: "all", messages,
    }, { providerKey: "claude-code" }, {
      config: {
        app: defaultAppConfig(), models: emptyCatalog(), providers: ProviderRegistry.empty(), rawTable: undefined,
        dirs: { config: dir, data: dir, cache: dir, runtime: dir },
      },
      providers: { claude_agent: provider }, retry: { maxRetries: 0, backoffBaseMs: 0 },
    }, {
      signal: AbortSignal.timeout(60_000), sink: (frame) => { frames.push(frame); }, cutShort: (_blocks, calls) => { cut = calls; },
      tools: toolPhase({
        ctx: {
          texts: new Texts(), userName: "eve", workspaceDir: workspace, characterName: "heidi", characterDataDir: dir,
          conversationDir: dir, historyDbPath: join(dir, "history.db"), configDir: dir, cacheDir: dir,
          historyIndexPath: join(dir, "chat_logs.db"), workspace: new CharacterWorkspace(workspace, undefined, []),
        },
        sendDirect: (frame) => { frames.push(frame); }, limits: { max_result_chars: 0, timeout_ms: 20_000 },
        now: () => new Date().toISOString(), newMessageId: () => "unused",
        onRecordTurn: (message) => { recorded.push(message.content_blocks ?? []); },
      }),
    });
    const go: WireMessage = { role: "user", content: [{ type: "text", text: "Go." }] };
    try {
      const failed = await say([go]).then(() => "", (error: unknown) => (error as { message?: string }).message ?? String(error));
      const during = mock.requests.length;
      await say([go, { role: "assistant", content: [{ type: "text", text: "Now." }] }, { role: "user", content: [{ type: "text", text: "Again." }] }]);
      const shown = frames.flatMap((frame) => frame.type === "tool_input" ? [[frame.tool_id, frame.tool_name, frame.text] as const] : []);
      return { failed, during, requests: mock.requests, recorded, cut, shown };
    } finally {
      await mock.stop();
      await rm(dir, { recursive: true, force: true });
    }
  }

  test("because the reply was refused is shown as it was written and handed over, and no later request carries it", async () => {
    const run = await afterStarting([{ text: "Now.", stopReason: "refusal", stopDetails: WHY, toolUses: [{ id: "toolu_cut", name: "Bash", input: {}, written, unclosed: true }] }]);
    expect(run.failed).toStartWith(`${WHY.explanation}\n\n`);
    expect(run.failed).toContain("safeguards flagged this message");
    expect(run.cut).toEqual([{ id: "toolu_cut", name: "bash", text: written }]);
    expect(run.shown.length).toBeGreaterThan(2);
    expect(run.shown.every(([id, name]) => id === "toolu_cut" && name === "bash")).toBe(true);
    expect(run.shown.map(([, , text]) => text).join("")).toBe(written);
    expect([run.during, run.recorded]).toEqual([1, []]);
    expect(run.requests).toHaveLength(2);
    expect(JSON.stringify(run.requests.map((request) => request.body))).not.toContain("MARKER");
    expect(run.requests.map((request) => request.headers["anthropic-beta"]?.includes("fine-grained-tool-streaming-2025-05-14"))).toEqual([true, true]);
    expect(JSON.stringify(run.requests.map((request) => request.body.tools))).not.toContain("eager_input_streaming");
  }, 90_000);

  test("because it wasn't valid JSON is answered with Claude Code's own error, which is recorded like any other result", async () => {
    const run = await afterStarting([{ toolUses: [{ id: "toolu_bad", name: "Bash", input: {}, written }, { id: "toolu_good", name: "Bash", input: { command: "echo fine" } }] }]);
    expect([run.failed, run.cut]).toEqual(["", []]);
    expect(run.recorded).toHaveLength(2);
    expect(run.recorded[1]).toEqual([
      { type: "tool_result", tool_use_id: "toolu_bad", content: expect.stringContaining("could not be parsed as JSON") as string, is_error: true },
      { type: "tool_result", tool_use_id: "toolu_good", content: "fine" },
    ]);
    const alone = await afterStarting([{ toolUses: [{ id: "toolu_bad", name: "Bash", input: {}, written }] }]);
    expect(alone.recorded.map((blocks) => blocks.map((block) => block.type))).toEqual([["tool_use"], ["tool_result"]]);
  }, 90_000);
});

test("a regenerate's note reaches the model with the new attempt and is gone from the next message, while an ordinary note stays", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shore-agent-regen-note-"));
  const workspace = join(dir, "heidi");
  await mkdir(workspace);
  const mock = await startMockAnthropic({ script: [
    { text: "First answer." }, { text: "Second answer." }, { text: "Third answer." },
    { text: "Fourth answer." }, { text: "Fifth answer." },
  ] });
  const provider = new ClaudeAgentProvider({
    bookPath: () => join(dir, "sessions.json"),
    runQuery: params => query({ ...params, options: { ...params.options, env: {
      ...params.options.env, HOME: dir, CLAUDE_CONFIG_DIR: dir,
      CLAUDE_SECURESTORAGE_CONFIG_DIR: dir, CLAUDE_CODE_OAUTH_TOKEN: "test-oauth-token",
    } } }),
  });
  const deps = {
    config: {
      app: defaultAppConfig(), models: emptyCatalog(), providers: ProviderRegistry.empty(), rawTable: undefined,
      dirs: { config: dir, data: dir, cache: dir, runtime: dir },
    },
    providers: { claude_agent: provider }, retry: { maxRetries: 0, backoffBaseMs: 0 },
  };
  const send = async (thread: string, messages: WireMessage[]): Promise<string> => {
    const { result } = await runGeneration({
      sdk: "claude_agent", api_key: "", base_url: mock.url, model: "opus",
      system: [{ label: "soul", text: SOUL }],
      context: { character: "heidi", workspace_dir: workspace, thread, thinking_enabled: false, call_type: "message" },
      max_tokens: 1024, reasoning_replay: "all", messages,
    }, { providerKey: "claude-code" }, deps, { signal: AbortSignal.timeout(30_000), sink: () => {} });
    return result.content;
  };
  const user = (text: string): WireMessage => ({ role: "user", content: [{ type: "text", text }] });
  const said = (text: string): WireMessage => ({ role: "assistant", content: [{ type: "text", text }] });
  const note = (text: string, attemptOnly: boolean): WireMessage => ({
    role: "system", content: [{ type: "text", text }], ...(attemptOnly ? { attempt_only: true as const } : {}),
  });
  const wire = (index: number): string => JSON.stringify(required(mock.requests[index]).body.messages);
  try {
    const ask = user("What is in your room?");
    expect(await send("main", [ask])).toBe("First answer.");
    expect(await send("main", [ask, note("EARLIER ATTEMPT: First answer. REASON: too short", true)])).toBe("Second answer.");
    expect(await send("main", [ask, said("Second answer."), user("Tell me more.")])).toBe("Third answer.");
    expect(wire(1)).toContain("EARLIER ATTEMPT: First answer. REASON: too short");
    expect(wire(2)).toContain("Second answer.");
    expect(wire(2)).not.toContain("EARLIER ATTEMPT");

    const other = user("And outside?");
    expect(await send("side", [other, note("ORDINARY NOTE", false)])).toBe("Fourth answer.");
    expect(await send("side", [other, said("Fourth answer."), user("Go on.")])).toBe("Fifth answer.");
    expect(wire(3)).toContain("ORDINARY NOTE");
    expect(wire(4), "a note without the flag is still carried to later turns").toContain("ORDINARY NOTE");
  } finally {
    await mock.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);

test("a request with no system prompt or tools reaches the model as one user message under the SDK identity line alone, with the five-minute cache lifetime it asked for", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shore-agent-bare-"));
  const mock = await startMockAnthropic({ script: [{ text: "A label." }] });
  const provider = new ClaudeAgentProvider({
    bookPath: () => join(dir, "sessions.json"),
    runQuery: params => query({ ...params, options: { ...params.options, env: {
      ...params.options.env, HOME: dir, CLAUDE_CONFIG_DIR: dir,
      CLAUDE_SECURESTORAGE_CONFIG_DIR: dir, CLAUDE_CODE_OAUTH_TOKEN: "test-oauth-token",
    } } }),
  });
  const deps = {
    config: {
      app: defaultAppConfig(), models: emptyCatalog(), providers: ProviderRegistry.empty(), rawTable: undefined,
      dirs: { config: dir, data: dir, cache: dir, runtime: dir },
    },
    providers: { claude_agent: provider }, retry: { maxRetries: 0, backoffBaseMs: 0 },
  };
  try {
    const { result } = await runGeneration({
      sdk: "claude_agent", api_key: "", base_url: mock.url, model: "opus",
      context: { character: "heidi", workspace_dir: dir, thinking_enabled: false, call_type: "label" },
      provider_options: { thinking_enabled: false, cache_ttl: "5m" },
      max_tokens: 1024, reasoning_replay: "none",
      messages: [{ role: "user", content: [{ type: "text", text: "Mara: hello" }, { type: "text", text: "Label it." }] }],
    }, { providerKey: "claude-code" }, deps, { signal: AbortSignal.timeout(30_000), sink: () => {} });
    expect(result.content).toBe("A label.");
    const sent = required(mock.requests[0]);
    expect((sent.body.system as { text: string }[]).map(block => block.text)).toEqual([SDK_IDENTITY]);
    expect(sent.body.tools ?? []).toEqual([]);
    const messages = (sent.body.messages as WireMessage[]).filter(message => (message.role as string) !== "system");
    expect(messages).toEqual([{ role: "user", content: [{ type: "text", text: "Mara: hello" }, { type: "text", text: "Label it.", cache_control: { type: "ephemeral" } }] }] as unknown as WireMessage[]);
  } finally {
    await mock.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
