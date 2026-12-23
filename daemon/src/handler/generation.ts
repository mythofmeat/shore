import { noteTurnCommits } from "../tools/turn_commits.ts";
import { turnOf } from "../storage/footprints.ts";
import { withLogFields } from "../log.ts";
import { withConversation } from "../engine/lifecycle.ts";
import { markReplyRunning } from "../engine/interrupted_reply.ts";
import { characterDataDir, threadDataDir } from "../config/dirs.ts";
import { MessageStore } from "../engine/message_store.ts";
import { cacheHasLapsed, thinkingEnabled } from "../llm/request.ts";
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
import type { ContentBlock, Message } from "../engine/types.ts";
import type { FallbackEvent } from "../llm/fallback.ts";
import { describeError } from "../llm/errors.ts";
import { runGeneration as runModelGeneration } from "../llm/generate.ts";
import { cutOff, type CutShort, type RegenStart, type StreamResult, type WrittenCall } from "../llm/stream.ts";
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
import { applyDeferredEdits } from "../memory/deferred_edits.ts";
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
  type SetupEngine,
} from "./setup.ts";
import {
  applyGeneratedMessagesToEngine,
  messageFromResponse,
  persistAndNotify,
  type PersistContext,
  type PersistEngine,
} from "./persistence.ts";
import { failedReplyBlocks, neverRan, unansweredToolResults } from "./failed_reply.ts";
import type { GenerationParams, RunGeneration } from "./router.ts";
import { readProjects } from "../engine/projects.ts";
import { awaitsAutoLabel, noteContextTokens, threadActivities, threadChoiceOf, threadsTheCharacterSees, type ThreadRecord } from "../engine/threads.ts";
import { liveThread } from "./commands.ts";
import { refuseWhenFull } from "./thread_room.ts";
import { tellPromptChanges } from "./context.ts";
import { receiveAttachments, uploadIds, type AttachmentUploads } from "./attachment_uploads.ts";
import type { ImageUpload } from "./images.ts";
import { sessionOwner } from "../swp/session.ts";
import type { ThreadTitles } from "./thread_title.ts";
import {
  appendUserTurn,
  bodyHasContent,
  contextTokensFor,
  emitPostPersistStreamEnd,
  notifyUserMessageIfFresh,
  ensureAndBackfillAutonomy,
  type TurnAutonomy,
  type TurnContext,
  type TurnEngine,
} from "./turn.ts";
import type { ServerMessage } from "../protocol/server.ts";
import type { McpTools } from "../tools/mcp_holder.ts";
import { schemasFrom } from "../tools/validate.ts";
import { pruneTurns, redoTurns, replyVersions, undoTurns, WorkspaceRecorder, workspaceTurnsFor } from "../tools/workspace_turns.ts";
import { characterWorkspace } from "../tools/character_workspace.ts";
import { sentPicturesDir } from "../storage/sent_pictures.ts";
import { Texts } from "../texts/texts.ts";

export interface GenerationEngine extends TurnEngine, PersistEngine, SetupEngine, AttemptEngine {
  readonly thread: string;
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
  noticeThread?(name: string, thread: string): Promise<void>;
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
  notifier: PersistContext["notifier"];
  diagnostics: GenerationDiagnostics;
  emitEvent: (message: ServerMessage) => void;
  uploads: Pick<AttachmentUploads, "take" | "discard">;
  mcpRegistry: Pick<McpTools, "toolDefsFiltered" | "call">;
  threadTitles?: Pick<ThreadTitles, "name">;
  warmedAt?: (character: string, thread: string) => number | undefined;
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
  try {
    await runTurn(deps, params);
  } finally {
    await deps.uploads.discard(sessionOwner(params.meta.session), uploadIds(params.body.image_data));
  }
}

