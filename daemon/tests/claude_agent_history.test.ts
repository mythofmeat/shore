import { expect, test } from "bun:test";
import { tmpdir } from "node:os";

import type { SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import type { ContentBlock } from "../src/engine/types.ts";
import { seedNativeHistory, throwawayHistoryStore } from "../src/llm/providers/claude_agent_history.ts";
import { RESUME_PROMPT } from "../src/llm/providers/claude_agent_injections.ts";
import type { SidecarRequest, WireMessage } from "../src/llm/types.ts";
import { required } from "../src/util/required.ts";
import { rejectionOf } from "./support/outcome.ts";

type Seeded = Awaited<ReturnType<typeof seedNativeHistory>>;

const SCHEMA = { type: "object" };

function request(messages: WireMessage[], extra: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk: "claude_agent", model: "claude-opus-5", api_key: "", max_tokens: 1024, reasoning_replay: "all", messages,
    tools: [{ name: "look.up", description: "Look something up", input_schema: SCHEMA }], ...extra,
  };
}

function words(role: "user" | "assistant", text: string, model?: string): WireMessage {
  return { role, content: [{ type: "text", text }], ...(model === undefined ? {} : { model }) };
}

const call: ContentBlock = { type: "tool_use", id: "toolu_1", name: "look.up", input: { q: "tea" } };
const unknownCall: ContentBlock = { type: "tool_use", id: "toolu_2", name: "elsewhere", input: {} };
const result: ContentBlock = { type: "tool_result", tool_use_id: "toolu_1", content: "green" };

async function seeded(req: SidecarRequest): Promise<{ seed: Seeded; entries: SessionStoreEntry[] }> {
  const seed = await seedNativeHistory(req, throwawayHistoryStore());
  const entries = await seed.sessionStore.load({ projectKey: "", sessionId: seed.sessionId });
  return { seed, entries: required(entries ?? undefined) };
}

function messageOf(entry: SessionStoreEntry | undefined): Record<string, unknown> {
  return (entry as { message?: Record<string, unknown> } | undefined)?.message ?? {};
}

test("a throwaway history keeps what is added to each session, in order, and knows none it wasn't given", async () => {
  const store = throwawayHistoryStore();
  const key = { projectKey: "", sessionId: "s1" };
  expect(await store.load(key)).toBeNull();
  await store.append(key, [{ type: "user", uuid: "a" }]);
  await store.append(key, [{ type: "assistant", uuid: "b" }, { type: "user", uuid: "c" }]);
  await store.append({ ...key, subpath: "side" }, [{ type: "user", uuid: "d" }]);
  expect((await store.load(key))?.map(entry => entry.uuid)).toEqual(["a", "b", "c"]);
  expect((await store.load({ ...key, subpath: "side" }))?.map(entry => entry.uuid)).toEqual(["d"]);
  expect(await store.load({ projectKey: "", sessionId: "s2" })).toBeNull();
});

test("a conversation is seeded as one chain of turns, each assistant turn under its model, its tool calls under their wire names, and ending why it ended", async () => {
  const { seed, entries } = await seeded(request([
    words("user", "What tea is this?"),
    { role: "assistant", content: [call, unknownCall], model: "claude-sonnet-4-5" },
    { role: "user", content: [result] },
    words("assistant", "It is green tea."),
    words("user", "Thanks!"),
  ], { context: { character: "ada", workspace_dir: "/home/ada/room", thinking_enabled: false, call_type: "message" } }));
  expect(entries.map(entry => entry.type)).toEqual(["user", "assistant", "user", "assistant"]);
  expect(entries.map(entry => entry.parentUuid)).toEqual([null, entries[0]?.uuid, entries[1]?.uuid, entries[2]?.uuid]);
  expect(new Set(entries.map(entry => entry.sessionId))).toEqual(new Set([seed.sessionId]));
  expect(entries.map(entry => entry["cwd"])).toEqual(["/home/ada/room", "/home/ada/room", "/home/ada/room", "/home/ada/room"]);
  expect([...seed.assistantUuids]).toEqual([[1, String(entries[1]?.uuid)], [3, String(entries[3]?.uuid)]]);
  expect(messageOf(entries[0])).toStrictEqual({ role: "user", content: [{ type: "text", text: "What tea is this?" }] });
  expect(messageOf(entries[1])).toStrictEqual({
    role: "assistant",
    content: [{ ...call, name: "mcp__shore__look_up" }, unknownCall],
    id: `msg_${String(entries[1]?.uuid)}`, type: "message", model: "claude-sonnet-4-5",
    stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 },
  });
  expect(messageOf(entries[2])).toStrictEqual({ role: "user", content: [result] });
  expect(messageOf(entries[3])).toMatchObject({ model: "claude-opus-5", stop_reason: "end_turn" });
  expect(seed.promptContent).toEqual([{ type: "text", text: "Thanks!" }]);
});

test("tool results in the turn being sent are seeded as their own turn, and the prompt is the rest of it or a note to carry on", async () => {
  const before = [words("user", "What tea is this?"), { role: "assistant" as const, content: [call] }];
  const mixed = await seeded(request([...before, { role: "user", content: [result, { type: "text", text: "And the pot?" }] }]));
  expect(mixed.entries.map(entry => messageOf(entry)["content"])).toEqual([[{ type: "text", text: "What tea is this?" }], [{ ...call, name: "mcp__shore__look_up" }], [result]]);
  expect(mixed.entries.map(entry => entry["cwd"])).toEqual([tmpdir(), tmpdir(), tmpdir()]);
  expect(mixed.seed.promptContent).toEqual([{ type: "text", text: "And the pot?" }]);

  const onlyResults = await seeded(request([...before, { role: "user", content: [result] }]));
  expect(onlyResults.entries).toHaveLength(3);
  expect(onlyResults.seed.promptContent).toEqual([{ type: "text", text: RESUME_PROMPT }]);

  const first = await seeded(request([words("user", "Hello")]));
  expect([first.entries, first.seed.promptContent, first.seed.assistantUuids.size]).toEqual([[], [{ type: "text", text: "Hello" }], 0]);
});

test("a conversation that doesn't end with a user turn can't be continued", async () => {
  for (const messages of [[words("user", "Hi"), words("assistant", "Hello")], []]) {
    expect(await rejectionOf(seedNativeHistory(request(messages), throwawayHistoryStore()))).toMatchObject({
      message: "Claude Agent SDK: native history must end with a user turn to continue.",
    });
  }
});

test("a bash or read call is seeded under the name of Claude Code's own tool", async () => {
  const shellCall: ContentBlock = { type: "tool_use", id: "toolu_3", name: "bash", input: { command: "ls" } };
  const { entries } = await seeded(request([
    words("user", "What's here?"),
    { role: "assistant", content: [shellCall, call] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_3", content: "a" }, result] },
    words("user", "Thanks!"),
  ], { tools: [{ name: "bash", description: "Run a command", input_schema: SCHEMA }, { name: "look.up", description: "Look something up", input_schema: SCHEMA }] }));
  expect(messageOf(entries[1])["content"]).toEqual([{ ...shellCall, name: "Bash" }, { ...call, name: "mcp__shore__look_up" }]);
});
