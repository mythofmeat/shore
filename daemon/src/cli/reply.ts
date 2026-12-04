import type { Phase, ServerMessage, StreamChunk, StreamEnd, ToolCall, ToolResult } from "../protocol/server.ts";
import type { Role } from "../protocol/types.ts";
import { DaemonError } from "./failure.ts";
import { abbreviateModel, channelRule, formatDurationMs, painted, primaryToolArg, processBody, screenOf, sigilHeader, SIGIL, thinkingLine, type Screen } from "./drawing.ts";
import { picture } from "./pictures.ts";
import { settledReasoning } from "./reasoning.ts";
import { printConfigWarning, printServerError, printWarning, Reported, type Terminal, type Tone } from "./terminal.ts";
import { formatToolInput, formatToolOutput, MAX_TOOL_INPUT } from "./tool_display.ts";
import { followedMessage, followedReplyStart, segmentBoundary, type LogFilter } from "./transcript.ts";

const SPIN_MS = 200;
const CLEAR_LINE = "\r\u001B[2K";

export function tagOf(frame: ServerMessage, key: "subagent" | "task_id"): string | undefined {
  const value = (frame as Partial<Record<string, unknown>>)[key];
  return typeof value === "string" ? value : undefined;
}

function phaseLabel(phase: string): string {
  return phase === "thinking" ? "thinking..." : phase;
}

export function spinnerLine(phase: string, model: string | undefined, seconds: number): string {
  const label = phase === "" ? "generating..." : phaseLabel(phase);
  return `(${label} ${seconds.toFixed(1)}s${model === undefined ? "" : ` · ${abbreviateModel(model)}`}) `;
}

export class Spinner {
  readonly #screen: Screen;
  readonly #onTerminal: boolean;
  readonly #write: (text: string) => void;
  readonly #now: () => number;
  #phase = "";
  #model: string | undefined;
  #running: { readonly timer: ReturnType<typeof setInterval>; readonly start: number } | undefined;

  constructor(screen: Screen, onTerminal: boolean, write: (text: string) => void, now: () => number = () => performance.now()) {
    this.#screen = screen;
    this.#onTerminal = onTerminal;
    this.#write = write;
    this.#now = now;
  }

  get active(): boolean {
    return this.#running !== undefined;
  }

  line(): string | undefined {
    const running = this.#running;
    return running === undefined ? undefined : spinnerLine(this.#phase, this.#model, (this.#now() - running.start) / 1000);
  }

  #draw(): void {
    this.#write(`${CLEAR_LINE}${painted(this.#screen, "muted", this.line() ?? "")}`);
  }

  start(): void {
    if (!this.#onTerminal) return;
    const timer = setInterval(() => {
      this.#draw();
    }, SPIN_MS);
    this.#running = { timer, start: this.#now() };
    this.#draw();
  }

  setPhase(phase: Pick<Phase, "phase" | "model">): void {
    this.#phase = phase.phase;
    if (typeof phase.model === "string") this.#model = phase.model;
  }

  clear(): void {
    const running = this.#running;
    if (running === undefined) return;
    clearInterval(running.timer);
    this.#running = undefined;
    this.#write(CLEAR_LINE);
  }
}

type Block = "text" | "thinking" | "process";

export class ReplyWriter {
  readonly #screen: Screen;
  readonly #write: (text: string) => void;
  #last: Block | undefined;
  #atLineStart = true;
  #thinking = "";
  #written = 0;

  constructor(screen: Screen, write: (text: string) => void) {
    this.#screen = screen;
    this.#write = write;
  }

  reset(): void {
    this.#last = undefined;
    this.#atLineStart = true;
    this.#thinking = "";
    this.#written = 0;
  }

  #begin(block: Block): void {
    const previous = this.#last;
    this.#last = block;
    if (previous === undefined) return;
    if (!this.#atLineStart) this.#write("\n");
    this.#atLineStart = true;
    if (previous !== "text" && block !== "text") this.#write(channelRule(this.#screen));
    else if (previous !== "text" || block !== "text") this.#write("\n");
  }

  #reason(settled: string, upto: number): void {
    for (const [index, line] of settled.split("\n").entries()) {
      if (index < this.#written || index >= upto) continue;
      this.#write(thinkingLine(this.#screen, line));
      this.#written = index + 1;
    }
  }

  #streamThinking(text: string): void {
    this.#thinking += text;
    const settled = settledReasoning(this.#thinking);
    this.#reason(settled, settled.split("\n").length - 1);
  }

