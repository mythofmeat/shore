import type { Phase, ServerMessage, StreamChunk, StreamEnd, ToolCall, ToolResult } from "../protocol/server.ts";
import type { Role } from "../protocol/types.ts";
import { DaemonError } from "./failure.ts";
import { abbreviateModel, channelRule, formatDurationMs, painted, primaryToolArg, processBody, screenOf, sigilHeader, SIGIL, thinkingLine, type Screen } from "./drawing.ts";
import { picture } from "./pictures.ts";
import { settledReasoning } from "./reasoning.ts";
import { colourFor, paint, printConfigWarning, printJson, printServerError, printWarning, Reported, type Terminal, type Tone } from "./terminal.ts";
import { formatToolInput, formatToolOutput, MAX_TOOL_INPUT } from "./tool_display.ts";
import { count } from "./vocab.ts";
import { followedMessage, followedReplyStart, handoverSection, segmentBoundary, type LogFilter } from "./transcript.ts";

const SPIN_MS = 200;
const CLEAR_LINE = "\r\u001B[2K";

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

export function replySummary(end: Pick<StreamEnd, "metadata">): string {
  const { model, tokens, timing } = end.metadata;
  const cache = [...(tokens.cache_read > 0 ? [`cache read ${count(tokens.cache_read)}`] : []), ...(tokens.cache_write > 0 ? [`cache write ${count(tokens.cache_write)}`] : [])];
  const tokensOf = (value: number): string => (value === 0 ? "0" : count(value));
  return [abbreviateModel(model), `in ${tokensOf(tokens.input)}`, `out ${tokensOf(tokens.output)}`, ...cache, `${formatDurationMs(timing.total_ms)}, first token ${formatDurationMs(timing.ttft_ms)}`].join(" · ");
}

export interface ReplyNotes {
  summary(text: string): void;
  warn(text: string): void;
}

export function replyNotes(terminal: Terminal): ReplyNotes {
  return {
    summary: (text) => {
      terminal.err(`${paint(colourFor(terminal.env, terminal.errIsTerminal), "muted", text)}\n`);
    },
    warn: (text) => {
      printWarning(terminal, text);
    },
  };
}

export class ReplyWriter {
  readonly #screen: Screen;
  readonly #write: (text: string) => void;
  readonly #notes: ReplyNotes;
  #last: Block | undefined;
  #atLineStart = true;
  #thinking = "";
  #written = 0;

