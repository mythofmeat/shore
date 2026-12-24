import type { ThreadContextUse, ThreadPromptView } from "../protocol/operations.ts";
import type { Message } from "../engine/types.ts";
import type { LoadedConfig } from "../config/loader.ts";
import { characterDataDir } from "../config/dirs.ts";
import { findEffectiveModel } from "../config/effective_catalog.ts";
import { configView, resolveActiveModelAndOverlay } from "../config/preferences.ts";
import { readProjects } from "../engine/projects.ts";
import { threadActivityNow, threadChoiceOf, threadContextTokens, type ThreadRecord } from "../engine/threads.ts";
import { previewThreadPrompt } from "../handler/context.ts";
import { roomLeft, threadRoom } from "../handler/thread_room.ts";
import { resolveGenerationModel } from "../handler/setup.ts";
import { cacheHasLapsed } from "../llm/request.ts";
import { priorContext } from "../memory/compaction/archive.ts";
import { applyDeferredEdits } from "../memory/deferred_edits.ts";
import { characterWorkspace } from "../tools/character_workspace.ts";
import { invalidRequest, notFound } from "./errors.ts";
import type { Args } from "./navigation.ts";

export interface ThreadPromptContext {
  config: LoadedConfig;
  dataDir: string;
  character: string;
  threads: readonly ThreadRecord[];
  warmedAt?: ((thread: string) => number | undefined) | undefined;
  now: () => number;
}

function namedThread(ctx: ThreadPromptContext, args: Args): string {
  const id = args["name"];
  if (typeof id !== "string") throw invalidRequest("Missing required argument: name");
  if (!ctx.threads.some((thread) => thread.id === id)) throw notFound(`Thread not found: ${id}`);
  return id;
}

function resolvedFor(ctx: ThreadPromptContext, thread: string): ReturnType<typeof resolveGenerationModel> {
  const { model, overlay } = resolveActiveModelAndOverlay(
    configView(ctx.config),
    ctx.character,
    findEffectiveModel,
    threadChoiceOf(ctx.threads, thread, readProjects(ctx.dataDir, ctx.character).projects),
  );
  return resolveGenerationModel(model, ctx.config, overlay);
}

async function view(ctx: ThreadPromptContext, thread: string): Promise<ThreadPromptView> {
  const resolved = resolvedFor(ctx, thread);
  const lastActive = Date.parse(threadActivityNow(ctx.dataDir, ctx.character, thread).last_active ?? "");
  const preview = await previewThreadPrompt({
    character: ctx.character,
    characterDataDir: characterDataDir(ctx.dataDir, ctx.character),
    config: ctx.config,
    resolved,
    thread,
    refreshing: cacheHasLapsed(resolved, lastActive, ctx.warmedAt?.(thread), ctx.now()),
  });
  return {
    thread,
    parts: preview.system.map((block) => ({ label: block.label, text: block.content, changed: preview.changed.has(block.label) })),
    pins: preview.pins.map(({ pin, bytes, shown, changed }) => ({ pin, bytes, shown, changed })),
    ...(preview.kept ? { kept: true } : {}),
    handover: priorContext(ctx.dataDir, ctx.character, thread).handover ?? null,
  };
}

export interface ContextUseEngine {
  thread: string;
  messages(): readonly Message[];
  userTurnCount(): number;
}

export async function contextUse(ctx: ThreadPromptContext, engine: ContextUseEngine): Promise<ThreadContextUse> {
  const thread = engine.thread;
  const resolved = resolvedFor(ctx, thread);
  const messages = engine.messages();
  const room = await threadRoom({ character: ctx.character, dataDir: ctx.dataDir, config: ctx.config, resolved, thread, messages });
  const recorded = threadContextTokens(ctx.dataDir, ctx.character, thread);
  return {
    thread,
    turns: engine.userTurnCount(),
    ...(recorded === undefined ? {} : { context_tokens: recorded }),
    message_tokens: room.messageTokens,
    message_budget: room.messageBudget,
    room: roomLeft(room, messages),
  };
}

export async function threadPrompt(ctx: ThreadPromptContext, args: Args): Promise<ThreadPromptView> {
  return await view(ctx, namedThread(ctx, args));
}

export async function refreshThreadPrompt(ctx: ThreadPromptContext, args: Args): Promise<ThreadPromptView> {
  const thread = namedThread(ctx, args);
  await applyDeferredEdits(characterDataDir(ctx.dataDir, ctx.character), characterWorkspace(ctx.config, ctx.character), thread);
  return await view(ctx, thread);
}
