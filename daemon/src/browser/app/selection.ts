import { useSyncExternalStore } from "react";

interface Selection { character: string | null; project: string; threads: readonly string[] }

let selection: Selection | undefined;
const listeners = new Set<() => void>();

function keep(next: Selection | undefined): void {
  selection = next;
  for (const listener of listeners) listener();
}

export function subscribeSelection(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function selectedIn(character: string | null, project: string): readonly string[] | undefined {
  return selection?.character === character && selection.project === project ? selection.threads : undefined;
}

export function useSelectedIn(character: string | null, project: string): readonly string[] | undefined {
  return useSyncExternalStore(subscribeSelection, () => selectedIn(character, project));
}

export function selectIn(character: string | null, project: string, threads: readonly string[]): void {
  keep({ character, project, threads });
}

export function stopSelecting(): void {
  keep(undefined);
}

export function leaveSelection(): void {
  if (selection?.threads.length === 0) stopSelecting();
}

export function unselect(gone: readonly string[]): void {
  if (selection === undefined) return;
  const threads = selection.threads.filter((thread) => !gone.includes(thread));
  if (threads.length < selection.threads.length) keep(threads.length === 0 ? undefined : { ...selection, threads });
}
