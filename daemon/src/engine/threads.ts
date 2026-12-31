import { refreshConversation, withConversation } from "./lifecycle.ts";
import { conversationLinesAfter, conversationMark, conversationOf, forgetThreadState, readConversation, writeConversation, type ConversationMark } from "../storage/conversations.ts";
import { readDocument, writeDocument } from "../storage/documents.ts";
import { existsSync, rmSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import {
  MAIN_THREAD,
  archiveKey,
  characterDataDir,
  characterThreadsIndex,
  threadDataDir,
  threadDocument,
  threadsIndexIn,
} from "../config/dirs.ts";
import { withStorage } from "../storage/store.ts";
import { HISTORY_DB_FILE, HistoryStore, queryLastTimes } from "./history_store.ts";
import { deriveContentFromBlocks, isToolResultOnly, serializeMessages } from "./message_store.ts";
import type { Message } from "./types.ts";
import { forgetThreadSessions } from "../llm/providers/agent_sessions.ts";
import { archiveAndRetain } from "../memory/compaction/archive.ts";
import { moveThreadStorage } from "./thread_rename.ts";
import { Texts, type TextValues } from "../texts/texts.ts";
import type { ThreadChoice } from "../config/preferences.ts";
import { canonicalModelName } from "../config/models.ts";
import { readProjects, type ProjectRecord } from "./projects.ts";
import { shoreLog } from "../log.ts";
import { isBoundThinking } from "../llm/replay.ts";
import type { ThinkingModel } from "../llm/thinking_readers.ts";

export const MAX_THREAD_ID_LENGTH = 64;

const THREAD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export type ThreadErrorKind = "invalid_id" | "exists" | "not_found" | "last_thread" | "archived" | "not_archived";

export interface ThreadErrorText {
  name: string;
  values: TextValues;
}

export class ThreadError extends Error {
  constructor(
    readonly kind: ThreadErrorKind,
    message: string,
    readonly text?: ThreadErrorText,
  ) {
    super(message);
    this.name = "ThreadError";
  }
}

export function threadRefusal(kind: ThreadErrorKind, name: string, values: TextValues = {}): ThreadError {
  return new ThreadError(kind, new Texts().always(name, values), { name, values });
}

export function threadErrorText(texts: Texts, error: ThreadError): string {
  return error.text === undefined ? error.message : texts.always(error.text.name, error.text.values);
}

export function isValidThreadId(id: string): boolean {
  return id.length <= MAX_THREAD_ID_LENGTH && THREAD_ID.test(id);
}

export function assertThreadId(id: string): void {
  if (isValidThreadId(id)) return;
  throw new ThreadError(
    "invalid_id",
    `invalid thread id ${JSON.stringify(id)} — use letters, digits, ` +
      `dot, dash or underscore, starting with a letter or digit ` +
      `(at most ${String(MAX_THREAD_ID_LENGTH)} characters)`,
  );
}

interface ThreadForkOrigin {
  fork_id: string;
  source: string;
  created_at: string;
  turns: number;
}

export interface ThreadWake {
  reminder: number;
  note: string;
  at: string;
  set?: string;
  every?: string;
  from?: string;
}

export interface ThreadRecord {
  id: string;
  label?: string;
  auto_label?: true;
  project?: string;
  created_at: string;
  created_by?: "character";
  chat_model?: string;
  reasoning_effort?: string;
  pinned?: string;
  hidden?: string;
  wake?: ThreadWake;
  quiet?: true;
  archived?: string;
  archived_name?: string;
  forked_from?: ThreadForkOrigin;
}

export interface ThreadsIndex {
  version: 1;
  threads: ThreadRecord[];
}

export function defaultThreadsIndex(now: string): ThreadsIndex {
  return {
    version: 1,
    threads: [{ id: MAIN_THREAD, created_at: now }],
  };
}

export function threadRecord(index: ThreadsIndex, id: string): ThreadRecord | undefined {
  return index.threads.find((t) => t.id === id);
}

export function threadsTheCharacterSees<T extends Pick<ThreadRecord, "archived">>(records: readonly T[]): T[] {
  return records.filter((record) => record.archived === undefined);
}

export function requireNameFree(index: ThreadsIndex, character: string, id: string): void {
  const taken = threadRecord(index, id);
  if (taken !== undefined && taken.archived === undefined) throw threadRefusal("exists", "threads_exists", { thread: JSON.stringify(id), character });
}

export type ProjectModels = readonly Pick<ProjectRecord, "id" | "name" | "chat_model" | "reasoning_effort">[];

export interface ModelledThread {
  project?: string | undefined;
  chat_model?: string | undefined;
  reasoning_effort?: string | undefined;
}

function projectOf(record: Pick<ModelledThread, "project"> | undefined, projects: ProjectModels): ProjectModels[number] | undefined {
  return record?.project === undefined ? undefined : projects.find((each) => each.id === record.project);
}

export function projectModelOf(record: Pick<ThreadRecord, "project"> | undefined, projects: ProjectModels): { project: string; model: string } | undefined {
  const project = projectOf(record, projects);
  return project?.chat_model === undefined ? undefined : { project: project.name, model: project.chat_model };
}

export function threadModelOf(
  records: readonly ThreadRecord[],
  thread: string,
  projects: ProjectModels,
): string | undefined {
  return threadChoiceOf(records, thread, projects).model;
}

export function threadChoiceOf(
  records: readonly ThreadRecord[],
  thread: string,
  projects: ProjectModels,
): ThreadChoice {
  return threadChoice(records.find((t) => t.id === thread), projects);
}

export function threadChoice(record: ModelledThread | undefined, projects: ProjectModels): ThreadChoice {
  const project = projectOf(record, projects);
  const model = record?.chat_model ?? project?.chat_model;
  const effort = record?.reasoning_effort ?? project?.reasoning_effort;
  return {
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
  };
}

function isUserTurnLine(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null) return false;
  const msg = raw as Message;
  if (msg.role !== "user") return false;
  return !Array.isArray(msg.content_blocks) || !isToolResultOnly(msg);
}

