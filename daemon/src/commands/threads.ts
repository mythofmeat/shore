import type { AllThreads, ThreadForkResult, ThreadListing, ThreadSelection, ThreadUnread, ThreadView } from "../protocol/operations.ts";
import { shoreLog } from "../log.ts";
export type { ThreadListing, ThreadForkResult };
import type { Args } from "./navigation.ts";
import { busy, internalError, invalidRequest, notFound } from "./errors.ts";
import {
  homeThread,
  threadActivities,
  ThreadError,
  type ArchiveThreadOptions,
  type NewThread,
  type ThreadActivity,
  type ThreadRecord,
  type ThreadsIndex,
} from "../engine/threads.ts";
import { ForkBusy, type ForkResult, type ForkThreadOptions } from "../engine/fork.ts";
import type { ConversationEngine } from "../engine/conversation.ts";

const asStr = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw invalidRequest(`${field} must be a string`);
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function requiredFlag(args: Args, field: string): boolean {
  const value = args[field];
  if (typeof value !== "boolean") throw invalidRequest(`${field} must be true or false`);
  return value;
}

export interface ThreadRegistry {
  listThreads(character: string): readonly ThreadRecord[];
  homeThread(character: string): string;
  createThread(
    character: string,
    id: string,
    options?: NewThread,
    signal?: AbortSignal,
  ): Promise<ThreadsIndex>;
  archiveThread(
    character: string,
    id: string,
    options?: ArchiveThreadOptions,
    signal?: AbortSignal,
  ): Promise<ThreadsIndex>;
  setHomeThread(character: string, id: string, signal?: AbortSignal): Promise<ThreadsIndex>;
  setThreadLabel(
    character: string,
    id: string,
    label: string | undefined,
    signal?: AbortSignal,
  ): Promise<ThreadsIndex>;
  setThreadModel(
    character: string,
    id: string,
    model: string | undefined,
    signal?: AbortSignal,
  ): Promise<ThreadsIndex>;
  setThreadEffort(
    character: string,
    id: string,
    effort: string | undefined,
    signal?: AbortSignal,
  ): Promise<ThreadsIndex>;
  setThreadPinned(character: string, id: string, pinned: boolean, signal?: AbortSignal): Promise<ThreadsIndex>;
  setThreadProject(character: string, id: string, project: string | undefined, signal?: AbortSignal): Promise<ThreadsIndex>;
  unarchiveThread(character: string, id: string, signal?: AbortSignal): Promise<ThreadsIndex>;
  setThreadCompaction(
    character: string,
    id: string,
    compaction: boolean,
    signal?: AbortSignal,
  ): Promise<ThreadsIndex>;
  threads?(character: string): ThreadsIndex | undefined;
  resolveProjectFiles?(character: string, files: readonly string[], forCharacter: boolean): Promise<string[]>;
  forkThread(
    character: string,
    source: string,
    child: string,
    options?: ForkThreadOptions,
    signal?: AbortSignal,
  ): Promise<ForkResult>;
  getOrCreate(character: string, thread: string): Promise<ConversationEngine>;
}

export interface ThreadNamer {
  rename(character: string, thread: string, signal?: AbortSignal): Promise<ThreadsIndex>;
}

export interface ThreadContext {
  registry: ThreadRegistry;
  titles?: ThreadNamer;
  character: string;
  current: string;
  projects?: (character: string) => readonly string[];
  activity?: ReadonlyMap<string, ThreadActivity>;
  warm?: string;
  signal?: AbortSignal;
  withSnapshot?: <T>(run: () => Promise<T>) => Promise<T>;
}

function threadCommandError(e: unknown): unknown {
  if (e instanceof ForkBusy) return busy(e.message);
  if (!(e instanceof ThreadError)) return e;
  return e.kind === "not_found" ? notFound(e.message) : invalidRequest(e.message);
}

function view(ctx: ThreadContext, record: ThreadRecord, home: string, current: string): ThreadView {
  const activity = ctx.activity?.get(record.id);
  return {
    ...record,
    home: record.id === home,
    current: record.id === current,
    ...(ctx.activity === undefined ? {} : { turns: activity?.turns ?? 0, unread: activity?.unread ?? 0 }),
    ...(activity?.last_active === undefined ? {} : { last_active: activity.last_active }),
    ...(ctx.warm === record.id ? { warm: true } : {}),
  };
}

function listedOrder(ctx: ThreadContext, records: readonly ThreadRecord[]): ThreadRecord[] {
  const recent = (record: ThreadRecord) => ctx.activity?.get(record.id)?.last_active ?? record.created_at;
  const live = records.filter((record) => record.archived === undefined);
  return [
    ...live.filter((record) => record.pinned !== undefined).sort((a, b) => (a.pinned ?? "").localeCompare(b.pinned ?? "")),
    ...live.filter((record) => record.pinned === undefined).sort((a, b) => recent(b).localeCompare(recent(a))),
    ...records.filter((record) => record.archived !== undefined).sort((a, b) => (b.archived ?? "").localeCompare(a.archived ?? "")),
  ];
}

