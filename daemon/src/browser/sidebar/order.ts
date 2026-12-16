import type { ProjectView, RunningWork, ThreadView } from "../../protocol/operations.ts";

export interface ThreadGroup { name: string; threads: ThreadView[] }
export interface ProjectRow { project: ProjectView; threads: ThreadView[] }
export interface ProjectFolder { name: string; rows: ProjectRow[] }
export interface ThreadSections { pinned: ThreadView[]; folders: ProjectFolder[]; projects: ProjectRow[]; groups: ThreadGroup[]; archived: number }

export function threadLabel(thread: Pick<ThreadView, "id" | "label" | "auto_label">): string {
  if (thread.label !== undefined && thread.label !== "") return thread.label;
  return thread.auto_label === true ? "New thread" : thread.id;
}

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

function heard(thread: ThreadView, open: string | null): boolean {
  return thread.quiet !== true || thread.id === open;
}

function loose(thread: ThreadView, open: string | null): boolean {
  return live(thread) && thread.pinned === undefined && thread.project === undefined && heard(thread, open);
}

export type Doing = "replying" | "compacting";

export function foremost(doing: readonly (Doing | undefined)[]): Doing | undefined {
  return doing.includes("replying") ? "replying" : doing.find((each) => each !== undefined);
}

export function runningIn(work: readonly RunningWork[], character: string | null): ReadonlyMap<string, Doing> {
  const running = new Map<string, Doing>();
  for (const item of work) {
    if (item.character !== character) continue;
    const thread = item.thread ?? "main";
    const doing = foremost([running.get(thread), item.kind === "compaction" ? "compacting" : "replying"]);
    if (doing !== undefined) running.set(thread, doing);
  }
  return running;
}

export function waitingOf(threads: readonly ThreadView[], open: string | null, focused: boolean): ThreadView[] {
  return threads.filter((thread) => live(thread) && thread.quiet !== true && (thread.waiting === true || shownUnread(thread, open, focused) > 0)).sort(newestFirst);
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

export function projectRows(projects: readonly ProjectView[], threads: readonly ThreadView[], open: string | null): ProjectRow[] {
  const shown = threads.filter((thread) => heard(thread, open));
  return projects.filter((project) => project.archived === undefined).map((project) => ({ project, threads: projectThreads(shown, project.id) }));
}

function byName(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: "base" });
}

export function folderNames(projects: readonly ProjectView[]): string[] {
  const names = new Map<string, string>();
  for (const { folder } of projects) if (folder !== undefined && !names.has(folder.toLowerCase())) names.set(folder.toLowerCase(), folder);
  return [...names.values()].sort(byName);
}

export function projectFolders(rows: readonly ProjectRow[]): { folders: ProjectFolder[]; unfiled: ProjectRow[] } {
  const folders = new Map<string, ProjectFolder>();
  const unfiled: ProjectRow[] = [];
  for (const row of rows) {
    const name = row.project.folder;
    if (name === undefined) { unfiled.push(row); continue; }
    const folder = folders.get(name.toLowerCase()) ?? { name, rows: [] };
    folder.rows.push(row);
    folders.set(name.toLowerCase(), folder);
  }
  return { folders: [...folders.values()].sort((a, b) => byName(a.name, b.name)), unfiled };
}

export function looseOf(threads: readonly ThreadView[], open: string | null): ThreadView[] {
  return threads.filter((thread) => loose(thread, open)).sort(newestFirst);
}

export function archivedOf(threads: readonly ThreadView[]): ThreadView[] {
  return threads.filter((thread) => thread.archived !== undefined).sort((a, b) => (b.archived ?? "").localeCompare(a.archived ?? ""));
}

function unshelved(threads: readonly ThreadView[], projects: readonly ProjectView[]): ThreadView[] {
  const shelved = new Set(projects.filter((project) => project.archived !== undefined).map((project) => project.id));
  return threads.filter((thread) => thread.project === undefined || !shelved.has(thread.project));
}

function listed(threads: readonly ThreadView[], projects: readonly ProjectView[], open: string | null, grouped: boolean): { rows: ProjectRow[]; rest: ThreadView[] } {
  if (grouped) return { rows: projectRows(projects, threads, open), rest: looseOf(threads, open) };
  return { rows: [], rest: unshelved(threads, projects).filter((thread) => live(thread) && thread.pinned === undefined && heard(thread, open)).sort(newestFirst) };
}

export function threadSections(threads: readonly ThreadView[], projects: readonly ProjectView[], open: string | null, now: number, grouped = true): ThreadSections {
  const { rows, rest } = listed(threads, projects, open, grouped);
  const { folders, unfiled } = projectFolders(rows);
  return {
    pinned: pinnedOf(threads),
    folders,
    projects: unfiled,
    groups: byDate(rest, now),
    archived: archivedOf(threads).length + projects.filter((project) => project.archived !== undefined).length,
  };
}

export function threadsOnScreen(threads: readonly ThreadView[], open: string | null, now: number, projects: readonly ProjectView[] = [], grouped = true): ThreadView[] {
  const { rows, rest } = listed(threads, projects, open, grouped);
  const { folders, unfiled } = projectFolders(rows);
  const inProjects = [...folders.flatMap((folder) => folder.rows), ...unfiled].flatMap((row) => row.threads);
  const pinned = pinnedOf(threads);
  const seen = new Set<string>();
  const combined: ThreadView[] = [];
  for (const thread of [...inProjects, ...pinned, ...byDate(rest, now).flatMap((group) => group.threads)]) {
    if (seen.has(thread.id)) continue;
    seen.add(thread.id);
    combined.push(thread);
  }
  return combined;
}

export function sortThreads(threads: readonly ThreadView[]): ThreadView[] {
  const shown = threadsOnScreen(threads, null, Date.now());
  const ids = new Set(shown.map((thread) => thread.id));
  return [...shown, ...threads.filter((thread) => live(thread) && !ids.has(thread.id)).sort(newestFirst), ...archivedOf(threads)];
}
