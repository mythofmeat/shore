import { isValidThreadId, readThreadsIndex } from "../engine/threads.ts";
import { conversationOf, readConversation } from "../storage/conversations.ts";
import { join } from "node:path";

import { MAIN_THREAD, archiveKey } from "../config/dirs.ts";

import { HISTORY_DB_FILE, HistoryStore, type ArchivedCopy } from "../engine/history_store.ts";
import { presentSegment } from "../engine/segments.ts";
import { labelIfUnlabelled, prepareLabelCall, type SegmentLabelDeps } from "../memory/compaction/label.ts";
import { effectiveConfig, readArchivedSegment } from "../memory/compaction/run.ts";
import { withHistoryIndexLock } from "../memory/history_index.ts";
import { internalError, invalidRequest, notFound } from "./errors.ts";
import { required } from "../util/required.ts";
import { describeError } from "../llm/errors.ts";
import type { OperationInput, OperationResult } from "../operations/types.ts";
import type { MessageCopy, SegmentAction, SegmentsFound } from "../protocol/operations.ts";
type Args = OperationInput<"segments">;


export interface SegmentEngine {
  readonly characterName: string;
  readonly thread: string;
  reload(): Promise<void>;
}

export interface SegmentIndexMutationSink {
  progressFor?(character: string): { indexPath: string } | undefined;
  noteMutation?(character: string): void;
}

export async function segments(
  dataDir: string,
  character: string,
  thread: string,
  args: Args,
  historyIndex?: SegmentIndexMutationSink,
  labelling?: SegmentLabelDeps,
): Promise<OperationResult<"segments">> {
  const action = args.action ?? "list";
  if (action === "find") return await findMessages(dataDir, character, args["msg_ids"]);
  const target = targetThread(args["thread"], thread);
  if (args.auto === true) {
    if (action !== "label") throw invalidRequest("auto only applies to the label action");
    if (args["value"] !== undefined) throw invalidRequest("Specify either a label value or auto, not both");
    if (labelling === undefined) throw invalidRequest("Auto-labeling is unavailable on this daemon");
    return await autoLabel(dataDir, character, target, segmentIndex(args["index"]), args, labelling);
  }
  if (args.replace === true || typeof args.model === "string") throw invalidRequest("replace and model only apply with auto");
  const mutate = () =>
    runSegments(dataDir, character, target, action, args, historyIndex);
  const indexPath =
    action === "list" || action === "show"
      ? undefined
      : historyIndex?.progressFor?.(character)?.indexPath;
  return indexPath === undefined
    ? mutate()
    : await withHistoryIndexLock(indexPath, async () => mutate());
}

async function autoLabel(
  dataDir: string,
  character: string,
  thread: string,
  idx: number,
  args: Args,
  deps: SegmentLabelDeps,
): Promise<OperationResult<"segments">> {
  const segment = (): ReturnType<typeof presentSegment> => {
    const store = HistoryStore.open(join(dataDir, HISTORY_DB_FILE));
    try {
      const record = store.entries(archiveKey(character, thread)).find((entry) => entry.idx === idx);
      if (record === undefined) throw notFound(missing(idx, character, thread));
      return presentSegment(record);
    } finally {
      store.close();
    }
  };
  const present = (skipped: boolean): OperationResult<"segments"> => ({ character, thread, action: "label", segment: segment(), skipped });
  const replace = args.replace === true;
  if (segment().label !== null && !replace) return present(true);
  let ask: (() => Promise<string | undefined>) | undefined;
  let label: string | undefined;
  try {
    ask = await prepareLabelCall(character, thread, readArchivedSegment(dataDir, character, thread, idx), deps, effectiveConfig(character, deps.config),
      typeof args.model === "string" ? { model: args.model } : {});
    label = await ask?.();
  } catch (error) {
    throw internalError(`Failed to label segment ${String(idx)}: ${describeError(error)}`);
  }
  if (ask === undefined) throw invalidRequest(`Segment ${String(idx)} has no messages to label`);
  if (label === undefined) throw internalError(`Model did not return a label for segment ${String(idx)}`);
  return present(!labelIfUnlabelled(dataDir, character, thread, idx, label, replace));
}

