import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { createThread } from "../src/engine/threads.ts";
import type { ContentBlock, Message } from "../src/engine/types.ts";
import { refusingTools } from "../src/llm/aside.ts";
import type { GenerationOptions, KeySource } from "../src/llm/generate.ts";
import type { GenerateResponse, SidecarRequest, WireMessage } from "../src/llm/types.ts";
import { handoverFromReply, handoverInstruction, withInstruction, writeHandover } from "../src/memory/compaction/handover.ts";
import { CompactionError } from "../src/memory/compaction/types.ts";
import { required } from "../src/util/required.ts";
import { rejectionOf } from "./support/outcome.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { NO_MCP } from "./support/rebuild.ts";
import { testTmp } from "./support/tmp.ts";

const KEY_ENV = "SHORE_HANDOVER_TEST_KEY";

const text = (words: string): ContentBlock => ({ type: "text", text: words });

function said(id: string, role: Message["role"], words: string): Message {
  return { msg_id: id, role, content: words, images: [], content_blocks: [text(words)], timestamp: "2026-12-14T10:00:00.000Z" };
}

async function world(model = true): Promise<LoadedConfig> {
  const root = await mkdtemp(testTmp("shore-handover-"));
  mkdirSync(join(root, "config", "characters", "ada", "workspace"), { recursive: true });
  mkdirSync(join(root, "data", "ada", "threads", "main"), { recursive: true });
  const app = promptedAppConfig();
  app.chat.display_name = "Mara";
  const models = emptyCatalog();
  if (model) {
    app.chat.model = "fixture";
    models.chat.set("chat.fixture", {
      name: "fixture", qualifiedName: "chat.fixture", category: "chat", providerKey: "anthropic",
      sdk: "anthropic", modelId: "claude-fixture", apiKeyEnv: KEY_ENV, maxContextTokens: 200_000, maxOutputTokens: 4096,
    });
  }
  return {
    app, models, providers: ProviderRegistry.empty(), rawTable: undefined,
    dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "runtime") },
  };
}

function replying(blocks: ContentBlock[], finish = "end_turn"): GenerateResponse {
  return {
    model: "claude-fixture", content: "", content_blocks: blocks, finish_reason: finish,
    usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 },
  };
}

const TALK = [said("a", "user", "is the lamp lit"), said("b", "assistant", "it is")];
const ASK = { character: "ada", thread: "main", messages: TALK, keepTurns: 0 };

test("the instruction names who it is for and from, says which turns leave, and carries a focus and a line for the label only when there is one to carry", async () => {
  const config = await world();
  const all = handoverInstruction(config, { character: "ada", keepTurns: 0 });
  expect(all).toStartWith("[System notice from Shore, not a message from Mara. Do not reply to the conversation.");
  expect(all).toContain("All messages above will be removed and replaced at the start of the conversation");
  expect(all).toContain("Write the handover in third-person, referring to yourself as ada and Mara as Mara");
  expect(all).toContain("If there is an earlier handover, carry over anything from it that still matters since it will be replaced too. The compacted turns remain archived");
  expect(all).toContain("<label>one third-person sentence");
  expect(all).not.toContain("focus on:");
  expect(all).toEndWith("<handover>\nyour handover here\n</handover>]");
  const one = handoverInstruction(config, { character: "ada", keepTurns: 1 });
  expect(one).toContain("The last turn will stay in context; everything before it will be removed");
  const several = handoverInstruction(config, { character: "ada", keepTurns: 4, focus: "the oil" });
  expect(several).toContain("The last 4 turns will stay in context; everything before them will be removed");
  expect(several).toContain("in `$SHORE_CHAT_LOGS`.\n\nMara asked this handover to focus on: the oil\n\nReply with only");
  config.app.compaction.label_segments = false;
  expect(handoverInstruction(config, { character: "ada", keepTurns: 0 })).not.toContain("<label>");
});

test("the instruction goes at the end of the turn the conversation stops at, or in one of its own after a reply", () => {
  const asked: WireMessage = { role: "user", content: [text("hello")] };
  const answered: WireMessage = { role: "assistant", content: [text("hi")] };
  expect(withInstruction([asked, answered], "Write it.")).toEqual([asked, answered, { role: "user", content: [text("Write it.")] }]);
  expect(withInstruction([asked, answered, asked], "Write it.")).toEqual([asked, answered, { role: "user", content: [text("hello"), text("Write it.")] }]);
  expect(withInstruction([], "Write it.")).toEqual([{ role: "user", content: [text("Write it.")] }]);
  expect(asked.content).toHaveLength(1);
});

