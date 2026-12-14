import { resolveDisplayName } from "../../config/app.ts";
import type { LoadedConfig } from "../../config/loader.ts";
import { threadRequest, type RebuildDeps } from "../../cache/rebuild.ts";
import type { ContentBlock, Message } from "../../engine/types.ts";
import { ASIDE_CALL_TYPE, ASIDE_TOOL_ROUNDS, refusingTools } from "../../llm/aside.ts";
import { describeError } from "../../llm/errors.ts";
import type { GenerationOptions, KeySource } from "../../llm/generate.ts";
import type { GenerateResponse, SidecarRequest, WireMessage } from "../../llm/types.ts";
import { Texts } from "../../texts/texts.ts";
import { labelFromReply } from "./label.ts";
import { CompactionError } from "./types.ts";

const TOOLS_REFUSED = "No tools run while this conversation is being compacted. Write the handover.";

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
  if (built === undefined) throw CompactionError.noHandover("no chat model is set for this thread");
  const request: SidecarRequest = {
    ...built.request,
    messages: withInstruction(built.request.messages, handoverInstruction(config, ask)),
    max_tool_rounds: ASIDE_TOOL_ROUNDS,
    context: { character: ask.character, thread: ask.thread, call_type: ASIDE_CALL_TYPE, thinking_enabled: false },
  };
  return await deps.generate(request, { providerKey: built.resolved.providerKey, apiKeyEnv: built.resolved.apiKeyEnv }, ask.character, {
    ...(ask.signal === undefined ? {} : { signal: ask.signal }),
    tools: refusingTools(TOOLS_REFUSED),
  });
}

export async function writeHandover(config: LoadedConfig, deps: HandoverDeps, ask: HandoverAsk): Promise<Handover> {
  let reply: GenerateResponse;
  try {
    reply = await replyTo(config, deps, ask);
  } catch (error) {
    throw error instanceof CompactionError ? error : CompactionError.noHandover(describeError(error), error);
  }
  if (reply.finish_reason === "refusal") throw CompactionError.noHandover("the model declined to write it");
  if (reply.finish_reason === "max_tokens" || reply.finish_reason === "length") throw CompactionError.noHandover("the reply was cut off at the model's output limit");
  const handover = handoverFromReply(reply.content_blocks);
  if (handover === undefined) throw CompactionError.noHandover("the model's reply was empty");
  return handover;
}
