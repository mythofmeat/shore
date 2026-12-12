import type { Words } from "../autonomy/asked_list.ts";
import { hostZone } from "../ledger/zoned.ts";
import { wordsFor } from "../tools/list_triggers.ts";
import { noteResponse, quotedPart } from "../autonomy/feed_responses.ts";
import { noteTurnCommits } from "../tools/turn_commits.ts";
import { turnOf } from "../storage/footprints.ts";
import { withLogFields } from "../log.ts";
import { withConversation } from "../engine/lifecycle.ts";
import { markReplyRunning } from "../engine/interrupted_reply.ts";
import { noteSeen, presence, unshownPresence } from "../autonomy/presence.ts";
import type { RunningWake } from "../autonomy/runner.ts";
import { withoutWakeWorking } from "../autonomy/wake_working.ts";
import { characterDataDir, threadDataDir } from "../config/dirs.ts";
import { isToolResultOnly, MessageStore } from "../engine/message_store.ts";
import { cacheTtlSecs, thinkingEnabled } from "../llm/request.ts";
import { keepaliveWindowSecs } from "../config/keepalive.ts";

import type { LoadedConfig } from "../config/loader.ts";
import { findEffectiveModel } from "../config/effective_catalog.ts";
import { configView, resolveActiveModelAndOverlay } from "../config/preferences.ts";
import { effectiveSupportsImages, type ResolvedModel } from "../config/models.ts";
import {
  countImageBlocks,
  imageSupportFor,
  isImageRejection,
  recordImageRejection,
} from "../llm/image_support.ts";
import type { ConversationEngine } from "../engine/conversation.ts";
import type { SegmentRecord } from "../engine/segments.ts";
import type { ContentBlock, Message, RespondsTo } from "../engine/types.ts";
import type { FallbackEvent } from "../llm/fallback.ts";
import { describeError } from "../llm/errors.ts";
import { runGeneration as runModelGeneration } from "../llm/generate.ts";
import type { CutShort, RegenStart, StreamResult } from "../llm/stream.ts";
import type {
  CallContext,
  ProviderOptions,
  SidecarProvider,
  SidecarRequest,
  WireMessage,
} from "../llm/types.ts";
import { planCallOf } from "../ledger/plan_limits.ts";
import { imageSettingsFor, resolveDisplayName } from "../config/app.ts";
import { imageLimitsFor } from "../llm/prepare_images.ts";
import { imageTierForModel } from "../llm/image_tokens.ts";
import { nearMessageBudget } from "../engine/prompt.ts";
import { canArchiveTurns } from "../memory/compaction/plan.ts";
import { toolPhase } from "../tools/execute.ts";
import { toolLimitsFrom, type ToolContext, type ToolLimitsView } from "../tools/dispatch.ts";
import { buildToolContext, type ToolContextDeps } from "./tool_context.ts";
import type { SentMessage } from "./wire_messages.ts";
import { planAttempt, withAttemptNote, withAttemptNoted, type AttemptEngine } from "./attempts.ts";
import { recordAttempt } from "../engine/marks.ts";
import {
  buildGenerationRequest,
  ImagesUnsupportedError,
  resolveGenerationModel,
  ArchivedThreadError,
  FeedThreadError,
  RespondsToError,
  WakesThreadError,
  WakeTurnError,
  type SetupEngine,
} from "./setup.ts";
import {
  applyGeneratedMessagesToEngine,
  messageFromResponse,
  persistAndNotify,
  type PersistContext,
  type PersistEngine,
} from "./persistence.ts";
import { failedReplyBlocks, unansweredToolResults } from "./failed_reply.ts";
import type { GenerationParams, RunGeneration } from "./router.ts";
import { awaitsAutoLabel, homeThreadOf, isWakeOpener, threadActivities, threadChoiceOf, threadsTheCharacterSees, type ThreadRecord } from "../engine/threads.ts";
import { liveThread } from "./commands.ts";
import type { ThreadTitles } from "./thread_title.ts";
import {
  appendUserTurn,
  archiveTrimmedTurns,
  bodyHasContent,
  contextTokensFor,
  emitPostPersistStreamEnd,
  maybeCompact,
  threadShouldCompact,
  notifyUserMessageIfFresh,
  ensureAndBackfillAutonomy,
  type CompactionRunner,
  type TurnAutonomy,
  type TurnContext,
  type TurnEngine,
} from "./turn.ts";
import type { ServerMessage } from "../protocol/server.ts";
import type { McpRegistry } from "../tools/mcp_registry.ts";
import { schemasFrom } from "../tools/validate.ts";
import { pruneTurns, redoTurns, replyVersions, undoTurns, WorkspaceRecorder, workspaceTurnsFor } from "../tools/workspace_turns.ts";
import { characterWorkspace } from "../tools/character_workspace.ts";
import { sentPicturesDir } from "../storage/sent_pictures.ts";
import { Texts } from "../texts/texts.ts";