function listing(ctx: ThreadContext, index?: ThreadsIndex): ThreadListing {
  const known = index ?? ctx.registry.threads?.(ctx.character);
  const home = known === undefined ? ctx.registry.homeThread(ctx.character) : homeThread(known);
  const records = known?.threads ?? ctx.registry.listThreads(ctx.character);
  const current = records.some((t) => t.id === ctx.current) ? ctx.current : home;
  return {
    character: ctx.character,
    threads: listedOrder(ctx, records).map((record) => view(ctx, record, home, current)),
    home,
    current,
  };
}

export function listThreads(ctx: ThreadContext): ThreadListing {
  return listing(ctx);
}

export async function allThreads(registry: ThreadRegistry, dataDir: string, characters: readonly string[]): Promise<AllThreads> {
  return {
    characters: await Promise.all(characters.map(async (character) => {
      const activity = await threadActivities(dataDir, character, registry.listThreads(character).map((record) => record.id)).catch((error: unknown) => {
        shoreLog.warn(`shore: could not count ${character}'s unread replies for the thread list: ${String(error)}`);
        return new Map<string, ThreadActivity>();
      });
      return { character, threads: listing({ registry, character, current: registry.homeThread(character), activity }).threads };
    })),
  };
}

function liveProject(ctx: ThreadContext, project: string | undefined): string | undefined {
  if (project === undefined || ctx.projects === undefined) return project;
  if (!ctx.projects(ctx.character).includes(project)) throw notFound(`Project not found: ${project}`);
  return project;
}

function requiredId(args: Args): string {
  const id = asStr(args["name"]);
  if (id === undefined) throw invalidRequest("Missing required argument: name");
  return id;
}

export type ThreadSwitch = ThreadSelection;

export function switchThread(ctx: ThreadContext, args: Args): ThreadSwitch {
  const id = requiredId(args);
  if (id === ctx.current) return { character: ctx.character, thread: id, changed: false };
  if (!ctx.registry.listThreads(ctx.character).some((t) => t.id === id)) {
    throw notFound(`Thread not found: ${id}`);
  }
  return { character: ctx.character, thread: id, changed: true };
}

export async function newThread(ctx: ThreadContext, args: Args): Promise<ThreadListing> {
  const id = requiredId(args);
  const label = optionalText(args["label"], "label");
  const project = liveProject(ctx, optionalText(args["project"], "project"));
  const model = optionalText(args["model"], "model");
  const options: NewThread = {
    ...(label === undefined ? {} : { label }),
    ...(args["auto_label"] === true && label === undefined ? { auto_label: true as const } : {}),
    ...(project === undefined ? {} : { project }),
    ...(model === undefined ? {} : { chat_model: model }),
    ...(args["compaction"] === true ? { compaction: true } : {}),
  };
  try {
    return listing(ctx, await ctx.registry.createThread(ctx.character, id, options, ctx.signal));
  } catch (e) {
    throw threadCommandError(e);
  }
}

export async function archiveThread(ctx: ThreadContext, args: Args): Promise<ThreadListing> {
  const id = requiredId(args);
  try {
    const index = await ctx.registry.archiveThread(ctx.character, id, undefined, ctx.signal);
    return listing(ctx.current === id ? { ...ctx, current: homeThread(index) } : ctx, index);
  } catch (e) {
    throw threadCommandError(e);
  }
}

export async function unarchiveThread(ctx: ThreadContext, args: Args): Promise<ThreadListing> {
  const id = requiredId(args);
  try {
    return listing(ctx, await ctx.registry.unarchiveThread(ctx.character, id, ctx.signal));
  } catch (e) {
    throw threadCommandError(e);
  }
}

export async function threadHome(ctx: ThreadContext, args: Args): Promise<ThreadListing> {
  const id = requiredId(args);
  try {
    return listing(ctx, await ctx.registry.setHomeThread(ctx.character, id, ctx.signal));
  } catch (e) {
    throw threadCommandError(e);
  }
}

export async function threadLabel(ctx: ThreadContext, args: Args): Promise<ThreadListing> {
  const id = requiredId(args);
  const label = optionalText(args["label"], "label");
  const titles = args["auto"] === true ? ctx.titles : undefined;
  if (args["auto"] === true && label !== undefined) throw invalidRequest("Give a label, or auto for the model to name the thread, not both");
  if (args["auto"] === true && titles === undefined) throw internalError("this daemon can't ask a model to name a thread");
  try {
    return listing(ctx, titles === undefined ? await ctx.registry.setThreadLabel(ctx.character, id, label, ctx.signal) : await titles.rename(ctx.character, id, ctx.signal));
  } catch (e) {
    throw threadCommandError(e);
  }
}

