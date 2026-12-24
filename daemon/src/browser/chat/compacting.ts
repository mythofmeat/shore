import { useSyncExternalStore } from "react";
import type { RunningWork } from "../../protocol/operations.ts";

interface Scope { character: string | null; thread: string | null }

const running = new Set<string>();
const listeners = new Set<() => void>();

const keyOf = ({ character, thread }: Scope): string => JSON.stringify([character, thread]);

function changed(): void {
  for (const listener of listeners) listener();
}

export function subscribeCompacting(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export async function whileCompacting<T>(scope: Scope, work: () => Promise<T>): Promise<T> {
  const key = keyOf(scope);
  running.add(key);
  changed();
  try {
    return await work();
  } finally {
    running.delete(key);
    changed();
  }
}

export function useCompacting({ character, thread, running: work }: Scope & { running: readonly RunningWork[] }): boolean {
  const key = keyOf({ character, thread });
  const asked = useSyncExternalStore(subscribeCompacting, () => running.has(key));
  return asked || work.some((item) => item.kind === "compaction" && item.character === character && item.thread === thread);
}