export interface GenerationEngine extends TurnEngine, PersistEngine, SetupEngine, AttemptEngine {
  readonly thread: string;
  segments(): ReturnType<TurnEngine["segments"]> & { entries(): readonly SegmentRecord[] };
  saveNotes(sent: readonly SentMessage[]): Promise<void>;
}

export function generationEngine(engine: ConversationEngine): GenerationEngine {
  return {
    thread: engine.thread,
    messages: () => engine.messages(),
    messagesThroughLastUserTurn: () => engine.messagesThroughLastUserTurn(),
    priorContext: () => engine.segments().priorContext(),
    segments: () => engine.segments(),
    appendMessage: (msg) => engine.appendMessage(msg),
    replaceAfterLastUserTurn: (msgs) => engine.replaceAfterLastUserTurn(msgs),
    currentRevision: () => engine.currentRevision(),
    userTurnCount: () => engine.userTurnCount(),
    pendingRegenAlt: () => engine.pendingRegenAlt(),
    messagesAfterLastUserTurn: () => engine.messagesAfterLastUserTurn(),
    attemptOf: (msgId, index) => engine.attemptOf(msgId, index),
    reload: () => engine.reload(),
    saveNotes: (sent) => engine.saveNotes(sent),
  };
}

export interface GenerationRegistry {
  getOrCreate(name: string, thread?: string): Promise<GenerationEngine>;
  effectiveConfig(name: string): LoadedConfig;
  listThreads(name: string): readonly ThreadRecord[];
  wakesThread?(name: string): string | undefined;
  resumeThread?(name: string, thread: string): Promise<void>;
}

interface GenerationDiagnostics {
  key_fallbacks: { push: (entry: KeyFallbackEntry) => void };
}

interface KeyFallbackEntry {
  timestamp: string;
  rid?: string;
  provider: string;
  model: string;
  character: string;
  from_key: string;
  to_key?: string;
  kind: string;
  status?: number;
  reason: string;
}

export interface GenerationDeps {
  registry: GenerationRegistry;
  dataDir: string;
  providers: Partial<Record<SidecarRequest["sdk"], SidecarProvider>>;
  autonomy: TurnAutonomy & PersistContext["autonomy"];
  runningWake?: (character: string) => RunningWake | undefined;
  scheduleNews?: (character: string, words: Words) => Promise<string[]>;
  notifier: PersistContext["notifier"];
  diagnostics: GenerationDiagnostics;
  emitEvent: (message: ServerMessage) => void;
  mcpRegistry: Pick<McpRegistry, "toolDefsFiltered" | "call">;
  compaction: CompactionRunner;
  threadTitles?: Pick<ThreadTitles, "name">;
  newlyCrossedUsageBudgetWarnings: PersistContext["newlyCrossedUsageBudgetWarnings"];
  newlyCrossedPlanLimitWarnings: PersistContext["newlyCrossedPlanLimitWarnings"];
  ledgerPath?: string;
  tools?: (charName: string, turn: ToolTurn) => ToolContextDeps;
  now?: () => string;
  newMessageId?: () => string;
  monotonicMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
  env?: NodeJS.ProcessEnv;
  log?: {
    info?: (msg: string, fields?: Record<string, unknown>) => void;
    warn?: (msg: string, fields?: Record<string, unknown>) => void;
    error?: (msg: string, fields?: Record<string, unknown>) => void;
  };
}

const defaultNow = (): string => new Date().toISOString();
const defaultMessageId = (): string => `m_${crypto.randomUUID()}`;

export function makeRunGeneration(deps: GenerationDeps): RunGeneration {
  return (params: GenerationParams) => runGeneration(deps, params);
}

export class OrderedDelivery {
  #tail: Promise<void> = Promise.resolve();
  #failure: unknown;
  #failed = false;