  constructor(screen: Screen, write: (text: string) => void, notes: ReplyNotes) {
    this.#screen = screen;
    this.#write = write;
    this.#notes = notes;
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

  toolCall(call: Pick<ToolCall, "tool_name" | "input">): void {
    const arg = primaryToolArg(call.input);
    const input = formatToolInput(call.input, MAX_TOOL_INPUT);
    this.#process(SIGIL.tool, arg === undefined ? call.tool_name : `${call.tool_name} · ${arg}`, "warn", input === undefined ? "" : processBody(this.#screen, input));
  }

  toolResult(result: Pick<ToolResult, "output" | "is_error">): void {
    const body = processBody(this.#screen, formatToolOutput(result.output));
    if (result.is_error) this.#process(SIGIL.error, "error", "bad", body);
    else this.#process(SIGIL.ok, "result", "good", body);
  }

  streamEnd(end: Pick<StreamEnd, "metadata" | "finish_reason">): void {
    this.#flush();
    if (!this.#atLineStart) this.#write("\n");
    this.#atLineStart = true;
    const cut = end.finish_reason === "max_tokens" || end.finish_reason === "length";
    this.#notes.summary(replySummary(end));
    if (cut) this.#notes.warn("reply reached max_output_tokens and was truncated");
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

function failed(terminal: Terminal, message: string): Reported {
  printServerError(terminal, message);
  return new Reported(message);
}

export interface StreamReplyOptions {
  readonly content?: boolean;
  readonly quiet?: boolean;
  readonly thinking?: boolean;
  readonly tools?: boolean;
  readonly json?: boolean;
  readonly signal?: AbortSignal;
}

function aborted(error: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true || (error instanceof DOMException && error.name === "AbortError");
}

export async function streamReply(
  frames: AsyncIterable<ServerMessage>,
  terminal: Terminal,
  now?: () => number,
  options: StreamReplyOptions = {},
): Promise<void> {
  const contentOnly = options.content === true;
  const json = options.json === true;
  const quiet = json || contentOnly || options.quiet === true;
  const showThinking = !contentOnly && options.thinking !== false;
  const showTools = !contentOnly && options.tools !== false;
  const screen = screenOf(terminal);
  let wroteOut = false;
  let endedWithNewline = true;
  const write = (text: string): void => {
    if (text === "") return;
    wroteOut = true;
    endedWithNewline = text.endsWith("\n");
    terminal.out(text);
  };
  const notes: ReplyNotes = quiet
    ? { summary: () => {}, warn: (text) => { printWarning(terminal, text); } }
    : replyNotes(terminal);
  const reply = new ReplyWriter(screen, write, notes);
  const spinner = new Spinner(screen, !quiet && terminal.outIsTerminal, (text) => { terminal.out(text); }, now);
  let done = false;
  let collectedText = "";
  let collectedThinking = "";
  let lastEnd: StreamEnd | undefined;
  spinner.start();
  try {
    for await (const frame of frames) {
      if (frame.type === "request_finished") {
        const { error, outcome } = frame;
        if (error !== undefined && error !== null) {
          spinner.clear();
          throw failed(terminal, error.message);
        }
        if (done || outcome === "completed") {
          if (json) {
            printJson(terminal, {
              content: collectedText,
              ...(collectedThinking === "" ? {} : { thinking: collectedThinking }),
              ...(lastEnd?.metadata === undefined ? {} : { metadata: lastEnd.metadata }),
              ...(lastEnd?.finish_reason === undefined ? {} : { finish_reason: lastEnd.finish_reason }),
              ...(lastEnd?.msg_id === undefined ? {} : { msg_id: lastEnd.msg_id }),
            });
          }
          return;
        }
        throw new Error(`reply ${outcome} before completion`);
      }
      if (done) continue;
      if (frame.type === "error") {
        spinner.clear();
        throw failed(terminal, frame.message);
      }
      if (isWarning(frame)) {
        spinner.clear();
        warn(terminal, frame);
      } else if (frame.type === "stream_chunk") {
        spinner.clear();
        if (json) {
          if (frame.content_type === "thinking") collectedThinking += frame.text;
          else collectedText += frame.text;
        } else if (frame.content_type !== "thinking" || showThinking) {
          reply.chunk(frame);
        }
      } else if (frame.type === "stream_end") {
        spinner.clear();
        if (frame.finish_reason === "tool_use") spinner.start();
        else {
          lastEnd = frame;
          if (!json) reply.streamEnd(frame);
          done = true;
        }
      } else if (frame.type === "tool_call") {
        spinner.clear();
        if (!json && showTools) reply.toolCall(frame);
      } else if (frame.type === "tool_result") {
        if (!json && showTools) reply.toolResult(frame);
      } else if (frame.type === "send_image") {
        if (!json && !contentOnly) write(picture(terminal.env, frame.path, frame.caption, frame.data));
      } else if (frame.type === "phase") spinner.setPhase(frame);
    }
  } catch (error) {
    if (aborted(error, options.signal)) {
      spinner.clear();
      if (wroteOut && !endedWithNewline) terminal.out("\n");
      terminal.err("Cancelled\n");
      return;
    }
    throw error;
  } finally {
    spinner.clear();
  }
  if (!done) throw new DaemonError("disconnected", "connection to daemon lost");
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

export async function followJsonEvents(events: AsyncIterable<ServerMessage>, terminal: Terminal, role: Role | undefined): Promise<void> {
  for await (const frame of events) {
    if (frame.type === "shutdown") return;
    if (frame.type === "error" && frame.code === "busy") throw failed(terminal, frame.message);
    if (frame.type === "new_message" && role !== undefined && frame.role !== role) continue;
    if (frame.type === "ping") continue;
    terminal.out(`${JSON.stringify(frame)}\n`);
  }
  throw new DaemonError("disconnected", "connection to daemon lost");
}

export async function followEvents(events: AsyncIterable<ServerMessage>, terminal: Terminal, following: Following): Promise<void> {
  const screen = screenOf(terminal);
  const write = (text: string): void => {
    terminal.out(text);
  };
  const reply = new ReplyWriter(screen, write, replyNotes(terminal));
  const { filter, name } = following;
  const shows = (role: Role): boolean => following.role === undefined || following.role === role;
  let streaming = false;
  let previous = following.previousSegment;
  for await (const frame of events) {
    if (frame.type === "stream_start") streaming = true;
    else if (frame.type === "stream_end") streaming &&= !isFinal(frame);
    else if (frame.type === "error") {
      streaming = false;
      if (frame.code === "busy") throw failed(terminal, frame.message);
    } else if (frame.type === "shutdown") return;
    else if (frame.type === "history" && (frame.delta ?? undefined) === undefined) {
      const latest = frame.previous_segment?.index;
      if (latest !== undefined && latest !== previous) {
        write(segmentBoundary(screen, latest));
        const handover = frame.handover ?? undefined;
        if (handover !== undefined) write(handoverSection(screen, "handover", handover));
      }
      previous = latest;
    } else if (frame.type === "new_message" && !(streaming && frame.role === "assistant") && shows(frame.role)) write(followedMessage(screen, terminal.env, frame, frame.character ?? name));
    if (!shows("assistant")) continue;
    if (frame.type === "stream_start") {
      reply.reset();
      write(followedReplyStart(screen, name, new Date(), frame.regen));
    } else if (frame.type === "stream_chunk" && (frame.content_type !== "thinking" || filter.reasoning)) reply.chunk(frame);
    else if (frame.type === "stream_end") {
      reply.streamEnd(frame);
      if (isFinal(frame)) write("\n");
    } else if (frame.type === "tool_call" && filter.tools) reply.toolCall(frame);
    else if (frame.type === "tool_result" && filter.tools) reply.toolResult(frame);
  }
  throw new DaemonError("disconnected", "connection to daemon lost");
}
