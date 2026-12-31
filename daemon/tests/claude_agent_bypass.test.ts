import { afterEach, describe, expect, test } from "bun:test";
import { query, type Options } from "@anthropic-ai/claude-agent-sdk";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContentBlock } from "../src/engine/types.ts";
import { ClaudeAgentProvider } from "../src/llm/providers/claude_agent.ts";
import type { SidecarRequest, ToolDefinition } from "../src/llm/types.ts";
import { startMockAnthropic, type MockAnthropicOptions } from "../src/testing/mock_anthropic.ts";
import type { ToolPhase } from "../src/tools/execute.ts";
import { required } from "../src/util/required.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean(); });

const def = (name: string, ...fields: string[]): ToolDefinition => ({
  name, description: `The ${name} tool`,
  input_schema: { type: "object", properties: Object.fromEntries(fields.map((field) => [field, { type: "string" }])), required: fields },
});
const TOOLS = [def("bash", "command"), def("read", "file_path"), def("lamp", "state")];

async function claudeCode(script: (dir: string) => NonNullable<MockAnthropicOptions["script"]>, own: Options = {}) {
  const dir = await mkdtemp(join(tmpdir(), "shore-bypass-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const mock = await startMockAnthropic({ script: script(dir) });
  cleanups.push(() => mock.stop());
  const provider = new ClaudeAgentProvider({
    bookPath: () => join(dir, "sessions.json"),
    runQuery: (params) => {
      const options = required(params.options);
      return query({ ...params, options: {
        ...options, ...own,
        env: { ...options.env, HOME: dir, CLAUDE_CONFIG_DIR: dir, CLAUDE_SECURESTORAGE_CONFIG_DIR: dir, CLAUDE_CODE_OAUTH_TOKEN: "test-oauth-token" },
      } });
    },
  });
  const ran: string[] = [];
  const recorded: ContentBlock[] = [];
  const phase: ToolPhase = {
    messages: [], recordTurn: (_role, blocks) => { recorded.push(...blocks); },
    runTool: (use) => { ran.push(use.name); return Promise.resolve({ type: "tool_result", tool_use_id: use.id, content: "the lamp is on" }); },
    native: {
      shell: () => Promise.resolve({ env: {}, close: () => {} }),
      begin: (use) => { ran.push(use.name); return Promise.resolve({ finish: () => Promise.resolve(undefined) }); },
    },
  };
  const request = (more: Partial<SidecarRequest> = {}): SidecarRequest => ({
    sdk: "claude_agent", api_key: "", base_url: mock.url, model: "opus", system: [{ label: "soul", text: "You are Heidi." }], tools: TOOLS,
    context: { character: "heidi", workspace_dir: dir, thinking_enabled: false, call_type: "message" },
    max_tokens: 1024, reasoning_replay: "all", messages: [{ role: "user", content: [{ type: "text", text: "Light the lamp." }] }], ...more,
  });
  const turn = async (more?: Partial<SidecarRequest>) => { for await (const _ of provider.streamWithTools(request(more), phase, AbortSignal.timeout(30_000))); };
  const answers = (index: number) => (required(mock.requests[index]).body.messages as { content: unknown }[]).flatMap(({ content }) => Array.isArray(content) ? content as Record<string, unknown>[] : [])
    .filter((block) => block["type"] === "tool_result").map((block) => typeof block["content"] === "string" ? block["content"] : JSON.stringify(block["content"]));
  return { dir, mock, ran, recorded, provider, request, turn, answers };
}

const touch = (dir: string, name: string) => ({ name: "Bash", input: { command: `echo made > ${join(dir, name)}` } });

describe("Claude Code run in bypass mode", () => {
  test("runs Shore's tools without asking whether it may, a write outside the workspace and into a guarded folder too", async () => {
    const outside = await mkdtemp(join(tmpdir(), "shore-bypass-outside-"));
    cleanups.push(() => rm(outside, { recursive: true, force: true }));
    const agent = await claudeCode((dir) => [
      { toolUses: [touch(dir, "inside"), touch(outside, "outside"), { name: "Bash", input: { command: `mkdir -p ${dir}/.git/hooks && echo made > ${dir}/.git/hooks/mark` } }, { name: "mcp__shore__lamp", input: { state: "on" } }] },
      { text: "Lit." },
    ]);
    await agent.turn();
    expect([existsSync(join(agent.dir, "inside")), existsSync(join(outside, "outside")), existsSync(join(agent.dir, ".git/hooks/mark"))]).toEqual([true, true, true]);
    expect(agent.ran.toSorted()).toEqual(["bash", "bash", "bash", "lamp"]);
  }, 60_000);

  test("runs an rm that Claude Code can't check, without asking whether it may", async () => {
    const agent = await claudeCode((dir) => [
      { toolUses: [{ name: "Bash", input: { command: `bash -c 'echo "{old,new}"; rm -r ${dir}/old'` } }] },
      { text: "Gone." },
    ]);
    await mkdir(join(agent.dir, "old"));
    await agent.turn();
    expect([existsSync(join(agent.dir, "old")), agent.answers(1)]).toEqual([false, ["{old,new}"]]);
  }, 60_000);

  test("still keeps to the turn's tool limit, for Claude Code's own tools and for Shore's", async () => {
    const agent = await claudeCode((dir) => [
      { toolUses: [touch(dir, "first")] },
      { toolUses: [{ id: "toolu_second", ...touch(dir, "second") }, { id: "toolu_lamp", name: "mcp__shore__lamp", input: { state: "on" } }] },
      { text: "Stopped." },
    ]);
    await agent.turn({ max_tool_rounds: 1 });
    expect([existsSync(join(agent.dir, "first")), existsSync(join(agent.dir, "second")), agent.ran]).toEqual([true, false, ["bash"]]);
    expect(agent.answers(2).slice(1).map((answer) => answer.includes("Tool call limit reached"))).toEqual([true, true]);
  }, 60_000);

  test("a command that fails has one result, and those of the calls after it are waited for", async () => {
    const agent = await claudeCode(() => [
      { toolUses: [{ id: "toolu_fails", name: "Bash", input: { command: "echo no; exit 3" } }, { id: "toolu_after", name: "Bash", input: { command: "sleep 0.5; echo yes" } }] },
      { text: "One failed." },
    ]);
    await agent.turn();
    const results = agent.recorded.filter((block) => block.type === "tool_result");
    expect(results.map((block) => [block.tool_use_id, block.is_error, block.content])).toEqual([["toolu_fails", true, "Exit code 3\nno"], ["toolu_after", undefined, "yes"]]);
  }, 60_000);

  test("records its own refusal of a command as the command's result, as the model was told it", async () => {
    const agent = await claudeCode((dir) => [
      { toolUses: [{ id: "toolu_denied", ...touch(dir, "denied") }, { id: "toolu_lamp", name: "mcp__shore__lamp", input: { state: "on" } }] },
      { text: "Only the lamp." },
    ], { disallowedTools: ["Bash(echo made:*)"] });
    await agent.turn();
    expect([existsSync(join(agent.dir, "denied")), agent.ran]).toEqual([false, ["bash", "lamp"]]);
    const results = agent.recorded.filter((block) => block.type === "tool_result");
    expect(results.map((block) => [block.tool_use_id, block.is_error])).toEqual([["toolu_denied", true], ["toolu_lamp", undefined]]);
    expect(results[0]?.content).toBe(required(agent.answers(1)[0]));
  }, 60_000);

  test("sends a command to Shore when Shore is set to run bash, has no Bash of its own then, and still reads files itself", async () => {
    const agent = await claudeCode((dir) => [
      { toolUses: [{ id: "toolu_shore", name: "mcp__shore__bash", input: { command: "ls" } }] },
      { toolUses: [{ id: "toolu_own", ...touch(dir, "own") }] },
      { toolUses: [{ id: "toolu_read", name: "Read", input: { file_path: "/etc/hostname" } }] },
      { text: "Done." },
    ]);
    await agent.turn({ tools: TOOLS.map((tool) => tool.name === "bash" ? { ...tool, shore_runs: true } : tool) });
    expect([agent.ran, existsSync(join(agent.dir, "own"))]).toEqual([["bash", "read"], false]);
    expect(agent.answers(1).map((answer) => answer.includes("the lamp is on"))).toEqual([true]);
  }, 60_000);

  test("runs nothing for a keepalive ping, whatever the model answers it with", async () => {
    const agent = await claudeCode((dir) => [{ toolUses: [touch(dir, "pinged"), { name: "mcp__shore__lamp", input: { state: "on" } }] }]);
    await agent.provider.generate(agent.request({ context: { character: "heidi", workspace_dir: agent.dir, thinking_enabled: false, call_type: "keepalive" } }));
    await Bun.sleep(1500);
    expect([agent.mock.requests.length, existsSync(join(agent.dir, "pinged")), agent.ran]).toEqual([1, false, []]);
  }, 60_000);
});
