import { refreshConversation, withConversation } from "../../engine/lifecycle.ts";
import { archivedConversation, writeConversation } from "../../storage/conversations.ts";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { forgetThreadSessions } from "../../llm/providers/agent_sessions.ts";
import { MAIN_THREAD, archiveKey } from "../../config/dirs.ts";


import { HISTORY_DB_FILE, HistoryStore, type SegmentEntry } from "../../engine/history_store.ts";
import { normalizeMessage } from "../../engine/message_store.ts";
import { NO_PRIOR_CONTEXT, priorContextIn, type PriorContext } from "../../engine/segments.ts";
import type { Message } from "../../engine/types.ts";
import { nonBlankLines } from "../lines.ts";
import { CompactionError } from "./types.ts";
import type { ConversationManager } from "./types.ts";


type SegmentMetadata = Pick<SegmentEntry, "excluded" | "note" | "handover" | "label">;

export interface DurableHistoryLocation {
  dbPath: string;
  archiveKey: string;
}

export type SegmentArchiveHook = (archiving: { archiveKey: string; archived: readonly string[] }) => Promise<((segment: number) => void) | undefined>;

const archiveHooks = new Map<string, SegmentArchiveHook>();

export function onSegmentArchive(dbPath: string, hook: SegmentArchiveHook): () => void {
  archiveHooks.set(dbPath, hook);
  return () => {
    if (archiveHooks.get(dbPath) === hook) archiveHooks.delete(dbPath);
  };
}

export function conversationManager(
  characterDir: string,
  history: DurableHistoryLocation,
  now: () => string = () => new Date().toISOString(),
  newId: () => string = () => crypto.randomUUID(),
): ConversationManager {
  return {
    archiveAndRetain: (_conversationId, params) =>
      archiveAndRetain(
        characterDir,
        history,
        params.keepLastN,
        params.activeContent,
        now,
        newId,
        undefined,
        {
          ...(params.excluded === true ? { excluded: true } : {}),
          ...(params.note === undefined ? {} : { note: params.note }),
          ...(params.handover === undefined ? {} : { handover: params.handover }),
          ...(params.label === undefined ? {} : { label: params.label }),
        },
      ),
  };
}

export async function archiveAndRetain(
  characterDir: string,
  history: DurableHistoryLocation,
  keepLastN: number,
  activeContent: string,
  now: () => string = () => new Date().toISOString(),
  newId: () => string = () => crypto.randomUUID(),
  operationId?: string,
  segmentMetadata: SegmentMetadata = {},
): Promise<string> {
  return await withConversation(characterDir, "rewrite", async () => {
    const lines = nonBlankLines(activeContent);
    const keep = Math.min(keepLastN, lines.length);
    const splitAt = lines.length - keep;
    const archived = lines.slice(0, splitAt);
    const retained = lines.slice(splitAt);
    const retainedContent = retained.length === 0 ? "" : retained.join("\n") + "\n";

    if (archived.length > 0) {
      const archivedAs = segmentMetadata.label === undefined ? await archiveHooks.get(history.dbPath)?.({ archiveKey: history.archiveKey, archived }) : undefined;
      const segment = await archiveToDatabase(
        history,
        archived,
        retainedContent,
        activeContent,
        now,
        operationId,
        segmentMetadata,
      );
      const [character, thread = MAIN_THREAD] = history.archiveKey.split("/");
      if (character !== undefined) forgetThreadSessions(dirname(history.dbPath), character, thread, Date.parse(now()));
      if (segment !== undefined) archivedAs?.(segment);
    } else {
      try {
        writeConversation(archivedConversation(history.dbPath, history.archiveKey), retainedContent);
      } catch (e) {
        throw CompactionError.conversationManager(`failed to write retained messages: ${message(e)}`);
      }
    }
    await refreshConversation(characterDir);
    return newId();
  });
}

async function archiveToDatabase(
  history: DurableHistoryLocation,
  archived: readonly string[],
  retainedContent: string,
  activeContent: string,
  now: () => string,
  operationId: string | undefined,
  segmentMetadata: SegmentMetadata,
): Promise<number | undefined> {
  const messages = archived.map((line) => normalizeMessage(JSON.parse(line) as Message));
  const store = HistoryStore.open(history.dbPath);
  let idx: number | undefined;
  try {
    store.recoverPending(history.archiveKey, activeContent);
    if (operationId === undefined || !store.hasCompactionOperation(history.archiveKey, operationId)) {
      idx = store.beginCompaction(
        history.archiveKey,
        {
          file: HISTORY_DB_FILE,
          compacted_at: now(),
          ...(operationId === undefined ? {} : { compaction_id: operationId }),
          ...segmentMetadata,
        },
        messages,
        activeContent,
        retainedContent,
      );
    }
    try {
      writeConversation(archivedConversation(history.dbPath, history.archiveKey), retainedContent);
    } catch (e) {
      if (idx !== undefined) store.abortCompaction(history.archiveKey, idx);
      throw CompactionError.conversationManager(`failed to write retained messages: ${message(e)}`);
    }
    if (idx !== undefined) store.finishCompaction(history.archiveKey, idx);
    return idx;
  } finally {
    store.close();
  }
}

export function priorContext(dataDir: string, character: string, thread: string): PriorContext {
  const history = { dbPath: join(dataDir, HISTORY_DB_FILE), archiveKey: archiveKey(character, thread) };
  return withHistoryStore(history, priorContextIn) ?? NO_PRIOR_CONTEXT;
}

function withHistoryStore<T>(
  ref: DurableHistoryLocation,
  read: (store: HistoryStore, character: string) => T,
): T | undefined {
  if (!existsSync(ref.dbPath)) return undefined;
  let store: HistoryStore | undefined;
  try {
    store = HistoryStore.open(ref.dbPath);
    return read(store, ref.archiveKey);
  } catch {
    return undefined;
  } finally {
    store?.close();
  }
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