export function isAutonomousNote(message: Pick<Message, "role" | "origin">): boolean {
  return message.role !== "assistant" && message.origin === "autonomous";
}

export function isWakeOpener(message: Pick<Message, "role" | "origin">): boolean {
  return message.role === "user" && isAutonomousNote(message);
}

export interface ThreadActivity {
  turns: number;
  user_turns: number;
  last_active?: string;
  last_user?: string;
  unread: number;
  thinking?: ThinkingModel[];
}

function messageTime(raw: unknown): number {
  if (typeof raw !== "object" || raw === null) return Number.NaN;
  const timestamp = (raw as Partial<Message>).timestamp;
  return typeof timestamp === "string" ? Date.parse(timestamp) : Number.NaN;
}

function isReplyLine(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null) return false;
  const msg = raw as Partial<Message>;
  return msg.role === "assistant" && Array.isArray(msg.content_blocks) && deriveContentFromBlocks(msg.content_blocks, false) !== "";
}

const READ_MARK_FILE = "read.json";

function markTime(value: unknown): number | undefined {
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? undefined : time;
}

interface ReadMark {
  through?: number | undefined;
  failed?: number | undefined;
}

function readMark(data: string, character: string, id: string): ReadMark {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readDocument(threadDocument(data, character, id, READ_MARK_FILE)) ?? "");
  } catch {}
  const fields = typeof parsed === "object" && parsed !== null ? parsed as Record<string, unknown> : {};
  return { through: markTime(fields["through"]), failed: markTime(fields["failed"]) };
}

export function threadReadMark(data: string, character: string, id: string): number | undefined {
  return readMark(data, character, id).through;
}

function writeReadMark(data: string, character: string, id: string, { through, failed }: ReadMark): void {
  const written = (time: number | undefined) => time === undefined ? undefined : new Date(time).toISOString();
  writeDocument(threadDocument(data, character, id, READ_MARK_FILE), `${JSON.stringify({ through: written(through), failed: written(failed) })}\n`);
}

export function markThreadRead(data: string, character: string, id: string, through: number): void {
  const { through: current, failed } = readMark(data, character, id);
  const seen = failed !== undefined && through >= currentScan(data, character, id).latestUser ? Math.max(through, failed) : through;
  if (current === undefined || current < seen) writeReadMark(data, character, id, { through: seen, failed });
}

