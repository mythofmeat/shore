import { shoreLog } from "../log.ts";
import type { LoadedConfig } from "../config/loader.ts";
import type { InvalidationReason } from "../cache/last_request.ts";
import { restartRequiredChanges } from "../config/restart.ts";
import { historyMessage, type HandshakeProvider, type HistorySnapshot } from "../swp/handshake.ts";
import type { SessionRouter } from "../swp/session.ts";
import { required } from "../util/required.ts";

export interface ReloadSummary {
  readonly characterDiscoveryChanged: boolean;
  readonly droppedEngines: number;
}

export interface DispatchRuntime {
  globalConfig(): LoadedConfig;

  reloadGlobalConfig(): LoadedConfig | undefined;

  setEffectiveConfig(character: string, config: LoadedConfig): void;

  refreshCachedRequest(
    character: string,
    reason?: InvalidationReason,
    thread?: string,
  ): void;

  latestThread(character: string): string;

  cachedCharacters(): string[];

  warmThread(character: string): string | undefined;

  threadsChanged(character: string, thread: string): void;

  applyReloadedConfig(config: LoadedConfig): Promise<ReloadSummary>;
}

export interface DispatchContext {
  readonly character: string;
  readonly config: LoadedConfig;
  readonly sessionId: number;
  readonly rid: string | undefined;
  readonly runtime: DispatchRuntime;
  readonly router: SessionRouter;
  readonly handshake: HandshakeProvider;
}

type ConfigurationDispatchContext = Pick<DispatchContext, "config" | "runtime"> & { character?: string };

export async function afterConfigurationCommand(name: string, args: unknown, data: unknown, ctx: ConfigurationDispatchContext): Promise<unknown> {
  const extra = await configurationAnnotations(name, args, data, ctx);
  return extra === undefined || !isRecord(data) ? data : { ...data, ...extra };
}

async function configurationAnnotations(name: string, args: unknown, data: unknown, ctx: ConfigurationDispatchContext): Promise<Record<string, unknown> | undefined> {
  if (name === "config_reload") return afterConfigReload(data, ctx);
  if (name === "config" && isRecord(args) && typeof args["key"] === "string" && typeof args["value"] === "string") return afterConfigSet(data, ctx);
  return undefined;
}

export async function afterCommand(
  name: string,
  args: unknown,
  data: unknown,
  ctx: DispatchContext,
): Promise<unknown> {
  const extra = await annotations(name, args, data, ctx);
  if (extra === undefined || !isRecord(data)) return data;
  return { ...data, ...extra };
}

async function annotations(
  name: string,
  args: unknown,
  data: unknown,
  ctx: DispatchContext,
): Promise<Record<string, unknown> | undefined> {
  switch (name) {
    case "config": case "config_reload":
      return configurationAnnotations(name, args, data, ctx);
    case "switch_model":
    case "reset_model":
    case "set_model_setting":
      return afterChatModelChange(name, args, data, ctx);
    case "switch_character":
      return await afterSwitchCharacter(args, data, ctx);
    case "switch_thread":
      return await afterSwitchThread(args, data, ctx);
    case "thread_model":
      return afterThreadModelChange(args, data, ctx, "model_change");
    case "thread_effort":
      return afterThreadModelChange(args, data, ctx, "model_setting_change");
    case "archive_thread":
      if (isRecord(args) && typeof args["name"] === "string") await afterArchivingThreads([args["name"]], ctx);
      return undefined;
    case "edit_project":
      await afterProjectEdit(args, data, ctx);
      return undefined;
    case "thread_prompt_refresh":
      return afterThreadPromptRefresh(args, ctx);
    case "segments":
      return afterHandoverEdit(data, ctx);
    default:
      return undefined;
  }
}

