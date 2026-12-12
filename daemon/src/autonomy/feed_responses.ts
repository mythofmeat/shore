import { join } from "node:path";

import { isToolResultOnly } from "../engine/message_store.ts";
import { formatWallClock, quoted } from "../engine/prompt.ts";
import type { Message } from "../engine/types.ts";
import { shoreLog } from "../log.ts";
import { readDocument, writeDocument } from "../storage/documents.ts";
import type { Texts } from "../texts/texts.ts";

export const RESPONSES_FILE = "feed_responses.json";

const MOST_KEPT = 50;

const ANSWER_CHARS = 4000;

export interface FeedResponse {
  thread: string;
  msg_id: string;
}

function read(characterDir: string): Record<string, FeedResponse[]> {
  try {
    const parsed: unknown = JSON.parse(readDocument(join(characterDir, RESPONSES_FILE)) ?? "{}");
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).map(([feed, kept]) => [feed, (Array.isArray(kept) ? kept as unknown[] : []).flatMap((each) => {
      const { thread, msg_id: msgId } = (typeof each === "object" && each !== null ? each : {}) as Record<string, unknown>;
      return typeof thread === "string" && typeof msgId === "string" ? [{ thread, msg_id: msgId }] : [];
    })]));
  } catch (error) {
    shoreLog.error(`shore: could not read the answers to scheduled conversations at ${characterDir}: ${String(error)}`);
    return {};
  }
}

function save(characterDir: string, kept: Record<string, FeedResponse[]>): void {
  try {
    writeDocument(join(characterDir, RESPONSES_FILE), JSON.stringify(Object.fromEntries(Object.entries(kept).filter(([, each]) => each.length > 0))));
  } catch (error) {
    shoreLog.error(`shore: could not save the answers to scheduled conversations at ${characterDir}: ${String(error)}`);
  }
}

export function noteResponse(characterDir: string, feed: string, response: FeedResponse): void {
  const kept = read(characterDir);
  kept[feed] = [...(kept[feed] ?? []), response].slice(-MOST_KEPT);
  save(characterDir, kept);
}

export function takeResponses(characterDir: string, feed: string): FeedResponse[] {
  const kept = read(characterDir);
  const taken = kept[feed] ?? [];
  if (taken.length === 0) return [];
  delete kept[feed];
  save(characterDir, kept);
  return taken;
}

function words(message: Message): string {
  return message.content_blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join("").trim();
}

function cut(text: string): string {
  const letters = Array.from(text);
  return letters.length > ANSWER_CHARS ? `${letters.slice(0, ANSWER_CHARS).join("")}…` : text;
}

export interface Answered {
  thread: string;
  said: Message;
  replied: Message | undefined;
}

export function answeredIn(thread: string, messages: readonly Message[], msgId: string): Answered | undefined {
  const at = messages.findIndex((each) => each.msg_id === msgId);
  const said = messages[at];
  if (said?.responds_to === undefined) return undefined;
  const after = messages.slice(at + 1);
  const ends = after.findIndex((each) => each.role === "user" && !isToolResultOnly(each));
  const turn = ends === -1 ? after : after.slice(0, ends);
  return { thread, said, replied: turn.findLast((each) => each.role === "assistant" && words(each) !== "") };
}

export function responsesNote(texts: Texts, answered: readonly Answered[], userName: string, timeZone: string): string | undefined {
  if (answered.length === 0) return undefined;
  const clock = (iso: string): string => {
    const at = Date.parse(iso);
    return Number.isNaN(at) ? iso : formatWallClock(texts, at, timeZone);
  };
  const each = answered.flatMap(({ thread, said, replied }) => texts.render("feed_reply", {
    thread,
    at: clock(said.timestamp),
    user: userName,
    answered: clock(said.responds_to?.at ?? said.timestamp),
    said: quoted(cut(words(said))),
    replied: replied === undefined ? undefined : quoted(cut(words(replied))),
  }) ?? []);
  const heading = texts.render("feed_replies", { user: userName, one: answered.length === 1 ? "yes" : undefined });
  return [heading, ...each].filter((part) => part !== undefined).join("\n\n");
}
