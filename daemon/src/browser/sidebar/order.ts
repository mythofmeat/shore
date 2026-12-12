import type { ThreadView } from "../../protocol/operations.ts";

export const ON_HOLD = "\u0000on hold";
export const ARCHIVED_GROUP = "archived";

export interface ThreadFilter { readonly show: readonly string[]; readonly hide: readonly string[] }
export type FilterSide = keyof ThreadFilter;

export const NO_FILTER: ThreadFilter = { show: [], hide: [] };

export interface FilterOption { key: string; count: number; unread: boolean }

export interface ThreadGroup { name: string; threads: ThreadView[] }
export interface ThreadSections { home: ThreadView[]; favorites: ThreadView[]; groups: ThreadGroup[]; scheduled: ThreadView[]; wakes: ThreadView[]; archived: ThreadView[] }

export function readOnlyThread(thread: Pick<ThreadView, "wakes" | "feed" | "archived"> | undefined): boolean {
  return thread?.wakes === true || thread?.feed === true || thread?.archived !== undefined;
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
  return !thread.home && thread.wakes !== true && thread.feed !== true && thread.archived === undefined;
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
  return thread.tags?.some((each) => sameKey(each, tag)) === true;
}

function hasKey(thread: Pick<ThreadView, "tags" | "on_hold">, key: string): boolean {
  return key === ON_HOLD ? thread.on_hold === true : hasTag(thread, key);
}

function sameKey(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

export function filtering(filter: ThreadFilter): boolean {
  return filter.show.length > 0 || filter.hide.length > 0;
}

function hiddenBy(thread: ThreadView, filter: ThreadFilter): boolean {
  return filter.hide.some((key) => hasKey(thread, key));
}

export function matches(thread: ThreadView, filter: ThreadFilter): boolean {
  return !hiddenBy(thread, filter) && (filter.show.length === 0 || filter.show.some((key) => hasKey(thread, key)));
}

export function filterKeys(threads: readonly ThreadView[]): string[] {
  return [...tagsOf(threads), ...(threads.some((thread) => listed(thread) && thread.on_hold === true) ? [ON_HOLD] : [])];
}

export function filterOptions(threads: readonly ThreadView[], unreadOf: (thread: ThreadView) => number): FilterOption[] {
  const live = threads.filter(listed);
  return filterKeys(threads).map((key) => {
    const having = live.filter((thread) => hasKey(thread, key));
    return { key, count: having.length, unread: having.some((thread) => unreadOf(thread) > 0) };
  });
}

export function shownFilter(threads: readonly ThreadView[], filter: ThreadFilter): ThreadFilter {
  const keys = filterKeys(threads);
  const known = (wanted: readonly string[]) => keys.filter((key) => wanted.some((each) => sameKey(each, key)));
  const show = known(filter.show);
  const hide = known(filter.hide).filter((key) => !show.includes(key));
  return show.length === 0 && hide.length === 0 ? NO_FILTER : { show, hide };
}

export function toggled(filter: ThreadFilter, key: string, side: FilterSide): ThreadFilter {
  const without = (keys: readonly string[]) => keys.filter((each) => !sameKey(each, key));
  const adding = !filter[side].some((each) => sameKey(each, key));
  const show = side === "show" && adding ? [...without(filter.show), key] : without(filter.show);
  const hide = side === "hide" && adding ? [...without(filter.hide), key] : without(filter.hide);
  return show.length === 0 && hide.length === 0 ? NO_FILTER : { show, hide };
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

function scheduledOf(threads: readonly ThreadView[]): ThreadView[] {
  const feeds = threads.filter((thread) => thread.feed === true && thread.archived === undefined);
  const name = (thread: ThreadView) => thread.label ?? thread.id;
  const schedules = feeds.filter((thread) => thread.schedule !== undefined).sort((a, b) => name(a).localeCompare(name(b), undefined, { sensitivity: "base" }));
  return [...schedules, ...feeds.filter((thread) => thread.schedule === undefined)];
}

function wakesOf(threads: readonly ThreadView[]): ThreadView[] {
  return threads.filter((thread) => thread.wakes === true && !thread.home && thread.archived === undefined);
}

function archivedOf(threads: readonly ThreadView[]): ThreadView[] {
  return threads.filter((thread) => thread.archived !== undefined).sort((a, b) => (b.archived ?? "").localeCompare(a.archived ?? ""));
}

function inList(thread: ThreadView, filter: ThreadFilter, open: string | null): boolean {
  return thread.id === open || (thread.favorite === undefined ? matches(thread, filter) : !hiddenBy(thread, filter));
}

export function unreadHidden(threads: readonly ThreadView[], filter: ThreadFilter, open: string | null, unreadOf: (thread: ThreadView) => number): boolean {
  return threads.some((thread) => listed(thread) && !inList(thread, filter, open) && unreadOf(thread) > 0);
}

export function threadSections(threads: readonly ThreadView[], filter: ThreadFilter, open: string | null, now: number): ThreadSections {
  return {
    home: threads.filter((thread) => thread.home),
    favorites: favoritesOf(threads).filter((thread) => inList(thread, filter, open)),
    groups: grouped(othersOf(threads, (thread) => inList(thread, filter, open)), now),
    scheduled: scheduledOf(threads),
    wakes: wakesOf(threads),
    archived: archivedOf(threads),
  };
}

export function threadsOnScreen(threads: readonly ThreadView[], filter: ThreadFilter, archivedOpen: boolean, open: string | null, now: number): ThreadView[] {
  const sections = threadSections(threads, filter, open, now);
  const archived = archivedOpen ? sections.archived : sections.archived.filter((thread) => thread.id === open);
  return [...sections.home, ...sections.favorites, ...sections.groups.flatMap((group) => group.threads), ...sections.scheduled, ...sections.wakes, ...archived];
}

export function sortThreads(threads: readonly ThreadView[]): ThreadView[] {
  return [...threads.filter((thread) => thread.home), ...favoritesOf(threads), ...othersOf(threads, () => true), ...scheduledOf(threads), ...wakesOf(threads), ...archivedOf(threads)];
}
