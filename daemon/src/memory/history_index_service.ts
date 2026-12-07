import { describeError } from "../llm/errors";
import { shoreLog } from "../log.ts";

import { refreshHistoryIndex, withHistoryIndexLock } from "./history_index.ts";

export interface HistoryIndexRegistration {
  character: string;
  conversationDir: string;
  dbPath: string;
  indexPath: string;
}

export interface HistoryIndexProgress extends HistoryIndexRegistration {
  failures: number;
  retryAt: number;
  lastError: string | undefined;
}

export const UP_TO_DATE_WAIT_MS = 2_000;

interface Entry extends HistoryIndexProgress {
  dirty: boolean;
}

export class HistoryIndexService {
  readonly #entries = new Map<string, Entry>();
  #foreground = 0;
  #timer: ReturnType<typeof setInterval> | undefined;
  #running: Promise<void> | undefined;
  #closed = false;

  register(registration: HistoryIndexRegistration): void {
    const previous = this.#entries.get(registration.character);
    const kept = previous?.conversationDir === registration.conversationDir && previous.indexPath === registration.indexPath &&
      previous.dbPath === registration.dbPath;
    this.#entries.set(registration.character, kept ? { ...previous } : { ...registration, dirty: true, failures: 0, retryAt: 0, lastError: undefined });
  }

  unregister(character: string): void {
    this.#entries.delete(character);
  }

  registeredCharacters(): string[] {
    return [...this.#entries.keys()];
  }

  progress(character: string): HistoryIndexProgress | undefined {
    const entry = this.#entries.get(character);
    if (entry === undefined) return undefined;
    return {
      character,
      conversationDir: entry.conversationDir,
      dbPath: entry.dbPath,
      indexPath: entry.indexPath,
      failures: entry.failures,
      retryAt: entry.retryAt,
      lastError: entry.lastError,
    };
  }

  async start(): Promise<void> {
    if (this.#closed || this.#timer !== undefined) return;
    await this.reconcileAll();
    this.#timer = setInterval(() => { void this.runOnce(); }, 1_000);
    this.#timer.unref?.();
  }

  async bringUpToDate(character: string, waitMs = UP_TO_DATE_WAIT_MS): Promise<void> {
    const entry = this.#entries.get(character);
    if (entry === undefined || this.#closed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs);
      timer.unref?.();
    });
    try {
      await Promise.race([this.#rebuild(entry), waited]);
    } finally {
      clearTimeout(timer);
    }
  }

  noteMutation(character: string): void {
    const entry = this.#entries.get(character);
    if (entry !== undefined) entry.dirty = true;
  }

  beginForeground(): () => void {
    this.#foreground += 1;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.#foreground -= 1;
    };
  }

  async reconcileAll(): Promise<void> {
    for (const entry of this.#entries.values()) await this.#rebuild(entry);
  }

  async runOnce(): Promise<void> {
    if (this.#closed || this.#running !== undefined) return await this.#running;
    const running = this.#runOnce();
    this.#running = running;
    try {
      await running;
    } finally {
      if (this.#running === running) this.#running = undefined;
    }
  }

  async shutdown(): Promise<void> {
    this.#closed = true;
    clearInterval(this.#timer);
    await this.#running;
  }

  async #runOnce(): Promise<void> {
    if (this.#foreground > 0) return;
    for (const entry of this.#entries.values()) {
      if (entry.dirty && Date.now() >= entry.retryAt) await this.#rebuild(entry);
    }
  }

  async #rebuild(entry: Entry): Promise<void> {
    entry.dirty = false;
    try {
      await withHistoryIndexLock(entry.indexPath, async () => {
        await refreshHistoryIndex(
          { character: entry.character, dbPath: entry.dbPath, mainConversationDir: entry.conversationDir },
          entry.indexPath,
        );
      });
      entry.failures = 0;
      entry.retryAt = 0;
      entry.lastError = undefined;
    } catch (error) {
      entry.dirty = true;
      entry.failures += 1;
      entry.lastError = describeError(error);
      entry.retryAt = Date.now() + Math.min(1_000 * 2 ** (entry.failures - 1), 60_000);
      shoreLog.warn(`shore: chat log index rebuild failed for ${entry.character}; retrying later: ${entry.lastError}`);
    }
  }
}
