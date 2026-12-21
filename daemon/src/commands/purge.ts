import { existsSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

import { archiveKey, threadOfArchiveKey } from "../config/dirs.ts";
import type { ConversationEngine } from "../engine/conversation.ts";
import { attemptsIn, forgetAttempts } from "../engine/marks.ts";
import { HISTORY_DB_FILE, HistoryStore } from "../engine/history_store.ts";
import { mergeToolLoopMessages, turnMsgIds } from "../engine/merge.ts";
import { deriveContentFromBlocks, isToolResultOnly } from "../engine/message_store.ts";
import type { Message } from "../engine/types.ts";
import { asNaive, localDateTime, resolveInZone } from "../ledger/zoned.ts";
import { shoreLog } from "../log.ts";
import { required } from "../util/required.ts";
import type { OperationInput, OperationResult } from "../operations/types.ts";
import type { PurgedThread, PurgeHandover, PurgeRemoved, PurgeCommit } from "../protocol/operations.ts";
import { footprintParts, footprintsOf, forgetFootprints, wakeTurn, type Footprint } from "../storage/footprints.ts";
import { purgeAgySessions, purgeClaudeSessions, type AgySessionHolder } from "../storage/purge_sessions.ts";
import { displayCopyPath, isSentPicture } from "../storage/sent_pictures.ts";
import { unpack, withStorage } from "../storage/store.ts";
import { characterTexts } from "../texts/texts.ts";
import { parseCommit, undoCommits, type TurnCommit } from "../tools/turn_commits.ts";
import { pruneTurns, type WorkspaceTurns } from "../tools/workspace_turns.ts";
import { resolveRef, rewindDeleted } from "./conversation.ts";
import { announcePurge } from "./purge_listeners.ts";
import { findReaders, readingCalls, type PurgedSpan, type ThreadMessages } from "./purge_readers.ts";
import { engineError, invalidRequest, notFound } from "./errors.ts";
import { withConversation } from "../engine/lifecycle.ts";

export interface PurgeContext {
  engine: ConversationEngine;
  data: string;
  character: string;
  threads: readonly string[];
  archived: readonly string[];
  engineFor: (thread: string) => Promise<ConversationEngine>;
  turns: WorkspaceTurns;
  captures?: { purgeTurns(scope: { character: string; thread: string; turns: readonly string[]; since: Date }): number } | undefined;
  claudeConfigDirs: () => readonly string[];
  agy?: AgySessionHolder | undefined;
  refreshIndex?: (rewritten: readonly string[]) => Promise<void>;
  zone: string;
}

type Taken = { thread: string; messages: Message[] } & ({ engine: ConversationEngine } | { key: string; segment: number });

type Args = OperationInput<"purge">;

function startsTurn(message: Message): boolean {
  return message.role === "user" && !isToolResultOnly(message);
}

function turnFrom(messages: readonly Message[], start: number): Message[] {
  const end = messages.findIndex((message, index) => index > start && startsTurn(message));
  return messages.slice(start, end === -1 ? undefined : end);
}

function refsOf(value: Args["refs"]): string[] {
  if (value === undefined) return [];
  return typeof value === "string" ? [value] : [...value];
}

const opened = new WeakMap<PurgeContext, Map<string, Promise<ConversationEngine | undefined>>>();

async function openThread(ctx: PurgeContext, thread: string): Promise<ConversationEngine | undefined> {
  const held = opened.get(ctx) ?? new Map<string, Promise<ConversationEngine | undefined>>();
  opened.set(ctx, held);
  const opening = held.get(thread) ?? ctx.engineFor(thread).catch((error: unknown) => {
    shoreLog.warn(`shore: purge skipped thread "${thread}" (failed to open): ${String(error)}`);
    return undefined;
  });
  held.set(thread, opening);
  return await opening;
}

function refTargets(ctx: PurgeContext, refs: readonly string[]): Taken[] {
  const raw = [...ctx.engine.messages()];
  const merged = mergeToolLoopMessages(raw);
  const taken: Taken[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const msgId = resolveRef(merged, ref);
    const chosen = raw.findIndex((message) => message.msg_id === msgId);
    if (chosen === -1) throw notFound(`message not found: ${msgId}`);
    if (seen.has(msgId)) continue;
    const found = refTarget(ctx, raw, chosen);
    for (const message of found.flatMap((each) => each.messages)) seen.add(message.msg_id);
    taken.push(...found);
  }
  return taken;
}

function refTarget(ctx: PurgeContext, raw: readonly Message[], chosen: number): Taken[] {
  const start = raw.findLastIndex((message, index) => index <= chosen && startsTurn(message));
  const opener = raw[start];
  if (opener !== undefined && start === chosen) return [{ thread: ctx.engine.thread, engine: ctx.engine, messages: turnFrom(raw, start) }];
  const ids = new Set(turnMsgIds(raw, required(raw[chosen]).msg_id));
  return [{ thread: ctx.engine.thread, engine: ctx.engine, messages: raw.filter((message) => ids.has(message.msg_id)) }];
}

function segmentTargets(ctx: PurgeContext, store: HistoryStore, idx: number): Taken[] {
  const key = archiveKey(ctx.character, ctx.engine.thread);
  if (store.entry(key, idx) === undefined) throw notFound(`segment ${String(idx)} not found in "${ctx.engine.thread}"`);
  return [{ thread: ctx.engine.thread, segment: idx, key, messages: store.readSegment(key, idx) }];
}

async function sinceTargets(ctx: PurgeContext, store: HistoryStore, since: number): Promise<Taken[]> {
  const after = (messages: readonly Message[]): Message[] => {
    const start = messages.findIndex((message) => startsTurn(message) && Date.parse(message.timestamp) >= since);
    return start === -1 ? [] : messages.slice(start);
  };
  const taken: Taken[] = [];
  for (const thread of ctx.threads) {
    const engine = thread === ctx.engine.thread ? ctx.engine : await openThread(ctx, thread);
    if (engine !== undefined) taken.push({ thread, engine, messages: after(engine.messages()) });
  }
  for (const thread of [...ctx.threads, ...ctx.archived]) {
    const key = archiveKey(ctx.character, thread);
    for (const entry of store.entries(key)) taken.push({ thread, segment: entry.idx, key, messages: after(store.readSegment(key, entry.idx)) });
  }
  return taken;
}

function sinceOf(text: string, zone: string): number {
  const local = localDateTime(text);
  if (local !== undefined) return resolveInZone(asNaive(local), zone);
  const at = /[zZ]|[+-]\d{2}:?\d{2}$/.test(text.trim()) ? Date.parse(text) : Number.NaN;
  if (Number.isNaN(at)) throw invalidRequest(`Invalid since timestamp ${JSON.stringify(text)}: expected local time (e.g. 2026-12-09 14:30) or RFC 3339 with offset (e.g. 2026-12-09T14:30:00+11:00)`);
  return at;
}

async function picked(ctx: PurgeContext, store: HistoryStore, args: Args): Promise<Taken[]> {
  const refs = refsOf(args.refs);
  const given = [refs.length > 0, args.segment !== undefined && args.segment !== null, args.since !== undefined && args.since !== null].filter(Boolean).length;
  if (given !== 1) throw invalidRequest("Specify exactly one of refs, segment, or since");
  if (refs.length > 0) return refTargets(ctx, refs);
  if (typeof args.segment === "number") return segmentTargets(ctx, store, args.segment);
  return await sinceTargets(ctx, store, sinceOf(String(args.since), ctx.zone));
}

function placeOf(taken: Taken): string {
  return "key" in taken ? `${taken.key}\u0000${String(taken.segment)}` : taken.thread;
}

async function withCopies(ctx: PurgeContext, store: HistoryStore, taken: readonly Taken[]): Promise<Taken[]> {
  const ids = new Set(taken.flatMap((each) => each.messages.map((message) => message.msg_id)));
  const places = new Set(taken.map(placeOf));
  const copies: Taken[] = [];
  for (const thread of ctx.threads.filter((each) => !places.has(each))) {
    const engine = await openThread(ctx, thread);
    if (engine !== undefined) copies.push({ thread, engine, messages: engine.messages().filter((message) => ids.has(message.msg_id)) });
  }
  const segments = new Map(store.archivedCopies(ctx.character, [...ids]).map((copy) => [`${copy.archiveKey}\u0000${String(copy.segment)}`, copy]));
  for (const [place, { archiveKey: key, segment }] of segments) {
    if (!places.has(place)) copies.push({ thread: threadOfArchiveKey(ctx.character, key), segment, key, messages: store.readSegment(key, segment).filter((message) => ids.has(message.msg_id)) });
  }
  return [...taken, ...copies.filter((each) => each.messages.length > 0)];
}

async function targets(ctx: PurgeContext, store: HistoryStore, args: Args): Promise<Taken[]> {
  return await withCopies(ctx, store, (await picked(ctx, store, args)).filter((each) => each.messages.length > 0));
}

interface TurnRef {
  thread: string;
  turn: string;
}

function turnsOf(taken: Taken): TurnRef[] {
  const refs: TurnRef[] = [];
  for (const message of taken.messages) {
    if (message.wake !== undefined) refs.push({ thread: message.wake.thread, turn: wakeTurn(message.wake.at) });
    for (const attempt of [message.attempt, ...(message.alternatives ?? []).map((alternative) => alternative.attempt)]) {
      if (attempt !== undefined) refs.push({ thread: taken.thread, turn: attempt });
    }
  }
  return refs;
}

function spanOf(taken: Taken): PurgedSpan {
  const times = taken.messages.map((message) => Date.parse(message.timestamp)).filter((at) => !Number.isNaN(at));
  return {
    thread: taken.thread,
    ids: [...new Set([...taken.messages.map((message) => message.msg_id), ...turnsOf(taken).map((ref) => ref.turn)])],
    messages: taken.messages,
    from: Math.min(...times),
    to: Math.max(...times),
  };
}

async function removeTaken(ctx: PurgeContext, store: HistoryStore, taken: Taken): Promise<PurgedThread> {
  const ids = taken.messages.map((message) => message.msg_id);
  if ("key" in taken) {
    const gone = store.purgeSegmentMessages(taken.key, taken.segment, ids);
    forgetAttempts({ data: ctx.data, character: ctx.character, thread: taken.thread }, attemptsIn(gone));
    return { thread: taken.thread, deleted: gone.map((message) => message.msg_id), segment: taken.segment };
  }
  const engine = taken.engine;
  const before = [...engine.messages()];
  const present = ids.filter((id) => before.some((message) => message.msg_id === id));
  try {
    await withConversation(engine.conversationDir, "rewrite", async () => { await engine.deleteMessages(present); });
  } catch (error) {
    throw engineError(error);
  }
  const workspace = await rewindDeleted(engine, ctx.turns, before, new Set(present));
  await pruneTurns(ctx.turns, engine.thread, engine.messages(), { now: true });
  return workspace === undefined ? { thread: taken.thread, deleted: present, segment: null } : { thread: taken.thread, deleted: present, segment: null, workspace };
}

function pictureNames(messages: readonly Message[]): string[] {
  const paths = messages.flatMap((message) => [...message.images, ...(message.alternatives ?? []).flatMap((alternative) => alternative.images)]).map((image) => image.path);
  return [...new Set(paths.filter(isSentPicture))];
}

function stillShown(ctx: PurgeContext, store: HistoryStore, path: string): boolean {
  const name = basename(path);
  return store.imagesNamed(ctx.character, name) || withStorage(ctx.data, (db) => (db.query("SELECT content FROM conversation_lines WHERE character = ?1").iterate(ctx.character) as IteratorObject<{ content: Uint8Array }>)
    .some((row) => unpack(row.content).includes(name)));
}

function removePictures(ctx: PurgeContext, store: HistoryStore, messages: readonly Message[]): number {
  let removed = 0;
  for (const path of pictureNames(messages)) {
    if (stillShown(ctx, store, path)) continue;
    if (existsSync(path)) removed += 1;
    rmSync(path, { force: true });
    rmSync(displayCopyPath(path), { force: true });
  }
  return removed;
}

interface Swept {
  removed: PurgeRemoved;
  pushed: PurgeCommit[];
  moved: PurgeCommit[];
}

async function sweepFootprints(ctx: PurgeContext, refs: readonly TurnRef[], since: ReadonlyMap<string, number>, removed: PurgeRemoved): Promise<{ pushed: TurnCommit[]; moved: TurnCommit[] }> {
  const commits: { at: string; commit: TurnCommit }[] = [];
  const left = { pushed: [] as TurnCommit[], moved: [] as TurnCommit[] };
  for (const [thread, from] of since) {
    const turns = [...new Set(refs.filter((ref) => ref.thread === thread).map((ref) => ref.turn))];
    const found: Footprint[] = footprintsOf(ctx.data, { character: ctx.character, thread, turns, since: new Date(from).toISOString() });
    const own = found.filter((footprint) => turns.includes(footprint.turn));
    for (const footprint of own.filter((each) => each.kind === "message")) {
      const [elsewhere, msgId] = footprintParts(footprint.value);
      const engine = await openThread(ctx, elsewhere);
      if (engine?.messages().some((message) => message.msg_id === msgId) === true) {
        await engine.deleteMessages([msgId]);
        removed.messages += 1;
      }
    }
    for (const footprint of own.filter((each) => each.kind === "commit")) {
      const commit = parseCommit(footprint.value);
      if (commit !== undefined) commits.push({ at: footprint.at, commit });
    }
    const sessions = purgeClaudeSessions(ctx.data, ctx.character, thread, found.filter((each) => each.kind === "session").map((each) => each.value), ctx.claudeConfigDirs());
    removed.sessions += sessions.sessions;
    removed.transcript_entries += sessions.entries;
    removed.claude_code_files += sessions.files;
    if (ctx.agy !== undefined) removed.sessions += purgeAgySessions(ctx.agy, own.filter((each) => each.kind === "agy").map((each) => each.value));
    removed.captures += ctx.captures?.purgeTurns({ character: ctx.character, thread, turns, since: new Date(from) }) ?? 0;
    forgetFootprints(ctx.data, ctx.character, thread, turns);
  }
  const undone = await undoCommits(ctx.turns, commits.toSorted((a, b) => a.at.localeCompare(b.at)).map((each) => each.commit));
  removed.commits += undone.undone.length;
  left.pushed.push(...undone.pushed);
  left.moved.push(...undone.moved);
  return left;
}

function withoutOutputs(messages: readonly Message[], calls: ReadonlySet<string>, text: string): { messages: Message[]; cleared: number } {
  let cleared = 0;
  const changed = messages.flatMap((message) => {
    if (!message.content_blocks.some((block) => block.type === "tool_result" && calls.has(block.tool_use_id))) return [];
    const blocks = message.content_blocks.map((block) => {
      if (block.type !== "tool_result" || !calls.has(block.tool_use_id)) return block;
      cleared += 1;
      return { ...block, content: text };
    });
    return [{ ...message, content_blocks: blocks, content: deriveContentFromBlocks(blocks, true) }];
  });
  return { messages: changed, cleared };
}

async function clearOutputs(ctx: PurgeContext, store: HistoryStore, spans: readonly PurgedSpan[]): Promise<{ cleared: number; rewritten: string[] }> {
  const reading = readingCalls(spans, ctx.zone);
  const text = characterTexts(ctx.character).always("purged_output");
  const since = Math.min(...spans.map((span) => span.from));
  let cleared = 0;
  const rewritten: string[] = [];
  for (const thread of ctx.threads) {
    const engine = thread === ctx.engine.thread ? ctx.engine : await openThread(ctx, thread);
    const calls = engine === undefined ? new Set<string>() : reading(engine.messages());
    if (engine === undefined || calls.size === 0) continue;
    const cut = withoutOutputs(engine.messages(), calls, text);
    await engine.replaceMessages(cut.messages);
    cleared += cut.cleared;
    rewritten.push(thread);
  }
  for (const key of store.archiveKeys(ctx.character)) {
    for (const entry of store.entries(key).filter((each) => Date.parse(each.last_message_at ?? "") >= since)) {
      const messages = store.readSegment(key, entry.idx);
      const calls = reading(messages);
      if (calls.size === 0) continue;
      const cut = withoutOutputs(messages, calls, text);
      store.replaceSegmentMessages(key, entry.idx, cut.messages);
      cleared += cut.cleared;
    }
  }
  return { cleared, rewritten };
}

function scrubStorage(data: string): void {
  try {
    withStorage(data, (db) => {
      db.run("PRAGMA incremental_vacuum");
      db.run("PRAGMA wal_checkpoint(TRUNCATE)");
    });
  } catch (error) {
    shoreLog.warn(`shore: failed to vacuum shore.db after purge; freed pages may remain until next checkpoint: ${String(error)}`);
  }
}

async function liveThreads(ctx: PurgeContext): Promise<ThreadMessages[]> {
  const found: ThreadMessages[] = [];
  for (const thread of ctx.threads) {
    const engine = thread === ctx.engine.thread ? ctx.engine : await openThread(ctx, thread);
    if (engine !== undefined) found.push({ thread, messages: engine.messages() });
  }
  return found;
}

async function sweep(ctx: PurgeContext, store: HistoryStore, taken: readonly Taken[], removed: PurgeRemoved): Promise<Swept> {
  const refs = taken.flatMap(turnsOf);
  const since = new Map<string, number>();
  for (const each of taken) {
    const from = spanOf(each).from;
    for (const thread of new Set([each.thread, ...turnsOf(each).map((ref) => ref.thread)])) since.set(thread, Math.min(since.get(thread) ?? from, from));
  }
  const left = await sweepFootprints(ctx, refs, since, removed);
  removed.pictures += removePictures(ctx, store, taken.flatMap((each) => each.messages));
  return { removed, ...left };
}

function handoversSince(store: HistoryStore, character: string, taken: readonly Taken[]): PurgeHandover[] {
  const since = new Map<string, number>();
  for (const { thread, from } of taken.map(spanOf)) since.set(thread, Math.min(since.get(thread) ?? from, from));
  return [...since].flatMap(([thread, from]) => store.entries(archiveKey(character, thread))
    .filter((entry) => entry.handover !== undefined && Date.parse(entry.compacted_at) >= from)
    .map((entry) => ({ thread, segment: entry.idx })));
}

export async function purge(ctx: PurgeContext, args: Args): Promise<OperationResult<"purge">> {
  const named = args.thread ?? undefined;
  const engine = named === undefined ? ctx.engine : await ctx.engineFor(named);
  const here: PurgeContext = { ...ctx, engine };
  const store = HistoryStore.open(join(ctx.data, HISTORY_DB_FILE));
  try {
    const taken = await targets(here, store, args);
    if (taken.length === 0) throw notFound("No matching messages to purge");
    if (args.dry_run === true) {
      const threads: PurgedThread[] = taken.map((each) => ({
        thread: each.thread,
        deleted: each.messages.map((message) => message.msg_id),
        segment: "segment" in each ? each.segment : null,
      }));
      const removed: PurgeRemoved = { messages: threads.reduce((sum, each) => sum + each.deleted.length, 0), sessions: 0, transcript_entries: 0, claude_code_files: 0, captures: 0, pictures: 0, commits: 0, outputs: 0 };
      const readers = findReaders(await liveThreads(here), taken.map(spanOf), ctx.zone);
      return { dry_run: true, threads, removed, pushed: [], moved: [], readers, handovers: handoversSince(store, ctx.character, taken) };
    }
    const threads: PurgedThread[] = [];
    for (const each of taken) threads.push(await removeTaken(here, store, each));
    const removed: PurgeRemoved = { messages: threads.reduce((sum, each) => sum + each.deleted.length, 0), sessions: 0, transcript_entries: 0, claude_code_files: 0, captures: 0, pictures: 0, commits: 0, outputs: 0 };
    const swept = await sweep(here, store, taken, removed);
    const readers = findReaders(await liveThreads(here), taken.map(spanOf), ctx.zone);
    const outputs = await clearOutputs(here, store, taken.map(spanOf));
    swept.removed.outputs = outputs.cleared;
    await ctx.refreshIndex?.(outputs.rewritten);
    scrubStorage(ctx.data);
    announcePurge(ctx.character);
    return { threads, removed: swept.removed, pushed: swept.pushed, moved: swept.moved, readers, handovers: handoversSince(store, ctx.character, taken) };
  } finally {
    store.close();
  }
}