export function noteReplyFailed(data: string, character: string, id: string, at: number): void {
  const through = threadReadMark(data, character, id);
  const failed = Math.max(at, currentScan(data, character, id).latest + 1, (through ?? -Infinity) + 1);
  writeReadMark(data, character, id, { through: through ?? failed - 1, failed });
}

const CONTEXT_TOKENS_FILE = "context_tokens";

export function threadContextTokens(data: string, character: string, id: string): number | undefined {
  try {
    const tokens = Number(readDocument(threadDocument(data, character, id, CONTEXT_TOKENS_FILE)));
    return Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : undefined;
  } catch {
    return undefined;
  }
}

export function noteContextTokens(data: string, character: string, id: string, tokens: number): void {
  writeDocument(threadDocument(data, character, id, CONTEXT_TOKENS_FILE), `${String(tokens)}\n`);
}

export function startReadMarkBefore(data: string, character: string, id: string, first: number): void {
  if (existsSync(threadDataDir(data, character, id)) && threadReadMark(data, character, id) === undefined) writeReadMark(data, character, id, { through: first - 1 });
}

interface LastTimes {
  user: number;
  latest: number;
}

function archivedTimes(data: string, character: string, id: string): LastTimes {
  try {
    const times = withStorage(data, (db) => queryLastTimes(db, archiveKey(character, id)));
    return { user: Date.parse(times.user ?? ""), latest: Date.parse(times.latest ?? "") };
  } catch {
    return { user: Number.NaN, latest: Number.NaN };
  }
}

interface Reply {
  at: number;
  time: number;
}

interface ActiveScan {
  turns: number;
  userTurns: number;
  latest: number;
  latestUser: number;
  replies: Reply[];
  seen: number;
  toolLoop: "none" | "tool_use" | "tool_result";
  reply: Reply | undefined;
  thinking: Map<string, ThinkingModel>;
}

function emptyScan(): ActiveScan {
  return { turns: 0, userTurns: 0, latest: -Infinity, latestUser: -Infinity, replies: [], seen: 0, toolLoop: "none", reply: undefined, thinking: new Map() };
}

function noteThinking(scan: ActiveScan, line: unknown): void {
  if (typeof line !== "object" || line === null) return;
  const { role, provider_key: provider, model, content_blocks: blocks } = line as Partial<Message>;
  if (role !== "assistant" || provider === undefined || model === undefined || !Array.isArray(blocks) || !blocks.some(isBoundThinking)) return;
  scan.thinking.set(JSON.stringify([provider, model]), { provider, model });
}

function followToolLoop(scan: ActiveScan, line: unknown, at: number): void {
  const message = typeof line === "object" && line !== null ? line as Partial<Message> : {};
  const blocks: unknown[] = Array.isArray(message.content_blocks) ? message.content_blocks : [];
  const types = blocks.map((block) => (block as { type?: unknown }).type);
  if (message.role !== "assistant") {
    const results = message.role === "user" && types.length > 0 && types.every((type) => type === "tool_result");
    scan.toolLoop = results && scan.toolLoop === "tool_use" ? "tool_result" : "none";
    return;
  }
  if (scan.toolLoop === "none") {
    scan.reply = { at, time: Number.NaN };
    scan.replies.push(scan.reply);
  }
  scan.toolLoop = types.includes("tool_use") ? "tool_use" : "none";
}

function scanInto(scan: ActiveScan, lines: readonly unknown[]): ActiveScan {
  for (const line of lines) {
    const at = scan.seen++;
    const time = messageTime(line);
    if (isUserTurnLine(line)) {
      scan.turns += 1;
      if (!isWakeOpener(line as Message)) {
        scan.userTurns += 1;
        if (time > scan.latestUser) scan.latestUser = time;
      }
    }
    followToolLoop(scan, line, at);
    noteThinking(scan, line);
    if (isReplyLine(line) && scan.reply !== undefined) scan.reply.time = time;
    if (time > scan.latest) scan.latest = time;
  }
  return scan;
}

function scanActive(lines: readonly unknown[]): ActiveScan {
  return scanInto(emptyScan(), lines);
}

function unreadReplies(scan: ActiveScan, through: number | undefined): Reply[] {
  const seen = through === undefined ? Infinity : Math.max(through, scan.latestUser);
  return scan.replies.filter((reply) => reply.time > seen);
}