  constructor(private readonly target: GenerationParams["send"]) {}

  readonly send: GenerationParams["send"] = (message) => {
    const dispatched = this.#tail.then(() => this.target(message));
    this.#tail = dispatched.catch((error: unknown) => {
      if (!this.#failed) this.#failure = error;
      this.#failed = true;
    });
    return this.#tail;
  };

  async flush(): Promise<void> {
    await this.#tail;
    if (this.#failed) {
      throw new Error("failed to deliver one or more generation frames", {
        cause: this.#failure,
      });
    }
  }
}

export async function runGeneration(
  deps: GenerationDeps,
  params: GenerationParams,
): Promise<void> {
  const engine = await deps.registry.getOrCreate(
    params.charName, liveThread(deps.registry, params.charName, params.meta.session.selectedThread),
  );
  if (engine.thread === deps.registry.wakesThread?.(params.charName)) throw new WakesThreadError(params.charName, engine.thread);
  if (deps.registry.listThreads(params.charName).some((thread) => thread.id === engine.thread && thread.feed === true)) throw new FeedThreadError(params.charName, engine.thread);
  if (deps.registry.listThreads(params.charName).some((thread) => thread.id === engine.thread && thread.archived !== undefined)) throw new ArchivedThreadError(params.charName, engine.thread);
  if (deps.registry.listThreads(params.charName).some((thread) => thread.id === engine.thread && thread.on_hold === true)) {
    await deps.registry.resumeThread?.(params.charName, engine.thread);
    deps.emitEvent({ type: "threads_changed", character: params.charName, thread: engine.thread });
  }
  return await withLogFields({ character: params.charName, thread: engine.thread }, async () => await withConversation(threadDataDir(deps.dataDir, params.charName, engine.thread), "turn", async (signal) => {
  params = { ...params, signal };
  const delivery = new OrderedDelivery(params.send);
  const finished = markReplyRunning(deps.dataDir, params.charName, engine.thread);
  try {
    await runGenerationCore(deps, engine, { ...params, send: delivery.send }, () => delivery.flush());
  } catch (error) {
    try {
      await delivery.flush();
    } catch (lost) {
      deps.log?.error?.("generation frame delivery failed", {
        error: lost instanceof Error ? lost.message : String(lost),
      });
    }
    throw error;
  } finally {
    finished();
  }
  }, params.signal));
}

