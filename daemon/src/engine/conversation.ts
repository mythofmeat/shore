import { required } from "../util/required.ts";
import { outsideConversation, registerConversation, withConversation } from "./lifecycle.ts";
import { conversationOf } from "../storage/conversations.ts";

import { join, dirname } from "node:path";

import {
  archiveKey,
  MAIN_THREAD,
  threadDataDir,
} from "../config/dirs.ts";

import { HISTORY_DB_FILE } from "./history_store.ts";
import { lastReply } from "./last_reply.ts";
import { toolLoopGroups, mergeToolLoopMessages } from "./merge";
import { MessageNotFound, MessageStore, type AltSelection, type PendingAlt } from "./message_store";
import { attemptsIn, forgetAttempts, newAttemptId, replyIn, type Reply } from "./marks.ts";
import { SegmentReader, presentSegment, type SegmentRecord } from "./segments";
import { isWakeOpener } from "./threads.ts";
import type { Message, MessageNote } from "./types";
import { wakeStanding, type WakeStanding } from "./wake_standing.ts";
import type { SegmentSummary } from "../protocol/operations.ts";
import { imageDataFor, embedMessagesImageData } from "./wire_images";


export interface History {
  rid?: string;
  messages: Message[];
  previous_segment?: SegmentSummary;
  handover?: string;
  config: unknown;
  selected_character?: string;
  selected_thread?: string;
  revision: number;
  delta?: { base_revision: number; after: string | null };
}

export type HistoryListener = (history: History) => void;

export type HistoryPageLimit =
  | { kind: "count"; value: number }
  | { kind: "turns"; value: number };

interface HistoryPageMetrics {
  segments_read: number;
  rows_read: number;
  decoded_body_bytes: number;
  page_bytes: number;
}

export type HistoryScope = "current" | number;

export interface DisplayHistoryPage {
  messages: Message[];
  cursor: number;
  hasMoreBefore: boolean;
  totalTurns: number;
  segment: SegmentRecord | undefined;
  previousSegment: SegmentRecord | undefined;
  nextSegment: SegmentRecord | undefined;
  handover: string | undefined;
  metrics: HistoryPageMetrics;
}

const historyEncoder = new TextEncoder();

export class ConversationEngine {
  readonly #characterName: string;
  readonly #thread: string;
  readonly #conversationDir: string;
  readonly #historyDbPath: string;
  #messages: MessageStore;
  #segments: SegmentReader;
  #revision = 0;
  #closed = false;
  #tailStart: number;
  #tailAnchor: string | null;
  readonly #deltaImages = new Map<string, string>();
  readonly #onHistory: HistoryListener | undefined;

  private constructor(
    characterName: string,
    thread: string,
    conversationDir: string,
    historyDbPath: string,
    messages: MessageStore,
    segments: SegmentReader,
    onHistory: HistoryListener | undefined,
  ) {
    this.#characterName = characterName;
    this.#thread = thread;
    this.#conversationDir = conversationDir;
    this.#historyDbPath = historyDbPath;
    this.#messages = messages;
    this.#segments = segments;
    this.#onHistory = onHistory;
    registerConversation(conversationDir, this);
    const tail = tailOf(messages.messages());
    this.#tailStart = tail.start;
    this.#tailAnchor = tail.anchor;
  }

  static async load(
    characterName: string,
    dataDir: string,
    onHistory?: HistoryListener,
    thread: string = MAIN_THREAD,
  ): Promise<ConversationEngine> {
    const conversationDir = threadDataDir(dataDir, characterName, thread);
    const historyDbPath = join(dataDir, HISTORY_DB_FILE);
    const messages = await MessageStore.load(conversationOf(dataDir, characterName, thread));
    const segments = await SegmentReader.load({
      dir: conversationDir,
      dbPath: historyDbPath,
      archiveKey: archiveKey(characterName, thread),
      createHistoryDb: true,
    });
    return new ConversationEngine(
      characterName,
      thread,
      conversationDir,
      historyDbPath,
      messages,
      segments,
      onHistory,
    );
  }

  get characterName(): string {
    return this.#characterName;
  }

  get thread(): string {
    return this.#thread;
  }

  get conversationDir(): string {
    return this.#conversationDir;
  }

