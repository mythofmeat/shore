import { ToolLoopStop } from "../tool_loop_control.ts";
import type { ContentBlock } from "../../engine/types.ts";
import {
  runToolLoop,
  type ToolLoopDriver,
  type ToolUseEvent,
} from "../../engine/tool_loop.ts";
import type { ToolPhase } from "../../tools/execute.ts";
import { describeError, isLlmError, type LlmError } from "../errors.ts";
import { AbortError, isAbortError, isTimeoutError } from "../abort.ts";
import {
  retryAfterHint,
  streamWithRetry,
  type RetrySettings,
  type Sleep,
} from "../fallback.ts";
import { shouldRetryError } from "../retry.ts";
import type {
  SidecarProvider,
  SidecarRequest,
  StreamEvent,
  Timing,
  GenerateResponse,
  StopDetails,
  ToolLoopOptions,
  Usage,
} from "../types.ts";
import { withStopDetails } from "../types.ts";
import { marksFirstToken } from "./anthropic.ts";
import { pushAssistantBlocks } from "../request.ts";

interface ProviderTurn {
  response: GenerateResponse;
  blocks: ContentBlock[];
  toolCalls: ToolUseEvent[];
  finishReason: string;
  stopDetails: StopDetails | undefined;
}

export interface ModelCallRetryOptions {
  settings: RetrySettings;
  sleep?: Sleep;
  random?: () => number;
  onRetry?: (error: LlmError, attempt: number, delayMs: number) => void;
}

function emptyUsage(): Usage {
  return { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };
}

export function addUsage(total: Usage, one: Usage): Usage {
  return {
    input_tokens: total.input_tokens + one.input_tokens,
    output_tokens: total.output_tokens + one.output_tokens,
    cache_read_tokens: total.cache_read_tokens + one.cache_read_tokens,
    cache_creation_tokens: total.cache_creation_tokens + one.cache_creation_tokens,
    ...(total.total_cost_usd !== undefined || one.total_cost_usd !== undefined
      ? { total_cost_usd: (total.total_cost_usd ?? 0) + (one.total_cost_usd ?? 0) }
      : {}),
  };
}

export class EventChannel {
  private pending: { event: StreamEvent; taken: () => void } | undefined;
  private waiting: (() => void) | undefined;
  private closed = false;

  send(event: StreamEvent): Promise<void> {
    if (this.closed) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.pending = { event, taken: resolve };
      this.wake();
    });
  }

  close(): void {
    this.closed = true;
    this.pending?.taken();
    this.pending = undefined;
    this.wake();
  }

  private wake(): void {
    this.waiting?.();
  }

  async *drain(): AsyncIterable<StreamEvent> {
    for (;;) {
      const pending = this.pending;
      if (pending !== undefined) {
        this.pending = undefined;
        try {
          yield pending.event;
        } finally {
          pending.taken();
        }
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((resolve) => {
        this.waiting = resolve;
      });
    }
  }
}

class TurnBuilder {
  private thinking = "";
  private text = "";
  private readonly signed: ContentBlock[] = [];
  private reasoningDetails: unknown[] | undefined;
  private reasoningContent: string | undefined;
  private readonly redacted: ContentBlock[] = [];
  private readonly toolUses: ContentBlock[] = [];
  private readonly calls = new Map<string, ToolUseEvent>();
  private completedBlocks: ContentBlock[] | undefined;
  finishReason = "end_turn";
  stopDetails: StopDetails | undefined;
  usage: Usage = emptyUsage();

  accept(event: StreamEvent): void {
    switch (event.type) {
      case "text":
        this.text += event.text;
        break;
      case "thinking":
        this.thinking += event.text;
        break;
      case "thinking_signature":
        this.signed.push(this.takeThinking({ signature: event.signature }));
        break;
      case "reasoning_details":
        this.reasoningDetails = event.details;
        break;
      case "reasoning_content":
        this.reasoningContent = event.reasoning;
        break;
      case "redacted_thinking":
        this.redacted.push({ type: "redacted_thinking", data: event.data });
        break;
      case "tool_use":
        this.calls.set(event.id, event);
        this.toolUses.push({
          type: "tool_use",
          id: event.id,
          name: event.name,
          input: event.input,
          ...(event.thought_signature === undefined ? {} : { thought_signature: event.thought_signature }),
        });
        break;
      case "done":
        if (event.content_blocks !== undefined && event.content_blocks.length > 0) {
          this.completedBlocks = event.content_blocks as ContentBlock[];
        }
        if (this.text === "") this.text = event.content;
        this.finishReason = event.finish_reason;
        this.stopDetails = event.stop_details;
        this.usage = event.usage;
        break;
      default:
        break;
    }
  }

