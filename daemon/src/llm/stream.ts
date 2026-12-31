import type { ContentBlock, UnfinishedCall } from "../engine/types.ts";
import type { ServerMessage } from "../protocol/server.ts";
import type { ContentBlock as WireContentBlock } from "../protocol/types.ts";
import type { LlmError } from "./errors.ts";
import { partialJson } from "../util/partial_json.ts";
import type { StopDetails, StreamEvent, Timing, Usage } from "./types.ts";

export interface ReasoningCarrier {
  signature?: string;
  reasoning_details?: unknown[];
  reasoning_content?: string;
}

export interface ToolUseEvent {
  id: string;
  name: string;
  input: unknown;
  input_error?: string;
  input_length?: number;
}

export interface StreamResult {
  content: string;
  model: string;
  finish_reason: string;
  stop_details?: StopDetails;
  usage: Usage;
  context_usage?: Usage;
  timing: Timing;
  tool_uses: ToolUseEvent[];
  content_blocks: ContentBlock[];
  cut_off?: UnfinishedCall[];
}

export interface WrittenCall {
  id: string;
  name: string;
  text: string;
}

export type FrameSink = (message: ServerMessage) => void;

export type RegenStart = false | { readonly replaces: readonly string[] };

export function cutOff(calls: readonly WrittenCall[]): { cut_off?: UnfinishedCall[] } {
  return calls.length === 0 ? {} : { cut_off: calls.map(({ name, text }) => ({ name, input: text === "" ? {} : partialJson(text) })) };
}

function withoutCalls(blocks: readonly ContentBlock[], calls: readonly WrittenCall[]): ContentBlock[] {
  return blocks.filter((block) => block.type !== "tool_use" || !calls.some((call) => call.id === block.id));
}

export class StreamAccumulator {
  #model = "";
  #toolUses: ToolUseEvent[] = [];
  #contentBlocks: ContentBlock[] = [];
  #textBuf = "";
  #thinkingBuf = "";
  #pendingCarrier: ReasoningCarrier | undefined = undefined;
  #written: WrittenCall[] = [];

  flushText(): void {
    if (this.#textBuf !== "") {
      this.#contentBlocks.push({ type: "text", text: this.#textBuf });
      this.#textBuf = "";
    }
  }