export async function threadPin(ctx: ThreadContext, args: Args): Promise<ThreadListing> {
  const id = requiredId(args);
  try {
    return listing(ctx, await ctx.registry.setThreadPinned(ctx.character, id, requiredFlag(args, "pinned"), ctx.signal));
  } catch (e) {
    throw threadCommandError(e);
  }
}

export async function threadProject(ctx: ThreadContext, args: Args): Promise<ThreadListing> {
  const id = requiredId(args);
  const project = liveProject(ctx, optionalText(args["project"], "project"));
  try {
    return listing(ctx, await ctx.registry.setThreadProject(ctx.character, id, project, ctx.signal));
  } catch (e) {
    throw threadCommandError(e);
  }
}

export async function threadCompaction(ctx: ThreadContext, args: Args): Promise<ThreadListing> {
  const id = requiredId(args);
  const compaction = args["compaction"];
  if (typeof compaction !== "boolean") throw invalidRequest("compaction must be true or false");
  try {
    return listing(ctx, await ctx.registry.setThreadCompaction(ctx.character, id, compaction, ctx.signal));
  } catch (e) {
    throw threadCommandError(e);
  }
}

export async function threadEffort(ctx: ThreadContext, args: Args): Promise<ThreadListing> {
  const id = requiredId(args);
  const effort = optionalText(args["effort"], "effort");
  try {
    return listing(ctx, await ctx.registry.setThreadEffort(ctx.character, id, effort, ctx.signal));
  } catch (e) {
    throw threadCommandError(e);
  }
}

export async function threadModel(ctx: ThreadContext, args: Args): Promise<ThreadListing> {
  const id = requiredId(args);
  const model = optionalText(args["model"], "model");
  try {
    return listing(ctx, await ctx.registry.setThreadModel(ctx.character, id, model, ctx.signal));
  } catch (e) {
    throw threadCommandError(e);
  }
}

export interface ThreadReads {
  markRead(character: string, thread: string, through: number): ThreadUnread;
  markUnread(character: string, thread: string, from: number): ThreadUnread;
}

export function markRead(ctx: ThreadContext, reads: ThreadReads | undefined, args: Args): ThreadUnread {
  const id = requiredId(args);
  if (!ctx.registry.listThreads(ctx.character).some((t) => t.id === id)) {
    throw notFound(`Thread not found: ${id}`);
  }
  const through = optionalText(args["through"], "through");
  const at = through === undefined ? Number.POSITIVE_INFINITY : Date.parse(through);
  if (Number.isNaN(at)) throw invalidRequest("through must be a timestamp, like the one on the last message read");
  if (reads === undefined) throw internalError("this daemon keeps no read state for threads");
  return reads.markRead(ctx.character, id, at);
}

export function markUnread(ctx: ThreadContext, reads: ThreadReads | undefined, args: Args): ThreadUnread {
  const id = requiredId(args);
  if (!ctx.registry.listThreads(ctx.character).some((t) => t.id === id)) {
    throw notFound(`Thread not found: ${id}`);
  }
  const from = optionalText(args["from"], "from");
  if (from === undefined) throw invalidRequest("Missing required argument: from");
  const at = Date.parse(from);
  if (Number.isNaN(at)) throw invalidRequest("from must be a timestamp, like the one on the reply to keep unread");
  if (reads === undefined) throw internalError("this daemon keeps no read state for threads");
  return reads.markUnread(ctx.character, id, at);
}

function requestedTurns(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw invalidRequest("turns must be a positive whole number of turns");
  }
  return value;
}

export async function forkThread(ctx: ThreadContext, args: Args): Promise<ThreadForkResult> {
  const id = requiredId(args);
  const from = optionalText(args["from"], "from") ?? ctx.current;
  const turns = requestedTurns(args["turns"]);
  const run = async (): Promise<ForkResult> =>
    await ctx.registry.forkThread(
      ctx.character,
      from,
      id,
      turns === undefined ? {} : { turns },
      ctx.signal,
    );
  try {
    const result = ctx.withSnapshot === undefined ? await run() : await ctx.withSnapshot(run);
    return {
      ...listing(ctx, result.index),
      fork: {
        fork_id: result.fork.fork_id,
        thread: result.fork.child,
        source: result.fork.source,
        created_at: result.fork.created_at,
        turns: result.fork.turn_count,
        scope: turns === undefined ? "full" : "last_turns",
        ...(turns === undefined ? {} : { requested_turns: turns }),
      },
    };
  } catch (e) {
    throw threadCommandError(e);
  }
}