async function runGenerationCore(
  deps: GenerationDeps,
  engine: GenerationEngine,
  params: GenerationParams,
  flushFrames: () => Promise<void>,
): Promise<void> {
  const now = deps.now ?? defaultNow;
  const newMessageId = deps.newMessageId ?? defaultMessageId;
  const clock = deps.monotonicMs ?? Date.now;
  const startedAt = clock();
  const { charName, regen } = params;

  const config = deps.registry.effectiveConfig(charName);
  if (regen) {
    const all = engine.messages();
    const asked = all[all.length - engine.messagesAfterLastUserTurn().length - 1];
    if (asked !== undefined && isWakeOpener(asked)) throw new WakeTurnError(charName);
    if (engine.messagesAfterLastUserTurn().some((message) => message.wake !== undefined)) throw new WakeTurnError(charName);
  }
  const scope = { data: deps.dataDir, character: charName, thread: engine.thread };
  const plan = await planAttempt(engine, scope, regen ? params.body.regen ?? { kind: "reroll" } : undefined, {
    tags: config.app.marks.dislike_tags,
    user: resolveDisplayName(config.app.chat),
    now: now(),
    texts: Texts.of(config),
  });
  const noteAttempt = (): void => {
    recordAttempt(scope, { attempt: plan.attempt, asked: plan.asked, replaces: plan.replaces, at: now() });
  };

  const home = await homeThreadOf(deps.dataDir, charName);
  const isHome = engine.thread === home;
  const autonomy = isHome ? deps.autonomy : sideThreadAutonomy(config, deps.autonomy);
  const turnCtx: TurnContext = {
    emitEvent: deps.emitEvent,
    sendDirect: (message) => void params.send(message),
    ...(params.accepted === undefined ? {} : { accepted: params.accepted }),
    autonomy,
    now,
    newMessageId,
  };

  const body = {
    text: params.body.text,
    images: params.body.images,
    image_data: params.body.image_data as never[],
  };

  const { model: activeModel, overlay } = resolveActiveModelAndOverlay(
    configView(config),
    charName,
    (view, cacheDir, name, includeHidden) =>
      findEffectiveModel(view, cacheDir, name, includeHidden),
    threadChoiceOf(deps.registry.listThreads(charName), engine.thread),
  );
  const resolved = resolveGenerationModel(activeModel, config, overlay);

  const declaredImageSupport = effectiveSupportsImages(resolved);
  const imageSupport = imageSupportFor(
    {
      ...(declaredImageSupport === undefined ? {} : { declared: declaredImageSupport }),
      providerKey: resolved.providerKey,
      modelId: resolved.modelId,
    },
    config.dirs.cache,
  );

  const incomingImages = body.image_data.length;
  if (imageSupport === false && incomingImages > 0 && !regen) {
    throw new ImagesUnsupportedError(resolved.qualifiedName, incomingImages);
  }

  const workspace = characterWorkspace(config, charName);
  const workspaceTurns = workspaceTurnsFor(config.dirs, charName, workspace);
  const replaced = regen ? replyVersions(engine.messagesAfterLastUserTurn()) : [];
  await undoTurns(workspaceTurns, engine.thread, [...replaced].reverse());
  const known = new Set(replyVersions(engine.messages()));
  const recorder = new WorkspaceRecorder(workspaceTurns);
  const turnStarted = Date.now();
  const settleWorkspace = async (): Promise<void> => {
    if (recorder.used) await noteTurnCommits(workspaceTurns, deps.dataDir, { character: charName, thread: engine.thread, turn: plan.attempt }, turnStarted);
    const messages = engine.messages();
    const newest = replyVersions(messages).filter((version) => !known.has(version)).at(-1);
    if (newest !== undefined) {
      await recorder.settle(engine.thread, newest);
      await pruneTurns(workspaceTurns, engine.thread, messages);
      return;
    }
    await recorder.discard();
    await redoTurns(workspaceTurns, engine.thread, replaced);
  };

  let result: StreamResult;
  let built: Awaited<ReturnType<typeof buildGenerationRequest>>;
  try {
    const replaces = regen ? engine.messagesAfterLastUserTurn().map((message) => message.msg_id) : [];
    const arrival = regen || !bodyHasContent(body)
      ? { cold: false, annotations: {} }
      : await threadArrival(deps, engine, charName, home, resolved, now());
    if (!regen && bodyHasContent(body)) noteSeen(deps.dataDir, Date.parse(now()));
    const running = wakeNotTold(deps.runningWake?.(charName), engine.thread, engine.messages());
    const status = unshownPresence(presence(deps.dataDir), engine.messages());
    const news = regen || !bodyHasContent(body) ? [] : await deps.scheduleNews?.(charName, wordsFor(Texts.of(config), resolveDisplayName(config.app.chat), hostZone())) ?? [];
    const wanted = params.body.responds_to;
    const responds = regen || wanted === undefined ? undefined : await respondedTo(deps.registry, charName, wanted);
    await ensureAndBackfillAutonomy(turnCtx, engine, charName, config);
    const regenAlt = await appendUserTurn(turnCtx, engine, config.dirs.cache, charName, body, regen, Texts.of(config), params.rid, imageSettingsFor(config.app.images, "upload"), {
      ...arrival.annotations,
      ...(running === undefined ? {} : { wake_running: running }),
      ...(news.length === 0 ? {} : { schedules_told: news }),
      ...(status === undefined ? {} : { presence: status }),
      ...(responds === undefined ? {} : { responds_to: responds }),
    });
    if (!regen && awaitsAutoLabel(deps.registry.listThreads(charName).find((record) => record.id === engine.thread))) deps.threadTitles?.name(charName, engine.thread, params.body.text);
    const said = responds === undefined ? undefined : engine.messages().findLast((each) => each.responds_to?.msg_id === responds.msg_id);
    if (said?.responds_to !== undefined) noteResponse(characterDataDir(deps.dataDir, charName), said.responds_to.thread, { thread: engine.thread, msg_id: said.msg_id });
    if (arrival.cold) {
      try {
        await deps.compaction.applyDeferredEdits(characterDataDir(deps.dataDir, charName), workspace, engine.thread);
      } catch (e) {
        deps.log?.warn?.("could not refresh a side thread's prompt files after a pause", { error: String(e) });
      }
    }

    notifyUserMessageIfFresh(turnCtx, engine, charName, body, regen);

    built = await buildGenerationRequest({
      engine,
      dataDir: deps.dataDir,
      charName,
      config,
      resolved,
      regen,
      mcpRegistry: deps.mcpRegistry,
    });
    const request: SidecarRequest = {
      ...built.request,
      ...(imageSupport === undefined ? {} : { supports_images: imageSupport }),
      messages: withAttemptNote(built.request.messages, plan.note),
      context: { ...callContext(deps, config, charName, engine.thread, params.rid, keepaliveWindowSecs(built.keepalive_interval_ms, built.keepalive_pings), (built.request.provider_options === undefined
          ? {}
          : { options: built.request.provider_options })), attempt: plan.attempt },
    };

    await engine.saveNotes(withAttemptNoted(built.sent, plan.note));

    let intermediatePersisted = false;
    const rounds: Message[] = [];
    const persistIntermediate = async (message: Message): Promise<void> => {
      const persisted = message.role === "assistant"
        ? {
            ...message,
            provider_key: resolved.providerKey,
            model: request.model,
            attempt: plan.attempt,
          }
        : message;
      if (regenAlt === undefined) {
        await engine.appendMessage(persisted);
      } else {
        const tail = structuredClone([...rounds, persisted]);
        MessageStore.attachGeneratedAlt(tail, regenAlt.alternatives);
        await engine.replaceAfterLastUserTurn(tail);
      }
      intermediatePersisted = true;
      rounds.push(persisted);
      noteAttempt();
    };
    let streamedBeforeFailing: ContentBlock[] = [];
    const keepFailedReply = async (error: unknown): Promise<void> => {
      const blocks = failedReplyBlocks(streamedBeforeFailing, rounds);
      if (params.signal.aborted || (blocks.length === 0 && !intermediatePersisted)) return;
      const failed: Message = {
        ...messageFromResponse({ now, newMessageId }, { role: "assistant", content_blocks: blocks }, resolved.providerKey, request.model),
        attempt: plan.attempt,
        failed: describeError(error),
      };
      try {
        const cutOff = unansweredToolResults(rounds, Texts.of(config).always("reply_failed_tool"), { msg_id: newMessageId(), timestamp: failed.timestamp });
        await applyGeneratedMessagesToEngine(engine, [...rounds, ...cutOff, failed], {
          regenAlt,
          responseEventIds: [failed.msg_id],
          emitEvent: deps.emitEvent,
          charName,
          replaceGeneratedTail: intermediatePersisted,
        });
        noteAttempt();
      } catch (lost) {
        deps.log?.warn?.("could not keep what a failed reply had streamed", { error: describeError(lost) });
      }
    };

    const streamed = await streamTurn(deps, {
      config,
      charName,
      resolved,
      request,
      regen: regen && { replaces },
      send: (message) => void params.send(message),
      ...(params.rid === null ? {} : { rid: params.rid }),
      signal: params.signal,
      now,
      newMessageId,
      persistIntermediate,
      recordWorkspaceWrite: recorder.track,
      cutShort: (blocks) => { streamedBeforeFailing = blocks; },
    }).catch(async (e: unknown) => {
      let error = e;
      if (imageSupport !== false && isImageRejection(e)) {
        recordImageRejection(config.dirs.cache, resolved.providerKey, resolved.modelId);
        error = new ImagesUnsupportedError(resolved.qualifiedName, countImageBlocks(request.messages));
      }
      await keepFailedReply(error);
      throw error;
    });
    result = streamed.result;
    const intermediate = streamed.intermediate;

    params.signal.throwIfAborted();
    applyIntermediateMessages(request, intermediate, result.model);

    const persistCtx: PersistContext = {
      emitEvent: deps.emitEvent,
      sendDirect: (message) => void params.send(message),
      autonomy,
      notifier: deps.notifier,
      newlyCrossedUsageBudgetWarnings: deps.newlyCrossedUsageBudgetWarnings,
      newlyCrossedPlanLimitWarnings: deps.newlyCrossedPlanLimitWarnings,
      now,
      newMessageId,
    };
    const { context: _perCall, ...sentBody } = request;
    await persistAndNotify(persistCtx, engine, {
      charName,
      resolvedProviderKey: resolved.providerKey,
      plan: planCallOf(request),
      result,
      request: {
        ...sentBody,
        ...(params.rid === null ? {} : { rid: params.rid }),
      },
      keepaliveIntervalMs: built.keepalive_interval_ms,
      keepalivePings: built.keepalive_pings,
      toolIntermediateMessages: intermediate,
      replaceGeneratedTail: intermediatePersisted,
      wallClockMs: clock() - startedAt,
      ...(regenAlt === undefined ? {} : { regenAlt }),
      pictures: { workspace, dir: sentPicturesDir(deps.dataDir, charName) },
      attempt: plan.attempt,
    });
    noteAttempt();

    emitPostPersistStreamEnd(turnCtx, engine, params.rid ?? undefined, result);
    await flushFrames();
  } catch (error) {
    await settleWorkspace();
    throw error;
  }
  await settleWorkspace();

  const compaction = config.app.compaction;
  const active = engine.messages();
  const crowded = nearMessageBudget(withoutWakeWorking(Texts.of(config), active), built.messageBudget, imageTierForModel(resolved.modelId)) &&
    canArchiveTurns(active, compaction.keep_recent_turns);
  if (deps.registry.listThreads(charName).find((thread) => thread.id === engine.thread)?.compaction === false) {
    if (crowded) await archiveTrimmedTurns(deps.dataDir, engine, charName, workspace, compaction.keep_recent_turns, now, deps.compaction);
    return;
  }
  await maybeCompact(
    turnCtx,
    engine,
    charName,
    config,
    deps.dataDir,
    contextTokensFor(result.context_usage ?? result.usage),
    deps.compaction,
    crowded,
  );
}