function runSegments(
  dataDir: string,
  character: string,
  thread: string,
  action: Exclude<SegmentAction, "find">,
  args: Args,
  historyIndex?: SegmentIndexMutationSink,
): OperationResult<"segments"> {
  const key = archiveKey(character, thread);
  const store = HistoryStore.open(join(dataDir, HISTORY_DB_FILE));
  try {
    if (action === "list") {
      const records = store.entries(key).map(presentSegment);
      return { character, thread, segments: records, count: records.length };
    }

    if (action === "handover") {
      const given = args["index"];
      const index = given === undefined || given === null ? store.latestEntry(key)?.idx ?? null : segmentIndex(given);
      const handover = nullableText(args["value"], "handover");
      if (index === null ? !store.setForkHandover(key, handover) : !store.setHandover(key, index, handover)) {
        throw index === null ? invalidRequest("Thread has not been compacted and has no handover.") : notFound(missing(index, character, thread));
      }
      historyIndex?.noteMutation?.(character);
      return { character, thread, action, index, handover };
    }

    const idx = segmentIndex(args["index"]);
    if (action === "show") {
      const record = store.entries(key).find((entry) => entry.idx === idx);
      if (record === undefined) throw notFound(missing(idx, character, thread));
      return {
        character,
        thread,
        segment: presentSegment(record),
        messages: store.readSegment(key, idx),
      };
    }

    let changed: boolean;
    switch (action) {
      case "exclude":
        changed = store.setExcluded(key, idx, true);
        break;
      case "include":
        changed = store.setExcluded(key, idx, false);
        break;
      case "label":
        changed = store.setLabel(key, idx, nullableText(args["value"], "label"));
        break;
      case "note":
        changed = store.setNote(key, idx, nullableText(args["value"], "note"));
        break;
      default:
        throw invalidRequest(`unknown segment action: ${String(action)}`);
    }
    if (!changed) throw notFound(missing(idx, character, thread));
    if (action === "exclude" || action === "include") {
      historyIndex?.noteMutation?.(character);
    }
    return { character, thread, action, segment: presentSegment(required(store.entry(key, idx))) };
  } finally {
    store.close();
  }
}

async function findMessages(dataDir: string, character: string, value: unknown): Promise<SegmentsFound> {
  const ids = messageIds(value);
  const store = HistoryStore.open(join(dataDir, HISTORY_DB_FILE));
  let archived: ArchivedCopy[];
  try {
    archived = store.archivedCopies(character, ids);
  } finally {
    store.close();
  }
  const copies = new Map<string, MessageCopy[]>(ids.map((id) => [id, []]));
  for (const copy of archived) {
    const thread = copy.archiveKey === character ? MAIN_THREAD : copy.archiveKey.slice(character.length + 1);
    copies.get(copy.msg_id)?.push({ thread, segment: copy.segment, excluded: copy.excluded });
  }
  const index = await readThreadsIndex(dataDir, character);
  for (const thread of index?.threads.map((record) => record.id) ?? [MAIN_THREAD]) {
    for (const id of new Set(activeMessageIds(dataDir, character, thread))) {
      copies.get(id)?.push({ thread, segment: null, excluded: false });
    }
  }
  return {
    character,
    found: [...copies].map(([msg_id, found]) => ({ msg_id, copies: byThread(found) })),
  };
}

function activeMessageIds(dataDir: string, character: string, thread: string): string[] {
  const raw = readConversation(conversationOf(dataDir, character, thread)) ?? "";
  return raw.split("\n").map(messageIdOf).filter((id) => id !== undefined);
}

function messageIdOf(line: string): string | undefined {
  try {
    const id = (JSON.parse(line) as { msg_id?: unknown }).msg_id;
    return typeof id === "string" ? id : undefined;
  } catch {
    return undefined;
  }
}

function byThread(copies: readonly MessageCopy[]): MessageCopy[] {
  const others = [...new Set(copies.map((copy) => copy.thread))].filter((thread) => thread !== MAIN_THREAD).sort();
  return [MAIN_THREAD, ...others].flatMap((thread) => copies.filter((copy) => copy.thread === thread));
}

function messageIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((id): id is string => typeof id === "string" && id.trim() !== "")) {
    throw invalidRequest("find requires msg_ids (one or more message IDs)");
  }
  return [...new Set(value.map((id) => id.trim()))];
}

function targetThread(value: unknown, current: string): string {
  if (value === undefined || value === null) return current;
  if (typeof value !== "string" || !isValidThreadId(value)) throw invalidRequest(`invalid thread ${JSON.stringify(value)}`);
  return value;
}

function missing(idx: number, character: string, thread: string): string {
  const where = thread === MAIN_THREAD ? character : `${character} thread ${thread}`;
  return `segment ${String(idx)} not found for ${where}`;
}

function segmentIndex(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw invalidRequest("segment index must be a non-negative integer");
  }
  return value;
}

function nullableText(value: unknown, field: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw invalidRequest(`${field} must be a string or null`);
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