  flushThinking(): void {
    if (this.#thinkingBuf === "" && this.#pendingCarrier === undefined) return;
    this.#contentBlocks.push({
      type: "thinking",
      thinking: this.#thinkingBuf,
      ...this.#pendingCarrier,
    });
    this.#thinkingBuf = "";
    this.#pendingCarrier = undefined;
  }

  handle(event: StreamEvent, regen: RegenStart, sink: FrameSink, rid?: string): StreamStep {
    switch (event.type) {
      case "start": {
        this.#model = event.model;
        sink({
          type: "stream_start",
          rid: rid ?? null,
          regen: regen !== false,
          ...(regen === false || regen.replaces.length === 0 ? {} : { replaces: [...regen.replaces] }),
        });
        return { kind: "continue" };
      }

      case "provider_warning":
        sink({ type: "provider_warning", rid: rid ?? null, message: event.message });
        return { kind: "continue" };

      case "text": {
        this.flushThinking();
        this.#written = [];
        this.#textBuf += event.text;
        sink({
          type: "stream_chunk",
          rid: rid ?? null,
          text: event.text,
          content_type: "text",
        });
        return { kind: "continue" };
      }

      case "thinking": {
        this.flushText();
        this.#written = [];
        this.#thinkingBuf += event.text;
        sink({
          type: "stream_chunk",
          rid: rid ?? null,
          text: event.text,
          content_type: "thinking",
        });
        return { kind: "continue" };
      }

      case "thinking_signature":
        this.flushText();
        this.#pendingCarrier = { signature: event.signature };
        this.flushThinking();
        return { kind: "continue" };

      case "reasoning_details":
        this.#pendingCarrier = { reasoning_details: event.details };
        return { kind: "continue" };

      case "reasoning_content":
        this.#pendingCarrier = { reasoning_content: event.reasoning };
        return { kind: "continue" };

      case "redacted_thinking": {
        this.flushText();
        this.flushThinking();
        this.#contentBlocks.push({ type: "redacted_thinking", data: event.data });
        return { kind: "continue" };
      }

      case "tool_input": {
        const known = this.#written.find((call) => call.id === event.id);
        if (known === undefined) this.#written.push({ id: event.id, name: event.name, text: event.text });
        else known.text += event.text;
        sink({ type: "tool_input", rid: rid ?? null, tool_id: event.id, tool_name: event.name, text: event.text });
        return { kind: "continue" };
      }

      case "tool_use": {
        this.flushText();
        this.flushThinking();
        const carried = {
          ...(event.input_error === undefined ? {} : { input_error: event.input_error }),
          ...(event.input_length === undefined ? {} : { input_length: event.input_length }),
        };
        this.#contentBlocks.push({
          type: "tool_use",
          id: event.id,
          name: event.name,
          input: event.input,
          ...carried,
          ...(event.thought_signature === undefined ? {} : { thought_signature: event.thought_signature }),
        });
        this.#toolUses.push({ id: event.id, name: event.name, input: event.input, ...carried });
        return { kind: "continue" };
      }

      case "done": {
        const result = this.finish(event.content, event.finish_reason, event.usage, event.timing);
        if (event.content_blocks !== undefined) {
          result.content_blocks = withoutCalls(event.content_blocks as ContentBlock[], this.#cut(event.finish_reason));
        }
        if (event.stop_details !== undefined) result.stop_details = event.stop_details;
        if (event.context_usage !== undefined) {
          result.context_usage = event.context_usage;
        }
        return { kind: "done", result };
      }

      case "ping":
      case "call_complete":
        return { kind: "continue" };

      case "error":
        return {
          kind: "error",
          error:
            event.aborted === true
              ? { kind: "aborted", message: event.message }
              : {
                  kind: "stream_errored",
                  ...(event.cause === undefined ? {} : { cause: event.cause }),
                  message: event.message,
                  usage: event.usage,
                  timing: event.timing,
                  ...(event.retry_after_ms === undefined
                    ? {}
                    : { retry_after_ms: event.retry_after_ms }),
                  ...(event.timeout === true ? { timeout: true } : {}),
                },
        };
    }
  }

  streamed(): ContentBlock[] {
    this.flushText();
    this.flushThinking();
    return [...this.#contentBlocks];
  }

  written(): WrittenCall[] {
    return [...this.#written];
  }

  #cut(finishReason: string): WrittenCall[] {
    if (finishReason === "tool_use") return [];
    const whole = new Set(this.#toolUses.flatMap((use) => use.input_error === undefined ? [use.id] : []));
    return this.#written.filter((call) => !whole.has(call.id));
  }

  finish(content: string, finishReason: string, usage: Usage, timing: Timing): StreamResult {
    this.flushText();
    this.flushThinking();
    const cut = this.#cut(finishReason);

    return {
      content,
      model: this.#model,
      finish_reason: finishReason,
      usage,
      timing,
      tool_uses: this.#toolUses,
      content_blocks: withoutCalls(this.#contentBlocks, cut),
      ...cutOff(cut),
    };
  }
}

export type StreamStep =
  | { kind: "continue" }
  | { kind: "done"; result: StreamResult }
  | { kind: "error"; error: LlmError };

export type ConsumeOutcome = { ok: StreamResult } | { err: LlmError };

export type CutShort = (streamed: ContentBlock[], written: WrittenCall[]) => void;

export async function consumeStream(
  events: AsyncIterable<StreamEvent>,
  options: { regen: RegenStart; sink: FrameSink; rid?: string; cutShort?: CutShort | undefined },
): Promise<ConsumeOutcome> {
  const accumulator = new StreamAccumulator();
  let finished = false;
  try {
    for await (const event of events) {
      const step = accumulator.handle(event, options.regen, options.sink, options.rid);
      if (step.kind === "done") {
        finished = true;
        return { ok: step.result };
      }
      if (step.kind === "error") return { err: step.error };
    }
    return { err: { kind: "incomplete_stream" } };
  } finally {
    if (!finished) options.cutShort?.(accumulator.streamed(), accumulator.written());
  }
}

export function emitStreamEnd(
  sink: FrameSink,
  result: StreamResult,
  options: { isFinal: boolean; rid?: string; msgId?: string; revision?: number },
): void {
  const frame: ServerMessage = {
    type: "stream_end",
    rid: options.rid ?? null,
    msg_id: options.msgId ?? null,
    content: result.content,
    terminal_content_blocks: terminalBlocksForWire(result.content_blocks),
    metadata: {
      tokens: {
        input: result.usage.input_tokens,
        output: result.usage.output_tokens,
        cache_read: result.usage.cache_read_tokens,
        cache_write: result.usage.cache_creation_tokens,
      },
      timing: {
        total_ms: result.timing.total_ms,
        ttft_ms: result.timing.time_to_first_token_ms,
      },
      model: result.model,
    },
    finish_reason: result.finish_reason,
    is_final: options.isFinal,
  };
  if (options.revision !== undefined) frame.revision = options.revision;
  sink(frame);
}

function terminalBlocksForWire(blocks: readonly ContentBlock[]): WireContentBlock[] {
  return blocks.flatMap((block): WireContentBlock[] => {
    switch (block.type) {
      case "text":
        return [{ type: "text", text: block.text }];
      case "thinking":
        return [{
          type: "thinking",
          thinking: block.thinking,
          ...(block.signature === undefined ? {} : { signature: block.signature }),
        }];
      case "tool_use":
        return [{ type: "tool_use", id: block.id, name: block.name, input: block.input, ...(block.thought_signature === undefined ? {} : { thought_signature: block.thought_signature }) }];
      case "redacted_thinking":
        return [{ type: "redacted_thinking", data: block.data }];
      case "tool_result":
        return [{
          type: "tool_result",
          tool_use_id: block.tool_use_id,
          content:
            typeof block.content === "string"
              ? block.content
              : terminalBlocksForWire(block.content),
          is_error: block.is_error ?? false,
        }];
      case "image":
        return [{ type: "image", source: { ...block.source } }];
      case "media":
        return [];
    }
  });
}