async function respondedTo(registry: GenerationRegistry, character: string, wanted: { thread: string; msg_id: string }): Promise<RespondsTo> {
  const record = registry.listThreads(character).find((each) => each.id === wanted.thread);
  if (record?.feed !== true) throw new RespondsToError(`"${wanted.thread}" isn't one of ${character}'s scheduled conversations, so there is nothing there to respond to.`);
  const message = (await registry.getOrCreate(character, wanted.thread)).messages().find((each) => each.msg_id === wanted.msg_id);
  if (message === undefined) throw new RespondsToError(`The message you are responding to is no longer in "${record.label ?? record.id}".`);
  return { thread: record.id, msg_id: message.msg_id, feed: record.label ?? record.id, at: message.timestamp, text: quotedPart(message.content.trim()) };
}

function wakeNotTold(running: RunningWake | undefined, here: string, active: readonly Message[]): Message["wake_running"] {
  if (running === undefined || running.thread === here) return undefined;
  const startedAt = new Date(running.startedAt).toISOString();
  if (active.some((message) => message.wake_running?.started_at === startedAt)) return undefined;
  const first = running.firings?.[0];
  const what = first?.from !== undefined ? { asked: true as const } : first?.file !== undefined ? { schedule: first.name } : {};
  return { started_at: startedAt, thread: running.thread, ...what };
}

