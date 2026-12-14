import type { MarkTagList } from "../config/app.ts";
import { mergeToolLoopMessages } from "../engine/merge.ts";
import { marksOf, newAttemptId, replyOf, setMark, type AttemptAsked, type AttemptScope, type Mark } from "../engine/marks.ts";
import type { Texts } from "../texts/texts.ts";
import type { Message } from "../engine/types.ts";
import type { WireMessage } from "../llm/types.ts";
import type { SentMessage } from "./wire_messages.ts";
import { required } from "../util/required.ts";
import type { RegenChoice } from "./router.ts";
import { CommandError } from "../commands/errors.ts";

export interface AttemptEngine {
  messagesAfterLastUserTurn(): readonly Message[];
  attemptOf(msgId: string, index: number): Promise<string>;
}

export interface AttemptPlan {
  attempt: string;
  asked: AttemptAsked;
  replaces?: string;
  note?: string;
}

export interface AttemptSettings {
  tags: readonly string[];
  user: string;
  now: string;
  texts: Texts;
}

export class NothingToReplaceError extends CommandError {
  constructor() {
    super("invalid_request", "There's no reply here to give a reason about. Regenerate without one, or write to the character instead.");
  }
}

export class UnknownTagError extends CommandError {
  constructor(tag: string, tags: readonly string[], list: MarkTagList) {
    const kind = list === "like_tags" ? "like" : "dislike";
    super("invalid_request", `${JSON.stringify(tag)} isn't one of your ${kind} tags: ${tags.length === 0 ? `marks.${list} in your config is empty` : `yours are ${tags.join(", ")}`}. Add it to marks.${list} to use it.`);
  }
}

export function checkTags(tags: readonly string[], configured: readonly string[], list: MarkTagList, held: readonly string[] = []): string[] {
  const unknown = tags.find((tag) => !configured.includes(tag) && !held.includes(tag));
  if (unknown !== undefined) throw new UnknownTagError(unknown, configured, list);
  return [...new Set(tags)];
}

export async function planAttempt(
  engine: AttemptEngine,
  scope: AttemptScope,
  choice: RegenChoice | undefined,
  settings: AttemptSettings,
): Promise<AttemptPlan> {
  const attempt = newAttemptId();
  const tail = mergeToolLoopMessages([...engine.messagesAfterLastUserTurn()]).findLast((message) => message.role === "assistant");
  if (choice?.kind === "with_reason" && tail === undefined) throw new NothingToReplaceError();
  if (choice === undefined || tail === undefined) return { attempt, asked: "first" };
  const reply = replyOf(tail);
  const shown = required(reply.attempts.find((candidate) => candidate.shown));
  const tags = choice.kind === "with_reason" ? checkTags(choice.tags, settings.tags, "dislike_tags") : [];
  const replaces = await engine.attemptOf(reply.msgId, shown.index);
  if (choice.kind === "reroll") return { attempt, asked: "reroll", replaces };
  if (choice.kind === "with_reason") setMark(scope, replaces, { kind: "dislike", reason: choice.reason, tags }, settings.now);
  const ids = reply.attempts.map((candidate) => candidate.shown ? replaces : candidate.attempt);
  const marks = marksOf(scope, ids.flatMap((id) => id ?? []));
  const attempts = reply.attempts.flatMap((candidate, index) => {
    if (candidate.text === "") return [];
    const id = ids[index];
    return [attemptBlock(candidate.index + 1, candidate.shown, candidate.text, id === undefined ? [] : marks.get(id) ?? [], settings.user, settings.texts)];
  });
  const note = settings.texts.render("regenerate", {
    user: settings.user,
    take: choice.kind === "another_take" ? "yes" : undefined,
    reason: choice.kind === "with_reason" ? reasonText(tags, choice.reason ?? null) : undefined,
    attempts: attempts.join("\n\n"),
  })?.trim();
  return { attempt, asked: choice.kind, replaces, ...(note === undefined ? {} : { note }) };
}

function attemptBlock(position: number, shown: boolean, text: string, marks: readonly Mark[], user: string, texts: Texts): string {
  const head = texts.always("attempt_heading", {
    position: String(position),
    shown: shown ? "yes" : undefined,
    user,
  });
  return [head, quoted(text), ...marks.map((mark) => markLine(mark, user, texts))].join("\n");
}

function quoted(text: string): string {
  return text.split("\n").map((line) => line === "" ? ">" : `> ${line}`).join("\n");
}

function markLine(mark: Mark, user: string, texts: Texts): string {
  const reason = reasonText(mark.tags, mark.reason);
  return texts.always("attempt_mark", {
    user,
    like: mark.kind === "like" ? "yes" : undefined,
    phrase: mark.phrase ?? undefined,
    reason: reason === "" ? undefined : reason,
  });
}

function reasonText(tags: readonly string[], reason: string | null): string {
  return [...tags, ...(reason === null ? [] : [reason])].join("; ");
}

export function withAttemptNoted(sent: readonly SentMessage[], note: string | undefined): SentMessage[] {
  const last = sent.at(-1);
  if (note === undefined || last === undefined) return [...sent];
  return [...sent.slice(0, -1), { msg_id: last.msg_id, notes: [...last.notes, { place: "after", text: note }] }];
}

export function withAttemptNote(messages: readonly WireMessage[], note: string | undefined): WireMessage[] {
  if (note === undefined) return [...messages];
  return [...messages, { role: "system", content: [{ type: "text", text: note }], attempt_only: true }];
}
