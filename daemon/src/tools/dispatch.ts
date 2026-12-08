import { AsyncLocalStorage } from "node:async_hooks";

import { shoreLog } from "../log.ts";

import { chatLogsEnvironment, handleBash } from "./bash.ts";
import { CharacterWorkspace } from "./character_workspace.ts";
import { DEFAULT_MAX_INLINE_IMAGE_BYTES } from "./media.ts";
import { measuredSize, type ResultMeasure } from "./result_measure.ts";
import type { ProcessStreams } from "./process.ts";
import { decodeToolValue } from "./workspace_ops.ts";
import { InvalidArgs, NotImplemented, ToolIoError, ToolTimedOut } from "./errors.ts";
import type { TriggersView } from "../autonomy/trigger_loop.ts";
import type { StartedSealedThread } from "./start_sealed_thread.ts";
import type { StartThreadRequest } from "./start_thread.ts";
import type { SendMessage } from "./send_message.ts";
import type { WaitingWake, WakeHandOff, WakeInThreadRequest } from "./wake_in_thread.ts";
import type { EditThreadRequest } from "./edit_thread.ts";
import type { ToolInput } from "./workspace.ts";
import { McpCancelled } from "../mcp/client.ts";
import type { ImagesConfig, ToolsConfig } from "../config/app.ts";
import type { NewSealedThread } from "../engine/sealed.ts";
import type { ThreadRecord } from "../engine/threads.ts";
import type { Texts } from "../texts/texts.ts";
import { selfRunner } from "./self_commands.ts";
import { selfDesk, selfLauncherDir, type OpenSelfTurn } from "./self_desk.ts";

export interface ToolContext {
  texts: Texts;
  thread?: string;
  dryRun?: boolean;
  maxResultChars?: number;
  resultMeasure?: ResultMeasure;
  maxInlineImageBytes?: number;
  mediaFileBytes?: number;
  images?: ImagesConfig;
  cacheDir?: string;
  workspaceDir: string;
  workspace?: CharacterWorkspace;
  characterDataDir: string;
  conversationDir: string;
  characterName: string;
  historyDbPath: string;
  configDir: string;

  historyIndexPath?: string;
  historyUpToDate?: () => Promise<void>;
  userName: string;

  deferEdit?: (path: string) => Promise<void> | void;
  stoppedOutput?: (output: ProcessStreams) => void;
  trackWorkspaceWrite?: (name: string, input: unknown, write: () => Promise<unknown>) => Promise<unknown>;
  recordWorkspaceWrite?: <T>(run: () => Promise<T>) => Promise<T>;

  mcpCall?: (name: string, input: unknown, signal?: AbortSignal) => Promise<unknown>;

  triggers?: () => Promise<TriggersView>;

  sendMessage?: SendMessage;

  guide?: (input: ToolInput) => string;

  wakeInThread?: (request: WakeInThreadRequest) => WakeHandOff;

  callOffWake?: (thread: string) => WaitingWake | undefined;

  startThread?: (request: StartThreadRequest) => Promise<void>;

  sealThread?: (request: NewSealedThread) => Promise<StartedSealedThread>;

  editThread?: (request: EditThreadRequest) => Promise<ThreadRecord | undefined>;

  signal?: AbortSignal;
}

export function deferEditTo(
  characterDataDir: string,
  queue: (dir: string, path: string) => Promise<void>,
): (path: string) => Promise<void> {
  return async (path: string) => {
    try {
      await queue(characterDataDir, path);
    } catch (e) {
      shoreLog.warn(`Failed to queue deferred edit: ${path}: ${String(e)}`);
    }
  };
}

export function writesWorkspace(name: string): boolean {
  return name === "bash" || name.startsWith("mcp__");
}

export interface ShellSetting {
  env: Record<string, string>;
  pathFirst: string | undefined;
  close: () => void;
}

function launcherDir(cacheDir: string | undefined): string | undefined {
  if (cacheDir === undefined || cacheDir === "") return undefined;
  try {
    return selfLauncherDir(cacheDir);
  } catch (error) {
    shoreLog.warn(`shore: could not write the shore launcher for characters' shells: ${String(error)}`);
    return undefined;
  }
}

export function shellReadingEnv(ctx: Pick<ToolContext, "historyIndexPath">): Record<string, string> {
  return chatLogsEnvironment(ctx.historyIndexPath);
}

export async function openShell(ctx: ToolContext): Promise<ShellSetting> {
  try {
    await ctx.historyUpToDate?.();
  } catch (error) {
    shoreLog.warn(`shore: could not bring ${ctx.characterName}'s chat logs up to date before a command: ${String(error)}`);
  }
  const turn: OpenSelfTurn = selfDesk().open(selfRunner(ctx));
  return { env: { ...shellReadingEnv(ctx), ...turn.env }, pathFirst: launcherDir(ctx.cacheDir), close: turn.close };
}

