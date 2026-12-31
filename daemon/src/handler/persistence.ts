import { shoreLog } from "../log.ts";

import type { ServerMessage } from "../protocol/server.ts";
import type { ContentBlock, Message, MessageOrigin, Role, UnfinishedCall } from "../engine/types.ts";
import { MAIN_THREAD } from "../config/dirs.ts";
import { pictureText } from "../engine/embeds.ts";
import { deriveContentFromBlocks, MessageStore } from "../engine/message_store.ts";
import type { PendingAlt } from "../engine/message_store.ts";
import { embedImageData } from "../engine/wire_images.ts";
import { mergeToolLoopMessages } from "../engine/merge.ts";
import type { UsageBudgetWarningEvent } from "../ledger/budget.ts";
import type { PlanCall, PlanLimitWarningEvent } from "../ledger/plan_limits.ts";
import type { StreamResult } from "../llm/stream.ts";
import type { WireMessage } from "../llm/types.ts";
import type { KeepaliveArming } from "../cache/last_request.ts";
import { cachedPrefixTokens } from "../cache/keepalive.ts";
import type { NotificationService } from "../notifications.ts";
import { firstSentPicture, sendPictures, textsOf, type PictureSender } from "./pictures.ts";

export interface CompletedResponseMessage {
  role: Role;
  content_blocks: ContentBlock[];
  cut_off?: UnfinishedCall[];
}

export interface PersistEngine {
  readonly thread?: string;
  appendMessage(msg: Message): Promise<void>;
  replaceAfterLastUserTurn(newMessages: Message[]): Promise<number>;
  replaceFrom(msgId: string, newMessages: Message[]): Promise<void>;
  currentRevision(): number;
}

interface PersistAutonomy {
  notifyLastRequest(character: string, request: WireRequest, keepalive: KeepaliveArming, thread?: string): void;
}

export interface WireRequest {
  model: string;
  provider_key?: string;
  messages: WireMessage[];
  rid?: string;
}

export interface PersistContext {
  emitEvent: (message: ServerMessage) => void;
  sendDirect: (message: ServerMessage) => void;
  autonomy: PersistAutonomy;
  notifier: NotificationService;
  newlyCrossedUsageBudgetWarnings: (character: string) => Promise<UsageBudgetWarningEvent[]>;
  newlyCrossedPlanLimitWarnings: (character: string, call: PlanCall) => Promise<PlanLimitWarningEvent[]>;
  now: () => string;
  newMessageId: () => string;
}

export interface PersistParams {
  charName: string;
  resolvedProviderKey: string;
  plan?: PlanCall | undefined;
  result: StreamResult;
  request: WireRequest;
  keepaliveIntervalMs: number | undefined;
  keepalivePings?: number | undefined;
  toolIntermediateMessages: Message[];
  keptFrom?: string | undefined;
  wake?: boolean;
  regenAlt?: PendingAlt;
  pictures?: PictureSender;
  attempt?: string;
}

