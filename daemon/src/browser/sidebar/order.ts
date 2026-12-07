import type { ThreadFolderView, ThreadView } from "../../protocol/operations.ts";

export interface FolderSection { name: string; byActivity: boolean; threads: ThreadView[] }
export interface ThreadSections { pinned: ThreadView[]; loose: ThreadView[]; folders: FolderSection[]; wakes: ThreadView[]; archived: ThreadView[] }

export const ARCHIVED_GROUP = "\u0000archived";
export const HELD_GROUP = "\u0000held";

export function heldGroup(folder: string | undefined): string {
  return folder === undefined ? HELD_GROUP : `${HELD_GROUP}\u0000${folder}`;
}

export function heldApart(threads: readonly ThreadView[]): { active: ThreadView[]; held: ThreadView[] } {
  return { active: threads.filter((thread) => thread.on_hold !== true), held: threads.filter((thread) => thread.on_hold === true) };
}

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

export function staysInView(thread: ThreadView, open: string | null): boolean {
  return thread.id === open || thread.later !== undefined || (thread.unread ?? 0) > 0;
}

export function laterIn(threads: readonly ThreadView[]): number {
  return threads.filter((thread) => thread.later !== undefined).length;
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

function pinned(thread: ThreadView): boolean {
  return thread.home;
}

function keepsWakes(thread: ThreadView): boolean {
  return thread.wakes === true && !thread.home;
}

function recency(thread: ThreadView): string {
  return thread.last_active ?? thread.created_at;
}

function sectionOrder(a: ThreadView, b: ThreadView): number {
  if (a.position !== undefined && b.position !== undefined) return a.position - b.position;
  if (a.position !== undefined || b.position !== undefined) return Number(a.position !== undefined) - Number(b.position !== undefined);
  return recency(b).localeCompare(recency(a));
}

export function threadSections(threads: readonly ThreadView[], folders: readonly ThreadFolderView[] = []): ThreadSections {
  const named = new Set(folders.map((folder) => folder.name));
  const archived = threads.filter((thread) => thread.archived !== undefined);
  const free = threads.filter((thread) => !pinned(thread) && !keepsWakes(thread) && thread.archived === undefined);
  return {
    pinned: threads.filter(pinned),
    loose: free.filter((thread) => thread.folder === undefined || !named.has(thread.folder)).sort(sectionOrder),
    folders: folders.map((folder) => ({ name: folder.name, byActivity: folder.by_activity === true, threads: free.filter((thread) => thread.folder === folder.name).sort(sectionOrder) })),
    wakes: threads.filter((thread) => keepsWakes(thread) && thread.archived === undefined),
    archived: archived.sort((a, b) => (b.archived ?? "").localeCompare(a.archived ?? "")),
  };
}

function heldLast(threads: readonly ThreadView[]): ThreadView[] {
  const { active, held } = heldApart(threads);
  return [...active, ...held];
}

export function sortThreads(threads: readonly ThreadView[], folders: readonly ThreadFolderView[] = []): ThreadView[] {
  const sections = threadSections(threads, folders);
  return [...sections.pinned, ...heldLast(sections.loose), ...sections.folders.flatMap((folder) => heldLast(folder.threads)), ...sections.wakes, ...sections.archived];
}

export function threadsOnScreen(threads: readonly ThreadView[], folders: readonly ThreadFolderView[], collapsed: ReadonlySet<string>, current: string | null): ThreadView[] {
  const sections = threadSections(threads, folders);
  const kept = (group: readonly ThreadView[]) => group.filter((thread) => staysInView(thread, current));
  const section = (group: readonly ThreadView[], folder?: string) => {
    const { active, held } = heldApart(group);
    return [...active, ...(collapsed.has(heldGroup(folder)) ? held : kept(held))];
  };
  const folderThreads = (folder: FolderSection) => collapsed.has(folder.name) ? heldLast(kept(folder.threads)) : section(folder.threads, folder.name);
  const archived = collapsed.has(ARCHIVED_GROUP) ? sections.archived : sections.archived.filter((thread) => thread.id === current);
  return [...sections.pinned, ...section(sections.loose), ...sections.folders.flatMap(folderThreads), ...sections.wakes, ...archived];
}

export function moveInThreads(threads: readonly ThreadView[], folders: readonly ThreadFolderView[], id: string, move: { folder?: string; before?: string }): ThreadView[] {
  const moving = threads.find((thread) => thread.id === id);
  if (moving === undefined) return [...threads];
  const target = move.folder === undefined ? moving.folder : move.folder === "" ? undefined : move.folder;
  const sections = threadSections(threads, folders);
  const section = target === undefined ? sections.loose : sections.folders.find((folder) => folder.name === target)?.threads ?? [];
  const others = section.filter((thread) => thread.id !== id);
  const at = move.before === undefined ? others.length : others.findIndex((thread) => thread.id === move.before);
  const placed = at < 0 ? [...others, moving] : [...others.slice(0, at), moving, ...others.slice(at)];
  const positions = new Map(placed.map((thread, position) => [thread.id, position]));
  return threads.map((thread) => {
    const position = positions.get(thread.id);
    if (thread.id !== id && position === undefined) return thread;
    const { folder: _folder, ...rest } = thread;
    return { ...rest, ...(target === undefined ? {} : { folder: target }), ...(position === undefined ? {} : { position }) };
  });
}