  blocks(): ContentBlock[] {
    if (this.completedBlocks !== undefined) return this.completedBlocks;
    const out: ContentBlock[] = [...this.signed];
    const hasReasoning =
      this.thinking.length > 0 ||
      this.reasoningDetails !== undefined ||
      this.reasoningContent !== undefined;
    if (hasReasoning) out.push(this.thinkingBlock({}));
    out.push(...this.redacted);
    if (this.text.length > 0) out.push({ type: "text", text: this.text });
    out.push(...this.toolUses);
    return out;
  }

  private thinkingBlock(signed: { signature?: string }): ContentBlock {
    return {
      type: "thinking",
      thinking: this.thinking,
      ...signed,
      ...(this.reasoningDetails !== undefined
        ? { reasoning_details: this.reasoningDetails }
        : {}),
      ...(this.reasoningContent !== undefined
        ? { reasoning_content: this.reasoningContent }
        : {}),
    };
  }

  private takeThinking(signed: { signature: string }): ContentBlock {
    const block = this.thinkingBlock(signed);
    this.thinking = "";
    this.reasoningDetails = undefined;
    this.reasoningContent = undefined;
    return block;
  }

  textSoFar(): string {
    return this.text;
  }

  toolCalls(): ToolUseEvent[] {
    return this.blocks().flatMap((block) =>
      block.type === "tool_use" ? [this.calls.get(block.id) ?? block] : [],
    );
  }
}

class ProviderLoopDriver implements ToolLoopDriver<ProviderTurn> {
  usage: Usage = emptyUsage();
  lastCallUsage: Usage = emptyUsage();
  text = "";
  terminalBlocks: ContentBlock[] = [];
  terminalFinishReason = "end_turn";
  terminalStopDetails: StopDetails | undefined;
  continuing = false;
  firstTokenAt = 0;

  private pendingResults: ContentBlock[] = [];
  private pendingTurn: GenerateResponse | undefined;
  private callStartedAt: number;

  constructor(
    private readonly provider: SidecarProvider,
    private readonly req: SidecarRequest,
    private readonly tools: ToolPhase,
    private readonly channel: EventChannel,
    private readonly abort: AbortController,
    private readonly now: () => number,
    private readonly retry: ModelCallRetryOptions | undefined,
    startedAt: number,
  ) {
    this.callStartedAt = startedAt;
  }

  finishReason(turn: ProviderTurn): string {
    return turn.finishReason;
  }

  toolUses(turn: ProviderTurn): ToolUseEvent[] {
    return turn.toolCalls;
  }

  async callModel(): Promise<ProviderTurn> {
    await this.tools.beforeTurn?.(this.req);
    let visibleOutput = false;
    let finalFailureUsage: Usage | undefined;

    const once = async (): Promise<{
      turn: ProviderTurn;
      usage: Usage;
      text: string;
      firstAt: number;
    }> => {
      this.abort.signal.throwIfAborted();
      const builder = new TurnBuilder();
      let callFirstTokenAt = 0;

      for await (const event of this.provider.stream(this.req, this.abort.signal)) {
        builder.accept(event);
        if (event.type === "start" || event.type === "done") continue;
        if (event.type === "error") {
          finalFailureUsage = event.usage;
          if (event.aborted === true) throw new AbortError(event.message);
          throw {
            kind: "stream_errored",
            message: event.message,
            usage: event.usage,
            timing: event.timing,
            ...(event.retry_after_ms === undefined
              ? {}
              : { retry_after_ms: event.retry_after_ms }),
          } satisfies LlmError;
        }
        if (marksFirstToken(event)) {
          if (event.type !== "tool_input") visibleOutput = true;
          if (this.firstTokenAt === 0) this.firstTokenAt = this.now();
          if (callFirstTokenAt === 0) callFirstTokenAt = this.now();
        }
        await this.channel.send(event);
      }

      const blocks = builder.blocks();
      return {
        turn: {
          blocks,
          toolCalls: builder.toolCalls(),
          finishReason: builder.finishReason,
          stopDetails: builder.stopDetails,
          response: {
            content: builder.textSoFar(), content_blocks: blocks, finish_reason: builder.finishReason,
            model: this.req.model, usage: builder.usage,
            timing: { total_ms: this.now() - this.callStartedAt, time_to_first_token_ms: callFirstTokenAt === 0 ? this.now() - this.callStartedAt : callFirstTokenAt - this.callStartedAt },
          },
        },
        usage: builder.usage,
        text: builder.textSoFar(),
        firstAt: callFirstTokenAt,
      };
    };

    let completed;
    try {
      completed = this.retry === undefined
        ? await once()
        : await streamWithRetry(
            once,
            this.retry.settings,
            (error, attempt, maxRetries) =>
              !visibleOutput &&
              shouldRetryError(error, attempt, { max_retries: maxRetries }).decision === "retry",
            this.retry.sleep,
            {
              signal: this.abort.signal,
              ...(this.retry.random === undefined ? {} : { random: this.retry.random }),
              ...(this.retry.onRetry === undefined ? {} : { onRetry: this.retry.onRetry }),
            },
          );
    } catch (error) {
      if (finalFailureUsage !== undefined) this.usage = addUsage(this.usage, finalFailureUsage);
      throw error;
    }

    const callEnd = this.now();
    this.usage = addUsage(this.usage, completed.usage);
    this.lastCallUsage = completed.usage;
    this.text += completed.text;
    this.terminalBlocks = completed.turn.blocks;
    this.terminalFinishReason = completed.turn.finishReason;
    this.terminalStopDetails = completed.turn.stopDetails;

    await this.channel.send({
      type: "call_complete",
      usage: completed.usage,
      timing: {
        total_ms: callEnd - this.callStartedAt,
        time_to_first_token_ms:
          completed.firstAt === 0
            ? callEnd - this.callStartedAt
            : completed.firstAt - this.callStartedAt,
      },
      finish_reason: completed.turn.finishReason,
      ...withStopDetails(completed.turn.stopDetails),
      continuation: this.continuing,
    });
    this.continuing = true;
    this.callStartedAt = callEnd;

    await this.tools.onTurn?.(completed.turn.response);
    if (completed.turn.finishReason !== "tool_use" || this.toolUses(completed.turn).length === 0) {
      await this.tools.afterTurn?.(completed.turn.response);
    }
    return completed.turn;
  }