export async function persistAndNotify(
  ctx: PersistContext,
  engine: PersistEngine,
  params: PersistParams,
): Promise<void> {
  const { charName, result, request, resolvedProviderKey } = params;

  const completedMessages = completedResponseMessages(result);

  const mintingProvider = request.provider_key ?? resolvedProviderKey;
  const mintingModel = result.model === "" ? request.model : result.model;

  const responseMessages = completedMessages.map((m) =>
    messageFromResponse(ctx, m, mintingProvider, mintingModel),
  );
  const responseEventIds = responseMessages
    .filter((msg) => msg.role === "assistant")
    .map((msg) => msg.msg_id);

  const generatedMessages = [
    ...params.toolIntermediateMessages.map((m) =>
      stampProvenance(m, mintingProvider, mintingModel),
    ),
    ...responseMessages,
  ];
  if (params.attempt !== undefined) for (const message of generatedMessages) if (message.role === "assistant") message.attempt = params.attempt;
  if (params.pictures !== undefined) await attachSentPictures(generatedMessages, params.pictures);
  const sentImages = generatedMessages.flatMap((message) => message.images);
  const lastWords = generatedMessages.flatMap((message) => message.role === "assistant" ? [deriveContentFromBlocks(message.content_blocks, false)] : []).findLast((words) => words !== "") ?? "";
  const displayMessages = new Map(mergeToolLoopMessages(generatedMessages).map((message) => [message.msg_id, message]));
  for (const message of responseMessages) {
    message.images = displayMessages.get(message.msg_id)?.images ?? message.images;
  }
  await applyGeneratedMessagesToEngine(engine, generatedMessages, {
    regenAlt: params.regenAlt,
    responseEventIds,
    emitEvent: ctx.emitEvent,
    charName,
    keptFrom: params.keptFrom,
  });
  if (params.wake !== true) {
    ctx.autonomy.notifyLastRequest(charName, lastRequestWithResponse({ ...request, messages: request.messages.filter((message) => message.attempt_only !== true) }, completedMessages), {
      intervalMs: params.keepaliveIntervalMs,
      pings: params.keepalivePings,
      cachedTokens: cachedPrefixTokens(result.context_usage ?? result.usage),
    }, engine.thread);
    ctx.notifier.notifyUnread(["message_complete"], { character: charName, thread: engine.thread ?? MAIN_THREAD, body: pictureText(lastWords, sentImages), picture: firstSentPicture(sentImages) });
  }
  await emitUsageBudgetWarnings(ctx, charName, request.rid);
  if (params.plan !== undefined) {
    const warned = emitPlanLimitWarnings(ctx, charName, params.plan, request.rid);
    if (params.plan.sdk !== "agy") await warned;
  }
}

async function attachSentPictures(messages: Message[], sender: PictureSender): Promise<void> {
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    message.images = [...message.images, ...await sendPictures(textsOf(message.content_blocks), sender)];
  }
}

export function lastRequestWithResponse(
  request: WireRequest,
  completedMessages: CompletedResponseMessage[],
): WireRequest {
  const full: WireRequest = { ...request, messages: [...request.messages] };
  appendResponseMessagesToRequest(full, completedMessages);
  return full;
}

export async function applyGeneratedMessagesToEngine(
  engine: PersistEngine,
  generatedMessages: Message[],
  options: {
    regenAlt: PendingAlt | undefined;
    responseEventIds: string[];
    emitEvent: (message: ServerMessage) => void;
    charName: string;
    keptFrom?: string | undefined;
  },
): Promise<void> {
  const { regenAlt, responseEventIds, emitEvent, charName, keptFrom } = options;

  if (regenAlt !== undefined || keptFrom !== undefined) {
    if (regenAlt !== undefined) {
      MessageStore.attachGeneratedAlt(generatedMessages, regenAlt.alternatives);
    }
    const eventMessages = generatedMessages
      .filter((msg) => responseEventIds.includes(msg.msg_id))
      .map((msg) => structuredClone(msg));
    if (regenAlt === undefined && keptFrom !== undefined) await engine.replaceFrom(keptFrom, generatedMessages);
    else await engine.replaceAfterLastUserTurn(generatedMessages);
    const revision = engine.currentRevision();
    for (const msg of eventMessages) {
      emitNewMessageEvent(emitEvent, charName, "assistant_reply", revision, msg, engine.thread);
    }
    return;
  }

  for (const msg of generatedMessages) {
    const shouldEmit = responseEventIds.includes(msg.msg_id);
    const emitted = shouldEmit ? structuredClone(msg) : undefined;
    await engine.appendMessage(msg);
    if (emitted !== undefined) {
      emitNewMessageEvent(emitEvent, charName, "assistant_reply", engine.currentRevision(), emitted, engine.thread);
    }
  }
}

