const listeners = new Set<(character: string) => void>();

export function onPurge(listener: (character: string) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function announcePurge(character: string): void {
  for (const listener of listeners) listener(character);
}

export function purgeListeners(): number {
  return listeners.size;
}
