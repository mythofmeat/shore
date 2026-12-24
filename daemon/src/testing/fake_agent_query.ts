import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { HookEvent, HookInput, Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { AbortError } from "../llm/abort.ts";
import type { AgentPrompt, AgentQuery } from "../llm/providers/claude_agent.ts";

type FakeBlock =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string; signature?: string }
  | { kind: "redacted_thinking"; data: string }
  | { kind: "tool_use"; id: string; name: string; input: unknown };

interface FakeUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

interface FakeToolCall {
  name: string;
  input?: Record<string, unknown>;
  invokedWith?: Record<string, unknown>;
  id?: string;
  invokedAs?: string;
}

interface FakeRound {
  blocks: FakeBlock[];
  toolCalls?: FakeToolCall[];
  stopReason?: string | null;
  startUsage?: FakeUsage;
  inputTransformations?: readonly unknown[];
  deltaUsage?: FakeUsage;
  nested?: boolean;
  unstreamed?: boolean;
  abandoned?: FakeBlock[];
  apiError?: string;
  synthetic?: boolean;
  before?: (options: Options) => void | Promise<void>;
  callsTogether?: boolean;
  callsBeforeStop?: boolean;
  beforeStop?: (options: Options) => void | Promise<void>;
  frames?: unknown[];
}

export interface FakeScript {
  sessionId?: string;
  rounds: FakeRound[];
  subtype?: string;
  resultStopReason?: string | null;
  resultUsage?: FakeUsage;
  modelUsage?: Record<string, unknown>;
  compactMidTurn?: boolean;
  throwOn?: unknown;
  frames?: unknown[];
  beforeResult?: (options: Options) => void | Promise<void>;
  noResult?: boolean;
  ignoresAbort?: boolean;
}

interface FakeCall {
  prompt: AgentPrompt;
  options: Options;
}

interface FakeToolOutcome {
  name: string;
  allowed: boolean;
  denial?: string;
  output?: unknown;
  isError?: boolean;
  ran?: Record<string, unknown>;
  context?: string;
}

export interface FakeAgent {
  query: AgentQuery;
  calls: FakeCall[];
  toolOutcomes: FakeToolOutcome[];
}

function messageStart(id: string, usage: FakeUsage, transformations?: readonly unknown[]): unknown {
  return {
    type: "message_start",
    message: {
      id,
      type: "message",
      role: "assistant",
      model: "claude-opus-5",
      content: [],
      stop_reason: null,
      stop_sequence: null,
      ...(transformations === undefined ? {} : { input_transformations: transformations }),
      usage: {
        input_tokens: usage.input_tokens ?? 0,
        output_tokens: usage.output_tokens ?? 0,
        cache_read_input_tokens: usage.cache_read_input_tokens ?? 0,
        cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
      },
    },
  };
}

function blockStart(index: number, block: FakeBlock): unknown {
  switch (block.kind) {
    case "text":
      return { type: "content_block_start", index, content_block: { type: "text", text: "" } };
    case "thinking":
      return {
        type: "content_block_start",
        index,
        content_block: { type: "thinking", thinking: "", signature: "" },
      };
    case "redacted_thinking":
      return {
        type: "content_block_start",
        index,
        content_block: { type: "redacted_thinking", data: block.data },
      };
    case "tool_use":
      return {
        type: "content_block_start",
        index,
        content_block: { type: "tool_use", id: block.id, name: block.name, input: {} },
      };
  }
}

function blockDeltas(index: number, block: FakeBlock): unknown[] {
  switch (block.kind) {
    case "text":
      return [
        { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } },
      ];
    case "thinking": {
      const out: unknown[] = [
        {
          type: "content_block_delta",
          index,
          delta: { type: "thinking_delta", thinking: block.text },
        },
      ];
      if (block.signature !== undefined) {
        out.push({
          type: "content_block_delta",
          index,
          delta: { type: "signature_delta", signature: block.signature },
        });
      }
      return out;
    }
    case "redacted_thinking":
      return [];
    case "tool_use":
      return [
        {
          type: "content_block_delta",
          index,
          delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
        },
      ];
  }
}

