import { withConversation } from "./lifecycle.ts";
import { required } from "../util/required.ts";
import { conversationLinesAfter, conversationMark, conversationOf, forgetThreadState, readConversation, type ConversationMark } from "../storage/conversations.ts";
import { readDocument, writeDocument } from "../storage/documents.ts";
import { mkdir, rm } from "node:fs/promises";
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
import { HISTORY_DB_FILE, HistoryStore } from "./history_store.ts";
import { deriveContentFromBlocks, isToolResultOnly } from "./message_store.ts";
import type { Message } from "./types.ts";
import { forgetThreadSessions } from "../llm/providers/agent_sessions.ts";
import { archiveAndRetain } from "../memory/compaction/archive.ts";
import { moveThreadStorage } from "./thread_rename.ts";
import { normalizeWorkspacePath, pathComponents, WORKSPACE_LINK } from "../tools/workspace_path.ts";
import { Texts, type TextValues } from "../texts/texts.ts";
import type { ThreadChoice } from "../config/preferences.ts";

export const MAX_THREAD_ID_LENGTH = 64;

export const MAX_THREAD_PINS = 20;

export const MAX_TAG_LENGTH = 64;

export const MAX_THREAD_TAGS = 8;

const RESERVED_TAGS: readonly string[] = ["all", "on hold"];

const THREAD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export type ThreadErrorKind = "invalid_id" | "invalid_pins" | "invalid_tag" | "invalid_seal" | "exists" | "not_found" | "is_home" | "is_wakes" | "is_feed" | "is_pinned" | "locked" | "on_hold" | "archived" | "not_archived";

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

export interface ThreadRecord {
  id: string;
  label?: string;
  auto_label?: true;
  purpose?: string;
  pins?: string[];
  created_at: string;
  created_by?: "character";
  chat_model?: string;
  reasoning_effort?: string;
  compaction: boolean;
  locked?: true;
  on_hold?: true;
  tags?: string[];
  favorite?: string;
  archived?: string;
  archived_name?: string;
  forked_from?: ThreadForkOrigin;
  feed?: true;
  schedule?: string;
  from_schedule?: string;
}

export interface ThreadsIndex {
  version: 1;
  home: string;
  wakes?: string;
  asked?: string;
  threads: ThreadRecord[];
}

export const ASKED_FEED = "one-offs";

const ASKED_FEED_LABEL = "One-offs";

export function defaultThreadsIndex(now: string): ThreadsIndex {
  return {
    version: 1,
    home: MAIN_THREAD,
    threads: [{ id: MAIN_THREAD, created_at: now, compaction: true }],
  };
}

export function threadRecord(index: ThreadsIndex, id: string): ThreadRecord | undefined {
  return index.threads.find((t) => t.id === id);
}

export function threadAway(record: Pick<ThreadRecord, "on_hold" | "archived"> | undefined): "archived" | "on hold" | undefined {
  if (record?.archived !== undefined) return "archived";
  return record?.on_hold === true ? "on hold" : undefined;
}

export function threadsTheCharacterSees<T extends Pick<ThreadRecord, "on_hold" | "archived">>(records: readonly T[]): T[] {
  return records.filter((record) => threadAway(record) === undefined);
}

export function requireNameFree(index: ThreadsIndex, character: string, id: string): void {
  const taken = threadRecord(index, id);
  if (taken?.archived !== undefined) return;
  if (taken?.on_hold === true) throw new ThreadError("on_hold", `thread ${JSON.stringify(id)} already exists for ${character}, on hold`);
  if (taken !== undefined) throw threadRefusal("exists", "threads_exists", { thread: JSON.stringify(id), character });
}

export function threadModelOf(
  records: readonly ThreadRecord[],
  thread: string,
): string | undefined {
  return records.find((t) => t.id === thread)?.chat_model;
}

export function threadChoiceOf(
  records: readonly ThreadRecord[],
  thread: string,
): ThreadChoice {
  return threadChoice(records.find((t) => t.id === thread));
}

