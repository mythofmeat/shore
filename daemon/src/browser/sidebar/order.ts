import type { ProjectView, RunningWork, ThreadView } from "../../protocol/operations.ts";
import type { Route } from "../app/routing.ts";
import { firstLine } from "../ui/words.ts";
import type { ChromeSnapshot } from "../workspace.ts";

export const NO_PROJECT = "";

export interface Looking { open: string | null; shown: string | null; focused: boolean }
export interface OneList { pinned: ThreadView[]; recent: ThreadView[] }
export interface Folder { name: string; projects: ProjectView[] }
export interface ProjectGroup { id: string; project: ProjectView | undefined; threads: ThreadView[] }

const NOTE_LABEL = 60;

export function threadLabel(thread: Pick<ThreadView, "id" | "label" | "auto_label" | "wake">): string {
  if (thread.label !== undefined && thread.label !== "") return thread.label;
  const note = firstLine(thread.wake?.note ?? "", NOTE_LABEL);
  if (note !== "") return note;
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

function unhidden(threads: readonly ThreadView[]): ThreadView[] {
  return threads.filter((thread) => thread.hidden === undefined);
}

export function hiddenOf(threads: readonly ThreadView[]): ThreadView[] {
  return threads.filter((thread) => live(thread) && thread.hidden !== undefined).sort(newestFirst);
}

function heard(thread: ThreadView, shown: string | null): boolean {
  return thread.quiet !== true || thread.pinned !== undefined || thread.id === shown;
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

export function pinnedOf(threads: readonly ThreadView[]): ThreadView[] {
  return unhidden(threads).filter((thread) => live(thread) && thread.pinned !== undefined).sort((a, b) => (a.pinned ?? "").localeCompare(b.pinned ?? ""));
}

function inSidebar(threads: readonly ThreadView[], shown: string | null): ThreadView[] {
  return unhidden(threads).filter((thread) => live(thread) && heard(thread, shown)).sort(newestFirst);
}

export function oneList(threads: readonly ThreadView[], looking: Looking): OneList {
  return { pinned: pinnedOf(threads), recent: inSidebar(threads, looking.shown).filter((thread) => thread.pinned === undefined) };
}

export function projectGroups(threads: readonly ThreadView[], projects: readonly ProjectView[], pinned: readonly string[], looking: Looking): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>();
  const groupOf = (id: string): ProjectGroup => {
    const group = groups.get(id) ?? { id, project: projects.find((project) => project.id === id), threads: [] };
    groups.set(id, group);
    return group;
  };
  for (const thread of inSidebar(threads, looking.shown)) groupOf(thread.project ?? NO_PROJECT).threads.push(thread);
  for (const project of projects) if (project.archived === undefined && pinned.includes(project.id)) groupOf(project.id);
  const rank = (group: ProjectGroup) => pinned.includes(group.id) ? 0 : 1;
  const latest = ({ threads: [first] }: ProjectGroup) => first === undefined ? "" : recency(first);
  return [...groups.values()].sort((a, b) => rank(a) - rank(b) || latest(b).localeCompare(latest(a)));
}

export function groupName(group: ProjectGroup): string {
  return group.project?.name ?? (group.id === NO_PROJECT ? "No project" : group.id);
}

export function threadsInProject(threads: readonly ThreadView[], project: Pick<ProjectView, "id" | "archived">): { heard: ThreadView[]; quiet: ThreadView[] } {
  const inside = threads.filter((thread) => thread.project === project.id && (live(thread) || project.archived !== undefined)).sort(newestFirst);
  return { heard: inside.filter((thread) => thread.quiet !== true), quiet: inside.filter((thread) => thread.quiet === true) };
}

export function byName(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: "base" });
}

export function liveProjects(projects: readonly ProjectView[]): ProjectView[] {
  return projects.filter((project) => project.archived === undefined).sort((a, b) => byName(a.name, b.name));
}

export function projectHere(route: Route, thread: string | null, { threads, projects }: Pick<ChromeSnapshot, "threads" | "projects">): string | undefined {
  const id = route.view === "project" ? route.id : route.view === "new" || route.view === "activity" ? route.project : route.view === "chat" ? threads.find((each) => each.id === thread)?.project : undefined;
  return projects.find((project) => project.id === id && project.archived === undefined)?.id;
}

export function folderNames(projects: readonly ProjectView[]): string[] {
  const names = new Map<string, string>();
  for (const { folder } of projects) if (folder !== undefined && !names.has(folderKey(folder))) names.set(folderKey(folder), folder);
  return [...names.values()].sort(byName);
}

export function folderKey(name: string): string {
  return name.toLowerCase();
}

export function projectsIn(projects: readonly ProjectView[], folder: string): ProjectView[] {
  return liveProjects(projects).filter((project) => project.folder !== undefined && folderKey(project.folder) === folderKey(folder));
}

export function foldersPinned(projects: readonly ProjectView[], pinned: readonly string[]): Folder[] {
  const names = folderNames(liveProjects(projects));
  return pinned.flatMap((key) => names.filter((name) => folderKey(name) === key)).map((name) => ({ name, projects: projectsIn(projects, name) }));
}

export function isFolderRoute(route: Route, folder: string): boolean {
  return route.view === "projects" && route.folder !== undefined && folderKey(route.folder) === folderKey(folder);
}

export function archivedOf(threads: readonly ThreadView[]): ThreadView[] {
  return threads.filter((thread) => thread.archived !== undefined).sort((a, b) => (b.archived ?? "").localeCompare(a.archived ?? ""));
}

export function archivedAlone(threads: readonly ThreadView[], projects: readonly ProjectView[]): ThreadView[] {
  return archivedOf(threads).filter((thread) => projects.find((project) => project.id === thread.project)?.archived === undefined);
}

export function threadsOnScreen(threads: readonly ThreadView[], projects: readonly ProjectView[], pinned: readonly string[], looking: Looking, grouped: boolean): ThreadView[] {
  if (grouped) return projectGroups(threads, projects, pinned, looking).flatMap((group) => group.threads);
  const list = oneList(threads, looking);
  return [...list.pinned, ...list.recent];
}

export function everyThread(threads: readonly ThreadView[], first: readonly ThreadView[]): ThreadView[] {
  return [...first, ...threads.filter((thread) => live(thread) && !first.includes(thread)).sort(newestFirst), ...archivedOf(threads)];
}
