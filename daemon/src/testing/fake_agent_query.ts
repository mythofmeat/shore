import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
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
}

interface FakeRound {
  blocks: FakeBlock[];
  toolCalls?: FakeToolCall[];
  stopReason?: string | null;
  startUsage?: FakeUsage;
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
}

export interface FakeAgent {
  query: AgentQuery;
  calls: FakeCall[];
  toolOutcomes: FakeToolOutcome[];
}

function messageStart(id: string, usage: FakeUsage): unknown {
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

function requestedBlocks(round: FakeRound, index: number): FakeBlock[] {
  const asked = (round.toolCalls ?? []).map<FakeBlock>((call, n) => ({
    kind: "tool_use",
    id: call.id ?? `toolu_${String(index)}_${String(n)}`,
    name: `mcp__shore__${call.name}`,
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
): Generator<Record<string, unknown>> {
  yield wrap(messageStart(messageId, usage), `${messageId}_start`);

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
        content: requestedBlocks(round, index).map(finishedBlock),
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

  yield* streamedBlocks(messageId, requestedBlocks(round, index), round.startUsage ?? {}, wrap, parent, sessionId);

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

async function callTools(
  asked: readonly FakeToolCall[],
  index: number,
  options: Options,
  client: Client,
  together: boolean,
  outcomes: FakeToolOutcome[],
): Promise<CallsMade> {
  let interrupted = false;
  const one = async (call: FakeToolCall, n: number): Promise<unknown> => {
    const id = call.id ?? `toolu_${String(index)}_${String(n)}`;
    const input = call.input ?? {};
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
      const own = [...roundFrames(round, index, sessionId), ...(round.frames ?? [])];
      const asked = round.toolCalls ?? [];
      const early = round.callsBeforeStop === true ? own.length - 2 - (round.frames ?? []).length : own.length;
      for (const value of own.slice(0, early)) {
        yield frame(value);
        await Promise.resolve();
      }
      if (asked.length > 0) client ??= await shoreClient(options);
      const calling = asked.length === 0 || client === undefined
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
      modelUsage: {},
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