export function threadChoice(record: ThreadRecord | undefined): ThreadChoice {
  return {
    ...(record?.chat_model === undefined ? {} : { model: record.chat_model }),
    ...(record?.reasoning_effort === undefined ? {} : { effort: record.reasoning_effort }),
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

function isUnpromptedLine(raw: unknown): boolean {
  return (raw as Partial<Message>).origin === "autonomous";
}

const READ_MARK_FILE = "read.json";

export function threadReadMark(data: string, character: string, id: string): number | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readDocument(threadDocument(data, character, id, READ_MARK_FILE)) ?? "");
  } catch {}
  const through = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>)["through"] : undefined;
  const time = typeof through === "string" ? Date.parse(through) : Number.NaN;
  return Number.isNaN(time) ? undefined : time;
}

function writeReadMark(data: string, character: string, id: string, through: number): void {
  writeDocument(threadDocument(data, character, id, READ_MARK_FILE), `${JSON.stringify({ through: new Date(through).toISOString() })}\n`);
}

export function markThreadRead(data: string, character: string, id: string, through: number): void {
  const current = threadReadMark(data, character, id);
  if (current === undefined || current < through) writeReadMark(data, character, id, through);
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
  if (threadReadMark(data, character, id) === undefined) writeReadMark(data, character, id, first - 1);
}

interface LastTimes {
  user: number;
  latest: number;
}

function archivedTimes(data: string, character: string, id: string): LastTimes {
  const store = HistoryStore.open(join(data, HISTORY_DB_FILE));
  try {
    const times = store.lastTimes(archiveKey(character, id));
    return { user: Date.parse(times.user ?? ""), latest: Date.parse(times.latest ?? "") };
  } finally {
    store.close();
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
  wakeTurn: boolean;
  seen: number;
  toolLoop: "none" | "tool_use" | "tool_result";
  reply: Reply | undefined;
}

function emptyScan(): ActiveScan {
  return { turns: 0, userTurns: 0, latest: -Infinity, latestUser: -Infinity, replies: [], wakeTurn: false, seen: 0, toolLoop: "none", reply: undefined };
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
      scan.wakeTurn = isWakeOpener(line as Message);
      if (!scan.wakeTurn) scan.userTurns += 1;
      if (time > scan.latestUser && !scan.wakeTurn) scan.latestUser = time;
    }
    followToolLoop(scan, line, at);
    if (isReplyLine(line) && (!scan.wakeTurn || isUnpromptedLine(line)) && scan.reply !== undefined) scan.reply.time = time;
    if (time > scan.latest) scan.latest = time;
  }
  return scan;
}

function scanActive(lines: readonly unknown[]): ActiveScan {
  return scanInto(emptyScan(), lines);
}

