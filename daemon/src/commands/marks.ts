import { markTagList, type MarksConfig } from "../config/app.ts";
import type { ConversationEngine } from "../engine/conversation.ts";
import { askedFor, locatePhrase, marksOf, removeMark, setMark, type AttemptScope, type Mark, type Reply } from "../engine/marks.ts";
import { mergeToolLoopMessages } from "../engine/merge.ts";
import { checkTags } from "../handler/attempts.ts";
import type { OperationInput, OperationResult } from "../operations/types.ts";
import type { MarkView } from "../protocol/operations.ts";
import { invalidRequest, notFound } from "./errors.ts";
import { resolveRef } from "./conversation.ts";

export const MAX_MARK_REASON_CHARS = 4000;

export interface MarkContext {
  engine: ConversationEngine;
  data: string;
  marks: MarksConfig;
  now: () => string;
}

interface Target {
  reply: Reply;
  index: number;
}

function scopeOf(context: MarkContext): AttemptScope {
  return { data: context.data, character: context.engine.characterName, thread: context.engine.thread };
}

function replyAt(engine: ConversationEngine, reference: string | null | undefined): Reply {
  const merged = mergeToolLoopMessages([...engine.messages()]);
  const latest = reference === undefined || reference === null || reference === "last" || reference === "latest";
  const msgId = latest ? merged.findLast((message) => message.role === "assistant")?.msg_id : resolveRef(merged, reference);
  const found = msgId === undefined ? undefined : engine.reply(msgId);
  if (found === undefined) throw notFound(latest ? "No assistant reply found to mark" : `Reply not found: ${reference} (only assistant replies can be marked)`);
  return found.reply;
}

function targetOf(engine: ConversationEngine, reference: string | null | undefined, position: number | null | undefined): Target {
  const reply = replyAt(engine, reference);
  if (position === undefined || position === null) return { reply, index: reply.attempts.findIndex((attempt) => attempt.shown) };
  if (position < 1 || position > reply.attempts.length) {
    throw invalidRequest(`Attempt ${String(position)} is out of range; this reply has ${String(reply.attempts.length)} attempt${reply.attempts.length === 1 ? "" : "s"}`);
  }
  return { reply, index: position - 1 };
}

function view(held: Mark): MarkView {
  return { kind: held.kind, phrase: held.phrase, reason: held.reason, tags: held.tags, at: held.at };
}

function phraseIn(target: Target, phrase: string | null | undefined): string | undefined {
  if (phrase === undefined || phrase === null) return undefined;
  const text = target.reply.attempts[target.index]?.text ?? "";
  const found = locatePhrase(text, phrase);
  if (found === undefined) throw invalidRequest(`Phrase ${JSON.stringify(phrase.trim())} not found in attempt ${String(target.index + 1)}`);
  return found;
}

function reasonOf(reason: string | null | undefined): string | undefined {
  const written = reason?.trim() ?? "";
  if (Array.from(written).length > MAX_MARK_REASON_CHARS) throw invalidRequest(`Reason exceeds maximum length of ${String(MAX_MARK_REASON_CHARS)} characters`);
  return written === "" ? undefined : written;
}

export async function mark(context: MarkContext, args: OperationInput<"mark">): Promise<OperationResult<"mark">> {
  const target = targetOf(context.engine, args.ref, args.position);
  const phrase = phraseIn(target, args.phrase);
  const reason = reasonOf(args.reason);
  const attempt = await context.engine.attemptOf(target.reply.msgId, target.index);
  const scope = scopeOf(context);
  const list = markTagList(args.kind);
  const held = (marksOf(scope, [attempt]).get(attempt) ?? []).find((each) => each.kind === args.kind && each.phrase === (phrase ?? null))?.tags ?? [];
  const tags = checkTags(args.tags ?? [], context.marks[list], list, held);
  const changed = setMark(scope, attempt, { kind: args.kind, phrase, reason, tags }, context.now());
  return changedResult(scope, target, attempt, phrase, changed);
}

export async function unmark(context: MarkContext, args: OperationInput<"unmark">): Promise<OperationResult<"unmark">> {
  const target = targetOf(context.engine, args.ref, args.position);
  const phrase = phraseIn(target, args.phrase);
  const held = target.reply.attempts[target.index]?.attempt;
  const scope = scopeOf(context);
  if (held === undefined) throw notFound(`Attempt ${String(target.index + 1)} has no marks`);
  const changed = removeMark(scope, held, phrase);
  if (!changed) throw notFound(phrase === undefined ? `Attempt ${String(target.index + 1)} has no reply-level mark` : `Attempt ${String(target.index + 1)} has no mark for ${JSON.stringify(phrase)}`);
  return changedResult(scope, target, held, phrase, changed);
}

function changedResult(scope: AttemptScope, target: Target, attempt: string, phrase: string | undefined, changed: boolean): OperationResult<"mark"> {
  return {
    ref: target.reply.msgId,
    position: target.index + 1,
    attempt,
    phrase: phrase ?? null,
    changed,
    marks: (marksOf(scope, [attempt]).get(attempt) ?? []).map(view),
  };
}

export function listMarks(context: MarkContext, args: OperationInput<"marks">): OperationResult<"marks"> {
  const refs = args.refs === undefined || args.refs === null ? [undefined] : typeof args.refs === "string" ? [args.refs] : args.refs;
  const scope = scopeOf(context);
  const replies = refs.flatMap((reference) => {
    try {
      return [replyAt(context.engine, reference)];
    } catch (e) {
      if (refs.length === 1) throw e;
      return [];
    }
  });
  const ids = replies.flatMap((reply) => reply.attempts.flatMap((attempt) => attempt.attempt ?? []));
  const marks = marksOf(scope, ids);
  const asked = askedFor(scope, ids);
  return {
    like_tags: [...context.marks.like_tags],
    dislike_tags: [...context.marks.dislike_tags],
    replies: replies.map((reply) => ({
      ref: reply.msgId,
      attempts: reply.attempts.map((attempt) => ({
        position: attempt.index + 1,
        shown: attempt.shown,
        attempt: attempt.attempt ?? null,
        asked: attempt.attempt === undefined ? null : asked.get(attempt.attempt) ?? null,
        marks: (attempt.attempt === undefined ? [] : marks.get(attempt.attempt) ?? []).map(view),
      })),
    })),
  };
}
