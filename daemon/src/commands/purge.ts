import { existsSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

import type { CapturePurge } from "../call_store.ts";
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
import { repliesGone, resolveRef, rewindDeleted } from "./conversation.ts";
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
  captures?: { purgeTurns(scopes: readonly CapturePurge[], dryRun?: boolean): number } | undefined;
  claudeConfigDirs: () => readonly string[];
  agy?: AgySessionHolder | undefined;
  refreshIndex?: (rewritten: readonly string[]) => Promise<void>;
  zone: string;
}

type Taken = { thread: string; messages: Message[] } & ({ engine: ConversationEngine } | { key: string; segment: number; whole: boolean });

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
  return [{ thread: ctx.engine.thread, segment: idx, key, whole: true, messages: store.readSegment(key, idx) }];
}

function inSegment(store: HistoryStore, key: string, segment: number, thread: string, pick: (messages: readonly Message[]) => Message[]): Taken {
  const all = store.readSegment(key, segment);
  const messages = pick(all);
  return { thread, segment, key, messages, whole: messages.length === all.length };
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
    for (const { idx: segment } of store.entries(key)) taken.push(inSegment(store, key, segment, thread, after));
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

function segmentPlace(key: string, segment: number): string {
  return `${key}\u0000${String(segment)}`;
}

function placeOf(taken: Taken): string {
  return "key" in taken ? segmentPlace(taken.key, taken.segment) : taken.thread;
}

function spotOf(place: string, msgId: string): string {
  return `${place}\u0000${msgId}`;
}

async function withCopies(ctx: PurgeContext, store: HistoryStore, taken: readonly Taken[]): Promise<Taken[]> {
  const ids = new Set(taken.flatMap((each) => each.messages.map((message) => message.msg_id)));
  const places = new Set(taken.map(placeOf));
  const copies: Taken[] = [];
  for (const thread of ctx.threads.filter((each) => !places.has(each))) {
    const engine = await openThread(ctx, thread);
    if (engine !== undefined) copies.push({ thread, engine, messages: engine.messages().filter((message) => ids.has(message.msg_id)) });
  }
  const segments = new Map(store.archivedCopies(ctx.character, [...ids]).map((copy) => [segmentPlace(copy.archiveKey, copy.segment), copy]));
  for (const [place, { archiveKey: key, segment }] of segments) {
    if (!places.has(place)) copies.push(inSegment(store, key, segment, threadOfArchiveKey(ctx.character, key), (messages) => messages.filter((message) => ids.has(message.msg_id))));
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

interface Preview {
  threads: PurgedThread[];
  putBack: ReadonlySet<string>;
}

function previewed(taken: readonly Taken[]): Preview {
  const gone = new Map<string, Set<string>>();
  const putBack = new Set<string>();
  const threads = taken.map((each) => {
    const before = gone.get(placeOf(each)) ?? new Set<string>();
    const messages = each.messages.filter((message) => !before.has(message.msg_id));
    const deleted = messages.map((message) => message.msg_id);
    if ("engine" in each && repliesGone(each.engine.messages().filter((message) => !before.has(message.msg_id)), new Set(deleted)).last) {
      for (const { attempt } of messages) if (attempt !== undefined) putBack.add(attempt);
    }
    gone.set(placeOf(each), new Set([...before, ...deleted]));
    return { thread: each.thread, deleted, segment: "segment" in each ? each.segment : null };
  });
  return { threads, putBack };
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
  const workspace = await rewindDeleted(engine, ctx.turns, before, new Set(present), { dropPushed: true });
  await pruneTurns(ctx.turns, engine.thread, engine.messages(), { now: true });
  return workspace === undefined ? { thread: taken.thread, deleted: present, segment: null } : { thread: taken.thread, deleted: present, segment: null, workspace };
}

function pictureNames(messages: readonly Message[]): string[] {
  const paths = messages.flatMap((message) => [...message.images, ...(message.alternatives ?? []).flatMap((alternative) => alternative.images)]).map((image) => image.path);
  return [...new Set(paths.filter(isSentPicture))];
}

function msgIdOf(line: string): string | undefined {
  try {
    return (JSON.parse(line) as { msg_id?: string } | null)?.msg_id;
  } catch {
    return undefined;
  }
}

function stillShown(ctx: PurgeContext, store: HistoryStore, path: string, gone: ReadonlySet<string>): boolean {
  const name = basename(path);
  if (store.messagesWithImage(ctx.character, name).some((each) => !gone.has(spotOf(segmentPlace(each.archiveKey, each.segment), each.msg_id)))) return true;
  return withStorage(ctx.data, (db) => (db.query("SELECT thread, content FROM conversation_lines WHERE character = ?1").iterate(ctx.character) as IteratorObject<{ thread: string; content: Uint8Array }>)
    .some((row) => {
      const line = unpack(row.content);
      return line.includes(name) && !gone.has(spotOf(row.thread, msgIdOf(line) ?? ""));
    }));
}

function removePictures(ctx: PurgeContext, store: HistoryStore, messages: readonly Message[], gone: ReadonlySet<string>, dryRun: boolean): number {
  let removed = 0;
  for (const path of pictureNames(messages)) {
    if (stillShown(ctx, store, path, gone)) continue;
    if (existsSync(path)) removed += 1;
    if (dryRun) continue;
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

async function sweepFootprints(ctx: PurgeContext, refs: readonly TurnRef[], since: ReadonlyMap<string, number>, removed: PurgeRemoved, gone: Set<string>, preview: Preview | undefined): Promise<Omit<Swept, "removed">> {
  const { data, character } = ctx;
  const dryRun = preview !== undefined;
  const commits: { at: string; turn: string; commit: TurnCommit }[] = [];
  const swept = new Map<string, string[]>();
  const noted = new Map<string, string[]>();
  const agy: string[] = [];
  const captures: CapturePurge[] = [{ character, thread: null, turns: [], since: new Date(Math.min(...since.values())) }];
  for (const [thread, from] of since) {
    const turns = [...new Set(refs.filter((ref) => ref.thread === thread).map((ref) => ref.turn))];
    const found: Footprint[] = footprintsOf(data, { character, thread, turns, since: new Date(from).toISOString() });
    const own = found.filter((footprint) => turns.includes(footprint.turn));
    for (const footprint of own.filter((each) => each.kind === "message")) {
      const [elsewhere, msgId] = footprintParts(footprint.value);
      const engine = await openThread(ctx, elsewhere);
      const spot = spotOf(elsewhere, msgId);
      if (engine === undefined || gone.has(spot) || !engine.messages().some((message) => message.msg_id === msgId)) continue;
      gone.add(spot);
      removed.messages += 1;
      if (!dryRun) await engine.deleteMessages([msgId]);
    }
    for (const { at, turn, value } of own.filter((each) => each.kind === "commit")) {
      const commit = parseCommit(value);
      if (commit !== undefined) commits.push({ at, turn, commit });
    }
    swept.set(thread, turns);
    noted.set(thread, found.filter((each) => each.kind === "session").map((each) => each.value));
    agy.push(...own.filter((each) => each.kind === "agy").map((each) => each.value));
    captures.push({ character, thread, turns, since: new Date(from) });
  }
  const sessions = purgeClaudeSessions(data, { character, noted, configDirs: ctx.claudeConfigDirs() }, dryRun);
  removed.sessions += sessions.sessions;
  removed.transcript_entries += sessions.entries;
  removed.claude_code_files += sessions.files;
  if (ctx.agy !== undefined) removed.sessions += purgeAgySessions(ctx.agy, agy, dryRun);
  removed.captures += ctx.captures?.purgeTurns(captures, dryRun) ?? 0;
  const ordered = commits.toSorted((a, b) => a.at.localeCompare(b.at));
  const putBack = ordered.filter(({ commit, turn }) => commit.repo === ctx.turns.workspace && preview?.putBack.has(turn) === true).map(({ commit }) => commit);
  const undone = await undoCommits(ctx.turns, ordered.map(({ commit }) => commit), dryRun ? { putBack: new Set(putBack) } : undefined);
  removed.commits += undone.undone.length;
  if (!dryRun) for (const [thread, turns] of swept) forgetFootprints(data, character, thread, turns);
  return { pushed: undone.pushed, moved: undone.moved };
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

async function clearOutputs(ctx: PurgeContext, store: HistoryStore, spans: readonly PurgedSpan[], dryRun: boolean): Promise<{ cleared: number; rewritten: string[] }> {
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
    cleared += cut.cleared;
    if (dryRun) continue;
    await engine.replaceMessages(cut.messages);
    rewritten.push(thread);
  }
  for (const key of store.archiveKeys(ctx.character)) {
    for (const entry of store.entries(key).filter((each) => Date.parse(each.last_message_at ?? "") >= since)) {
      const messages = store.readSegment(key, entry.idx);
      const calls = reading(messages);
      if (calls.size === 0) continue;
      const cut = withoutOutputs(messages, calls, text);
      cleared += cut.cleared;
      if (!dryRun) store.replaceSegmentMessages(key, entry.idx, cut.messages);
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

function removedFrom(threads: readonly PurgedThread[]): PurgeRemoved {
  return { messages: threads.reduce((sum, each) => sum + each.deleted.length, 0), sessions: 0, transcript_entries: 0, claude_code_files: 0, captures: 0, pictures: 0, commits: 0, outputs: 0 };
}

async function liveThreads(ctx: PurgeContext): Promise<ThreadMessages[]> {
  const found: ThreadMessages[] = [];
  for (const thread of ctx.threads) {
    const engine = thread === ctx.engine.thread ? ctx.engine : await openThread(ctx, thread);
    if (engine !== undefined) found.push({ thread, messages: engine.messages() });
  }
  return found;
}

async function sweep(ctx: PurgeContext, store: HistoryStore, taken: readonly Taken[], removed: PurgeRemoved, preview: Preview | undefined): Promise<Swept> {
  const refs = taken.flatMap(turnsOf);
  const gone = new Set(taken.flatMap((each) => each.messages.map((message) => spotOf(placeOf(each), message.msg_id))));
  const since = new Map<string, number>();
  for (const each of taken) {
    const from = spanOf(each).from;
    for (const thread of new Set([each.thread, ...turnsOf(each).map((ref) => ref.thread)])) since.set(thread, Math.min(since.get(thread) ?? from, from));
  }
  const left = await sweepFootprints(ctx, refs, since, removed, gone, preview);
  removed.pictures += removePictures(ctx, store, taken.flatMap((each) => each.messages), gone, preview !== undefined);
  return { removed, ...left };
}

function handoversSince(store: HistoryStore, character: string, taken: readonly Taken[]): PurgeHandover[] {
  const since = new Map<string, number>();
  for (const { thread, from } of taken.map(spanOf)) since.set(thread, Math.min(since.get(thread) ?? from, from));
  const emptied = new Set(taken.filter((each) => "key" in each && each.whole).map(placeOf));
  return [...since].flatMap(([thread, from]) => store.entries(archiveKey(character, thread))
    .filter((entry) => entry.handover !== undefined && Date.parse(entry.compacted_at) >= from && !emptied.has(segmentPlace(archiveKey(character, thread), entry.idx)))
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
    const preview = args.dry_run === true ? previewed(taken) : undefined;
    const threads = preview?.threads ?? [];
    if (preview === undefined) for (const each of taken) threads.push(await removeTaken(here, store, each));
    const swept = await sweep(here, store, taken, removedFrom(threads), preview);
    const readers = findReaders(await liveThreads(here), taken.map(spanOf), ctx.zone);
    const outputs = await clearOutputs(here, store, taken.map(spanOf), preview !== undefined);
    swept.removed.outputs = outputs.cleared;
    const result = { threads, removed: swept.removed, pushed: swept.pushed, moved: swept.moved, readers, handovers: handoversSince(store, ctx.character, taken) };
    if (preview !== undefined) return { dry_run: true, ...result };
    await ctx.refreshIndex?.(outputs.rewritten);
    scrubStorage(ctx.data);
    announcePurge(ctx.character);
    return result;
  } finally {
    store.close();
  }
}