function unreadReplies(scan: ActiveScan, mark: number | undefined): Reply[] {
  const seen = Math.max(mark ?? Infinity, scan.latestUser);
  return scan.replies.filter((reply) => reply.time > seen);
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

export function isUnreadReply(data: string, character: string, id: string, time: number): boolean {
  return unreadReplies(currentScan(data, character, id), threadReadMark(data, character, id)).some((reply) => reply.time === time);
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
    unread: unreadReplies(scan, threadReadMark(data, character, id)).length,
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

export function homeThread(index: ThreadsIndex | undefined): string {
  if (index === undefined) return MAIN_THREAD;
  return threadRecord(index, index.home) === undefined ? MAIN_THREAD : index.home;
}

export function wakesThread(index: ThreadsIndex | undefined): string | undefined {
  if (index?.wakes === undefined || threadRecord(index, index.wakes) === undefined) return undefined;
  return index.wakes === homeThread(index) ? undefined : index.wakes;
}

export function scheduleKey(name: string): string {
  return name.toLowerCase();
}

export function feedOf(index: ThreadsIndex | undefined, schedule: string | undefined): string | undefined {
  if (schedule === undefined) return index?.asked !== undefined && threadRecord(index, index.asked) !== undefined ? index.asked : undefined;
  const key = scheduleKey(schedule);
  return index?.threads.find((record) => record.schedule === key)?.id;
}

export function isFeed(index: ThreadsIndex | undefined, id: string): boolean {
  return (index === undefined ? undefined : threadRecord(index, id))?.feed === true;
}

export function scheduleFilesFollowed(index: ThreadsIndex, schedule: string, from: readonly string[], to: readonly string[]): ThreadsIndex {
  const feed = feedOf(index, schedule);
  if (feed === undefined) return index;
  const gone = new Set(from);
  return {
    ...index,
    threads: index.threads.map((record) => {
      const pins = record.pins ?? [];
      const at = pins.findIndex((pin) => gone.has(pin));
      if (record.from_schedule !== feed || at < 0) return record;
      const kept = pins.filter((pin) => !gone.has(pin));
      return { ...record, pins: [...kept.slice(0, at), ...to.filter((pin) => !kept.includes(pin)), ...kept.slice(at)] };
    }),
  };
}

export function feedRenamed(index: ThreadsIndex, was: string, is: string): ThreadsIndex {
  const from = scheduleKey(was);
  const to = scheduleKey(is);
  if (from === to || index.threads.some((record) => record.schedule === to)) return index;
  return { ...index, threads: index.threads.map((record) => record.schedule !== from ? record : { ...record, schedule: to, ...(record.label === undefined || scheduleKey(record.label) === from ? { label: is } : {}) }) };
}

function feedSlug(name: string): string {
  const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "").replace(/-+$/, "").slice(0, MAX_THREAD_ID_LENGTH - 4);
  return slug === "" ? "scheduled" : slug;
}

export function feedIdFor(index: ThreadsIndex | undefined, schedule: string | undefined): string {
  const kept = feedOf(index, schedule);
  if (kept !== undefined) return kept;
  const base = schedule === undefined ? ASKED_FEED : feedSlug(schedule);
  let id = base;
  for (let n = 2; index !== undefined && threadRecord(index, id) !== undefined; n += 1) id = `${base}-${String(n)}`;
  return id;
}

export async function ensureFeedThread(
  data: string,
  character: string,
  schedule: string | undefined,
  now: string,
  files: readonly string[] = [],
): Promise<{ index: ThreadsIndex; thread: string; changed: boolean }> {
  const index = await ensureThreads(data, character, now);
  const pins = threadPins(files);
  const kept = feedOf(index, schedule);
  if (kept !== undefined) {
    if ((threadRecord(index, kept)?.pins ?? []).join("\n") === pins.join("\n")) return { index, thread: kept, changed: false };
    const next: ThreadsIndex = { ...index, threads: index.threads.map((each) => each.id === kept ? { ...withoutPins(each), ...(pins.length === 0 ? {} : { pins }) } : each) };
    await writeThreadsIndex(data, character, next);
    return { index: next, thread: kept, changed: true };
  }
  const id = feedIdFor(index, schedule);
  const record: ThreadRecord = { id, label: schedule ?? ASKED_FEED_LABEL, created_at: now, compaction: false, feed: true, ...(schedule === undefined ? {} : { schedule: scheduleKey(schedule) }), ...(pins.length === 0 ? {} : { pins }) };
  const next: ThreadsIndex = { ...index, ...(schedule === undefined ? { asked: id } : {}), threads: [...index.threads, record] };
  await writeThreadsIndex(data, character, next);
  startReadMarkBefore(data, character, id, Date.parse(now));
  return { index: next, thread: id, changed: true };
}

function withoutPins(record: ThreadRecord): ThreadRecord {
  const { pins: _pins, ...rest } = record;
  return rest;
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
  if (typeof v["home"] !== "string") return false;
  const threads = v["threads"];
  if (!Array.isArray(threads)) return false;
  return threads.every(isThreadRecord);
}

function withForkTurnsOnly(record: ThreadRecord): ThreadRecord {
  if (record.forked_from === undefined) return record;
  const { fork_id, source, created_at, turns } = record.forked_from;
  return { ...record, forked_from: { fork_id, source, created_at, turns } };
}

function folderTag(name: unknown): string | undefined {
  try {
    return typeof name === "string" ? cleanTag(name) : undefined;
  } catch {
    return undefined;
  }
}

function folderTags(folders: unknown): Map<string, string[]> {
  const tags = new Map<string, string[]>();
  for (const folder of Array.isArray(folders) ? folders as unknown[] : []) {
    const { name, threads } = (typeof folder === "object" && folder !== null ? folder : {}) as Record<string, unknown>;
    const tag = folderTag(name);
    if (tag === undefined || !Array.isArray(threads)) continue;
    for (const id of threads) if (typeof id === "string") tags.set(id, [...(tags.get(id) ?? []), tag]);
  }
  return tags;
}

function withFolderTags(raw: ThreadsIndex): ThreadsIndex {
  const { order: _order, folders, ...index } = raw as ThreadsIndex & { order?: unknown; folders?: unknown };
  const tagged = folderTags(folders);
  return {
    ...index,
    threads: index.threads.map((record) => {
      const tags = tagged.get(record.id);
      return tags === undefined ? record : { ...record, tags: [...new Set([...(record.tags ?? []), ...tags])] };
    }),
  };
}

export async function readThreadsIndexIn(
  characterDir: string,
): Promise<ThreadsIndex | undefined> {
  let raw: unknown;
  try {
    raw = JSON.parse(readDocument(threadsIndexIn(characterDir)) ?? "");
  } catch {}
  if (!isThreadsIndex(raw)) return undefined;
  const index = withFolderTags(raw);
  return { ...index, threads: index.threads.map(withForkTurnsOnly) };
}

export async function readThreadsIndex(
  data: string,
  character: string,
): Promise<ThreadsIndex | undefined> {
  return await readThreadsIndexIn(characterDataDir(data, character));
}

export async function homeThreadIn(characterDir: string): Promise<string> {
  return homeThread(await readThreadsIndexIn(characterDir));
}

export async function homeThreadOf(data: string, character: string): Promise<string> {
  return homeThread(await readThreadsIndex(data, character));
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
  purpose?: string;
  pins?: readonly string[];
  chat_model?: string;
  compaction?: boolean;
  created_by?: "character";
  tags?: readonly string[];
  from_schedule?: string;
}

export function cleanTag(raw: string): string {
  const tag = raw.trim();
  if (tag === "") throw threadRefusal("invalid_tag", "threads_tag_empty");
  if (tag.length > MAX_TAG_LENGTH) throw threadRefusal("invalid_tag", "threads_tag_long", { max: String(MAX_TAG_LENGTH) });
  if (/\p{Cc}/u.test(tag)) throw threadRefusal("invalid_tag", "threads_tag_control");
  if (RESERVED_TAGS.includes(tag.toLowerCase())) throw threadRefusal("invalid_tag", "threads_tag_reserved", { tag });
  return tag;
}

export function tagSpellings(index: ThreadsIndex): Map<string, string> {
  const known = new Map<string, string>();
  for (const tag of index.threads.flatMap((record) => record.tags ?? [])) if (!known.has(tag.toLowerCase())) known.set(tag.toLowerCase(), tag);
  return known;
}

export function threadTags(index: ThreadsIndex, raw: readonly string[]): string[] {
  const known = tagSpellings(index);
  const tags: string[] = [];
  for (const each of raw) {
    const tag = cleanTag(each);
    if (!tags.some((other) => other.toLowerCase() === tag.toLowerCase())) tags.push(known.get(tag.toLowerCase()) ?? tag);
  }
  if (tags.length > MAX_THREAD_TAGS) throw threadRefusal("invalid_tag", "threads_tags_many", { max: String(MAX_THREAD_TAGS) });
  return tags;
}

export function withThreadTags(record: ThreadRecord, tags: readonly string[]): ThreadRecord {
  return withSetting(record, "tags", tags.length === 0 ? undefined : [...tags]);
}

const COMMAND_PIN = "!";

export function pinnedCommand(pin: string): string | undefined {
  return pin.startsWith(COMMAND_PIN) ? pin.slice(COMMAND_PIN.length) : undefined;
}

function commandPin(raw: string): string {
  const command = raw.slice(COMMAND_PIN.length).trim();
  if (command === "") throw threadRefusal("invalid_pins", "threads_pin_command_empty");
  if (/[\r\n\0]/.test(command)) throw threadRefusal("invalid_pins", "threads_pin_command_lines", { pin: JSON.stringify(raw) });
  return `${COMMAND_PIN}${command}`;
}

function filePin(raw: string): string {
  const parts = pathComponents(normalizeWorkspacePath(raw));
  if (parts.length === 0) throw threadRefusal("invalid_pins", "threads_pin_path_empty");
  if (parts.includes("..")) throw threadRefusal("invalid_pins", "threads_pin_leaves", { pin: JSON.stringify(raw) });
  const path = parts.join("/");
  if (path.startsWith(COMMAND_PIN)) throw threadRefusal("invalid_pins", "threads_pin_bang", { path });
  return path;
}

function threadPin(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith(COMMAND_PIN) ? commandPin(trimmed) : filePin(raw);
}

export function threadPins(pins: readonly string[]): string[] {
  const valid = [...new Set(pins.map(threadPin))];
  if (valid.length > MAX_THREAD_PINS) throw threadRefusal("invalid_pins", "threads_pins_too_many", { count: String(MAX_THREAD_PINS) });
  return valid;
}

export function refuseCommandPins(pins: readonly string[], kept: readonly string[]): void {
  const added = pins.filter((pin) => pinnedCommand(pin) !== undefined && !kept.includes(pin));
  if (added.length === 0) return;
  throw threadRefusal("invalid_pins", "threads_pins_no_bash", { pins: added.join(", ") });
}

export type LocateFiles = (files: string[]) => Promise<{ paths: string[]; problems: string[] }>;

export async function resolveThreadPins(
  texts: Texts,
  pins: readonly string[],
  locate: LocateFiles,
  promptFiles: readonly string[],
): Promise<string[]> {
  const requested: string[] = [];
  const problems: string[] = [];
  for (const pin of pins) {
    const trimmed = pin.trim();
    if (trimmed.startsWith(COMMAND_PIN) || WORKSPACE_LINK.test(trimmed)) {
      requested.push(trimmed);
      continue;
    }
    try {
      requested.push(filePin(pin));
    } catch (e) {
      problems.push(threadErrorText(texts, e as ThreadError));
    }
  }
  const located = await locate(requested.filter((pin) => !pin.startsWith(COMMAND_PIN)));
  problems.push(...located.problems);
  for (const path of located.paths) {
    if (promptFiles.includes(filePin(path))) problems.push(texts.always("threads_pin_in_prompt", { path }));
  }
  if (problems.length > 0) {
    const values = { one: problems.length === 1 ? "yes" : undefined, problems: problems.map((problem) => `- ${problem}`).join("\n") };
    throw new ThreadError("invalid_pins", texts.always("threads_pins_unloadable", values), { name: "threads_pins_unloadable", values });
  }
  let next = 0;
  return threadPins(requested.map((pin) => pin.startsWith(COMMAND_PIN) ? pin : filePin(required(located.paths[next++]))));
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
  const pins = options.pins === undefined ? [] : threadPins(options.pins);
  const tags = options.tags === undefined ? [] : threadTags(listed, options.tags);
  if (options.from_schedule !== undefined && !isFeed(listed, options.from_schedule)) throw new ThreadError("not_found", `thread ${JSON.stringify(options.from_schedule)} isn't one of ${character}'s scheduled conversations`);
  const index = await moveArchivedAside(data, character, listed, id);
  await mkdir(threadDataDir(data, character, id), { recursive: true });
  const record: ThreadRecord = {
    id,
    created_at: now,
    ...(options.created_by === undefined ? {} : { created_by: options.created_by }),
    compaction: options.compaction ?? false,
    ...(options.label === undefined ? {} : { label: options.label }),
    ...(options.auto_label === true && options.label === undefined ? { auto_label: true as const } : {}),
    ...(options.purpose === undefined ? {} : { purpose: options.purpose }),
    ...(pins.length === 0 ? {} : { pins }),
    ...(options.chat_model === undefined ? {} : { chat_model: options.chat_model }),
    ...(tags.length === 0 ? {} : { tags }),
    ...(options.from_schedule === undefined ? {} : { from_schedule: options.from_schedule }),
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

export async function setHomeThread(
  data: string,
  character: string,
  id: string,
  now: string,
): Promise<ThreadsIndex> {
  const index = await ensureThreads(data, character, now);
  const record = requireThread(index, character, id);
  if (id === wakesThread(index)) {
    throw new ThreadError("is_wakes", `thread ${JSON.stringify(id)} is where Shore keeps ${character}'s working from wakes, so it can't be home`);
  }
  if (isFeed(index, id)) {
    throw new ThreadError("is_feed", `thread ${JSON.stringify(id)} is one of ${character}'s scheduled conversations, so it can't be home`);
  }
  requireNotArchived(record, character, "be home");
  const next: ThreadsIndex = { ...replaceThread(index, withSetting(record, "on_hold", undefined)), home: id };
  await writeThreadsIndex(data, character, next);
  return next;
}

type ThreadSetting = "label" | "auto_label" | "purpose" | "pins" | "chat_model" | "reasoning_effort" | "locked" | "on_hold" | "tags" | "favorite" | "archived";

function requireNotArchived(record: ThreadRecord, character: string, doing: string): void {
  if (record.archived !== undefined) throw new ThreadError("archived", `thread ${JSON.stringify(record.id)} for ${character} is archived, so it can't ${doing}; unarchive it first`);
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

export async function setThreadPurpose(
  data: string,
  character: string,
  id: string,
  purpose: string | undefined,
  now: string,
): Promise<ThreadsIndex> {
  if (purpose !== undefined && id === homeThread(await readThreadsIndex(data, character))) {
    throw new ThreadError("is_home", `thread ${JSON.stringify(id)} is the home thread for ${character}, and the home thread's prompt shows no purpose`);
  }
  return await setThreadField(data, character, id, "purpose", purpose, now);
}

export async function setThreadPins(
  data: string,
  character: string,
  id: string,
  pins: readonly string[],
  now: string,
): Promise<ThreadsIndex> {
  const valid = threadPins(pins);
  if (isFeed(await readThreadsIndex(data, character), id)) throw threadRefusal("is_feed", "threads_feed_pins", { thread: id });
  return await setThreadField(data, character, id, "pins", valid.length === 0 ? undefined : valid, now);
}

export async function setThreadModel(
  data: string,
  character: string,
  id: string,
  model: string | undefined,
  now: string,
): Promise<ThreadsIndex> {
  return await setThreadField(data, character, id, "chat_model", model, now);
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

export async function setThreadLocked(
  data: string,
  character: string,
  id: string,
  locked: boolean,
  now: string,
): Promise<ThreadsIndex> {
  return await setThreadField(data, character, id, "locked", locked ? true : undefined, now);
}

export async function setThreadOnHold(
  data: string,
  character: string,
  id: string,
  onHold: boolean,
  now: string,
): Promise<ThreadsIndex> {
  const index = await ensureThreads(data, character, now);
  if (onHold && id === homeThread(index)) {
    throw new ThreadError("is_home", `thread ${JSON.stringify(id)} is the home thread for ${character}, so it can't be put on hold`);
  }
  if (onHold && id === wakesThread(index)) {
    throw new ThreadError("is_wakes", `thread ${JSON.stringify(id)} is where Shore keeps ${character}'s working from wakes, so it can't be put on hold`);
  }
  requireNotArchived(requireThread(index, character, id), character, "be put on hold");
  return await setThreadField(data, character, id, "on_hold", onHold ? true : undefined, now);
}

export async function setThreadTags(
  data: string,
  character: string,
  id: string,
  tags: readonly string[],
  now: string,
): Promise<ThreadsIndex> {
  const index = await ensureThreads(data, character, now);
  const next = replaceThread(index, withThreadTags(requireThread(index, character, id), threadTags(index, tags)));
  await writeThreadsIndex(data, character, next);
  return next;
}

export async function setThreadFavorite(
  data: string,
  character: string,
  id: string,
  favorite: boolean,
  now: string,
): Promise<ThreadsIndex> {
  const index = await ensureThreads(data, character, now);
  const record = requireThread(index, character, id);
  if (favorite) requireNotArchived(record, character, "be a favorite");
  const next = replaceThread(index, withSetting(record, "favorite", favorite ? record.favorite ?? now : undefined));
  await writeThreadsIndex(data, character, next);
  return next;
}

export async function setThreadCompaction(
  data: string,
  character: string,
  id: string,
  compaction: boolean,
  now: string,
): Promise<ThreadsIndex> {
  const index = await ensureThreads(data, character, now);
  const record = requireThread(index, character, id);
  if (compaction && id === wakesThread(index)) {
    throw new ThreadError("is_wakes", `thread ${JSON.stringify(id)} is where Shore keeps ${character}'s working from wakes, and it is never compacted`);
  }
  const next = replaceThread(index, { ...record, compaction });
  await writeThreadsIndex(data, character, next);
  return next;
}

export interface ThreadEdit {
  label?: string | null;
  purpose?: string | null;
  pins?: readonly string[];
  tags?: readonly string[];
}

export function requireEditableByCharacter(index: ThreadsIndex, character: string, id: string): ThreadRecord {
  const record = requireThread(index, character, id);
  if (threadAway(record) !== undefined) throw threadRefusal("not_found", "threads_not_found", { thread: JSON.stringify(id), character });
  if (record.id === homeThread(index)) throw threadRefusal("is_home", "threads_home_edit", { thread: JSON.stringify(id), character });
  if (record.locked === true) {
    throw new ThreadError("locked", `thread ${JSON.stringify(id)} is locked, so only the user changes its label, purpose, prompt files and tags`);
  }
  return record;
}

export async function editThreadAsCharacter(
  data: string,
  character: string,
  id: string,
  edit: ThreadEdit,
  now: string,
  runsCommands: boolean,
): Promise<ThreadsIndex> {
  const index = await ensureThreads(data, character, now);
  let record = requireEditableByCharacter(index, character, id);
  if (edit.label !== undefined) record = named(record, edit.label ?? undefined);
  if (edit.purpose !== undefined) record = withSetting(record, "purpose", edit.purpose ?? undefined);
  if (edit.pins !== undefined) {
    if (record.feed === true) throw threadRefusal("is_feed", "threads_feed_pins", { thread: id });
    const pins = threadPins(edit.pins);
    if (!runsCommands) refuseCommandPins(pins, record.pins ?? []);
    record = withSetting(record, "pins", pins.length === 0 ? undefined : pins);
  }
  if (edit.tags !== undefined) record = withThreadTags(record, threadTags(index, edit.tags));
  const next = replaceThread(index, record);
  await writeThreadsIndex(data, character, next);
  return next;
}

export async function threadChatModel(
  data: string,
  character: string,
  thread?: string,
): Promise<string | undefined> {
  return (await threadChatChoice(data, character, thread)).model;
}

export async function threadChatChoice(
  data: string,
  character: string,
  thread?: string,
): Promise<ThreadChoice> {
  const index = await readThreadsIndex(data, character);
  if (index === undefined) return {};
  return threadChoice(threadRecord(index, thread ?? homeThread(index)));
}

export interface ArchiveThreadOptions {
  now?: () => string;
  newId?: () => string;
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
    requireNotArchived(requireThread(index, character, id), character, "be archived again");
    if (index.home === id) {
      throw new ThreadError(
        "is_home",
        `thread ${JSON.stringify(id)} is the home thread for ${character} — ` +
          "point home at another thread first",
      );
    }

    const dir = threadDataDir(data, character, id);
    const active = readConversation(conversationOf(data, character, id)) ?? "";

    if (active.trim() !== "") {
      await archiveAndRetain(
        dir,
        {
          dbPath: join(data, HISTORY_DB_FILE),
          archiveKey: archiveKey(character, id),
        },
        0,
        active,
        now,
        options.newId ?? (() => crypto.randomUUID()),
        `thread-archive-${crypto.randomUUID()}`,
      );
    }

    await rm(dir, { recursive: true, force: true });
    forgetThreadState(data, character, id);
    forgetThreadSessions(data, character, id);
    const { wakes, ...rest } = index;
    const next: ThreadsIndex = {
      ...rest,
      ...(wakes === id ? {} : { wakes }),
      threads: index.threads.map((t) => t.id === id ? { ...withSetting(withSetting(t, "on_hold", undefined), "favorite", undefined), archived: now() } : t),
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

export async function unarchiveThread(data: string, character: string, id: string, now: string): Promise<ThreadsIndex> {
  const listed = await ensureThreads(data, character, now);
  const wanted = requireThread(listed, character, id);
  if (wanted.archived === undefined) throw new ThreadError("not_archived", `thread ${JSON.stringify(id)} for ${character} isn't archived`);
  const index = wanted.archived_name === undefined ? listed : await moveArchivedAside(data, character, listed, wanted.archived_name);
  const { archived: _archived, archived_name: name, ...record } = requireThread(index, character, id);
  let next = replaceThread(index, record);
  if (name !== undefined && threadRecord(index, name) === undefined) {
    moveThreadStorage(data, character, id, name);
    const { label, ...rest } = record;
    next = renamed(index, id, { ...rest, id: name, ...(label === undefined || label === name ? {} : { label }) });
  }
  await writeThreadsIndex(data, character, next);
  return next;
}