function unreadCount(scan: ActiveScan, { through, failed }: ReadMark): number {
  const replies = unreadReplies(scan, through).length;
  return replies === 0 && failed !== undefined && failed > Math.max(through ?? Infinity, scan.latest) ? 1 : replies;
}

export function firstUnreadReply(data: string, character: string, id: string, messages: readonly Message[]): number | undefined {
  return unreadReplies(scanActive(messages), threadReadMark(data, character, id))[0]?.at;
}

function parsedLines(raw: readonly string[]): unknown[] {
  const lines: unknown[] = [];
  for (const line of raw) {
    try {
      lines.push(JSON.parse(line));
    } catch {}
  }
  return lines;
}

interface RememberedScan {
  mark: ConversationMark;
  scan: ActiveScan;
}

const rememberedScans = new Map<string, RememberedScan>();

function sameMark(a: ConversationMark, b: ConversationMark): boolean {
  return a.revision === b.revision && a.last === b.last;
}

function currentScan(data: string, character: string, id: string): ActiveScan {
  const conversation = conversationOf(data, character, id);
  const key = JSON.stringify([data, character, id]);
  const mark = conversationMark(conversation);
  if (mark === undefined) {
    rememberedScans.delete(key);
    return emptyScan();
  }
  const known = rememberedScans.get(key);
  if (known !== undefined && sameMark(known.mark, mark)) return known.scan;
  const scan = known?.mark.revision === mark.revision
    ? scanInto(known.scan, parsedLines(conversationLinesAfter(conversation, known.mark.last)))
    : scanActive(parsedLines((readConversation(conversation) ?? "").split("\n")));
  rememberedScans.set(key, { mark, scan });
  return scan;
}

export function latestNews(data: string, character: string, id: string): number {
  return Math.max(currentScan(data, character, id).latest, readMark(data, character, id).failed ?? -Infinity);
}

export function unreadSince(data: string, character: string, id: string, at: number): boolean {
  const scan = currentScan(data, character, id);
  const mark = readMark(data, character, id);
  return unreadCount(scan, mark) > 0 && at > Math.max(mark.through ?? Infinity, scan.latestUser);
}

export function threadActivityNow(data: string, character: string, id: string): ThreadActivity {
  const scan = currentScan(data, character, id);
  const last = scan.latestUser === -Infinity ? archivedTimes(data, character, id) : { user: scan.latestUser, latest: Number.NaN };
  const lastActive = scan.latest === -Infinity ? last.latest : scan.latest;
  return {
    turns: scan.turns,
    user_turns: scan.userTurns,
    ...(Number.isNaN(lastActive) ? {} : { last_active: new Date(lastActive).toISOString() }),
    ...(Number.isNaN(last.user) ? {} : { last_user: new Date(last.user).toISOString() }),
    unread: unreadCount(scan, readMark(data, character, id)),
    ...(scan.thinking.size === 0 ? {} : { thinking: [...scan.thinking.values()] }),
  };
}

export async function threadActivity(
  data: string,
  character: string,
  id: string,
): Promise<ThreadActivity> {
  return threadActivityNow(data, character, id);
}

export async function threadActivities(
  data: string,
  character: string,
  ids: readonly string[],
): Promise<Map<string, ThreadActivity>> {
  const read = await Promise.all(
    ids.map(async (id) => [id, await threadActivity(data, character, id)] as const),
  );
  return new Map(read);
}

export function latestThread(data: string, character: string, index: ThreadsIndex | undefined): string {
  const live = threadsTheCharacterSees(index?.threads ?? []);
  const heard = live.filter((record) => record.quiet !== true);
  let latest: { id: string; at: number } | undefined;
  for (const { id, created_at } of heard.length > 0 ? heard : live) {
    const at = Date.parse(threadActivityNow(data, character, id).last_active ?? created_at);
    if (latest === undefined || at > latest.at) latest = { id, at };
  }
  return latest?.id ?? MAIN_THREAD;
}

function isThreadRecord(raw: unknown): raw is ThreadRecord {
  if (typeof raw !== "object" || raw === null) return false;
  const record = raw as Record<string, unknown>;
  return typeof record["id"] === "string" && record["forked_from"] !== null;
}