test("a handover is what the reply has between its tags, or the whole reply without them, after the last tool it reached for", () => {
  const read = (...blocks: ContentBlock[]) => handoverFromReply(blocks);
  expect(read(text("<label>\nThe lamp was lit\n</label>\n<handover>\nAda lit it.\n\nMara left.\n</handover>"))).toEqual({ text: "Ada lit it.\n\nMara left.", label: "The lamp was lit" });
  expect(read(text("Here it is:\n<handover>Ada lit it.</handover>\nDone."))).toEqual({ text: "Ada lit it." });
  expect(read(text("<handover>Ada wrote </handover> in a file.</handover>"))).toEqual({ text: "Ada wrote </handover> in a file." });
  expect(read(text("<handover>Ada lit it."))).toEqual({ text: "Ada lit it." });
  expect(read(text("</handover><handover>Ada lit it."))).toEqual({ text: "Ada lit it." });
  expect(read(text("  Ada lit it.  "), text("Mara left."))).toEqual({ text: "Ada lit it.  \nMara left." });
  expect(read(text("Let me look first."), { type: "tool_use", id: "t", name: "read", input: {} }, { type: "tool_result", tool_use_id: "t", content: "no" }, { type: "thinking", thinking: "hm" }, text("Ada lit it."))).toEqual({ text: "Ada lit it." });
  expect(read(text("Let me look first."), { type: "tool_use", id: "t", name: "read", input: {} })).toBeUndefined();
  expect(read(text("<label>The lamp was lit</label><handover> </handover>"))).toBeUndefined();
  expect(read(text("<handover></handover>"))).toBeUndefined();
  expect(read(text("  \n"))).toBeUndefined();
  expect(read()).toBeUndefined();
});

test("a handover runs as an aside with the thread's own prompt, model, messages, and real tools, and can be stopped", async () => {
  const config = await world();
  config.app.tools.enabled = ["read"];
  const chatModel = config.models.chat.get("chat.fixture");
  if (chatModel !== undefined) chatModel.maxToolRounds = 6;
  writeFileSync(join(config.dirs.config, "characters", "ada", "workspace", "note.txt"), "lamp oil");
  const calls: { request: SidecarRequest; model: KeySource; character: string; options: Pick<GenerationOptions, "signal" | "tools"> }[] = [];
  const deps = {
    ...NO_MCP, env: { [KEY_ENV]: "key" }, timeZone: "UTC",
    generate: async (request: SidecarRequest, model: KeySource, character: string, options: Pick<GenerationOptions, "signal" | "tools">) => {
      calls.push({ request, model, character, options });
      return replying([text("<label>Lit</label><handover>Ada lit it.</handover>")]);
    },
  };
  const { signal } = new AbortController();
  expect(await writeHandover(config, deps, { ...ASK, signal })).toEqual({ text: "Ada lit it.", label: "Lit" });
  await writeHandover(config, deps, ASK);
  const [first, second] = calls;
  expect(first?.request.messages.map((message) => [message.role, message.content.map((block) => block.type === "text" ? block.text : block.type).join("|")])).toEqual([
    ["user", "is the lamp lit"], ["assistant", "it is"], ["user", handoverInstruction(config, ASK)],
  ]);
  expect([first?.request.model, first?.request.api_key, first?.request.max_tool_rounds, first?.request.context]).toEqual([
    "claude-fixture", "key", 6, { character: "ada", thread: "main", call_type: "compaction", thinking_enabled: false },
  ]);
  expect([first?.model, first?.character, first?.options.signal === signal]).toEqual([{ providerKey: "anthropic", apiKeyEnv: KEY_ENV }, "ada", true]);
  const { tools } = first?.options ?? {};
  const result = typeof tools === "object" ? await tools.runTool({ id: "t", name: "read", input: { file_path: "note.txt" } }) : undefined;
  expect(result?.type === "tool_result" && !result.is_error && typeof result.content === "string" && result.content.includes("lamp oil")).toBe(true);
  expect(Object.keys(second?.options ?? {})).toEqual(["tools"]);
});