export async function dispatchTool(
  name: string,
  input: unknown,
  ctx: ToolContext,
): Promise<unknown> {
  if (ctx.dryRun && (name === "bash" || name.startsWith("mcp__"))) {
    throw new ToolIoError(ctx.texts.always("tool_dry_run", { tool: name }));
  }
  const args = (input ?? {}) as ToolInput;
  const workspace = ctx.workspace ?? new CharacterWorkspace(ctx.workspaceDir);

  switch (name) {
    case "read":
      return decodeToolValue(await workspace.call("read", {
        input: args,
        workspaceDir: ctx.workspaceDir,
        texts: ctx.texts.overrides(),
        ...(ctx.maxResultChars === undefined ? {} : { maxChars: ctx.maxResultChars }),
        measure: ctx.resultMeasure,
        ...(ctx.maxInlineImageBytes === undefined ? {} : { maxImageBytes: ctx.maxInlineImageBytes }),
        ...(ctx.mediaFileBytes === undefined ? {} : { mediaFileBytes: ctx.mediaFileBytes }),
        ...(ctx.images === undefined ? {} : { images: ctx.images }),
      }, ctx.signal));

    case "bash": {
      const write = async () => {
        const shell = await openShell(ctx);
        try {
          return await handleBash(args, workspace, ctx.characterName, ctx.signal, ctx.deferEdit, ctx.stoppedOutput, shell);
        } finally {
          shell.close();
        }
      };
      return ctx.trackWorkspaceWrite === undefined ? await write()
        : await ctx.trackWorkspaceWrite(name, input, write);
    }

    default: {
      if (name.startsWith("mcp__")) {
        if (ctx.mcpCall === undefined) throw new NotImplemented(name);
        return await ctx.mcpCall(name, input, ctx.signal);
      }
      throw new NotImplemented(name);
    }
  }
}

export interface ToolLimitsView {
  max_result_chars: number;
  max_inline_image_bytes?: number;
  timeout_ms: number;
  config?: Record<string, { max_result_chars?: number; max_inline_image_bytes?: number; timeout_ms?: number }>;
}

export function toolLimitsFrom(cfg: ToolsConfig): ToolLimitsView {
  const overrides: NonNullable<ToolLimitsView["config"]> = {};
  for (const [name, override] of cfg.per_tool) {
    overrides[name] = {
      ...(override.max_result_chars === undefined
        ? {}
        : { max_result_chars: override.max_result_chars }),
      ...(override.timeout === undefined ? {} : { timeout_ms: override.timeout.asMillis() }),
      ...(override.max_inline_image_bytes === undefined ? {} : { max_inline_image_bytes: override.max_inline_image_bytes }),
    };
  }
  return {
    max_result_chars: cfg.max_result_chars,
    max_inline_image_bytes: cfg.max_inline_image_bytes,
    timeout_ms: cfg.timeout.asMillis(),
    config: overrides,
  };
}

export interface MediaFiles {
  folder: string;
  maxBytes: number;
}

export interface CeilingExtras {
  imageBytes?: number;
  media?: MediaFiles;
}

interface ResultCeiling extends CeilingExtras {
  max: number;
  measure: ResultMeasure;
}

const resultCeilings = new AsyncLocalStorage<ResultCeiling>();

export function withResultCeiling<T>(max: number, run: () => T, measure: ResultMeasure = "chars", extras: CeilingExtras = {}): T {
  return resultCeilings.run({ ...extras, max, measure }, run);
}

export function resultCharsFor(cfg: ToolLimitsView, name: string): number {
  const configured = cfg.config?.[name]?.max_result_chars ?? cfg.max_result_chars;
  const ceiling = resultCeilings.getStore();
  if (ceiling === undefined) return configured;
  return configured === 0 ? ceiling.max : Math.min(configured, ceiling.max);
}

export function resultMeasure(): ResultMeasure {
  return resultCeilings.getStore()?.measure ?? "chars";
}

export function imageBytesCeiling(): number | undefined {
  return resultCeilings.getStore()?.imageBytes;
}

export function mediaFilesCeiling(): MediaFiles | undefined {
  return resultCeilings.getStore()?.media;
}

export function inlineImageBytesFor(cfg: ToolLimitsView, name: string): number {
  return cfg.config?.[name]?.max_inline_image_bytes ?? cfg.max_inline_image_bytes ?? DEFAULT_MAX_INLINE_IMAGE_BYTES;
}

export function timeoutFor(cfg: ToolLimitsView, name: string): number | undefined {
  const resolved = cfg.config?.[name]?.timeout_ms ?? cfg.timeout_ms;
  return resolved > 0 ? resolved : undefined;
}

export interface ToolResultWindow {
  output: string;
  truncated: boolean;
  originalChars: number;
  headChars: number;
  tailChars: number;
}

const HEAD_SHARE = 0.6;

function lineBreakBefore(chars: readonly string[], end: number): number {
  for (let at = end; at > end / 2; at -= 1) if (chars[at - 1] === "\n") return at;
  return end;
}

function lineBreakAfter(chars: readonly string[], start: number): number {
  const limit = start + (chars.length - start) / 2;
  for (let at = start; at < limit; at += 1) if (chars[at - 1] === "\n") return at;
  return start;
}