  messages(): readonly Message[] {
    return this.#messages.messages();
  }

  messageCount(): number {
    return this.#messages.messageCount();
  }

  turnCount(): number {
    return this.#messages.turnCount();
  }

  userTurnCount(): number {
    return this.#messages.userTurnCount();
  }

  startedAt(): string | undefined {
    return this.#messages.startedAt();
  }

  segments(): SegmentReader {
    return this.#segments;
  }

  currentRevision(): number {
    return this.#revision;
  }

  messagesThroughLastUserTurn(): Message[] {
    return this.#messages.messagesThroughLastUserTurn();
  }

  messagesAfterLastUserTurn(): Message[] {
    return this.#messages.messagesAfterLastUserTurn();
  }

  pendingRegenAlt(): PendingAlt | undefined {
    return this.#messages.pendingRegenAlt();
  }

  displayHistoryPage(
    scope: HistoryScope,
    before: number | undefined,
    limit: HistoryPageLimit,
  ): DisplayHistoryPage | undefined {
    return scope === "current" ? this.#currentPage(before, limit) : this.#segmentPage(scope, before, limit);
  }

  #currentPage(before: number | undefined, limit: HistoryPageLimit): DisplayHistoryPage {
    const active = mergeToolLoopMessages([...this.#messages.messages()]);
    const end = Math.min(before ?? active.length, active.length);
    const start =
      limit.kind === "count"
        ? Math.max(0, end - limit.value)
        : activeStartForTurns(active, end, limit.value);
    const messages = active.slice(start, end);
    return {
      messages,
      cursor: start,
      hasMoreBefore: start > 0,
      totalTurns: countUserTurns(active),
      segment: undefined,
      previousSegment: this.#segments.latestEntry(),
      nextSegment: undefined,
      handover: this.#segments.priorContext().handover,
      metrics: {
        segments_read: 0,
        rows_read: 0,
        decoded_body_bytes: 0,
        page_bytes: encodedMessageBytes(messages),
      },
    };
  }

  #segmentPage(
    index: number,
    before: number | undefined,
    limit: HistoryPageLimit,
  ): DisplayHistoryPage | undefined {
    const segment = this.#segments.entry(index);
    if (segment === undefined) return undefined;
    const bounds = this.#segments.displayBounds(index) ?? { start: 0, end: 0 };
    const end = Math.min(Math.max(before ?? bounds.end, bounds.start), bounds.end);
    const start = Math.max(
      bounds.start,
      limit.kind === "count" ? end - limit.value : this.#segments.startForTurns(index, end, limit.value),
    );
    const slice = this.#segments.readDisplayRange(index, start, end);
    const messages = mergeToolLoopMessages(slice.messages);
    return {
      messages,
      cursor: start,
      hasMoreBefore: start > bounds.start,
      totalTurns: this.#segments.turnCount(index),
      segment,
      previousSegment: this.#segments.entryBefore(index),
      nextSegment: this.#segments.entryAfter(index),
      handover: this.#segments.handoverBefore(index),
      metrics: {
        ...slice.metrics,
        page_bytes: encodedMessageBytes(messages),
      },
    };
  }