  #flush(): void {
    const settled = settledReasoning(this.#thinking);
    if (settled !== "") this.#reason(settled, Infinity);
    this.#thinking = "";
    this.#written = 0;
  }

  chunk(chunk: Pick<StreamChunk, "text" | "content_type">): void {
    const block: Block = chunk.content_type === "thinking" ? "thinking" : "text";
    if (this.#last === undefined || (this.#last === "thinking") !== (block === "thinking")) {
      if (this.#last === "thinking") this.#flush();
      this.#begin(block);
      if (block === "thinking") this.#write(sigilHeader(this.#screen, SIGIL.thinking, "Thinking", "thinking"));
    }
    if (chunk.text === "") return;
    if (block === "thinking") this.#streamThinking(chunk.text);
    else {
      this.#write(chunk.text);
      this.#atLineStart = chunk.text.endsWith("\n");
    }
  }

  #process(sigil: string, text: string, tone: Tone, body: string): void {
    this.#flush();
    this.#begin("process");
    this.#write(sigilHeader(this.#screen, sigil, text, tone) + body);
  }

  subagentBegin(name: string): void {
    this.#process(SIGIL.subagent, `${name} (subagent)`, "active", "");
  }

  subagentEnd(name: string): void {
    this.#process(SIGIL.subagent, `${name} done`, "active", "");
  }

  subagentChunk(chunk: Pick<StreamChunk, "text">): void {
    this.#streamThinking(chunk.text);
  }

  toolCall(call: Pick<ToolCall, "tool_name" | "input">, tone: Tone): void {
    const arg = primaryToolArg(call.input);
    const input = formatToolInput(call.input, MAX_TOOL_INPUT);
    this.#process(SIGIL.tool, arg === undefined ? call.tool_name : `${call.tool_name} · ${arg}`, tone, input === undefined ? "" : processBody(this.#screen, input));
  }