function isThreadsIndex(raw: unknown): raw is ThreadsIndex {
  if (typeof raw !== "object" || raw === null) return false;
  const v = raw as Record<string, unknown>;
  if (v["version"] !== 1) return false;
  const threads = v["threads"];
  if (!Array.isArray(threads)) return false;
  return threads.every(isThreadRecord);
}

function wakeOf(stored: ThreadWake & { alarm?: number }): ThreadWake {
  const { alarm, ...wake } = stored;
  return alarm === undefined || typeof wake.reminder === "number" ? wake : { ...wake, reminder: alarm };
}

function withoutRetiredFields(stored: ThreadRecord & { compaction?: unknown }): ThreadRecord {
  const { compaction: _retired, ...kept } = stored;
  const modelled = kept.chat_model === undefined ? kept : { ...kept, chat_model: canonicalModelName(kept.chat_model) };
  const record = modelled.wake === undefined ? modelled : { ...modelled, wake: wakeOf(modelled.wake) };
  if (record.forked_from === undefined) return record;
  const { fork_id, source, created_at, turns } = record.forked_from;
  return { ...record, forked_from: { fork_id, source, created_at, turns } };
}

export async function readThreadsIndexIn(
  characterDir: string,
): Promise<ThreadsIndex | undefined> {
  let raw: unknown;
  try {
    raw = JSON.parse(readDocument(threadsIndexIn(characterDir)) ?? "");
  } catch {}
  if (!isThreadsIndex(raw)) return undefined;
  return { ...raw, threads: raw.threads.map(withoutRetiredFields) };
}

export async function readThreadsIndex(
  data: string,
  character: string,
): Promise<ThreadsIndex | undefined> {
  return await readThreadsIndexIn(characterDataDir(data, character));
}

export async function latestThreadOf(data: string, character: string): Promise<string> {
  return latestThread(data, character, await readThreadsIndex(data, character));
}

export async function writeThreadsIndex(
  data: string,
  character: string,
  index: ThreadsIndex,
): Promise<void> {
  writeDocument(characterThreadsIndex(data, character), `${JSON.stringify(index, null, 2)}\n`);
}

export async function ensureThreads(
  data: string,
  character: string,
  now: string,
  dryRun = false,
): Promise<ThreadsIndex> {
  const index = await readThreadsIndex(data, character);
  if (index !== undefined) return index;
  const fresh = defaultThreadsIndex(now);
  if (!dryRun) {
    await mkdir(threadDataDir(data, character, MAIN_THREAD), { recursive: true });
    await writeThreadsIndex(data, character, fresh);
  }
  return fresh;
}

export interface NewThread {
  label?: string;
  auto_label?: true;
  project?: string;
  chat_model?: string;
  reasoning_effort?: string;
  created_by?: "character";
  wake?: ThreadWake;
}

export async function createThread(
  data: string,
  character: string,
  id: string,
  now: string,
  options: NewThread = {},
): Promise<ThreadsIndex> {
  assertThreadId(id);
  const listed = await ensureThreads(data, character, now);
  requireNameFree(listed, character, id);
  requireOpenProject(data, character, id, options.project);
  const index = await moveArchivedAside(data, character, listed, id);
  await mkdir(threadDataDir(data, character, id), { recursive: true });
  const record: ThreadRecord = {
    id,
    created_at: now,
    ...(options.created_by === undefined ? {} : { created_by: options.created_by }),
    ...(options.label === undefined ? {} : { label: options.label }),
    ...(options.auto_label === true && options.label === undefined ? { auto_label: true as const } : {}),
    ...(options.project === undefined ? {} : { project: options.project }),
    ...(options.chat_model === undefined ? {} : { chat_model: options.chat_model }),
    ...(options.reasoning_effort === undefined ? {} : { reasoning_effort: options.reasoning_effort }),
    ...(options.wake === undefined ? {} : { wake: options.wake, quiet: true as const }),
  };
  const next: ThreadsIndex = { ...index, threads: [...index.threads, record] };
  await writeThreadsIndex(data, character, next);
  return next;
}

function requireThread(index: ThreadsIndex, character: string, id: string): ThreadRecord {
  const found = threadRecord(index, id);
  if (found === undefined) {
    throw new ThreadError("not_found", `no thread ${JSON.stringify(id)} for ${character}`);
  }
  return found;
}

