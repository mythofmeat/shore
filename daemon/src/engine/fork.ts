import { withConversation } from "./lifecycle.ts";
import { forkPromptState } from "../memory/deferred_edits.ts";
import { conversationOf, forgetThreadState, readConversation, writeConversation } from "../storage/conversations.ts";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  archiveKey,
  characterDataDir,
  characterThreadsDir,
  threadDataDir,
} from "../config/dirs.ts";
import { shoreLog } from "../log.ts";
import { HISTORY_DB_FILE, HistoryStore, type ThreadForkRecord } from "./history_store.ts";
import {
  MessageStore,
  serializeMessages,
  withoutOrphanToolResults,
} from "./message_store.ts";
import {
  ThreadError,
  archivedContext,
  assertThreadId,
  isArchivedProject,
  moveArchivedAside,
  readThreadsIndex,
  threadRecord,
  writeThreadsIndex,
  type ArchivedContext,
  type ThreadRecord,
  type ThreadsIndex,
} from "./threads.ts";
import { priorContextIn } from "./segments.ts";
import type { Message } from "./types.ts";
import { attemptsIn, copyAttempts, forgetThreadAttempts } from "./marks.ts";
import { realUserTurnIndices, tailTurnStart } from "./versions.ts";

export const FORK_MARKER_FILE = ".fork-pending.json";

export class ForkBusy extends Error {
  constructor(character: string, thread: string, detail: string) {
    super(
      `cannot fork ${character}/${thread} right now: ${detail} — ` +
        "retry once the operation in flight finishes",
    );
    this.name = "ForkBusy";
  }
}

interface ForkMarker {
  version: 1;
  fork_id: string;
  character: string;
  child: string;
  source: string;
  created_at: string;
  turn_count: number;
}

interface ForkSource {
  messages(): readonly Message[];
}

export interface ForkThreadOptions {
  turns?: number;
  now?: () => string;
  newForkId?: () => string;
  failAfter?: ForkStage;
  source?: ForkSource;
}

type ForkStage = "context" | "provenance" | "publish";

export interface ForkResult {
  index: ThreadsIndex;
  fork: ForkMarker;
  child: ThreadRecord;
}

export function selectForkContext(
  messages: readonly Message[],
  turns: number | undefined,
): Message[] {
  const start = tailTurnStart(messages, turns);
  return withoutOrphanToolResults(messages.slice(start));
}

function forkTurnCount(messages: readonly Message[]): number {
  return realUserTurnIndices(messages).length;
}

async function readForkMarker(path: string): Promise<ForkMarker | undefined> {
  const parsed = await readFile(path, "utf8").then((raw) => JSON.parse(raw) as Partial<ForkMarker> | null).catch(() => undefined);
  if (parsed?.version !== 1 || typeof parsed.fork_id !== "string") return undefined;
  if (typeof parsed.child !== "string" || typeof parsed.source !== "string") return undefined;
  if (typeof parsed.character !== "string") return undefined;
  return parsed as ForkMarker;
}

function pendingCompactionFor(dbPath: string, archiveKeys: readonly string[]): boolean {
  const store = HistoryStore.open(dbPath);
  try {
    return archiveKeys.some((key) => store.pendingCompactionSegment(key) !== undefined);
  } finally {
    store.close();
  }
}

const forkLocks = new Map<string, Promise<unknown>>();

async function withForkLock<T>(key: string, run: () => Promise<T>): Promise<T> {
  const started = (forkLocks.get(key) ?? Promise.resolve()).then(run);
  forkLocks.set(key, started.then(() => undefined, () => undefined));
  return await started;
}

export async function forkThread(
  data: string,
  character: string,
  source: string,
  child: string,
  options: ForkThreadOptions = {},
): Promise<ForkResult> {
  return await withForkLock(
    `${data}\u0000${character}`,
    async () => await withConversation(threadDataDir(data, character, source), "update",
      async () => await forkThreadLocked(data, character, source, child, options)),
  );
}

