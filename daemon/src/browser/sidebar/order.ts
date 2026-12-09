import type { ThreadView } from "../../protocol/operations.ts";

export const ON_HOLD = "\u0000on hold";
export const ARCHIVED_GROUP = "archived";
export const CHIPS_GROUP = "chips";

export type ThreadFilter = string | null;

export interface ThreadGroup { name: string; threads: ThreadView[] }
export interface ThreadSections { home: ThreadView[]; favorites: ThreadView[]; groups: ThreadGroup[]; wakes: ThreadView[]; archived: ThreadView[] }

export function readOnlyThread(thread: Pick<ThreadView, "wakes" | "archived"> | undefined): boolean {
  return thread?.wakes === true || thread?.archived !== undefined;
}

export function shownUnread(thread: ThreadView, open: string | null, focused: boolean): number {
  return thread.id === open && focused ? 0 : thread.unread ?? 0;
}

export function unreadIn(threads: readonly ThreadView[], open: string | null, focused: boolean): number {
  return threads.reduce((total, thread) => total + shownUnread(thread, open, focused), 0);
}

export function totalUnread(threads: readonly ThreadView[]): number {
  return threads.reduce((total, thread) => total + (thread.unread ?? 0), 0);
}

export interface CharacterThreadsView { character: string; threads: readonly ThreadView[] }

export function threadsByCharacter(state: { characters: readonly { name: string }[]; character: string | null; threads: readonly ThreadView[]; allThreads: readonly CharacterThreadsView[] }): CharacterThreadsView[] {
  return state.characters.map(({ name }) => ({
    character: name,
    threads: name === state.character ? state.threads : state.allThreads.find((each) => each.character === name)?.threads ?? [],
  }));
}

export function unreadEverywhere(state: Parameters<typeof threadsByCharacter>[0] & { thread: string | null }, focused: boolean): number {
  return threadsByCharacter(state).reduce((total, { character, threads }) => total + (character === state.character ? unreadIn(threads, state.thread, focused) : totalUnread(threads)), 0);
}

function listed(thread: ThreadView): boolean {
  return !thread.home && thread.wakes !== true && thread.archived === undefined;
}

function recency(thread: ThreadView): string {
  return thread.last_active ?? thread.created_at;
}

function newestFirst(a: ThreadView, b: ThreadView): number {
  return recency(b).localeCompare(recency(a));
}

export function tagsOf(threads: readonly ThreadView[]): string[] {
  const kept = threads.filter((thread) => thread.archived === undefined);
  const spellings = new Map<string, string>();
  for (const tag of kept.flatMap((thread) => thread.tags ?? [])) if (!spellings.has(tag.toLowerCase())) spellings.set(tag.toLowerCase(), tag);
  const uses = (tag: string) => kept.filter((thread) => hasTag(thread, tag)).length;
  return [...spellings.values()].sort((a, b) => uses(b) - uses(a) || a.localeCompare(b, undefined, { sensitivity: "base" }));
}

export function hasTag(thread: Pick<ThreadView, "tags">, tag: string): boolean {
  return thread.tags?.some((each) => each.toLowerCase() === tag.toLowerCase()) === true;
}

export function matches(thread: ThreadView, filter: ThreadFilter): boolean {
  if (filter === ON_HOLD) return thread.on_hold === true;
  return filter === null ? thread.on_hold !== true : hasTag(thread, filter);
}

export function shownFilter(threads: readonly ThreadView[], filter: ThreadFilter): ThreadFilter {
  if (filter === ON_HOLD) return threads.some((thread) => listed(thread) && thread.on_hold === true) ? ON_HOLD : null;
  return filter === null ? null : tagsOf(threads).find((tag) => tag.toLowerCase() === filter.toLowerCase()) ?? null;
}

function dayStart(now: number, back: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - back);
  return day.getTime();
}

function grouped(threads: readonly ThreadView[], now: number): ThreadGroup[] {
  const today = dayStart(now, 0);
  const week = dayStart(now, 6);
  const groups: ThreadGroup[] = [{ name: "Today", threads: [] }, { name: "This week", threads: [] }, { name: "Earlier", threads: [] }];
  for (const thread of threads) {
    const at = Date.parse(recency(thread));
    groups[at >= today ? 0 : at >= week ? 1 : 2]?.threads.push(thread);
  }
  return groups.filter((group) => group.threads.length > 0);
}

function favoritesOf(threads: readonly ThreadView[]): ThreadView[] {
  return threads.filter((thread) => listed(thread) && thread.favorite !== undefined).sort((a, b) => (a.favorite ?? "").localeCompare(b.favorite ?? ""));
}

function othersOf(threads: readonly ThreadView[], keep: (thread: ThreadView) => boolean): ThreadView[] {
  return threads.filter((thread) => listed(thread) && thread.favorite === undefined && keep(thread)).sort(newestFirst);
}

function wakesOf(threads: readonly ThreadView[]): ThreadView[] {
  return threads.filter((thread) => thread.wakes === true && !thread.home && thread.archived === undefined);
}

function archivedOf(threads: readonly ThreadView[]): ThreadView[] {
  return threads.filter((thread) => thread.archived !== undefined).sort((a, b) => (b.archived ?? "").localeCompare(a.archived ?? ""));
}

export function threadSections(threads: readonly ThreadView[], filter: ThreadFilter, open: string | null, now: number): ThreadSections {
  return {
    home: threads.filter((thread) => thread.home),
    favorites: favoritesOf(threads),
    groups: grouped(othersOf(threads, (thread) => thread.id === open || matches(thread, filter)), now),
    wakes: wakesOf(threads),
    archived: archivedOf(threads),
  };
}

export function threadsOnScreen(threads: readonly ThreadView[], filter: ThreadFilter, archivedOpen: boolean, open: string | null, now: number): ThreadView[] {
  const sections = threadSections(threads, filter, open, now);
  const archived = archivedOpen ? sections.archived : sections.archived.filter((thread) => thread.id === open);
  return [...sections.home, ...sections.favorites, ...sections.groups.flatMap((group) => group.threads), ...sections.wakes, ...archived];
}

export function sortThreads(threads: readonly ThreadView[]): ThreadView[] {
  return [...threads.filter((thread) => thread.home), ...favoritesOf(threads), ...othersOf(threads, () => true), ...wakesOf(threads), ...archivedOf(threads)];
}