const MARKED_GAP_SECS = 1_800;
const HOME_SEGMENTS_SEARCHED = 3;

function lastUserAt(messages: readonly Message[]): string | undefined {
  return messages.findLast((message) => message.role === "user" && !isToolResultOnly(message) && !isWakeOpener(message) && !Number.isNaN(Date.parse(message.timestamp)))?.timestamp;
}

async function homeLastUserAt(deps: GenerationDeps, charName: string, home: string): Promise<string | undefined> {
  const engine = await deps.registry.getOrCreate(charName, home);
  const live = lastUserAt(engine.messages());
  if (live !== undefined) return live;
  const segments = engine.segments();
  for (const { idx } of segments.entries().slice(-HOME_SEGMENTS_SEARCHED).reverse()) {
    const archived = lastUserAt(await segments.readSegment(idx).catch(() => []));
    if (archived !== undefined) return archived;
  }
  return undefined;
}

async function sideThreadLastUser(
  deps: GenerationDeps,
  charName: string,
  home: string,
  afterMs: number,
  beforeMs: number,
): Promise<Message["last_elsewhere"]> {
  const sides = threadsTheCharacterSees(deps.registry.listThreads(charName)).map((thread) => thread.id).filter((id) => id !== home);
  let latest: { thread: string; at: string; ms: number } | undefined;
  for (const [thread, activity] of await threadActivities(deps.dataDir, charName, sides)) {
    const at = activity.last_user;
    if (at === undefined) continue;
    const ms = Date.parse(at);
    if (ms <= afterMs || ms > beforeMs || (latest !== undefined && ms <= latest.ms)) continue;
    latest = { thread, at, ms };
  }
  return latest === undefined ? undefined : { thread: latest.thread, at: latest.at };
}