async function emitUsageBudgetWarnings(
  ctx: PersistContext,
  charName: string,
  rid: string | undefined,
): Promise<void> {
  let warnings: UsageBudgetWarningEvent[];
  try {
    warnings = await ctx.newlyCrossedUsageBudgetWarnings(charName);
  } catch (e) {
    shoreLog.warn(`shore: usage budget warning check failed: ${String(e)}`);
    return;
  }

  for (const warning of warnings) {
    ctx.sendDirect({
      type: "usage_warning",
      rid: rid ?? null,
      budget: warning.budget,
      message: warning.message,
      current_cost: warning.current_cost,
      cost_limit: warning.cost_limit,
      percent_used: warning.percent_used,
      crossed_warn_at: warning.crossed_warn_at,
      period: warning.period,
      period_start: warning.period_start,
      reset_at: warning.reset_at,
      reset_at_display: warning.reset_at_display,
      scope: warning.scope === "budget" ? null : warning.scope,
    });
    ctx.notifier.notify(charName, "usage_warning", "Shore usage warning", warning.message);
  }
}

async function emitPlanLimitWarnings(
  ctx: PersistContext,
  charName: string,
  call: PlanCall,
  rid: string | undefined,
): Promise<void> {
  let warnings: PlanLimitWarningEvent[];
  try {
    warnings = await ctx.newlyCrossedPlanLimitWarnings(charName, call);
  } catch (e) {
    shoreLog.warn(`shore: plan limit warning check failed: ${String(e)}`);
    return;
  }

  for (const warning of warnings) {
    ctx.sendDirect({ type: "plan_limit_warning", rid: rid ?? null, ...warning });
    ctx.notifier.notify(charName, "usage_warning", "Shore usage warning", warning.message);
  }
}

export function emitNewMessageEvent(
  emitEvent: (message: ServerMessage) => void,
  character: string,
  origin: MessageOrigin,
  revision: number,
  msg: Message,
  thread = "main",
  rid: string | null = null,
): void {
  const wireMsg: Message = { ...msg, origin };
  embedImageData(wireMsg.images);
  emitEvent({
    type: "new_message",
    revision,
    character,
    thread,
    ...(rid === null ? {} : { rid }),
    ...wireMsg,
  });
}

function stampProvenance(message: Message, providerKey: string, model: string): Message {
  if (message.role !== "assistant") return message;
  return {
    ...message,
    provider_key: providerKey,
    ...(model === "" ? {} : { model }),
  };
}

export function messageFromResponse(
  ctx: Pick<PersistContext, "now" | "newMessageId">,
  responseMsg: CompletedResponseMessage,
  providerKey: string,
  model: string,
): Message {
  return {
    msg_id: ctx.newMessageId(),
    role: responseMsg.role,
    content: deriveContentFromBlocks(responseMsg.content_blocks, true),
    images: [],
    content_blocks: responseMsg.content_blocks,
    alternatives: [],
    timestamp: ctx.now(),
    provider_key: providerKey,
    ...(model === "" ? {} : { model }),
    ...(responseMsg.cut_off === undefined ? {} : { cut_off: responseMsg.cut_off }),
  };
}

export function completedResponseMessages(result: StreamResult): CompletedResponseMessage[] {
  const contentBlocks = contentBlocksForResult(result);
  if (contentBlocks.length === 0 && result.cut_off === undefined) return [];
  return [{ role: "assistant", content_blocks: contentBlocks, ...(result.cut_off === undefined ? {} : { cut_off: result.cut_off }) }];
}

export function contentBlocksForResult(result: StreamResult): ContentBlock[] {
  if (result.content_blocks.length === 0 && result.cut_off === undefined && result.content !== "") {
    return [{ type: "text", text: result.content }];
  }
  return result.content_blocks;
}

export function appendResponseMessagesToRequest(
  request: WireRequest,
  responseMessages: CompletedResponseMessage[],
): void {
  for (const message of responseMessages) {
    if (message.content_blocks.length === 0) continue;
    const turn: WireMessage = {
      role: message.role,
      content: message.content_blocks,
      model: request.model,
    };
    if (request.provider_key !== undefined) turn.provider_key = request.provider_key;
    request.messages.push(turn);
  }
}