  async dispatch(turn: ProviderTurn, uses: ToolUseEvent[]): Promise<void> {
    pushAssistantBlocks(this.req, turn.blocks);
    await this.tools.recordTurn("assistant", turn.blocks);

    this.pendingTurn = turn.response;
    if (this.tools.parallel === false) {
      this.pendingResults = [];
      for (const use of uses) this.pendingResults.push(await this.tools.runTool(use));
    } else {
      this.pendingResults = await Promise.all(uses.map((use) => this.tools.runTool(use)));
    }
  }

  async appendToolResults(): Promise<void> {
    const blocks = this.pendingResults;
    this.req.messages.push({ role: "user", content: blocks });
    await this.tools.recordTurn("user", blocks);
    if (this.pendingTurn !== undefined) await this.tools.afterTurn?.(this.pendingTurn);
  }
}

export async function* genericToolLoopEvents(
  provider: SidecarProvider,
  req: SidecarRequest,
  tools: ToolPhase,
  signal?: AbortSignal,
  now: () => number = Date.now,
  retry?: ModelCallRetryOptions,
  options: ToolLoopOptions = {},
): AsyncIterable<StreamEvent> {
  const startedAt = now();

  const abort = new AbortController();
  if (signal?.aborted) abort.abort();
  signal?.addEventListener("abort", () => abort.abort());

  const channel = new EventChannel();
  const driver = new ProviderLoopDriver(provider, req, tools, channel, abort, now, retry, startedAt);

  let failure: unknown;
  const running = (async () => {
    try {
      await runToolLoop(driver, undefined, req.max_tool_rounds, options.capBehavior ?? "close_with_final_turn");
    } catch (error) {
      if (!(error instanceof ToolLoopStop)) failure = error;
    } finally {
      channel.close();
    }
  })();

  try {
    yield { type: "start", model: req.model };
    for await (const event of channel.drain()) yield event;
  } finally {
    abort.abort();
    channel.close();
    await running;
  }

  const timing = (): Timing => {
    const total = now() - startedAt;
    return {
      total_ms: total,
      time_to_first_token_ms:
        driver.firstTokenAt === 0 ? total : driver.firstTokenAt - startedAt,
    };
  };

  if (failure !== undefined) {
    const retryAfterMs = retryAfterHint(failure);
    const timedOut =
      isTimeoutError(failure) ||
      (isLlmError(failure) && failure.kind === "stream_errored" && failure.timeout === true);
    yield {
      type: "error",
      cause: failure,
      message:
        isLlmError(failure) && failure.kind === "stream_errored"
          ? failure.message
          : describeError(failure),
      usage: driver.usage,
      timing: timing(),
      ...(isAbortError(failure) || signal?.aborted === true ? { aborted: true } : {}),
      ...(timedOut ? { timeout: true } : {}),
      ...(retryAfterMs === undefined ? {} : { retry_after_ms: retryAfterMs }),
    };
    return;
  }

  yield {
    type: "done",
    content: driver.text,
    finish_reason: driver.terminalFinishReason,
    ...withStopDetails(driver.terminalStopDetails),
    content_blocks: driver.terminalBlocks,
    usage: driver.usage,
    context_usage: driver.lastCallUsage,
    timing: timing(),
  };
}
