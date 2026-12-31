import { archivedConversation, readConversation } from "../storage/conversations.ts";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { archiveKey, threadDataDir } from "../config/dirs.ts";
import {
  HISTORY_DB_FILE,
  HistoryStore,
  type HistoryDisplayBounds,
  type HistoryDisplaySlice,
  type SegmentRecord,
} from "./history_store.ts";
import { MessageNotFound } from "./message_store";
import type { Message } from "./types";
import { required } from "../util/required.ts";
import type { SegmentSummary } from "../protocol/operations.ts";

export type { SegmentRecord } from "./history_store.ts";

export interface PriorContext {
  archived: boolean;
  lastAt?: string | undefined;
  handover?: string | undefined;
}

export const NO_PRIOR_CONTEXT: PriorContext = { archived: false };

export function priorContextIn(history: HistoryStore, archive: string, before?: number): PriorContext {
  const latest = before === undefined ? history.latestEntry(archive) : history.entryBefore(archive, before);
  if (latest !== undefined) return { archived: true, lastAt: latest.last_message_at ?? undefined, handover: latest.handover };
  const handover = history.forkHandover(archive);
  return handover === undefined ? NO_PRIOR_CONTEXT : { archived: true, handover };
}

export interface ConversationRef {
  dir: string;
  dbPath: string;
  archiveKey: string;
  createHistoryDb: boolean;
}

export function conversationRef(
  dataDir: string,
  character: string,
  thread: string,
  createHistoryDb: boolean,
): ConversationRef {
  return {
    dir: threadDataDir(dataDir, character, thread),
    dbPath: join(dataDir, HISTORY_DB_FILE),
    archiveKey: archiveKey(character, thread),
    createHistoryDb,
  };
}

export class SegmentReader {
  private constructor(
    private readonly history: HistoryStore | undefined,
    private readonly character: string,
  ) {}

  static async load(ref: ConversationRef): Promise<SegmentReader> {
    const history = await openHistory(ref);
    if (history !== undefined) await recoverPending(history, ref);
    return new SegmentReader(history, ref.archiveKey);
  }

  segmentCount(): number {
    return this.history?.segmentCount(this.character) ?? 0;
  }

  latestEntry(): SegmentRecord | undefined {
    return this.history?.latestEntry(this.character);
  }

  priorContext(): PriorContext {
    return this.history === undefined ? NO_PRIOR_CONTEXT : priorContextIn(this.history, this.character);
  }

  handoverBefore(index: number): string | undefined {
    const before = this.entryBefore(index);
    return before === undefined ? this.history?.forkHandover(this.character) : before.handover;
  }

  entry(index: number): SegmentRecord | undefined {
    return this.history?.entry(this.character, index);
  }

  entryBefore(index: number): SegmentRecord | undefined {
    return this.history?.entryBefore(this.character, index);
  }

  entryAfter(index: number): SegmentRecord | undefined {
    return this.history?.entryAfter(this.character, index);
  }

  displayBounds(index: number): HistoryDisplayBounds | undefined {
    return this.history?.segmentDisplayBounds(this.character, index);
  }

  turnCount(index: number): number {
    return this.history?.segmentTurnCount(this.character, index) ?? 0;
  }

  startForTurns(index: number, end: number, turns: number): number {
    return this.history?.segmentStartForTurns(this.character, index, end, turns) ?? end;
  }

  readDisplayRange(index: number, start: number, end: number): HistoryDisplaySlice {
    return this.history?.readSegmentDisplayRange(this.character, index, start, end) ?? {
      messages: [],
      metrics: { segments_read: 0, rows_read: 0, decoded_body_bytes: 0 },
    };
  }

  archiveDigest(): string {
    return this.history?.archiveDigest(this.character) ?? "";
  }

  entries(): readonly SegmentRecord[] {
    return this.history?.entries(this.character) ?? [];
  }

  async readSegment(index: number): Promise<Message[]> {
    if (this.history?.hasSegment(this.character, index) !== true) {
      throw new MessageNotFound(`segment index ${index}`);
    }
    return this.history.readSegment(this.character, index);
  }

  readSegmentOrdinals(index: number, ordinals: readonly number[]): Map<number, Message> {
    if (this.history?.hasSegment(this.character, index) !== true) {
      throw new MessageNotFound(`segment index ${index}`);
    }
    return this.history.readSegmentOrdinals(this.character, index, ordinals);
  }

  replyMessages(msgId: string): Message[] | undefined {
    const found = this.history?.replyOrdinals(this.character, msgId);
    if (found === undefined) return undefined;
    const rows = this.readSegmentOrdinals(found.segment, found.ordinals);
    return found.ordinals.flatMap((ordinal) => rows.get(ordinal) ?? []);
  }

  stampAttempt(msgId: string, ordinal: number | undefined, shown: boolean, attempt: string): string {
    return required(this.history).stampAttempt(this.character, msgId, ordinal, shown, attempt);
  }

  userTurnTimes(): string[] {
    return this.history?.userTurnTimes(this.character) ?? [];
  }

  close(): void {
    this.history?.close();
  }
}

export async function threadArchive(dataDir: string, character: string, thread: string): Promise<SegmentReader> {
  return await SegmentReader.load(conversationRef(dataDir, character, thread, false));
}

async function openHistory(ref: ConversationRef): Promise<HistoryStore | undefined> {
  if (!ref.createHistoryDb) {
    try { await access(ref.dbPath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }
  return HistoryStore.open(ref.dbPath);
}

async function recoverPending(history: HistoryStore, ref: ConversationRef): Promise<void> {
  history.recoverPending(ref.archiveKey, readConversation(archivedConversation(ref.dbPath, ref.archiveKey)) ?? "");
}

export function presentSegment(record: SegmentRecord): SegmentSummary {
  return {
    index: record.idx,
    first_message_at: record.first_message_at,
    last_message_at: record.last_message_at,
    compacted_at: record.compacted_at,
    turn_count: record.turn_count,
    excluded: record.excluded === true,
    label: record.label ?? null,
    note: record.note ?? null,
    memory_before: record.memory_before ?? null,
    memory_after: record.memory_after ?? null,
    handover: record.handover ?? null,
  };
}
