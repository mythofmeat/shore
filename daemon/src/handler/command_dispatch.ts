import { shoreLog } from "../log.ts";
import type { LoadedConfig } from "../config/loader.ts";
import type { InvalidationReason } from "../cache/last_request.ts";
import { restartRequiredChanges } from "../config/restart.ts";
import { historyMessage, type HandshakeProvider, type HistorySnapshot } from "../swp/handshake.ts";
import type { SessionRouter } from "../swp/session.ts";

export interface ReloadSummary {
  readonly characterDiscoveryChanged: boolean;
  readonly droppedEngines: number;
}

export interface DispatchRuntime {
  globalConfig(): LoadedConfig;

  reloadGlobalConfig(): LoadedConfig | undefined;

  setEffectiveConfig(character: string, config: LoadedConfig): void;

  reloadRuntimeConfig(config: LoadedConfig): void;

  refreshCachedRequest(
    character: string,
    reason?: InvalidationReason,
    thread?: string,
  ): void;

  homeThread(character: string): string;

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
      await afterArchiveThread(args, ctx);
      return undefined;
    case "thread_prompt_refresh":
      return afterThreadPromptRefresh(args, ctx);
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
  if (
    name !== "set_model_setting" &&
    (args["background_task"] !== undefined || args["subagent"] !== undefined)
  ) return undefined;

  const reason = name === "set_model_setting" ? "model_setting_change" : "model_change";
  ctx.runtime.refreshCachedRequest(
    ctx.character, reason,
    ctx.router.threadFor(ctx.sessionId) ?? ctx.runtime.homeThread(ctx.character),
  );
  const chatSetting = args["background_task"] === undefined && args["subagent"] === undefined;
  if (name === "set_model_setting" && args["scope"] === "global" && chatSetting) {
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
  ctx.runtime.reloadRuntimeConfig(ctx.config);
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

  await ctx.router.sendToSession(ctx.sessionId, historyMessage(snapshot, ctx.rid));
  if (thread !== undefined && thread !== ctx.runtime.homeThread(selected)) ctx.runtime.refreshCachedRequest(selected, "thread_change", thread);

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

async function afterArchiveThread(args: unknown, ctx: DispatchContext): Promise<void> {
  const archived = isRecord(args) ? args["name"] : undefined;
  if (typeof archived !== "string") return;

  const home = ctx.runtime.homeThread(ctx.character);
  const viewers = ctx.router.sessions().flatMap(([sessionId, character]) =>
    character === ctx.character && ctx.router.threadFor(sessionId) === archived ? [sessionId] : []);
  for (const sessionId of viewers) ctx.router.setSelectedThread(sessionId, home);

  if (viewers.length > 0) await showHomeToMovedViewers(viewers, home, ctx);
  if (ctx.runtime.warmThread(ctx.character) === archived) {
    ctx.runtime.refreshCachedRequest(ctx.character, "thread_change", home);
  }
  ctx.runtime.threadsChanged(ctx.character, archived);
}

async function showHomeToMovedViewers(viewers: readonly number[], home: string, ctx: DispatchContext): Promise<void> {
  let snapshot: HistorySnapshot;
  try {
    snapshot = await ctx.handshake.history(ctx.character, home);
  } catch (e) {
    shoreLog.warn(`shore: could not show ${ctx.character}'s home thread to sessions moved off an archived thread: ${String(e)}`);
    return;
  }
  for (const sessionId of viewers) {
    if (ctx.router.threadFor(sessionId) !== home) continue;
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

function afterThreadModelChange(
  args: unknown,
  data: unknown,
  ctx: DispatchContext,
  reason: "model_change" | "model_setting_change",
): Record<string, unknown> | undefined {
  const pinned = isRecord(args) ? args["name"] : undefined;
  const live =
    ctx.router.threadFor(ctx.sessionId) ?? ctx.runtime.homeThread(ctx.character);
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