function finishedBlock(block: FakeBlock): unknown {
  switch (block.kind) {
    case "text":
      return { type: "text", text: block.text };
    case "thinking":
      return { type: "thinking", thinking: block.text, signature: block.signature ?? "" };
    case "redacted_thinking":
      return { type: "redacted_thinking", data: block.data };
    case "tool_use":
      return { type: "tool_use", id: block.id, name: block.name, input: block.input };
  }
}

function stopReasonOf(round: FakeRound): string | null {
  if (round.stopReason !== undefined) return round.stopReason;
  return (round.toolCalls ?? []).length > 0 ? "tool_use" : "end_turn";
}

function usageBlock(usage: FakeUsage): unknown {
  return {
    input_tokens: usage.input_tokens ?? 0,
    output_tokens: usage.output_tokens ?? 0,
    cache_read_input_tokens: usage.cache_read_input_tokens ?? 0,
    cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
  };
}

function deltaUsageBlock(usage: FakeUsage): unknown {
  const out: Record<string, number> = {};
  if (usage.input_tokens !== undefined) out.input_tokens = usage.input_tokens;
  if (usage.output_tokens !== undefined) out.output_tokens = usage.output_tokens;
  if (usage.cache_read_input_tokens !== undefined) {
    out.cache_read_input_tokens = usage.cache_read_input_tokens;
  }
  if (usage.cache_creation_input_tokens !== undefined) {
    out.cache_creation_input_tokens = usage.cache_creation_input_tokens;
  }
  return out;
}

const NATIVE: Readonly<Record<string, string>> = { bash: "Bash", read: "Read" };

function nativeName(bare: string, options: Options | undefined): string | undefined {
  const name = NATIVE[bare];
  return name !== undefined && options?.tools !== undefined && Array.isArray(options.tools) && options.tools.includes(name) ? name : undefined;
}

function requestedBlocks(round: FakeRound, index: number, options?: Options): FakeBlock[] {
  const asked = (round.toolCalls ?? []).map<FakeBlock>((call, n) => ({
    kind: "tool_use",
    id: call.id ?? `toolu_${String(index)}_${String(n)}`,
    name: nativeName(call.name, options) ?? `mcp__shore__${call.name}`,
    input: call.input ?? {},
  }));
  return [...round.blocks, ...asked];
}

function* streamedBlocks(
  messageId: string,
  blocks: readonly FakeBlock[],
  usage: FakeUsage,
  wrap: (event: unknown, uuid: string) => Record<string, unknown>,
  parent: string | null,
  sessionId: string,
  transformations?: readonly unknown[],
): Generator<Record<string, unknown>> {
  yield wrap(messageStart(messageId, usage, transformations), `${messageId}_start`);

  for (const [at, block] of blocks.entries()) {
    yield wrap(blockStart(at, block), `${messageId}_bs_${String(at)}`);
    for (const [n, delta] of blockDeltas(at, block).entries()) {
      yield wrap(delta, `${messageId}_bd_${String(at)}_${String(n)}`);
    }
    yield wrap({ type: "content_block_stop", index: at }, `${messageId}_be_${String(at)}`);

    yield {
      type: "assistant",
      message: {
        id: messageId,
        type: "message",
        role: "assistant",
        model: "claude-opus-5",
        content: [finishedBlock(block)],
        stop_reason: null,
        stop_sequence: null,
        usage: usageBlock(usage),
      },
      parent_tool_use_id: parent,
      uuid: `${messageId}_asst_${String(at)}`,
      session_id: sessionId,
    };
  }
}

