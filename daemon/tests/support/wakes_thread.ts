import { ensureThreads, writeThreadsIndex, type ThreadsIndex } from "../../src/engine/threads.ts";

export function withWakesThread(index: ThreadsIndex, now: string, id = "wakes"): ThreadsIndex {
  return { ...index, wakes: id, threads: [...index.threads, { id, label: "Wakes", created_at: now, compaction: false }] };
}

export async function oldWakesThread(data: string, character: string, now: string, id = "wakes"): Promise<void> {
  await writeThreadsIndex(data, character, withWakesThread(await ensureThreads(data, character, now), now, id));
}
