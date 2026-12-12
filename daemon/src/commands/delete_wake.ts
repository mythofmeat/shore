import { forgetWakeEvents } from "../autonomy/wake_log.ts";
import { forgetWake } from "../autonomy/wake_record.ts";
import type { ConversationEngine } from "../engine/conversation.ts";
import { withConversation } from "../engine/lifecycle.ts";
import { mergeToolLoopMessages } from "../engine/merge.ts";
import { isToolResultOnly } from "../engine/message_store.ts";
import { isWakeOpener } from "../engine/threads.ts";
import type { Message } from "../engine/types.ts";
import { shoreLog } from "../log.ts";
import type { OperationInput, OperationResult } from "../operations/types.ts";
import type { WakeThreadDeleted } from "../protocol/operations.ts";
import type { Texts } from "../texts/texts.ts";
import type { WorkspaceTurns } from "../tools/workspace_turns.ts";
import { resolveRef, rewindDeleted } from "./conversation.ts";
import { engineError, invalidRequest, notFound } from "./errors.ts";

export interface WakeDeleteContext {
  engine: ConversationEngine;
  characterDir: string;
  wakes: string | undefined;
  feeds?: readonly string[];
  threads: readonly string[];
  archived: readonly string[];
  engineFor: (thread: string) => Promise<ConversationEngine>;
  texts: Texts;
  turns?: WorkspaceTurns;
}

function startsTurn(message: Message): boolean {
  return message.role === "user" && !isToolResultOnly(message);
}

function openerAt(messages: readonly Message[], at: string): number {
  return messages.findIndex((message) => isWakeOpener(message) && message.timestamp === at);
}

function sentBy(messages: readonly Message[], at: string): Message[] {
  return messages.filter((message) => message.wake?.at === at);
}

function wakeMessages(messages: readonly Message[], opener: number): Message[] {
  const tag = messages[opener]?.wake;
  if (tag !== undefined) return messages.filter((message) => message.wake?.at === tag.at);
  const end = messages.findIndex((message, index) => index > opener && startsTurn(message));
  return messages.slice(opener, end === -1 ? undefined : end);
}

function ranInOneOf(ctx: WakeDeleteContext, opener: Message): readonly string[] {
  if (opener.wake !== undefined) return [opener.wake.thread];
  const named = [...ctx.threads, ...ctx.archived].filter((thread) => opener.content.startsWith(ctx.texts.always("wake_opener_kept", { thread })));
  return named.length === 0 ? ctx.threads : named;
}

async function openThread(ctx: WakeDeleteContext, thread: string): Promise<ConversationEngine | undefined> {
  try {
    return await ctx.engineFor(thread);
  } catch (error) {
    shoreLog.warn(`shore: a wake being deleted wasn't looked for in "${thread}", which couldn't be opened: ${String(error)}`);
    return undefined;
  }
}

async function ranIn(ctx: WakeDeleteContext, opener: Message): Promise<ConversationEngine | string | undefined> {
  for (const thread of ranInOneOf(ctx, opener)) {
    if (thread === ctx.wakes) continue;
    if (ctx.archived.includes(thread)) return thread;
    const engine = await openThread(ctx, thread);
    if (engine !== undefined && (openerAt(engine.messages(), opener.timestamp) !== -1 || sentBy(engine.messages(), opener.timestamp).length > 0)) return engine;
  }
  return undefined;
}

async function openerKept(ctx: WakeDeleteContext, tag: Message["wake"]): Promise<Message | undefined> {
  if (tag === undefined) return undefined;
  const engine = ctx.wakes === undefined ? undefined : await openThread(ctx, ctx.wakes);
  return engine?.messages().find((message) => isWakeOpener(message) && message.timestamp === tag.at);
}

async function openKnown(ctx: WakeDeleteContext, thread: string | undefined): Promise<ConversationEngine | undefined> {
  const known = ctx.threads.find((each) => each === thread);
  return known === undefined ? undefined : await openThread(ctx, known);
}

function openedFor(thread: ConversationEngine, kept: ConversationEngine | undefined): number[] {
  const elsewhere = (kept?.messages() ?? []).filter((message) => message.wake?.thread === thread.thread);
  return [...thread.messages(), ...elsewhere].filter(isWakeOpener).map((message) => Date.parse(message.timestamp));
}

async function keptIn(ctx: WakeDeleteContext, opener: Message): Promise<ConversationEngine | undefined> {
  if (ctx.wakes === undefined || (opener.wake !== undefined && opener.wake.thread !== ctx.engine.thread)) return undefined;
  const engine = await openThread(ctx, ctx.wakes);
  return engine === undefined || openerAt(engine.messages(), opener.timestamp) === -1 ? undefined : engine;
}

async function removeWake(ctx: WakeDeleteContext, engine: ConversationEngine, at: string): Promise<WakeThreadDeleted> {
  return await withConversation(engine.conversationDir, ctx.feeds?.includes(engine.thread) === true ? "update" : "rewrite", async () => {
    const before = [...engine.messages()];
    const opener = openerAt(before, at);
    const deleted = (opener === -1 ? sentBy(before, at) : wakeMessages(before, opener)).map((message) => message.msg_id);
    if (deleted.length === 0) return { thread: engine.thread, deleted: [] };
    try {
      await engine.deleteMessages(deleted);
    } catch (e) {
      throw engineError(e);
    }
    const workspace = ctx.turns === undefined ? undefined : await rewindDeleted(engine, ctx.turns, before, new Set(deleted));
    return workspace === undefined ? { thread: engine.thread, deleted } : { thread: engine.thread, deleted, workspace };
  });
}

export async function deleteWake(ctx: WakeDeleteContext, args: OperationInput<"delete_wake">): Promise<OperationResult<"delete_wake">> {
  const messages = ctx.engine.messages();
  const msgId = resolveRef(mergeToolLoopMessages([...messages]), args.ref);
  const chosen = messages.findIndex((message) => message.msg_id === msgId);
  if (chosen === -1) throw notFound(`message not found: ${msgId}`);
  const start = messages.findLastIndex((message, index) => index <= chosen && startsTurn(message));
  const turn = messages[start];
  const opener = turn !== undefined && isWakeOpener(turn) ? turn : await openerKept(ctx, messages[chosen]?.wake);
  if (opener === undefined) throw invalidRequest(`message ${msgId} is not part of a wake`);
  const here = ctx.engine.thread === ctx.wakes;
  const ran = here ? await ranIn(ctx, opener) : ctx.engine;
  const kept = here ? ctx.engine : await keptIn(ctx, opener);
  const ranThread = opener.wake?.thread ?? (typeof ran === "string" ? ran : ran?.thread);
  if (ranThread !== undefined && (here || ranThread === ctx.engine.thread)) forgetWakeEvents(ctx.characterDir, { thread: ranThread, at: opener.timestamp });
  const threads: WakeThreadDeleted[] = [];
  if (ran !== undefined && typeof ran !== "string") threads.push(await removeWake(ctx, ran, opener.timestamp));
  if (kept !== undefined) threads.push(await removeWake(ctx, kept, opener.timestamp));
  const forget = typeof ran === "string" ? undefined : ran ?? await openKnown(ctx, ranThread);
  if (forget !== undefined) forgetWake(ctx.characterDir, forget.thread, Date.parse(opener.timestamp), openedFor(forget, kept));
  return typeof ran === "string" ? { threads, archived: ran } : { threads };
}
