import type { ProjectView, ThreadView } from "../../protocol/operations.ts";

export interface ThreadGroup { name: string; threads: ThreadView[] }
export interface ProjectRow { project: ProjectView; threads: ThreadView[] }
export interface ThreadSections { pinned: ThreadView[]; projects: ProjectRow[]; groups: ThreadGroup[]; archived: number }

export function readOnlyThread(thread: Pick<ThreadView, "archived"> | undefined): boolean {
  return thread?.archived !== undefined;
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

export function recency(thread: Pick<ThreadView, "last_active" | "created_at">): string {
  return thread.last_active ?? thread.created_at;
}

function newestFirst(a: ThreadView, b: ThreadView): number {
  return recency(b).localeCompare(recency(a));
}

function live(thread: ThreadView): boolean {
  return thread.archived === undefined;
}

function loose(thread: ThreadView, open: string | null): boolean {
  return live(thread) && thread.pinned === undefined && thread.project === undefined && (thread.quiet !== true || thread.id === open);
}

function dayStart(now: number, back: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - back);
  return day.getTime();
}

export function byDate(threads: readonly ThreadView[], now: number): ThreadGroup[] {
  const edges = [dayStart(now, 0), dayStart(now, 7), dayStart(now, 30)];
  const groups: ThreadGroup[] = [{ name: "Today", threads: [] }, { name: "Previous 7 days", threads: [] }, { name: "Previous 30 days", threads: [] }, { name: "Older", threads: [] }];
  for (const thread of threads) {
    const at = Date.parse(recency(thread));
    const index = edges.findIndex((edge) => at >= edge);
    groups[index === -1 ? edges.length : index]?.threads.push(thread);
  }
  return groups.filter((group) => group.threads.length > 0);
}

export function pinnedOf(threads: readonly ThreadView[]): ThreadView[] {
  return threads.filter((thread) => live(thread) && thread.pinned !== undefined).sort((a, b) => (a.pinned ?? "").localeCompare(b.pinned ?? ""));
}

export function projectThreads(threads: readonly ThreadView[], project: string): ThreadView[] {
  return threads.filter((thread) => live(thread) && thread.project === project).sort(newestFirst);
}

export function projectRows(projects: readonly ProjectView[], threads: readonly ThreadView[]): ProjectRow[] {
  return projects.filter((project) => project.archived === undefined).map((project) => ({ project, threads: projectThreads(threads, project.id) }));
}

export function looseOf(threads: readonly ThreadView[], open: string | null): ThreadView[] {
  return threads.filter((thread) => loose(thread, open)).sort(newestFirst);
}

export function archivedOf(threads: readonly ThreadView[]): ThreadView[] {
  return threads.filter((thread) => thread.archived !== undefined).sort((a, b) => (b.archived ?? "").localeCompare(a.archived ?? ""));
}

export function threadSections(threads: readonly ThreadView[], projects: readonly ProjectView[], open: string | null, now: number): ThreadSections {
  return {
    pinned: pinnedOf(threads),
    projects: projectRows(projects, threads),
    groups: byDate(looseOf(threads, open), now),
    archived: archivedOf(threads).length + projects.filter((project) => project.archived !== undefined).length,
  };
}

export function threadsOnScreen(threads: readonly ThreadView[], open: string | null, now: number): ThreadView[] {
  return [...pinnedOf(threads), ...byDate(looseOf(threads, open), now).flatMap((group) => group.threads)];
}

export function sortThreads(threads: readonly ThreadView[]): ThreadView[] {
  const shown = threadsOnScreen(threads, null, Date.now());
  const ids = new Set(shown.map((thread) => thread.id));
  return [...shown, ...threads.filter((thread) => live(thread) && !ids.has(thread.id)).sort(newestFirst), ...archivedOf(threads)];
}