  async appendMessage(msg: Message): Promise<void> {
    return await withConversation(this.#conversationDir, "update", async () => {
      await this.#messages.append(msg);
      this.#advanceRevision();
      this.#broadcastDelta();
    });
  }

  async saveNotes(sent: readonly { msg_id: string; notes: MessageNote[] }[]): Promise<void> {
    return await withConversation(this.#conversationDir, "update", async () => {
      const first = await this.#messages.setNotes(sent);
      if (first === undefined) return;
      const messages = this.#messages.messages();
      let anchor: string | null = null;
      for (const group of toolLoopGroups(messages)) {
        const start = messages.indexOf(required(group[0]));
        if (start > first) break;
        this.#tailStart = start;
        this.#tailAnchor = anchor;
        anchor = required(mergeToolLoopMessages(group)[0]).msg_id;
      }
      this.#advanceRevision();
      this.#broadcastDelta();
    });
  }

  async recoverInterruptedToolLoop(reason: string): Promise<number> {
    return await withConversation(this.#conversationDir, "update", async () => {
      const recovered = await this.#messages.recoverInterruptedToolLoop(
        `m_${crypto.randomUUID()}`,
        new Date().toISOString(),
        reason,
      );
      if (recovered > 0) {
        this.#advanceRevision();
        this.broadcastHistory();
      }
      return recovered;
    });
  }

  async editMessage(msgId: string, newContent: string): Promise<void> {
    return await withConversation(this.#conversationDir, "rewrite", async () => {
      await this.#messages.edit(msgId, newContent);
      this.#advanceRevision();
      this.broadcastHistory();
    });
  }

  async readyForAnotherWake(opener: string): Promise<WakeStanding> {
    return await withConversation(this.#conversationDir, "update", async () => {
      const messages = this.#messages.messages();
      const standing = wakeStanding(messages);
      const first = messages.find(isWakeOpener);
      if (standing === "unanswered" && first !== undefined) await this.editMessage(first.msg_id, opener);
      return standing;
    });
  }

  async deleteMessages(msgIds: readonly string[]): Promise<void> {
    return await withConversation(this.#conversationDir, "rewrite", async () => {
      const doomed = new Set(msgIds);
      const attempts = attemptsIn(this.#messages.messages().filter((message) => doomed.has(message.msg_id)));
      await this.#messages.deleteAll(msgIds);
      const kept = new Set(attemptsIn(this.#messages.messages()));
      forgetAttempts(
        { data: dirname(this.#historyDbPath), character: this.#characterName, thread: this.#thread },
        attempts.filter((attempt) => !kept.has(attempt)),
      );
      this.#advanceRevision();
      this.broadcastHistory();
    });
  }

  async replaceMessages(replacements: readonly Message[]): Promise<void> {
    return await withConversation(this.#conversationDir, "rewrite", async () => {
      await this.#messages.replace(replacements);
      this.#advanceRevision();
      this.broadcastHistory();
    });
  }

  async replaceAfterLastUserTurn(newMessages: Message[]): Promise<number> {
    return await this.#rewriteTail((messages) => {
      const { start } = lastReply(messages);
      return { start, anchor: messages[start - 1]?.msg_id ?? null };
    }, async () => await this.#messages.replaceAfterLastUserTurn(newMessages));
  }

  async replaceFrom(msgId: string, newMessages: Message[]): Promise<void> {
    await this.#rewriteTail(
      (messages) => tailOf(messages.slice(0, messages.findIndex((message) => message.msg_id === msgId) + 1)),
      async () => { await this.#messages.replaceFrom(msgId, newMessages); },
    );
  }

  async #rewriteTail<T>(from: (messages: readonly Message[]) => Tail, write: () => Promise<T>): Promise<T> {
    return await withConversation(this.#conversationDir, "rewrite", async () => {
      this.#tailFrom(from(this.#messages.messages()));
      const written = await write();
      this.#advanceRevision();
      this.#broadcastDelta();
      return written;
    });
  }

  reply(msgId: string): { reply: Reply; archived: boolean } | undefined {
    const active = replyIn(this.#messages.messages(), msgId);
    if (active !== undefined) return { reply: active, archived: false };
    const archived = this.#segments.replyMessages(msgId);
    const found = archived === undefined ? undefined : replyIn(archived, msgId);
    return found === undefined ? undefined : { reply: found, archived: true };
  }

  async attemptOf(msgId: string, index: number): Promise<string> {
    const found = this.reply(msgId);
    const slot = found?.reply.attempts[index];
    if (found === undefined || slot === undefined) throw new MessageNotFound(msgId);
    if (slot.attempt !== undefined) return slot.attempt;
    if (found.archived) return this.#segments.stampAttempt(found.reply.msgId, found.reply.alternatives ? index : undefined, slot.shown, newAttemptId());
    return await withConversation(this.#conversationDir, "update", async () => {
      const before = this.#messages.messages();
      const attempt = await this.#messages.stampAttempt(found.reply.msgId, index, newAttemptId());
      if (this.#messages.messages() !== before) {
        this.#advanceRevision();
        this.broadcastHistory();
      }
      return attempt;
    });
  }

  async selectAlt(msgId: string, index: number): Promise<AltSelection> {
    return await withConversation(this.#conversationDir, "rewrite", async () => {
      const selection = await this.#messages.selectAlt(msgId, index);
      this.#advanceRevision();
      this.broadcastHistory();
      return selection;
    });
  }

  async reload(): Promise<void> {
    return await withConversation(this.#conversationDir, "rewrite", async () => {
      if (this.#closed) return;
      this.#messages = await MessageStore.load(conversationOf(dirname(this.#historyDbPath), this.#characterName, this.#thread));
      this.#segments.close();
      this.#segments = await SegmentReader.load({
        dir: this.#conversationDir,
        dbPath: this.#historyDbPath,
        archiveKey: archiveKey(this.#characterName, this.#thread),
        createHistoryDb: true,
      });
      this.#advanceRevision();
      this.broadcastHistory();
    });
  }

  close(): void {
    this.#closed = true;
    this.#segments.close();
  }

  async closeWhenIdle(): Promise<void> {
    await outsideConversation(async () => { await withConversation(this.#conversationDir, "update", async () => { this.close(); }); });
  }

  historySnapshot(config: unknown): History {
    const messages = structuredClone(mergeToolLoopMessages([...this.#messages.messages()]));
    embedMessagesImageData(messages);
    const previous = this.#segments.latestEntry();
    const { handover } = this.#segments.priorContext();
    const history: History = {
      messages,
      ...(previous === undefined ? {} : { previous_segment: presentSegment(previous) }),
      ...(handover === undefined ? {} : { handover }),
      config,
      selected_character: this.#characterName,
      selected_thread: this.#thread,
      revision: this.#revision,
    };
    return history;
  }

  broadcastHistory(): void {
    this.#resetTail();
    this.#onHistory?.(this.historySnapshot({}));
  }

  #resetTail(): void {
    this.#deltaImages.clear();
    this.#tailFrom(tailOf(this.#messages.messages()));
  }

  #tailFrom({ start, anchor }: Tail): void {
    this.#tailStart = start;
    this.#tailAnchor = anchor;
  }

  #broadcastDelta(): void {
    const messages = this.#messages.messages();
    const suffix = messages.slice(this.#tailStart);
    const groups = toolLoopGroups(suffix);
    const merged = mergeToolLoopMessages(suffix);
    if (this.#onHistory !== undefined) {
      const outgoing = structuredClone(merged);
      const paths = new Set<string>();
      for (const message of outgoing) {
        for (const image of [...message.images, ...(message.alternatives ?? []).flatMap(alt => alt.images)]) {
          paths.add(image.path);
          const data = image.data ?? this.#deltaImages.get(image.path) ?? imageDataFor(image);
          if (data !== undefined) { image.data = data; this.#deltaImages.set(image.path, data); }
        }
      }
      for (const path of this.#deltaImages.keys()) if (!paths.has(path)) this.#deltaImages.delete(path);
      this.#onHistory({
        messages: outgoing, config: {}, selected_character: this.#characterName,
        selected_thread: this.#thread, revision: this.#revision,
        delta: { base_revision: this.#revision - 1, after: this.#tailAnchor },
      });
    }
    const tail = groups.at(-1)?.[0];
    if (tail !== undefined) this.#tailStart = messages.lastIndexOf(tail);
    this.#tailAnchor = merged.at(-2)?.msg_id ?? this.#tailAnchor;
  }

  #advanceRevision(): void {
    this.#revision += 1;
  }

}

interface Tail {
  start: number;
  anchor: string | null;
}

function tailOf(messages: readonly Message[]): Tail {
  const groups = toolLoopGroups(messages);
  const tail = groups.at(-1)?.[0];
  const previous = groups.at(-2);
  return {
    start: tail === undefined ? 0 : messages.lastIndexOf(tail),
    anchor: previous === undefined ? null : mergeToolLoopMessages(previous)[0]?.msg_id ?? null,
  };
}

function activeStartForTurns(active: readonly Message[], end: number, turns: number): number {
  if (turns === 0) return end;
  const users = active.flatMap((message, index) => (message.role === "user" && index < end ? [index] : []));
  return users[users.length - turns] ?? 0;
}

function countUserTurns(messages: readonly Message[]): number {
  return messages.filter((message) => message.role === "user").length;
}

function encodedMessageBytes(messages: readonly Message[]): number {
  return historyEncoder.encode(JSON.stringify(messages)).byteLength;
}

