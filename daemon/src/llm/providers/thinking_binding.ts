import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessage, BetaThinkingBlockBinding } from "@anthropic-ai/sdk/resources/beta/messages";
import type { Message, MessageCreateParams, RawMessageStreamEvent } from "@anthropic-ai/sdk/resources/messages";

import { MAIN_THREAD } from "../../config/dirs.ts";
import { shoreLog } from "../../log.ts";
import { recordExtraThinkingDrops } from "../replay.ts";
import type { SidecarRequest } from "../types.ts";
import { SESSION_KEY_SEPARATOR, sessionKey } from "./agent_sessions.ts";

const BOUND_ELSEWHERE = "The block is bound to a different conversation";
const DROP_INVALID: BetaThinkingBlockBinding = { prefix_mismatch_behavior: "drop_block" };
const BINDING_BETA = "thinking-binding-controls-2026-08-01";

const mismatched = new Set<string>();

function conversationOf(req: SidecarRequest): string | undefined {
  const context = req.context;
  if (context === undefined) return undefined;
  return [sessionKey(context.character, context.ledger ?? "", context.thread ?? MAIN_THREAD), req.model].join(SESSION_KEY_SEPARATOR);
}

function droppingInvalid<P extends MessageCreateParams>(req: SidecarRequest, params: P): [params: P, betas: readonly string[]] {
  const thinking = params.thinking ?? { type: "adaptive" };
  if (thinking.type === "adaptive" || thinking.type === "enabled") return [{ ...params, thinking: { ...thinking, block_binding: DROP_INVALID } }, [BINDING_BETA]];
  let dropped = 0;
  const messages = params.messages.map((message) => {
    if (typeof message.content === "string") return message;
    const content = message.content.filter((block) => block.type !== "thinking" && block.type !== "redacted_thinking");
    dropped += message.content.length - content.length;
    return { ...message, content };
  }).filter((message) => message.content.length > 0);
  recordExtraThinkingDrops(req, dropped);
  return [{ ...params, messages }, []];
}

export async function withValidThinking<P extends MessageCreateParams, T>(
  req: SidecarRequest,
  params: P,
  send: (params: P, betas: readonly string[]) => Promise<T>,
): Promise<T> {
  const conversation = conversationOf(req);
  if (conversation === undefined || !mismatched.has(conversation)) {
    try {
      return await send(params, []);
    } catch (error) {
      if (!(error instanceof Anthropic.BadRequestError) || !error.message.includes(BOUND_ELSEWHERE)) throw error;
      if (conversation !== undefined) mismatched.add(conversation);
      shoreLog.warn(`shore: the conversation before some earlier thinking changed, so ${req.model} no longer accepts that thinking; sending again without it: ${error.message}`);
    }
  }
  return await send(...droppingInvalid(req, params));
}

export function refusedThinking(message: Message): number {
  const changes = (message as Partial<Pick<BetaMessage, "input_transformations">>).input_transformations ?? [];
  return new Set(changes.flatMap((change) => change.type === "thinking_dropped" ? [change.path] : [])).size;
}

export function recordRefusedThinking(req: SidecarRequest, message: Message): void {
  recordExtraThinkingDrops(req, refusedThinking(message));
}

export async function* recordingRefusedThinking(
  req: SidecarRequest,
  events: AsyncIterable<RawMessageStreamEvent>,
): AsyncIterable<RawMessageStreamEvent> {
  for await (const event of events) {
    if (event.type === "message_start") recordRefusedThinking(req, event.message);
    yield event;
  }
}
