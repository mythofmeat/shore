import { mergeToolLoopMessages } from "../engine/merge.ts";
import type { ThreadRecord } from "../engine/threads.ts";
import type { Message } from "../engine/types.ts";
import { embedMessagesImageData } from "../engine/wire_images.ts";

export const FEED_PAGE = 20;

export interface FeedRun {
  thread: string;
  at: string;
  opener: Message;
  working: Message[];
  sent: Message[];
  unread: boolean;
}

export interface FeedPage {
  runs: FeedRun[];
  more: boolean;
}

export interface FeedSource {
  threads(character: string): readonly ThreadRecord[];
  messages(character: string, thread: string): Promise<readonly Message[]>;
  firstUnread(character: string, thread: string, messages: readonly Message[]): number | undefined;
}

function opens(message: Message): boolean {
  return message.role === "user" && message.origin === "autonomous";
}

function sends(message: Message): boolean {
  return message.role === "assistant" && message.origin === "autonomous";
}

export function runsIn(thread: string, messages: readonly Message[], firstUnread: number | undefined): FeedRun[] {
  const runs: FeedRun[] = [];
  messages.forEach((message, index) => {
    if (opens(message)) {
      runs.push({ thread, at: message.timestamp, opener: message, working: [], sent: [], unread: false });
      return;
    }
    const run = runs.at(-1);
    if (run === undefined) return;
    if (!sends(message)) {
      run.working.push(message);
      return;
    }
    run.sent.push(message);
    if (index >= (firstUnread ?? Infinity)) run.unread = true;
  });
  return runs;
}

function shown(run: FeedRun): FeedRun {
  const [opener, ...rest] = structuredClone([run.opener, ...run.working, ...run.sent]);
  embedMessagesImageData(rest);
  return { ...run, opener: opener ?? run.opener, working: rest.slice(0, run.working.length), sent: rest.slice(run.working.length) };
}

function newestFirst(a: FeedRun, b: FeedRun): number {
  return Date.parse(b.at) - Date.parse(a.at) || a.thread.localeCompare(b.thread);
}

export async function scheduledFeed(source: FeedSource, character: string, before: string | undefined, count: number, thread?: string): Promise<FeedPage> {
  const feeds = source.threads(character).filter((record) => record.feed === true && record.archived === undefined && (thread === undefined || record.id === thread));
  const all = (await Promise.all(feeds.map(async ({ id }) => {
    const messages = mergeToolLoopMessages([...await source.messages(character, id)]);
    return runsIn(id, messages, source.firstUnread(character, id, messages)).reverse();
  }))).flat().sort(newestFirst);
  const after = all.slice(all.findIndex((run) => run.opener.msg_id === before) + 1);
  return { runs: after.slice(0, count).map(shown), more: after.length > count };
}