async function lastElsewhere(
  deps: GenerationDeps,
  charName: string,
  thread: string,
  home: string,
  previous: string,
  arrivedAt: string,
): Promise<Message["last_elsewhere"]> {
  if (thread === home) return await sideThreadLastUser(deps, charName, home, Date.parse(previous), Date.parse(arrivedAt));
  const at = await homeLastUserAt(deps, charName, home);
  return at === undefined ? undefined : { thread: home, at };
}

async function threadArrival(
  deps: GenerationDeps,
  engine: GenerationEngine,
  charName: string,
  home: string,
  resolved: ResolvedModel,
  arrivedAt: string,
): Promise<{ cold: boolean; annotations: Pick<Message, "last_elsewhere"> }> {
  const previous = engine.messages().at(-1)?.timestamp ?? engine.priorContext().lastAt;
  const gapSecs = previous === undefined ? Number.NaN : (Date.parse(arrivedAt) - Date.parse(previous)) / 1000;
  let elsewhere: Message["last_elsewhere"];
  if (previous !== undefined && gapSecs >= MARKED_GAP_SECS) {
    try {
      elsewhere = await lastElsewhere(deps, charName, engine.thread, home, previous, arrivedAt);
    } catch (e) {
      deps.log?.warn?.("could not read when the user last wrote in another thread", { error: String(e) });
    }
  }
  return {
    cold: engine.thread !== home && gapSecs >= cacheTtlSecs(resolved),
    annotations: elsewhere === undefined ? {} : { last_elsewhere: elsewhere },
  };
}

export interface ToolTurn {
  thread?: string;
  turn?: string | undefined;
  send: (message: ServerMessage) => void;
  rid?: string;
  now: () => string;
  newMessageId: () => string;
  signal: AbortSignal;
}

interface StreamTurnParams {
  config: LoadedConfig;
  charName: string;
  resolved: ResolvedModel;
  request: SidecarRequest;
  regen: RegenStart;
  send: (message: ServerMessage) => void;
  rid?: string;
  signal: AbortSignal;
  now: () => string;
  newMessageId: () => string;
  persistIntermediate: (message: Message) => Promise<void>;
  recordWorkspaceWrite: NonNullable<ToolContext["recordWorkspaceWrite"]>;
  cutShort: CutShort;
}

async function streamTurn(
  deps: GenerationDeps,
  params: StreamTurnParams,
): Promise<{ result: StreamResult; intermediate: Message[] }> {
  const { config, charName, resolved, request } = params;
  const toolsOn = (request.tools ?? []).length > 0;
  const toolCtx = toolsOn
    ? await buildToolContext(
        config,
        deps.dataDir,
        charName,
        { ...deps.tools?.(charName, {
          ...(request.context?.thread === undefined ? {} : { thread: request.context.thread }),
          turn: turnOf(request.context),
          send: params.send,
          ...(params.rid === undefined ? {} : { rid: params.rid }),
          now: params.now,
          newMessageId: params.newMessageId,
          signal: params.signal,
        }), signal: params.signal, ...(request.context?.thread === undefined ? {} : { thread: request.context.thread }) },
      )
    : undefined;
  if (toolCtx !== undefined) toolCtx.recordWorkspaceWrite = params.recordWorkspaceWrite;

  let intermediate: Message[] = [];

  const { result } = await runModelGeneration(request, resolved, {
    providers: deps.providers,
    config,
    ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
    ...(deps.env === undefined ? {} : { env: deps.env }),
  }, {
    signal: params.signal,
    regen: params.regen,
    ...(params.rid === undefined ? {} : { rid: params.rid }),
    sink: params.send,
    cutShort: params.cutShort,
    onFallback: (event) => recordKeyFallback(deps, params, event),
    onRetry: (error, attemptIndex, delayMs) => {
      deps.log?.warn?.("retrying provider stream", {
        attempt: attemptIndex + 1,
        delay_ms: delayMs,
        error: describeError(error),
      });
    },
    tools: (call, sink) => {
      intermediate = [];
      if (toolCtx !== undefined && resolved.maxToolRounds !== undefined) {
        call.max_tool_rounds = resolved.maxToolRounds;
      }
      const phase = toolCtx === undefined ? undefined : toolPhase({
        sendDirect: sink,
        ctx: toolCtx,
        limits: toolLimits(config),
        imageLimits: imageLimitsFor(call.sdk, call.model),
        media: call.media,
        ...(params.rid === undefined ? {} : { rid: params.rid }),
        now: params.now,
        newMessageId: params.newMessageId,
        schemas: schemasFrom(call.tools),
        onRecordTurn: params.persistIntermediate,
      }, intermediate);
      return phase;
    },
  });

  return { result, intermediate };
}