test("a thread with a model of its own is asked for its handover with that model, and one without with the character's", async () => {
  const config = await world();
  config.models.chat.set("chat.own", { ...required(config.models.chat.get("chat.fixture")), name: "own", qualifiedName: "chat.own", modelId: "claude-own" });
  await createThread(config.dirs.data, "ada", "garden", "2026-12-14T10:00:00.000Z", { chat_model: "chat.own" });
  const asked: string[] = [];
  for (const thread of ["garden", "main"]) {
    await writeHandover(config, { ...NO_MCP, env: { [KEY_ENV]: "key" }, generate: async (request) => { asked.push(request.model); return replying([text("Ada lit it.")]); } }, { ...ASK, thread });
  }
  expect(asked).toEqual(["claude-own", "claude-fixture"]);
});

test("a thread with no tools on is asked for its handover without any, nor how many rounds of them it may take", async () => {
  const config = await world();
  config.app.tools.enabled = [];
  required(config.models.chat.get("chat.fixture")).maxToolRounds = 6;
  const asked: [boolean, boolean][] = [];
  await writeHandover(config, {
    ...NO_MCP, env: { [KEY_ENV]: "key" }, timeZone: "UTC",
    generate: async (request: SidecarRequest, _model: KeySource, _character: string, options: Pick<GenerationOptions, "signal" | "tools">) => {
      asked.push(["max_tool_rounds" in request, options.tools !== undefined]);
      return replying([text("Ada lit it.")]);
    },
  }, ASK);
  expect(asked).toEqual([[false, false]]);
});

test("a handover is asked for under the prompt its thread has, not the workspace's files as they are now", async () => {
  const config = await world();
  const soul = join(config.dirs.config, "characters", "ada", "workspace", "SOUL.md");
  const prompts: string[] = [];
  const ask = async (messages: Message[]) => await writeHandover(config, {
    ...NO_MCP, env: { [KEY_ENV]: "key" },
    generate: async (request) => { prompts.push((request.system ?? []).map((block) => block.text).join("\n")); return replying([text("Ada lit it.")]); },
  }, { ...ASK, messages });
  writeFileSync(soul, "Ada, as she was.");
  await ask(TALK);
  writeFileSync(soul, "Ada, as she is.");
  await ask(TALK);
  expect(prompts.map((prompt) => /Ada, as she (was|is)/.exec(prompt)?.[1])).toEqual(["was", "was"]);
});

test("a handover that can't be used says why: no model, a refusal, a reply cut off at either kind of limit, and an empty one", async () => {
  const config = await world();
  const refusal = async (reply: GenerateResponse, on = config): Promise<unknown[]> => {
    const error = await rejectionOf(writeHandover(on, { ...NO_MCP, env: { [KEY_ENV]: "key" }, generate: async () => reply }, ASK));
    return [error instanceof CompactionError && error.kind, String(error).split("(nothing archived): ")[1]];
  };
  const whole = [text("<handover>Ada lit it.</handover>")];
  expect(await refusal(replying(whole), await world(false))).toEqual(["no_handover", "no chat model configured for this thread"]);
  expect(await refusal(replying(whole, "refusal"))).toEqual(["no_handover", "model refused the request"]);
  const why = { type: "refusal", category: "cyber", explanation: "It could enable cyber harm." };
  expect(await refusal({ ...replying(whole, "refusal"), stop_details: why })).toEqual(["no_handover", "model refused the request: It could enable cyber harm."]);
  expect(await refusal(replying(whole, "max_tokens"))).toEqual(["no_handover", "handover was truncated at the output token limit"]);
  expect(await refusal(replying(whole, "length"))).toEqual(["no_handover", "handover was truncated at the output token limit"]);
  expect(await refusal(replying([]))).toEqual(["no_handover", "model returned an empty response"]);
});

test("tools that are refused answer every call with why, whether Shore runs them or the model's own program does, and keep nothing of the turn", async () => {
  const tools = refusingTools("Not now.");
  expect(tools.messages).toEqual([]);
  expect(tools.recordTurn("assistant", [text("hm")])).toBeUndefined();
  expect(tools.messages).toEqual([]);
  expect(await tools.runTool({ id: "t1", name: "read", input: {} })).toEqual({ type: "tool_result", tool_use_id: "t1", content: "Not now.", is_error: true });
  expect(await tools.native?.begin({ id: "t2", name: "bash", input: { command: "ls" } })).toEqual({ refused: "Not now." });
  const shell = await tools.native?.shell();
  expect([shell?.env, shell?.close()]).toEqual([{}, undefined]);
});
