import { resolveDisplayName } from "../../config/app.ts";
import type { LoadedConfig } from "../../config/loader.ts";
import { threadRequest, type RebuildDeps } from "../../cache/rebuild.ts";
import type { ContentBlock, Message } from "../../engine/types.ts";
import type { ToolTurn } from "../../handler/generation.ts";
import { buildToolContext, type ToolContextDeps } from "../../handler/tool_context.ts";
import { ASIDE_CALL_TYPE } from "../../llm/aside.ts";
import { describeError } from "../../llm/errors.ts";
import type { GenerationOptions, KeySource } from "../../llm/generate.ts";
import { imageLimitsFor } from "../../llm/prepare_images.ts";
import type { GenerateResponse, SidecarRequest, WireMessage } from "../../llm/types.ts";
import { stopExplanation } from "../../llm/types.ts";
import { Texts } from "../../texts/texts.ts";
import { toolLimitsFrom } from "../../tools/dispatch.ts";
import { toolPhase } from "../../tools/execute.ts";
import { schemasFrom } from "../../tools/validate.ts";
import { labelFromReply } from "./label.ts";
import { CompactionError } from "./types.ts";

export interface Handover {
  text: string;
  label?: string;
}

export interface HandoverDeps extends Pick<RebuildDeps, "env" | "mcpRegistry" | "timeZone"> {
  generate: (
    request: SidecarRequest,
    model: KeySource,
    character: string,
    options: Pick<GenerationOptions, "signal" | "tools">,
  ) => Promise<GenerateResponse>;
  tools?: (character: string, turn: ToolTurn) => ToolContextDeps;
}

export interface HandoverAsk {
  character: string;
  thread: string;
  messages: readonly Message[];
  keepTurns: number;
  focus?: string | undefined;
  signal?: AbortSignal | undefined;
}

export function handoverInstruction(config: LoadedConfig, ask: Pick<HandoverAsk, "character" | "keepTurns" | "focus">): string {
  return Texts.of(config).always("handover", {
    char: ask.character,
    user: resolveDisplayName(config.app.chat),
    keep: ask.keepTurns === 0 ? undefined : String(ask.keepTurns),
    one: ask.keepTurns === 1 ? "yes" : undefined,
    focus: ask.focus,
    label: config.app.compaction.label_segments ? "yes" : undefined,
  }).trim();
}

export function withInstruction(messages: readonly WireMessage[], instruction: string): WireMessage[] {
  const block: ContentBlock = { type: "text", text: instruction };
  const last = messages.at(-1);
  if (last?.role !== "user") return [...messages, { role: "user", content: [block] }];
  return [...messages.slice(0, -1), { ...last, content: [...last.content, block] }];
}

function between(reply: string, tag: string): string | undefined {
  const open = `<${tag}>`;
  const start = reply.indexOf(open);
  if (start === -1) return undefined;
  const from = start + open.length;
  const end = reply.lastIndexOf(`</${tag}>`);
  return reply.slice(from, end < from ? undefined : end).trim();
}

export function handoverFromReply(blocks: readonly ContentBlock[]): Handover | undefined {
  const reply = blocks.slice(blocks.findLastIndex((block) => block.type === "tool_use" || block.type === "tool_result") + 1)
    .flatMap((block) => block.type === "text" ? [block.text] : []).join("\n").trim();
  const text = between(reply, "handover") ?? reply;
  if (text === "") return undefined;
  const label = labelFromReply(between(reply, "label") ?? "");
  return { text, ...(label === undefined ? {} : { label }) };
}

async function replyTo(config: LoadedConfig, deps: HandoverDeps, ask: HandoverAsk): Promise<GenerateResponse> {
  const built = await threadRequest(ask.character, ask.thread, config, [...ask.messages], deps, true);
  if (built === undefined) throw CompactionError.noHandover("no chat model configured for this thread");
  const signal = ask.signal ?? new AbortController().signal;
  const now = () => new Date().toISOString();
  const newMessageId = () => crypto.randomUUID();
  const toolCtx = (built.request.tools ?? []).length > 0
    ? await buildToolContext(config, config.dirs.data, ask.character, {
        ...deps.tools?.(ask.character, {
          thread: ask.thread,
          send: () => {},
          now,
          newMessageId,
          signal,
        }),
        signal,
        thread: ask.thread,
      })
    : undefined;
  const request: SidecarRequest = {
    ...built.request,
    messages: withInstruction(built.request.messages, handoverInstruction(config, ask)),
    ...(toolCtx !== undefined && built.resolved.maxToolRounds !== undefined
      ? { max_tool_rounds: built.resolved.maxToolRounds }
      : {}),
    context: { character: ask.character, thread: ask.thread, call_type: ASIDE_CALL_TYPE, thinking_enabled: false },
  };
  const tools = toolCtx === undefined
    ? undefined
    : toolPhase({
        sendDirect: () => {},
        ctx: toolCtx,
        limits: toolLimitsFrom(config.app.tools),
        imageLimits: imageLimitsFor(request.sdk, request.model),
        media: request.media,
        now,
        newMessageId,
        schemas: schemasFrom(request.tools),
      });
  return await deps.generate(request, { providerKey: built.resolved.providerKey, apiKeyEnv: built.resolved.apiKeyEnv }, ask.character, {
    ...(ask.signal === undefined ? {} : { signal: ask.signal }),
    ...(tools === undefined ? {} : { tools }),
  });
}

export async function writeHandover(config: LoadedConfig, deps: HandoverDeps, ask: HandoverAsk): Promise<Handover> {
  let reply: GenerateResponse;
  try {
    reply = await replyTo(config, deps, ask);
  } catch (error) {
    throw error instanceof CompactionError ? error : CompactionError.noHandover(describeError(error), error);
  }
  if (reply.finish_reason === "refusal") {
    const explanation = stopExplanation(reply.stop_details);
    throw CompactionError.noHandover(`model refused the request${explanation === undefined ? "" : `: ${explanation}`}`);
  }
  if (reply.finish_reason === "max_tokens" || reply.finish_reason === "length") throw CompactionError.noHandover("handover was truncated at the output token limit");
  const handover = handoverFromReply(reply.content_blocks);
  if (handover === undefined) throw CompactionError.noHandover("model returned an empty response");
  return handover;
}