function afterChatModelChange(
  name: string,
  args: unknown,
  data: unknown,
  ctx: DispatchContext,
): Record<string, unknown> | undefined {
  if (!isRecord(args)) return undefined;
  if (name === "switch_model" && typeof args["name"] !== "string") return undefined;

  const reason = name === "set_model_setting" ? "model_setting_change" : "model_change";
  ctx.runtime.refreshCachedRequest(
    ctx.character, reason,
    ctx.router.threadFor(ctx.sessionId) ?? ctx.runtime.latestThread(ctx.character),
  );
  if (name === "set_model_setting" && args["scope"] === "global") {
    for (const other of ctx.runtime.cachedCharacters()) {
      if (other !== ctx.character) ctx.runtime.refreshCachedRequest(other, reason, ctx.runtime.warmThread(other));
    }
  }
  return invalidated(data, { cached_request: true });
}

function afterConfigSet(
  data: unknown,
  ctx: ConfigurationDispatchContext,
): Record<string, unknown> {
  if (ctx.character !== undefined) ctx.runtime.setEffectiveConfig(ctx.character, ctx.config);
  return invalidated(data, { merged_character_configs: true });
}

async function afterConfigReload(
  data: unknown,
  ctx: ConfigurationDispatchContext,
): Promise<Record<string, unknown> | undefined> {
  const applied = isRecord(data) && data["applied"] === true;
  const fresh = applied ? ctx.config : ctx.runtime.reloadGlobalConfig();
  if (fresh === undefined) return undefined;

  const restart = { restart_required: isRecord(data) && Object.hasOwn(data, "restart_required") ? data["restart_required"] : restartRequiredChanges(ctx.runtime.globalConfig(), fresh) };
  if (!applied) return restart;

  const summary = await ctx.runtime.applyReloadedConfig(fresh);
  return {
    ...restart,
    ...invalidated(data, {
      character_discovery: summary.characterDiscoveryChanged,
      merged_character_configs: true,
      removed_character_engines: summary.droppedEngines,
    }),
  };
}

async function afterSwitchCharacter(
  args: unknown,
  data: unknown,
  ctx: DispatchContext,
): Promise<Record<string, unknown> | undefined> {
  const selected = isRecord(data) ? data["character"] : undefined;
  if (typeof selected !== "string") return undefined;
  const thread = isRecord(args) && typeof args["thread"] === "string" ? args["thread"] : undefined;

  const previous = ctx.router.characterFor(ctx.sessionId);
  const previousThread = ctx.router.threadFor(ctx.sessionId);
  ctx.router.setSelectedCharacter(ctx.sessionId, selected);
  if (thread !== undefined) ctx.router.setSelectedThread(ctx.sessionId, thread);

  let snapshot: HistorySnapshot;
  try {
    snapshot = await ctx.handshake.history(selected, thread);
  } catch (e) {
    ctx.router.setSelectedCharacter(ctx.sessionId, previous);
    ctx.router.setSelectedThread(ctx.sessionId, previousThread);
    throw e;
  }

  ctx.router.setSelectedThread(ctx.sessionId, snapshot.selectedThread);
  await ctx.router.sendToSession(ctx.sessionId, historyMessage(snapshot, ctx.rid));
  if (thread !== undefined && thread !== (ctx.runtime.warmThread(selected) ?? ctx.runtime.latestThread(selected))) ctx.runtime.refreshCachedRequest(selected, "thread_change", thread);

  const config = snapshot.config;
  return {
    selected_character: selected,
    active_model: (isRecord(config) ? config["active_model"] : undefined) ?? null,
  };
}

async function afterSwitchThread(
  args: unknown,
  data: unknown,
  ctx: DispatchContext,
): Promise<Record<string, unknown> | undefined> {
  const selected = isRecord(data) ? data["thread"] : undefined;
  if (typeof selected !== "string") return undefined;
  const changed = isRecord(data) && data["changed"] === true;
  const resync = isRecord(args) && args["resync"] === true;
  if (!changed && !resync) return undefined;

  const previous = ctx.router.threadFor(ctx.sessionId);
  ctx.router.setSelectedThread(ctx.sessionId, selected);

  let snapshot: HistorySnapshot;
  try {
    snapshot = await ctx.handshake.history(ctx.character, selected);
  } catch (e) {
    ctx.router.setSelectedThread(ctx.sessionId, previous);
    throw e;
  }

  await ctx.router.sendToSession(ctx.sessionId, historyMessage(snapshot, ctx.rid));
  if (!changed) return undefined;
  ctx.runtime.refreshCachedRequest(ctx.character, "thread_change", selected);

  return {
    selected_thread: selected,
    ...invalidated(data, { cached_request: true }),
  };
}