function replaceThread(index: ThreadsIndex, record: ThreadRecord): ThreadsIndex {
  return { ...index, threads: index.threads.map((t) => (t.id === record.id ? record : t)) };
}

type ThreadSetting = "label" | "auto_label" | "project" | "chat_model" | "reasoning_effort" | "pinned" | "hidden" | "quiet" | "archived";

function requireNotArchived(record: ThreadRecord, character: string, doing: string): void {
  if (record.archived !== undefined) throw new ThreadError("archived", `thread ${JSON.stringify(record.id)} for ${character} is archived, so it can't ${doing}; unarchive it first`);
}

export function isArchivedProject(data: string, character: string, project: string | undefined): boolean {
  return project !== undefined && readProjects(data, character).projects.some((each) => each.id === project && each.archived !== undefined);
}

function requireOpenProject(data: string, character: string, id: string, project: string | undefined): void {
  if (isArchivedProject(data, character, project)) throw new ThreadError("archived", `project ${JSON.stringify(project)} for ${character} is archived, so it can't hold thread ${JSON.stringify(id)}; unarchive it first`);
}

function withSetting<K extends ThreadSetting>(record: ThreadRecord, key: K, value: ThreadRecord[K] | undefined): ThreadRecord {
  const { [key]: _dropped, ...rest } = record;
  return (value === undefined ? rest : { ...rest, [key]: value }) as ThreadRecord;
}

async function setThreadField<K extends ThreadSetting>(
  data: string,
  character: string,
  id: string,
  key: K,
  value: ThreadRecord[K] | undefined,
  now: string,
): Promise<ThreadsIndex> {
  const index = await ensureThreads(data, character, now);
  const next = replaceThread(index, withSetting(requireThread(index, character, id), key, value));
  await writeThreadsIndex(data, character, next);
  return next;
}

export async function setThreadLabel(
  data: string,
  character: string,
  id: string,
  label: string | undefined,
  now: string,
): Promise<ThreadsIndex> {
  const index = await ensureThreads(data, character, now);
  const next = replaceThread(index, named(requireThread(index, character, id), label));
  await writeThreadsIndex(data, character, next);
  return next;
}

function named(record: ThreadRecord, label: string | undefined): ThreadRecord {
  return withSetting(withSetting(record, "auto_label", undefined), "label", label);
}

export function awaitsAutoLabel(record: Pick<ThreadRecord, "auto_label" | "label"> | undefined): boolean {
  return record?.auto_label === true && record.label === undefined;
}

export async function setAutoLabel(
  data: string,
  character: string,
  id: string,
  label: string,
  now: string,
): Promise<ThreadsIndex | undefined> {
  const index = await ensureThreads(data, character, now);
  const record = threadRecord(index, id);
  if (record === undefined || !awaitsAutoLabel(record)) return undefined;
  const next = replaceThread(index, { ...record, label });
  await writeThreadsIndex(data, character, next);
  return next;
}

export async function setModelLabel(
  data: string,
  character: string,
  id: string,
  label: string,
  now: string,
): Promise<ThreadsIndex> {
  const index = await ensureThreads(data, character, now);
  const next = replaceThread(index, { ...requireThread(index, character, id), label, auto_label: true });
  await writeThreadsIndex(data, character, next);
  return next;
}

export async function setThreadModel(
  data: string,
  character: string,
  id: string,
  model: string | undefined,
  now: string,
  effort?: string | null,
): Promise<ThreadsIndex> {
  const index = await ensureThreads(data, character, now);
  const chosen = withSetting(requireThread(index, character, id), "chat_model", model);
  const next = replaceThread(index, effort === undefined ? chosen : withSetting(chosen, "reasoning_effort", effort ?? undefined));
  await writeThreadsIndex(data, character, next);
  return next;
}

export async function setThreadEffort(
  data: string,
  character: string,
  id: string,
  effort: string | undefined,
  now: string,
): Promise<ThreadsIndex> {
  return await setThreadField(data, character, id, "reasoning_effort", effort, now);
}