async function forkThreadLocked(
  data: string,
  character: string,
  source: string,
  child: string,
  options: ForkThreadOptions,
): Promise<ForkResult> {
  assertThreadId(child);
  const now = options.now ?? (() => new Date().toISOString());
  const newForkId = options.newForkId ?? (() => `fk_${crypto.randomUUID()}`);
  const turns = options.turns;
  if (turns !== undefined && (!Number.isSafeInteger(turns) || turns < 1)) {
    throw new ThreadError("invalid_id", "--turns must be a positive whole number of turns");
  }

  const listed = await readThreadsIndex(data, character);
  if (listed === undefined) {
    throw new ThreadError("not_found", `no threads for ${character}`);
  }
  const sourceRecord = threadRecord(listed, source);
  if (sourceRecord === undefined) {
    throw new ThreadError("not_found", `no thread ${JSON.stringify(source)} for ${character}`);
  }
  const taken = threadRecord(listed, child);
  if (taken !== undefined && (taken.archived === undefined || child === source)) {
    throw new ThreadError("exists", `thread ${JSON.stringify(child)} already exists for ${character}`);
  }
  const childDir = threadDataDir(data, character, child);
  if (readConversation(conversationOf(data, character, child)) !== undefined || (existsSync(childDir) && (await readdir(childDir)).length > 0)) {
    throw new ThreadError(
      "exists",
      `${childDir} already holds data — remove it before forking into ${JSON.stringify(child)}`,
    );
  }

  const index = await moveArchivedAside(data, character, listed, child);
  const dbPath = join(data, HISTORY_DB_FILE);
  const archiveKeys = index.threads.map((record) => archiveKey(character, record.id));
  if (pendingCompactionFor(dbPath, archiveKeys)) {
    throw new ForkBusy(character, source, "a compaction is mid-flight in this character");
  }

  const { messages, segment } = await contextOf(data, character, sourceRecord, options.source);
  const copied = selectForkContext(messages, turns);
  const whole = tailTurnStart(messages, turns) === 0;

  const marker: ForkMarker = {
    version: 1,
    fork_id: newForkId(),
    character,
    child,
    source,
    created_at: now(),
    turn_count: forkTurnCount(copied),
  };

  await mkdir(childDir, { recursive: true });
  await writeFile(join(childDir, FORK_MARKER_FILE), `${JSON.stringify(marker)}\n`, "utf8");
  writeConversation(conversationOf(data, character, child), serializeMessages(copied));
  copyAttempts(data, character, source, child, attemptsIn(copied));
  await forkPromptState(characterDataDir(data, character), source, child);
  if (options.failAfter === "context") throw new Error("injected fork failure after context");

  const historyStore = HistoryStore.open(dbPath);
  try {
    const handover = whole ? priorContextIn(historyStore, archiveKey(character, source), segment).handover : undefined;
    historyStore.recordThreadFork(character, { ...forkRecordOf(marker), ...(handover === undefined ? {} : { handover }) });
  } finally {
    historyStore.close();
  }
  if (options.failAfter === "provenance") throw new Error("injected fork failure after provenance");

  const record: ThreadRecord = {
    id: child,
    created_at: marker.created_at,
    ...(sourceRecord.project === undefined || isArchivedProject(data, character, sourceRecord.project) ? {} : { project: sourceRecord.project }),
    ...(sourceRecord.chat_model === undefined ? {} : { chat_model: sourceRecord.chat_model }),
    ...(sourceRecord.reasoning_effort === undefined ? {} : { reasoning_effort: sourceRecord.reasoning_effort }),
    forked_from: {
      fork_id: marker.fork_id,
      source,
      created_at: marker.created_at,
      turns: marker.turn_count,
    },
  };
  const published: ThreadsIndex = { ...index, threads: [...index.threads, record] };
  await writeThreadsIndex(data, character, published);
  if (options.failAfter === "publish") throw new Error("injected fork failure after publish");

  await unlink(join(childDir, FORK_MARKER_FILE));
  return { index: published, fork: marker, child: record };
}

function forkRecordOf(marker: ForkMarker): ThreadForkRecord {
  return {
    fork_id: marker.fork_id,
    child: marker.child,
    source: marker.source,
    created_at: marker.created_at,
    turn_count: marker.turn_count,
  };
}

async function contextOf(data: string, character: string, { id, archived }: ThreadRecord, live: ForkSource | undefined): Promise<Readonly<ArchivedContext>> {
  if (archived === undefined) return { messages: [...(live ?? await MessageStore.load(conversationOf(data, character, id))).messages()] };
  const history = HistoryStore.open(join(data, HISTORY_DB_FILE));
  try {
    return archivedContext(history, archiveKey(character, id));
  } finally {
    history.close();
  }
}

export async function recoverForks(data: string, character: string): Promise<string[]> {
  const threadsDir = characterThreadsDir(data, character);
  let entries: string[];
  try {
    entries = await readdir(threadsDir);
  } catch {
    return [];
  }
  const index = await readThreadsIndex(data, character);
  const recovered: string[] = [];
  for (const entry of entries) {
    const dir = join(threadsDir, entry);
    const marker = await readForkMarker(join(dir, FORK_MARKER_FILE));
    if (marker === undefined) continue;
    if (index !== undefined && threadRecord(index, entry) !== undefined) {
      await unlink(join(dir, FORK_MARKER_FILE));
      shoreLog.warn(
        `shore: completed the interrupted fork ${marker.fork_id} for ${character}/${entry}`,
      );
      recovered.push(entry);
      continue;
    }
    await rm(dir, { recursive: true });
    forgetThreadState(data, character, entry);
    forgetThreadAttempts(data, character, entry);
    const dbPath = join(data, HISTORY_DB_FILE);
    if (existsSync(dbPath)) {
      const store = HistoryStore.open(dbPath);
      try {
        store.forgetThreadFork(character, marker.fork_id);
      } finally {
        store.close();
      }
    }
    shoreLog.warn(
      `shore: rolled back the unfinished fork ${marker.fork_id} for ${character}/${entry}; ` +
        `${character}/${marker.source} was not touched`,
    );
    recovered.push(entry);
  }
  return recovered;
}