async function afterProjectEdit(args: unknown, data: unknown, ctx: DispatchContext): Promise<void> {
  const threads = isRecord(data) && Array.isArray(data["threads"]) ? data["threads"].filter((thread) => typeof thread === "string") : [];
  const [first] = threads;
  if (first === undefined) return;
  if (isRecord(args) && args["archived"] === true) await afterArchivingThreads(threads, ctx);
  else ctx.runtime.threadsChanged(ctx.character, first);
}

async function afterArchivingThreads(archived: readonly string[], ctx: DispatchContext): Promise<void> {
  const next = ctx.runtime.latestThread(ctx.character);
  const left = (thread: string | null | undefined): boolean => typeof thread === "string" && archived.includes(thread);
  const viewers = ctx.router.sessions().flatMap(([sessionId, character]) =>
    character === ctx.character && left(ctx.router.threadFor(sessionId)) ? [sessionId] : []);
  for (const sessionId of viewers) ctx.router.setSelectedThread(sessionId, next);

  if (viewers.length > 0) await showToMovedViewers(viewers, next, ctx);
  if (left(ctx.runtime.warmThread(ctx.character))) {
    ctx.runtime.refreshCachedRequest(ctx.character, "thread_change", next);
  }
  ctx.runtime.threadsChanged(ctx.character, required(archived[0]));
}

async function showToMovedViewers(viewers: readonly number[], thread: string, ctx: DispatchContext): Promise<void> {
  let snapshot: HistorySnapshot;
  try {
    snapshot = await ctx.handshake.history(ctx.character, thread);
  } catch (e) {
    shoreLog.warn(`shore: could not show ${ctx.character}/${thread} to sessions moved off an archived thread: ${String(e)}`);
    return;
  }
  for (const sessionId of viewers) {
    if (ctx.router.threadFor(sessionId) !== thread) continue;
    void ctx.router.sendToSession(sessionId, historyMessage(snapshot, sessionId === ctx.sessionId ? ctx.rid : undefined)).catch((e: unknown) => {
      shoreLog.warn(`shore: could not move session ${String(sessionId)} off an archived thread: ${String(e)}`);
    });
    if (sessionId !== ctx.sessionId) ctx.router.reportMove(sessionId);
  }
}

function afterThreadPromptRefresh(args: unknown, ctx: DispatchContext): undefined {
  const refreshed = isRecord(args) ? args["name"] : undefined;
  if (typeof refreshed === "string" && ctx.runtime.warmThread(ctx.character) === refreshed) ctx.runtime.refreshCachedRequest(ctx.character, "prompt_reload", refreshed);
}

function afterHandoverEdit(data: unknown, ctx: DispatchContext): undefined {
  if (!isRecord(data) || data["action"] !== "handover" || typeof data["thread"] !== "string") return;
  if (ctx.runtime.warmThread(ctx.character) === data["thread"]) ctx.runtime.refreshCachedRequest(ctx.character, "handover_edit", data["thread"]);
}

function afterThreadModelChange(
  args: unknown,
  data: unknown,
  ctx: DispatchContext,
  reason: "model_change" | "model_setting_change",
): Record<string, unknown> | undefined {
  const pinned = isRecord(args) ? args["name"] : undefined;
  const live =
    ctx.router.threadFor(ctx.sessionId) ?? ctx.runtime.latestThread(ctx.character);
  if (pinned !== live) return undefined;

  ctx.runtime.refreshCachedRequest(ctx.character, reason, live);
  return invalidated(data, { cached_request: true });
}

function invalidated(data: unknown, add: Record<string, unknown>): Record<string, unknown> {
  const prev = isRecord(data) && isRecord(data["invalidated"]) ? data["invalidated"] : {};
  return { invalidated: { ...prev, ...add } };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