function recordKeyFallback(
  deps: GenerationDeps,
  params: StreamTurnParams,
  event: FallbackEvent,
): void {
  deps.diagnostics.key_fallbacks.push({
    timestamp: new Date().toISOString(),
    ...(params.rid === undefined ? {} : { rid: params.rid }),
    provider: params.resolved.providerKey,
    model: params.resolved.qualifiedName,
    character: params.charName,
    from_key: event.from.name,
    ...(event.to === undefined ? {} : { to_key: event.to.name }),
    kind: event.kind,
    ...(event.status === undefined ? {} : { status: event.status }),
    reason: event.reason,
  });

  if (event.warning === undefined || event.to === undefined) return;
  params.send({
    type: "provider_fallback_warning",
    rid: params.rid ?? null,
    provider: params.resolved.providerKey,
    from_key: event.from.name,
    to_key: event.to.name,
    kind: event.kind,
    status: event.status ?? null,
    message: event.warning,
  });
}

export function applyIntermediateMessages(
  request: SidecarRequest,
  intermediate: readonly Message[],
  resultModel: string,
): void {
  const mintedModel = resultModel === "" ? undefined : resultModel;
  for (const message of intermediate) {
    const wire: WireMessage = {
      role: message.role === "assistant" ? "assistant" : "user",
      content: message.content_blocks,
      ...(request.provider_key === undefined ? {} : { provider_key: request.provider_key }),
      ...(mintedModel === undefined ? {} : { model: mintedModel }),
    };
    request.messages.push(wire);
  }
}

function callContext(
  deps: GenerationDeps,
  config: LoadedConfig,
  charName: string,
  thread: string,
  rid: string | null,
  keepaliveWindow: number,
  call: { options?: ProviderOptions },
): CallContext {
  const forensics = config.app.daemon.cache_forensics ? config.dirs.cache : undefined;
  const effort = resolvedReasoningEffort(call.options);
  return {
    ...(deps.ledgerPath === undefined ? {} : { ledger: deps.ledgerPath }),
    character: charName,
    thread,
    call_type: "message",
    thinking_enabled: thinkingEnabled(call.options),
    ...(call.options?.cache_ttl === undefined ? {} : { cache_ttl: call.options.cache_ttl }),
    ...(effort === undefined ? {} : { reasoning_effort: effort }),
    keepalive_window_secs: keepaliveWindow,
    ...(forensics === undefined ? {} : { forensics_dir: forensics }),
    ...(rid === null ? {} : { rid }),
  };
}

function toolLimits(config: LoadedConfig): ToolLimitsView {
  return toolLimitsFrom(config.app.tools);
}

function resolvedReasoningEffort(opts: ProviderOptions | undefined): string | undefined {
  if (opts?.reasoning_effort !== undefined) return opts.reasoning_effort;
  return opts?.thinking_enabled === false ? "off" : undefined;
}

function sideThreadAutonomy(config: LoadedConfig, home: GenerationDeps["autonomy"]): GenerationDeps["autonomy"] {
  return {
    ensureState: (character, effective) => home.ensureState(character, effective),
    needsActivityBackfill: (character) => home.needsActivityBackfill(character),
    backfillActivity: (character, timestamps) => home.backfillActivity(character, timestamps),
    onUserMessage: (character) => home.onUserActivityElsewhere?.(character),
    onCompactionComplete: () => {},
    onCompactionFailed: () => {},
    notifyAssistantMessage: () => {},
    notifyLastRequest: () => {},
    shouldCompactNow: (_character, turns, tokens, crowded) => threadShouldCompact(config, turns, tokens, crowded),
  };
}
