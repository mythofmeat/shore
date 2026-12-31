import { withConversation } from "../../engine/lifecycle.ts";

import { shoreLog, withLogFields } from "../../log.ts";

import { join } from "node:path";

import type { LoadedConfig } from "../../config/loader.ts";
import { HISTORY_DB_FILE, HistoryStore } from "../../engine/history_store.ts";
import { loadCharacterConfig } from "../../config/loader.ts";
import { archiveKey, characterDataDir, MAIN_THREAD, threadDataDir } from "../../config/dirs.ts";
import { MessageStore } from "../../engine/message_store.ts";
import type { Message } from "../../engine/types.ts";
import { conversationOf } from "../../storage/conversations.ts";
import { saveWorkspaceAtArchive } from "../../tools/workspace.ts";
import { characterWorkspace } from "../../tools/character_workspace.ts";
import { applyDeferredEdits } from "../deferred_edits.ts";
import { conversationManager } from "./archive.ts";
import { pushInBackground } from "./background.ts";
import type { Handover, HandoverAsk } from "./handover.ts";
import { beginCompaction, tryBeginCompaction } from "./manager.ts";
import { CompactionError, type CompactionOutcome } from "./types.ts";
import { conversationView, countTurns, openArchivalCommit, readLiveSource, resolveArchivalPlan, type ArchivalPlan, type ArchivalPlanInput } from "./plan.ts";

export interface CompactionRunDeps {
  config: LoadedConfig;
  handover: (config: LoadedConfig, ask: HandoverAsk) => Promise<Handover>;
  now?: () => string;
  newId?: () => string;
  afterArchive?: (thread: string) => Promise<void>;
  underWay?: (character: string, thread: string) => () => void;
}

export interface CompactionRunOptions {
  thread?: string;
  dryRun?: boolean;
  keepTurnsOverride?: number;
  handover?: boolean;
  focus?: string;
  signal?: AbortSignal;
}

export async function loadForCompaction(dataDir: string, character: string, thread: string): Promise<ArchivalPlanInput & { store: MessageStore }> {
  const { store, raw } = await MessageStore.loadWithRaw(conversationOf(dataDir, character, thread));
  return { store, rawContent: raw, messages: conversationView(store.messages()) };
}

function outcomeOf(character: string, plan: ArchivalPlan, kept: { messages: number; turns: number }, dryRun: boolean, handover?: string): CompactionOutcome {
  return {
    conversationId: character,
    dryRun,
    compactedTurns: countTurns(plan.conversation.slice(0, plan.splitAt)),
    retainedTurns: kept.turns,
    ...(kept.turns === 0 && kept.messages > 0 ? { keptUnread: true } : {}),
    ...(handover === undefined ? {} : { handover }),
  };
}

async function rotate(
  character: string,
  thread: string,
  deps: CompactionRunDeps,
  plan: ArchivalPlan,
  handover: Handover | undefined,
): Promise<CompactionOutcome> {
  const dataDir = deps.config.dirs.data;
  const commit = openArchivalCommit(plan, await readLiveSource(dataDir, character, thread, plan.sourceContent));
  if (commit === undefined) throw CompactionError.changed();

  await conversationManager(
    threadDataDir(dataDir, character, thread),
    {
      dbPath: join(dataDir, HISTORY_DB_FILE),
      archiveKey: archiveKey(character, thread),
    },
    deps.now ?? (() => new Date().toISOString()),
    deps.newId ?? (() => crypto.randomUUID()),
  ).archiveAndRetain("archive-only", {
    keepLastN: commit.retained,
    activeContent: commit.liveContent,
    ...(handover === undefined ? {} : { handover: handover.text }),
    ...(handover?.label === undefined ? {} : { label: handover.label }),
  });

  return outcomeOf(character, plan, { messages: commit.retained, turns: commit.retainedTurns }, false, handover?.text);
}

export async function runCompactionPass(
  character: string,
  deps: CompactionRunDeps,
  options: CompactionRunOptions = {},
): Promise<CompactionOutcome> {
  const dataDir = deps.config.dirs.data;
  const thread = options.thread ?? MAIN_THREAD;
  const alone = tryBeginCompaction(dataDir, character, thread);
  if (alone === undefined) throw CompactionError.busy(thread);
  let ended: (() => void) | undefined;
  try {
    const loaded = await underThread(deps, character, thread, async () => await loadForCompaction(dataDir, character, thread));
    const effective = effectiveConfig(character, deps.config);
    const keepTurns = options.keepTurnsOverride ?? effective.app.compaction.keep_recent_turns;
    const plan = resolveArchivalPlan(dataDir, character, thread, loaded, { keepRecentTurns: keepTurns });
    if (plan === undefined) throw CompactionError.insufficientMessages(countTurns([...loaded.messages]), keepTurns);
    const retained = countTurns(plan.conversation.slice(plan.splitAt));
    if (options.dryRun === true) return outcomeOf(character, plan, { messages: plan.conversation.length - plan.splitAt, turns: retained }, true);

    const wanted = options.handover !== false;
    if (wanted) ended = deps.underWay?.(character, thread);
    const handover = !wanted ? undefined : await withLogFields({ character, thread }, async () => await deps.handover(effective, {
      character,
      thread,
      messages: plan.messages,
      keepTurns: retained,
      focus: options.focus,
      signal: options.signal,
    }));
    options.signal?.throwIfAborted();

    const guard = await beginCompaction(dataDir, character);
    try {
      const outcome = await underThread(deps, character, thread, async () => {
        const rotated = await rotate(character, thread, deps, plan, handover);
        await settleArchive(deps, character, thread);
        return rotated;
      });
      await saveWorkspaceAtArchive(characterWorkspace(deps.config, character), character, effective.app.compaction.git_push ? pushInBackground : undefined);
      return outcome;
    } finally {
      guard.release();
    }
  } finally {
    alone.release();
    ended?.();
  }
}

async function underThread<T>(deps: CompactionRunDeps, character: string, thread: string, run: () => Promise<T>): Promise<T> {
  return await withLogFields({ character, thread }, async () => await withConversation(threadDataDir(deps.config.dirs.data, character, thread), "update", run));
}

async function settleArchive(deps: CompactionRunDeps, character: string, thread: string): Promise<void> {
  try {
    await applyDeferredEdits(characterDataDir(deps.config.dirs.data, character), characterWorkspace(deps.config, character), thread);
  } catch (e) {
    shoreLog.warn(`shore: failed to apply deferred edits after compacting ${character}/${thread}: ${String(e)}`);
  }
  try {
    await deps.afterArchive?.(thread);
  } catch (e) {
    shoreLog.warn(`shore: failed to repoint the cached request after compacting ${character}/${thread}: ${String(e)}`);
  }
}

export function readArchivedSegment(
  dataDir: string,
  character: string,
  thread: string,
  segment: number,
): Message[] {
  const store = HistoryStore.open(join(dataDir, HISTORY_DB_FILE));
  try {
    return store.readSegment(archiveKey(character, thread), segment);
  } finally {
    store.close();
  }
}

export function effectiveConfig(character: string, config: LoadedConfig): LoadedConfig {
  try {
    return loadCharacterConfig(config, character) ?? config;
  } catch (e) {
    shoreLog.warn(
      `shore: character config failed to load for ${character}; ` +
        `compacting under the global config: ${String(e)}`,
    );
    return config;
  }
}