export async function setThreadPinned(
  data: string,
  character: string,
  id: string,
  pinned: boolean,
  now: string,
): Promise<ThreadsIndex> {
  const index = await ensureThreads(data, character, now);
  const record = requireThread(index, character, id);
  if (pinned) requireNotArchived(record, character, "be pinned");
  const next = replaceThread(index, pinned ? withSetting(withSetting(record, "hidden", undefined), "pinned", record.pinned ?? now) : withSetting(record, "pinned", undefined));
  await writeThreadsIndex(data, character, next);
  return next;
}

export async function setThreadHidden(
  data: string,
  character: string,
  id: string,
  hidden: boolean,
  now: string,
): Promise<ThreadsIndex> {
  const index = await ensureThreads(data, character, now);
  const record = requireThread(index, character, id);
  if (hidden) requireNotArchived(record, character, "be hidden");
  const next = replaceThread(index, hidden ? withSetting(withSetting(record, "pinned", undefined), "hidden", record.hidden ?? now) : withSetting(record, "hidden", undefined));
  await writeThreadsIndex(data, character, next);
  return next;
}

export async function setThreadProject(
  data: string,
  character: string,
  id: string,
  project: string | undefined,
  now: string,
): Promise<ThreadsIndex> {
  requireOpenProject(data, character, id, project);
  return await setThreadField(data, character, id, "project", project, now);
}

export async function noticeThread(data: string, character: string, id: string, now: string): Promise<ThreadsIndex | undefined> {
  const index = await ensureThreads(data, character, now);
  const record = threadRecord(index, id);
  if (record?.quiet !== true) return undefined;
  const next = replaceThread(index, withSetting(record, "quiet", undefined));
  await writeThreadsIndex(data, character, next);
  return next;
}

export async function threadChatModel(
  data: string,
  character: string,
  thread: string,
): Promise<string | undefined> {
  return (await threadChatChoice(data, character, thread)).model;
}

export async function threadChatChoice(
  data: string,
  character: string,
  thread: string,
): Promise<ThreadChoice> {
  const index = await readThreadsIndex(data, character);
  if (index === undefined) return {};
  return threadChoice(threadRecord(index, thread), readProjects(data, character).projects);
}

export interface ArchiveThreadOptions {
  now?: () => string;
  newId?: () => string;
  exclude?: boolean;
  withProject?: boolean;
}

const WITH_PROJECT = "project-archive-";
const ON_ITS_OWN = "thread-archive-";

export interface ArchivedContext {
  messages: Message[];
  segment?: number;
}

export function archivedContext(history: HistoryStore, archive: string): ArchivedContext {
  const last = history.latestEntry(archive);
  const made = last?.compaction_id ?? "";
  return last === undefined || !(made.startsWith(WITH_PROJECT) || made.startsWith(ON_ITS_OWN)) ? { messages: [] } : { messages: history.readSegment(archive, last.idx), segment: last.idx };
}

export function requireArchivable(index: ThreadsIndex, character: string, ids: readonly string[]): void {
  for (const id of ids) requireNotArchived(requireThread(index, character, id), character, "be archived again");
  if (threadsTheCharacterSees(index.threads).some((record) => !ids.includes(record.id))) return;
  throw new ThreadError("last_thread", ids.length === 1
    ? `thread ${JSON.stringify(ids[0])} is the only thread ${character} has left, so it can't be archived; start another first`
    : `those are all the threads ${character} has left, so they can't be archived together; start another first`);
}

export async function archiveThread(
  data: string,
  character: string,
  id: string,
  options: ArchiveThreadOptions = {},
): Promise<ThreadsIndex> {
  return await withConversation(threadDataDir(data, character, id), "rewrite", async () => {
    const now = options.now ?? (() => new Date().toISOString());
    const index = await ensureThreads(data, character, now());
    const record = requireThread(index, character, id);
    requireArchivable(index, character, [id]);

    const dir = threadDataDir(data, character, id);
    const active = readConversation(conversationOf(data, character, id)) ?? "";
    const exclude = options.exclude === true;
    const dbPath = join(data, HISTORY_DB_FILE);
    const key = archiveKey(character, id);

    if (active.trim() !== "") {
      await archiveAndRetain(
        dir,
        {
          dbPath,
          archiveKey: key,
        },
        0,
        active,
        now,
        options.newId ?? (() => crypto.randomUUID()),
        `${options.withProject === true ? WITH_PROJECT : ON_ITS_OWN}${crypto.randomUUID()}`,
        { ...(exclude ? { excluded: true } : {}), ...(options.withProject === true ? { label: record.label ?? id } : {}) },
      );
    }

    if (exclude && existsSync(dbPath)) {
      const store = HistoryStore.open(dbPath);
      try {
        store.setAllExcluded(key);
      } finally {
        store.close();
      }
    }

    rmSync(dir, { recursive: true, force: true });
    forgetThreadState(data, character, id);
    forgetThreadSessions(data, character, id);
    const next: ThreadsIndex = {
      ...index,
      threads: index.threads.map((t) => t.id === id ? { ...(options.withProject === true ? t : withSetting(withSetting(t, "pinned", undefined), "hidden", undefined)), archived: now() } : t),
    };
    await writeThreadsIndex(data, character, next);
    return next;
  });
}