  toolResult(result: Pick<ToolResult, "output" | "is_error">, ok: Tone): void {
    const body = processBody(this.#screen, formatToolOutput(result.output));
    if (result.is_error) this.#process(SIGIL.error, "error", "bad", body);
    else this.#process(SIGIL.ok, "result", ok, body);
  }

  streamEnd(end: Pick<StreamEnd, "metadata" | "finish_reason">): void {
    this.#flush();
    const { model, tokens, timing } = end.metadata;
    const summary = `[${abbreviateModel(model)} | in:${String(tokens.input)} out:${String(tokens.output)} cache_r:${String(tokens.cache_read)} cache_w:${String(tokens.cache_write)} | ttft:${formatDurationMs(timing.ttft_ms)} total:${formatDurationMs(timing.total_ms)}]`;
    const cut = end.finish_reason === "max_tokens" || end.finish_reason === "length";
    this.#write(`\n${painted(this.#screen, "muted", summary)}\n${cut ? `${painted(this.#screen, "warn", "[reply truncated: it reached the max_tokens ceiling and stops mid-sentence]")}\n` : ""}\n`);
  }

  regenerating(): void {
    this.#write(painted(this.#screen, "muted", "(regenerating...) "));
  }

  phase(phase: Pick<Phase, "phase">): void {
    this.#write(painted(this.#screen, "muted", `(${phaseLabel(phase.phase)}) `));
  }
}

type Warning = Extract<ServerMessage, { type: "provider_warning" | "provider_fallback_warning" | "usage_warning" | "plan_limit_warning" | "config_warning" }>;
const WARNINGS: ReadonlySet<string> = new Set(["provider_warning", "provider_fallback_warning", "usage_warning", "plan_limit_warning", "config_warning"]);

function isWarning(frame: ServerMessage): frame is Warning {
  return WARNINGS.has(frame.type);
}

function warn(terminal: Terminal, frame: Warning): void {
  if (frame.type === "config_warning") printConfigWarning(terminal, frame);
  else printWarning(terminal, frame.message);
}

function failed(terminal: Terminal, code: string, message: string): Reported {
  printServerError(terminal, code, message);
  return new Reported(message);
}

export async function streamReply(frames: AsyncIterable<ServerMessage>, terminal: Terminal, now?: () => number): Promise<void> {
  const screen = screenOf(terminal);
  const write = (text: string): void => {
    terminal.out(text);
  };
  const reply = new ReplyWriter(screen, write);
  const spinner = new Spinner(screen, terminal.outIsTerminal, write, now);
  let subagent: string | undefined;
  let done = false;
  spinner.start();
  try {
    for await (const frame of frames) {
      if (frame.type === "request_finished") {
        const { error, outcome } = frame;
        if (error !== undefined && error !== null) {
          spinner.clear();
          throw failed(terminal, error.code, error.message);
        }
        if (done || outcome === "completed") return;
        throw new Error(`the reply was ${outcome} before it finished`);
      }
      if (done) continue;
      const tag = tagOf(frame, "subagent");
      if (tag !== subagent) {
        spinner.clear();
        if (subagent !== undefined) reply.subagentEnd(subagent);
        if (tag !== undefined) reply.subagentBegin(tag);
        subagent = tag;
      }
      if (frame.type === "error") {
        spinner.clear();
        throw failed(terminal, frame.code, frame.message);
      }
      if (isWarning(frame)) {
        spinner.clear();
        warn(terminal, frame);
      } else if (frame.type === "stream_start" && frame.regen) reply.regenerating();
      else if (frame.type === "stream_chunk") {
        spinner.clear();
        if (tag === undefined) reply.chunk(frame);
        else reply.subagentChunk(frame);
      } else if (frame.type === "stream_end") {
        spinner.clear();
        if (tag !== undefined || frame.finish_reason === "tool_use") spinner.start();
        else {
          reply.streamEnd(frame);
          done = true;
        }
      } else if (frame.type === "tool_call") {
        spinner.clear();
        reply.toolCall(frame, tag === undefined ? "warn" : "active");
      } else if (frame.type === "tool_result") reply.toolResult(frame, tag === undefined ? "good" : "active");
      else if (frame.type === "send_image") write(picture(terminal.env, frame.path, frame.caption, frame.data));
      else if (frame.type === "phase") {
        if (spinner.active) spinner.setPhase(frame);
        else reply.phase(frame);
      }
    }
  } finally {
    spinner.clear();
  }
  if (!done) throw new DaemonError("disconnected", "disconnected from server");
}

function isFinal(end: StreamEnd): boolean {
  return (end as Partial<StreamEnd>).is_final ?? true;
}

export interface Following {
  readonly role: Role | undefined;
  readonly name: string;
  readonly filter: LogFilter;
  readonly previousSegment: number | undefined;
}

export async function followEvents(events: AsyncIterable<ServerMessage>, terminal: Terminal, following: Following): Promise<void> {
  const screen = screenOf(terminal);
  const write = (text: string): void => {
    terminal.out(text);
  };
  const reply = new ReplyWriter(screen, write);
  const { filter, name } = following;
  const shows = (role: Role): boolean => following.role === undefined || following.role === role;
  let streaming = false;
  let previous = following.previousSegment;
  for await (const frame of events) {
    const subagent = tagOf(frame, "subagent");
    const main = subagent === undefined && tagOf(frame, "task_id") === undefined;
    if (frame.type === "stream_start") streaming ||= main;
    else if (frame.type === "stream_end") streaming &&= !(main && isFinal(frame));
    else if (frame.type === "error") {
      streaming = false;
      if (frame.code === "busy") throw failed(terminal, frame.code, frame.message);
    } else if (frame.type === "shutdown") return;
    else if (frame.type === "history" && (frame.delta ?? undefined) === undefined) {
      const latest = frame.previous_segment?.index;
      if (latest !== undefined && latest !== previous) write(segmentBoundary(screen, latest));
      previous = latest;
    } else if (frame.type === "new_message" && !(streaming && frame.role === "assistant") && shows(frame.role)) write(followedMessage(screen, terminal.env, frame, frame.character ?? name));
    if ((subagent !== undefined && !filter.subagentTools) || !shows("assistant")) continue;
    if (frame.type === "stream_start") {
      reply.reset();
      if (frame.regen) reply.regenerating();
      else write(followedReplyStart(screen, name, new Date()));
    } else if (frame.type === "stream_chunk" && (frame.content_type !== "thinking" || filter.reasoning)) reply.chunk(frame);
    else if (frame.type === "stream_end") reply.streamEnd(frame);
    else if (frame.type === "tool_call" && filter.tools) reply.toolCall(frame, "warn");
    else if (frame.type === "tool_result" && filter.tools) reply.toolResult(frame, "good");
    else if (frame.type === "phase") reply.phase(frame);
  }
  throw new DaemonError("disconnected", "disconnected from server");
}