function* roundFrames(
  round: FakeRound,
  index: number,
  sessionId: string,
  options?: Options,
): Generator<Record<string, unknown>> {
  const messageId = `msg_${String(index)}`;
  const parent = round.nested === true ? `toolu_nested_${String(index)}` : null;
  const wrap = (event: unknown, uuid: string): Record<string, unknown> => ({
    type: "stream_event",
    event,
    parent_tool_use_id: parent,
    uuid,
    session_id: sessionId,
  });

  if (round.abandoned !== undefined) {
    yield* streamedBlocks(`${messageId}_abandoned`, round.abandoned, round.startUsage ?? {}, wrap, parent, sessionId);
  }

  if (round.unstreamed === true || round.apiError !== undefined || round.synthetic === true) {
    yield {
      type: "assistant",
      message: {
        id: messageId,
        type: "message",
        role: "assistant",
        model: round.synthetic === true ? "<synthetic>" : "claude-opus-5",
        content: requestedBlocks(round, index, options).map(finishedBlock),
        container: null,
        context_management: null,
        stop_reason: stopReasonOf(round),
        stop_sequence: null,
        stop_details: null,
        usage: usageBlock({ ...round.startUsage, ...round.deltaUsage }),
      },
      parent_tool_use_id: parent,
      ...(round.apiError === undefined ? {} : { error: round.apiError }),
      uuid: `${messageId}_asst`,
      session_id: sessionId,
    };
    return;
  }

  yield* streamedBlocks(messageId, requestedBlocks(round, index, options), round.startUsage ?? {}, wrap, parent, sessionId, round.inputTransformations);

  yield wrap(
    {
      type: "message_delta",
      delta: { stop_reason: stopReasonOf(round), stop_sequence: null },
      usage: deltaUsageBlock(round.deltaUsage ?? {}),
    },
    `${messageId}_md`,
  );
  yield wrap({ type: "message_stop" }, `${messageId}_ms`);
}

function wireName(bare: string): string {
  return `mcp__shore__${bare}`;
}

const connected = new WeakMap<object, Client>();

async function shoreClient(options: Options): Promise<Client | undefined> {
  const server = options.mcpServers?.["shore"];
  if (server === undefined || server.type !== "sdk") return undefined;
  await connected.get(server.instance)?.close();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "fake-cli", version: "1.0.0" });
  await Promise.all([server.instance.connect(serverSide), client.connect(clientSide)]);
  connected.set(server.instance, client);
  return client;
}

function abortion(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal.aborted) reject(new AbortError());
    signal.addEventListener("abort", () => reject(new AbortError()), { once: true });
  });
}

interface CallsMade {
  results: unknown[];
  interrupted: boolean;
}

type HookOutput = { hookSpecificOutput?: Record<string, unknown> };

async function runHooks(options: Options, event: HookEvent, input: Record<string, unknown>, id: string): Promise<HookOutput[]> {
  const outputs: HookOutput[] = [];
  const hookInput = { session_id: "session-fake", transcript_path: "", cwd: options.cwd ?? "", hook_event_name: event, tool_use_id: id, ...input } as unknown as HookInput;
  for (const matcher of options.hooks?.[event] ?? []) {
    if (matcher.matcher !== undefined && !new RegExp(matcher.matcher).test(String(input["tool_name"]))) continue;
    for (const hook of matcher.hooks) outputs.push(await hook(hookInput, id, { signal: new AbortController().signal }) as HookOutput);
  }
  return outputs;
}

const PICTURES: Readonly<Record<string, string>> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