async function runTurn(deps: GenerationDeps, params: GenerationParams): Promise<void> {
  const engine = await deps.registry.getOrCreate(
    params.charName, liveThread(deps.registry, params.charName, params.meta.session.selectedThread),
  );
  const imageData = await receiveAttachments(deps.uploads, sessionOwner(params.meta.session), params.body.image_data, params.signal);
  const record = deps.registry.listThreads(params.charName).find((thread) => thread.id === engine.thread);
  if (record?.archived !== undefined) throw new ArchivedThreadError(params.charName, engine.thread);
  if (record?.quiet === true && params.body.autonomous !== true && !params.regen) {
    await deps.registry.noticeThread?.(params.charName, engine.thread);
    deps.emitEvent({ type: "threads_changed", character: params.charName, thread: engine.thread });
  }
  return await withLogFields({ character: params.charName, thread: engine.thread }, async () => await withConversation(threadDataDir(deps.dataDir, params.charName, engine.thread), "turn", async (signal) => {
  params = { ...params, signal };
  const delivery = new OrderedDelivery(params.send);
  const finished = markReplyRunning(deps.dataDir, params.charName, engine.thread);
  try {
    await runGenerationCore(deps, engine, { ...params, send: delivery.send }, imageData, () => delivery.flush());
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
  imageData: readonly ImageUpload[],
  flushFrames: () => Promise<void>,
): Promise<void> {
  const now = deps.now ?? defaultNow;
  const newMessageId = deps.newMessageId ?? defaultMessageId;
  const clock = deps.monotonicMs ?? Date.now;
  const startedAt = clock();
  const { charName, regen } = params;

  const config = deps.registry.effectiveConfig(charName);
  const autonomous = !regen && params.body.autonomous === true;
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

  const turnCtx: TurnContext = {
    emitEvent: deps.emitEvent,
    sendDirect: (message) => void params.send(message),
    ...(params.accepted === undefined ? {} : { accepted: params.accepted }),
    autonomy: deps.autonomy,
    now,
    newMessageId,
  };

  const body = {
    text: params.body.text,
    images: params.body.images,
    image_data: imageData,
  };

  const { model: activeModel, overlay } = resolveActiveModelAndOverlay(
    configView(config),
    charName,
    (view, cacheDir, name, includeHidden) =>
      findEffectiveModel(view, cacheDir, name, includeHidden),
    threadChoiceOf(deps.registry.listThreads(charName), engine.thread, readProjects(deps.dataDir, charName).projects),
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
  const present = regen ? engine.messagesThroughLastUserTurn() : engine.messages();
  await refuseWhenFull({ character: charName, dataDir: deps.dataDir, config, resolved, thread: engine.thread, messages: present, prior: engine.priorContext() }, body, regen);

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
      : await threadArrival(deps, engine, charName, resolved, now());
    await ensureAndBackfillAutonomy(turnCtx, engine, charName, config);
    const told = arrival.cold ? await promptChangesFor(deps, engine, charName, config, resolved) : undefined;
    const regenAlt = await appendUserTurn(turnCtx, engine, config.dirs.cache, charName, body, regen, Texts.of(config), params.rid, imageSettingsFor(config.app.images, "upload"), {
      ...arrival.annotations,
      ...(told?.note === undefined ? {} : { prompt_changes: told.note }),
      ...(autonomous ? { origin: "autonomous" as const } : {}),
    });
    if (told?.kept === false) {
      try {
        await applyDeferredEdits(characterDataDir(deps.dataDir, charName), workspace, engine.thread);
      } catch (e) {
        deps.log?.warn?.("could not refresh a thread's prompt files after a pause", { error: String(e) });
      }
    }

    notifyUserMessageIfFresh(turnCtx, charName, body, regen);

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
      context: { ...callContext(deps, config, charName, engine.thread, params.rid, autonomous, keepaliveWindowSecs(built.keepalive_interval_ms, built.keepalive_pings), (built.request.provider_options === undefined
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
    let written: WrittenCall[] = [];
    const keepFailedReply = async (error: unknown): Promise<void> => {
      const blocks = failedReplyBlocks(streamedBeforeFailing, rounds);
      const cut = neverRan(written, rounds);
      if (blocks.length === 0 && cut.length === 0 && !intermediatePersisted) return;
      const failed: Message = {
        ...messageFromResponse({ now, newMessageId }, { role: "assistant", content_blocks: blocks }, resolved.providerKey, request.model),
        attempt: plan.attempt,
        failed: params.signal.aborted ? "Stopped" : describeError(error),
        ...cutOff(cut),
      };
      try {
        const unanswered = unansweredToolResults(rounds, Texts.of(config).always("reply_failed_tool"), { msg_id: newMessageId(), timestamp: failed.timestamp });
        await applyGeneratedMessagesToEngine(engine, [...rounds, ...unanswered, failed], {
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
      cutShort: (blocks, calls) => { streamedBeforeFailing = blocks; written = calls; },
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
      autonomy: deps.autonomy,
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
      wake: autonomous,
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
  const named = deps.registry.listThreads(charName).find((record) => record.id === engine.thread);
  if (awaitsAutoLabel(named)) deps.threadTitles?.name(charName, engine.thread, engine.messages(), named?.wake?.note);
  noteContextTokens(deps.dataDir, charName, engine.thread, contextTokensFor(result.context_usage ?? result.usage));
}

const MARKED_GAP_SECS = 1_800;

async function lastElsewhere(
  deps: GenerationDeps,
  charName: string,
  thread: string,
  afterMs: number,
  beforeMs: number,
): Promise<Message["last_elsewhere"]> {
  const others = threadsTheCharacterSees(deps.registry.listThreads(charName)).map((record) => record.id).filter((id) => id !== thread);
  let latest: { thread: string; at: string; ms: number } | undefined;
  for (const [other, activity] of await threadActivities(deps.dataDir, charName, others)) {
    const at = activity.last_user;
    if (at === undefined) continue;
    const ms = Date.parse(at);
    if (ms <= afterMs || ms > beforeMs || (latest !== undefined && ms <= latest.ms)) continue;
    latest = { thread: other, at, ms };
  }
  return latest === undefined ? undefined : { thread: latest.thread, at: latest.at };
}

async function threadArrival(
  deps: GenerationDeps,
  engine: GenerationEngine,
  charName: string,
  resolved: ResolvedModel,
  arrivedAt: string,
): Promise<{ cold: boolean; annotations: Pick<Message, "last_elsewhere"> }> {
  const lastAt = Date.parse(engine.messages().at(-1)?.timestamp ?? engine.priorContext().lastAt ?? "");
  const now = Date.parse(arrivedAt);
  let elsewhere: Message["last_elsewhere"];
  if (now - lastAt >= MARKED_GAP_SECS * 1000) {
    try {
      elsewhere = await lastElsewhere(deps, charName, engine.thread, lastAt, now);
    } catch (e) {
      deps.log?.warn?.("could not read when the user last wrote in another thread", { error: String(e) });
    }
  }
  return {
    cold: cacheHasLapsed(resolved, lastAt, deps.warmedAt?.(charName, engine.thread), now),
    annotations: elsewhere === undefined ? {} : { last_elsewhere: elsewhere },
  };
}

async function promptChangesFor(
  deps: GenerationDeps,
  engine: GenerationEngine,
  charName: string,
  config: LoadedConfig,
  resolved: ResolvedModel,
): Promise<{ kept: boolean; note?: string }> {
  try {
    return await tellPromptChanges({
      character: charName,
      characterDataDir: characterDataDir(deps.dataDir, charName),
      config,
      resolved,
      thread: engine.thread,
      messages: engine.messages(),
    });
  } catch (e) {
    deps.log?.warn?.("could not tell what changed in a thread's prompt files after a pause", { error: String(e) });
    return { kept: true };
  }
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
      const seconds = Math.max(1, Math.round(delayMs / 1000));
      deps.log?.warn?.("retrying provider stream", {
        attempt: attemptIndex + 1,
        delay_ms: delayMs,
        error: describeError(error),
      });
      params.send({
        type: "provider_warning",
        ...(params.rid === undefined ? {} : { rid: params.rid }),
        message: `Temporary error (${describeError(error)}). Retrying in ${String(seconds)}s…`,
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
  autonomous: boolean,
  keepaliveWindow: number,
  call: { options?: ProviderOptions },
): CallContext {
  const forensics = config.app.daemon.cache_forensics ? config.dirs.cache : undefined;
  const effort = resolvedReasoningEffort(call.options);
  return {
    ...(deps.ledgerPath === undefined ? {} : { ledger: deps.ledgerPath }),
    character: charName,
    thread,
    call_type: autonomous ? "wake" : "message",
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