function withForkSource(record: ThreadRecord, from: string, to: string): ThreadRecord {
  return record.forked_from?.source === from ? { ...record, forked_from: { ...record.forked_from, source: to } } : record;
}

function renamed(index: ThreadsIndex, from: string, record: ThreadRecord): ThreadsIndex {
  return { ...index, threads: index.threads.map((t) => t.id === from ? record : withForkSource(t, from, record.id)) };
}

function asideName(index: ThreadsIndex, record: ThreadRecord): string {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(record.archived ?? "")?.[0] ?? "archived";
  for (let n = 1; ; n += 1) {
    const suffix = n === 1 ? `.${day}` : `.${day}-${String(n)}`;
    const name = `${record.id.slice(0, MAX_THREAD_ID_LENGTH - suffix.length)}${suffix}`;
    if (threadRecord(index, name) === undefined) return name;
  }
}

export async function moveArchivedAside(data: string, character: string, index: ThreadsIndex, id: string): Promise<ThreadsIndex> {
  const record = threadRecord(index, id);
  if (record?.archived === undefined) return index;
  const aside = asideName(index, record);
  moveThreadStorage(data, character, id, aside);
  const next = renamed(index, id, { ...record, id: aside, label: record.label ?? id, archived_name: record.archived_name ?? id });
  await writeThreadsIndex(data, character, next);
  return next;
}

async function reopenAsItWas(data: string, character: string, id: string): Promise<void> {
  const dir = threadDataDir(data, character, id);
  await withConversation(dir, "rewrite", async () => {
    const conversation = conversationOf(data, character, id);
    if ((readConversation(conversation) ?? "") !== "") return;
    const key = archiveKey(character, id);
    const store = HistoryStore.open(join(data, HISTORY_DB_FILE));
    try {
      const last = store.latestEntry(key);
      if (last?.compaction_id?.startsWith(WITH_PROJECT) !== true || last.excluded === true) return;
      writeConversation(conversation, serializeMessages(store.readSegment(key, last.idx)));
      store.abortCompaction(key, last.idx);
    } finally {
      store.close();
    }
    await refreshConversation(dir);
  });
}

export async function unarchiveThread(data: string, character: string, id: string, now: string, withProject = false): Promise<ThreadsIndex> {
  const listed = await ensureThreads(data, character, now);
  const wanted = requireThread(listed, character, id);
  if (wanted.archived === undefined) throw new ThreadError("not_archived", `thread ${JSON.stringify(id)} for ${character} isn't archived`);
  requireOpenProject(data, character, id, wanted.project);
  const index = wanted.archived_name === undefined ? listed : await moveArchivedAside(data, character, listed, wanted.archived_name);
  const { archived: _archived, archived_name: name, ...kept } = requireThread(index, character, id);
  const record = withProject ? kept : withSetting(kept, "quiet", undefined);
  const back = name !== undefined && threadRecord(index, name) === undefined ? name : id;
  let next = replaceThread(index, record);
  if (back !== id) {
    moveThreadStorage(data, character, id, back);
    const { label, ...rest } = record;
    next = renamed(index, id, { ...rest, id: back, ...(label === undefined || label === back ? {} : { label }) });
  }
  await writeThreadsIndex(data, character, next);
  await reopenAsItWas(data, character, back).catch((error: unknown) => {
    shoreLog.warn(`shore: could not put the messages of ${character}/${back} back in its context, so they stay in its last segment: ${String(error)}`);
  });
  return next;
}