async function runNative(name: string, input: Record<string, unknown>, options: Options): Promise<{ response: unknown } | { error: string }> {
  const cwd = options.cwd ?? process.cwd();
  if (name === "Bash") {
    const child = Bun.spawn(["bash", "-c", String(input["command"])], { cwd, env: options.env ?? {}, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const out = stdout.replace(/\n$/, "");
    const err = stderr.replace(/\n$/, "");
    if (code !== 0) return { error: [`Exit code ${String(code)}`, out, err].filter((part) => part !== "").join("\n") };
    return { response: { stdout: out, stderr: err, interrupted: false } };
  }
  const path = resolve(cwd, String(input["file_path"]));
  try {
    const mime = PICTURES[path.split(".").at(-1)?.toLowerCase() ?? ""];
    if (mime !== undefined) return { response: { type: "image", file: { base64: (await readFile(path)).toString("base64"), type: mime, originalSize: 0 } } };
    const content = await readFile(path, "utf8");
    return { response: { type: "text", file: { filePath: path, content, numLines: content.split("\n").length, startLine: 1, totalLines: content.split("\n").length } } };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

async function callNative(name: string, id: string, input: Record<string, unknown>, options: Options, outcomes: FakeToolOutcome[]): Promise<unknown> {
  const before = (await runHooks(options, "PreToolUse", { tool_name: name, tool_input: input }, id)).map((output) => output.hookSpecificOutput ?? {});
  const denied = before.find((output) => output["permissionDecision"] === "deny");
  if (denied !== undefined) {
    const reason = String(denied["permissionDecisionReason"]);
    outcomes.push({ name, allowed: false, denial: reason });
    return { type: "tool_result", tool_use_id: id, content: reason, is_error: true };
  }
  const ran = (before.find((output) => output["updatedInput"] !== undefined)?.["updatedInput"] ?? input) as Record<string, unknown>;
  if (!before.some((output) => output["permissionDecision"] === "allow")) {
    const verdict = await options.canUseTool?.(name, input, { signal: new AbortController().signal, toolUseID: id, requestId: `req_${id}` });
    if (verdict?.behavior === "deny") {
      outcomes.push({ name, allowed: false, denial: verdict.message });
      return { type: "tool_result", tool_use_id: id, content: verdict.message, is_error: true };
    }
  }
  const result = await runNative(name, ran, options);
  const after = "error" in result
    ? await runHooks(options, "PostToolUseFailure", { tool_name: name, tool_input: input, error: result.error, is_interrupt: false }, id)
    : await runHooks(options, "PostToolUse", { tool_name: name, tool_input: input, tool_response: result.response, duration_ms: 1 }, id);
  const context = after.flatMap((output) => typeof output.hookSpecificOutput?.["additionalContext"] === "string" ? [output.hookSpecificOutput["additionalContext"]] : []).join("\n");
  const output = "error" in result ? result.error : result.response;
  outcomes.push({ name, allowed: true, output, isError: "error" in result, ran, ...(context === "" ? {} : { context }) });
  return { type: "tool_result", tool_use_id: id, content: typeof output === "string" ? output : JSON.stringify(output), ...("error" in result ? { is_error: true } : {}) };
}

async function callTools(
  asked: readonly FakeToolCall[],
  index: number,
  options: Options,
  client: Client | undefined,
  together: boolean,
  outcomes: FakeToolOutcome[],
): Promise<CallsMade> {
  let interrupted = false;
  const one = async (call: FakeToolCall, n: number): Promise<unknown> => {
    const id = call.id ?? `toolu_${String(index)}_${String(n)}`;
    const input = call.input ?? {};
    const native = nativeName(call.name, options);
    if (native !== undefined) return await callNative(native, call.invokedAs ?? id, call.invokedWith ?? input, options, outcomes);
    if (client === undefined) throw new Error(`the fake agent has no shore server for ${call.name}`);
    const verdict = await options.canUseTool?.(wireName(call.name), input, {
      signal: new AbortController().signal,
      toolUseID: id,
      requestId: `req_${String(index)}_${String(n)}`,
    });
    if (verdict?.behavior === "deny") {
      outcomes.push({ name: wireName(call.name), allowed: false, denial: verdict.message });
      if (verdict.interrupt === true) interrupted = true;
      return { type: "tool_result", tool_use_id: id, content: verdict.message, is_error: true };
    }
    try {
      const output = await client.callTool({ name: call.name, arguments: call.invokedWith ?? input });
      outcomes.push({ name: wireName(call.name), allowed: true, output: output.content, isError: output.isError === true });
      return { type: "tool_result", tool_use_id: id, content: output.content };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      outcomes.push({ name: wireName(call.name), allowed: true, output: message, isError: true });
      return { type: "tool_result", tool_use_id: id, content: message, is_error: true };
    }
  };
  if (together) return { results: await Promise.all(asked.map(one)), interrupted };
  const results: unknown[] = [];
  for (const [n, call] of asked.entries()) results.push(await one(call, n));
  return { results, interrupted };
}

export function fakeAgent(scripts: FakeScript | readonly FakeScript[]): FakeAgent {
  const calls: FakeCall[] = [];
  const toolOutcomes: FakeToolOutcome[] = [];
  const list: readonly FakeScript[] = Array.isArray(scripts) ? scripts : [scripts as FakeScript];

  const run = async function* (script: FakeScript, options: Options): AsyncIterable<SDKMessage> {
    const sessionId = script.sessionId ?? "session-fake";
    const signal = script.ignoresAbort === true ? undefined : options.abortController?.signal;
    const stopped = signal === undefined ? undefined : abortion(signal);
    stopped?.catch(() => {});
    const live = <T>(step: Promise<T>): Promise<T> => (stopped === undefined ? step : Promise.race([step, stopped]));
    const frame = (value: unknown): SDKMessage => {
      if (signal?.aborted === true) throw new AbortError();
      return value as SDKMessage;
    };
    let client: Client | undefined;

    for (const [index, round] of script.rounds.entries()) {
      await live(Promise.resolve(round.before?.(options)));
      const own = [...roundFrames(round, index, sessionId, options), ...(round.frames ?? [])];
      const asked = round.toolCalls ?? [];
      const early = round.callsBeforeStop === true ? own.length - 2 - (round.frames ?? []).length : own.length;
      for (const value of own.slice(0, early)) {
        yield frame(value);
        await Promise.resolve();
      }
      if (asked.some((call) => nativeName(call.name, options) === undefined)) client ??= await shoreClient(options);
      const calling = asked.length === 0 || (client === undefined && asked.every((call) => nativeName(call.name, options) === undefined))
        ? undefined
        : callTools(asked, index, options, client, round.callsTogether === true, toolOutcomes);
      calling?.catch(() => {});
      await live(Promise.resolve(round.beforeStop?.(options)));
      for (const value of own.slice(early)) {
        yield frame(value);
        await Promise.resolve();
      }
      if (calling === undefined) continue;
      const made = await live(calling);

      yield frame({
        type: "user",
        message: { role: "user", content: made.results },
        parent_tool_use_id: null,
        uuid: `msg_${String(index)}_results`,
        session_id: sessionId,
      });

      if (made.interrupted) break;
    }

    for (const value of script.frames ?? []) yield frame(value);

    if (script.compactMidTurn === true) {
      yield frame({
        type: "system",
        subtype: "compact_boundary",
        session_id: sessionId,
        uuid: "compact-1",
      });
    }

    if (script.throwOn !== undefined) throw script.throwOn;
    await live(Promise.resolve(script.beforeResult?.(options)));
    if (script.noResult === true) return;

    yield frame({
      type: "result",
      subtype: script.subtype ?? "success",
      is_error: (script.subtype ?? "success") !== "success",
      num_turns: script.rounds.length,
      result: "",
      stop_reason: script.resultStopReason === undefined ? null : script.resultStopReason,
      usage: script.resultUsage ?? usageBlock({}),
      modelUsage: script.modelUsage ?? {},
      total_cost_usd: 0,
      permission_denials: [],
      duration_ms: 1,
      duration_api_ms: 1,
      uuid: "result-1",
      session_id: sessionId,
    });
  };

  return {
    calls,
    toolOutcomes,
    query: (params) => {
      const script = list[Math.min(calls.length, list.length - 1)] ?? { rounds: [] };
      calls.push({ prompt: params.prompt, options: params.options });
      return run(script, params.options);
    },
  };
}