function count(n: number): string {
  return n.toLocaleString("en-US");
}

function fitting(chars: readonly string[], budget: number, measure: ResultMeasure): number {
  let used = 0;
  return chars.findIndex((char) => {
    used += measuredSize(char, measure);
    return used > budget;
  });
}

export function windowToolResult(texts: Texts, output: string, maxChars: number, measure: ResultMeasure = "chars"): ToolResultWindow {
  const chars = Array.from(output);
  if (maxChars === 0 || measuredSize(output, measure) <= maxChars) {
    return {
      output,
      truncated: false,
      originalChars: chars.length,
      headChars: chars.length,
      tailChars: 0,
    };
  }

  const headBudget = Math.max(1, Math.ceil(maxChars * HEAD_SHARE));
  const tailBudget = maxChars - headBudget;
  const headChars = lineBreakBefore(chars, fitting(chars, headBudget, measure));
  const tailStart = lineBreakAfter(chars, chars.length - fitting(chars.toReversed(), tailBudget, measure));
  const tailChars = chars.length - tailStart;
  const elided = chars.slice(headChars, tailStart);
  const wholeLines = chars[headChars - 1] === "\n" && (tailChars === 0 || chars[tailStart - 1] === "\n");
  const lines = elided.filter((char) => char === "\n").length;
  const marker = texts.render("result_cut", {
    tail: tailChars > 0 ? count(tailChars) : undefined,
    left_out: count(elided.length),
    total: count(chars.length),
    lines: wholeLines ? `${count(lines)} line${lines === 1 ? "" : "s"}` : undefined,
    head: count(headChars),
  });
  const head = chars.slice(0, headChars).join("").replace(/\n$/, "");
  const tail = chars.slice(tailStart).join("");
  const parts = [head, marker, ...(tailChars > 0 ? [tail] : [])].filter((part) => part !== undefined);

  return {
    output: parts.join("\n\n"),
    truncated: true,
    originalChars: chars.length,
    headChars,
    tailChars,
  };
}


const CANCEL_GRACE_MS = 2_000;

const STILL_RUNNING = Symbol("still running");

type Settled = { readonly ok: unknown } | { readonly err: unknown };

function settled(work: Promise<unknown>): Promise<Settled> {
  return work.then(
    (ok) => ({ ok }),
    (err: unknown) => ({ err }),
  );
}

async function waitFor(
  work: Promise<Settled>,
  ms: number,
): Promise<Settled | typeof STILL_RUNNING> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<typeof STILL_RUNNING>((resolve) => {
    timer = setTimeout(() => resolve(STILL_RUNNING), ms);
  });
  try {
    return await Promise.race([work, expiry]);
  } finally {
    clearTimeout(timer);
  }
}

function unwrap(outcome: Settled): unknown {
  if ("err" in outcome) throw outcome.err;
  return outcome.ok;
}

function drain(work: Promise<Settled>, name: string): void {
  void work.then((late) => {
    shoreLog.warn(
      "err" in late
        ? `Tool that outran its deadline has finally stopped: ${name}: ${String(late.err)}`
        : `Tool that outran its deadline finished after shore stopped waiting for it, ` +
          `so its work took effect: ${name}`,
    );
  });
}

export async function dispatchWithinDeadline(
  name: string,
  input: unknown,
  ctx: ToolContext,
  deadlineMs: number | undefined,
): Promise<unknown> {
  if (deadlineMs === undefined) return await dispatchTool(name, input, ctx);

  const controller = new AbortController();
  const signal =
    ctx.signal === undefined
      ? controller.signal
      : AbortSignal.any([ctx.signal, controller.signal]);

  let output: ProcessStreams | undefined;
  const work = settled(dispatchTool(name, input, { ...ctx, signal, stoppedOutput: (streams) => { output = streams; } }));

  const onTime = await waitFor(work, deadlineMs);
  if (onTime !== STILL_RUNNING) return unwrap(onTime);

  shoreLog.warn(`Tool exceeded its deadline; asking it to stop: ${name}`);
  controller.abort();

  const seconds = Math.floor(deadlineMs / 1000);
  const stopping = await waitFor(work, CANCEL_GRACE_MS);
  if (stopping === STILL_RUNNING) {
    shoreLog.warn(
      `Tool did not confirm it stopped within ${String(CANCEL_GRACE_MS)}ms; ` +
        `reporting an unconfirmed timeout: ${name}`,
    );
    drain(work, name);
    throw new ToolTimedOut(seconds, false);
  }
  if ("ok" in stopping) {
    shoreLog.warn(`Tool finished as it was being cancelled; keeping its result: ${name}`);
    return stopping.ok;
  }
  if (stopping.err instanceof McpCancelled && !stopping.err.repeatable) {
    shoreLog.warn(
      `Tool was asked to stop but MCP cannot confirm that it did; ` +
        `reporting an unconfirmed timeout: ${name}`,
    );
    throw new ToolTimedOut(seconds, false);
  }
  throw new ToolTimedOut(seconds, true, output);
}

export { InvalidArgs, NotImplemented };
