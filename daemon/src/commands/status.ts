import type { AutonomyService } from "../autonomy/service.ts";
import type { HourClassification } from "../autonomy/activity.ts";
import type { ShoreDirs } from "../config/dirs.ts";
import type { Diagnostics } from "../diagnostics.ts";
import type { ConversationTokens } from "../ledger/conversation_spend.ts";
import type { McpServerStatus } from "../tools/mcp_registry.ts";
import { pendingDeferredEditPaths } from "../memory/deferred_edits.ts";
import { historyIndexSection, type HistoryIndexSource } from "./history_index.ts";
import type { OperationInput, OperationResult } from "../operations/types.ts";
import type { ActivityStatusReport, McpStatusReport, RunningStatusReport } from "../protocol/operations.ts";
import { readReminders } from "../engine/reminders.ts";
import { reminderViews } from "./projects.ts";

type Args = OperationInput<"error_log">;

interface StatusConfigView {
  app: { defaults: { model: string | undefined } };
  dirs: ShoreDirs;
}

export interface StatusContext {
  thread?: string;
  characterName: string;
  turnCount: number;
  activeModel: string | undefined;
  dataDir: string;
  config: StatusConfigView;
  conversationTokens: ConversationTokens;
  contextTokens?: number | undefined;
  autonomy: AutonomyService;
  diagnostics: Diagnostics;
  now: () => number;
  localNow: () => number;
  historyIndex?: HistoryIndexSource | undefined;
  mcpServers?: readonly McpServerStatus[] | undefined;
  running?: RunningStatusReport | undefined;
  haltedSince?: string | undefined;
}

function countArg(args: Args, fallback: number): number {
  const v = args["count"];
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : fallback;
}

export function rfc3339(ms: number): string {
  const iso = new Date(ms).toISOString();
  return `${iso.replace(/\.000Z$/, "").replace(/Z$/, "")}+00:00`;
}

export const untilSecs = (at: number, now: number): number => Math.trunc((at - now) / 1000);

function mcpWire(servers: readonly McpServerStatus[]): McpStatusReport {
  return {
    configured: servers.length,
    connected: servers.filter((server) => server.state === "connected").length,
    unavailable: servers.filter((server) => server.state !== "connected").length,
    servers: servers.map((server) => ({
      name: server.name,
      transport: server.transport,
      state: server.state,
      connected_tools: server.connected_tools,
      last_error: server.last_error,
      next_retry_at:
        server.next_retry_at === null ? null : rfc3339(server.next_retry_at),
    })),
  };
}

function activityWire(stats: ActivitySource, recorded: number): ActivityStatusReport {
  return {
    hour_histogram: [...stats.hourHistogram],
    hour_classifications: [...stats.hourClassifications],
    has_sufficient_heatmap: stats.hasSufficientHeatmap,
    engagement_score: stats.engagementScore,
    sessions_per_day: stats.sessionsPerDay,
    message_count: recorded,
  };
}

interface ActivitySource {
  hourHistogram: readonly number[];
  hourClassifications: readonly HourClassification[];
  hasSufficientHeatmap: boolean;
  engagementScore: number;
  sessionsPerDay: number;
}

export async function status(ctx: StatusContext): Promise<OperationResult<"status">> {
  const report = ctx.autonomy.activityStats(ctx.characterName, ctx.localNow());

  const effectiveModel = ctx.activeModel ?? ctx.config.app.defaults.model ?? null;

  const characterDataDir = `${ctx.config.dirs.data}/${ctx.characterName}`;
  const pending = await pendingDeferredEditPaths(characterDataDir, ctx.thread).catch(() => []);

  const tokens = ctx.conversationTokens;
  const halts = ctx.autonomy.keepaliveHalts(ctx.characterName);
  const mcp = ctx.mcpServers === undefined ? undefined : mcpWire(ctx.mcpServers);
  const reminders = reminderViews(readReminders(ctx.dataDir, ctx.characterName));
  const sections = {
    tokens: {
      input: tokens.input,
      output: tokens.output,
      cache_read: tokens.cache_read,
      cache_write: tokens.cache_write,
    },
    reminders,
    activity: report === undefined ? null : activityWire(report.stats, report.messageCount),
    history_index: historyIndexSection(ctx.historyIndex, ctx.characterName),
    ...(mcp === undefined ? {} : { mcp }),
    ...(ctx.running === undefined ? {} : { running: ctx.running }),
  };
  return {
    character: ctx.characterName,
    keepalive_halts: halts.map((halt) => ({
      character: halt.character,
      model: halt.model,
      reason: halt.reason,
      at: rfc3339(halt.at),
    })),
    turn_count: ctx.turnCount,
    ...(ctx.contextTokens === undefined ? {} : { context_tokens: ctx.contextTokens }),
    active_model: effectiveModel,
    config_dir: ctx.config.dirs.config,
    data_dir: ctx.config.dirs.data,
    cache_dir: ctx.config.dirs.cache,
    pending_deferred_edit_count: pending.length,
    pending_deferred_edits: pending,
    ...(ctx.haltedSince === undefined ? {} : { halted_since: ctx.haltedSince }),
    ...sections,
    sections: Object.keys(sections),
  };
}

export function errorLog(ctx: StatusContext, args: OperationInput<"error_log">): OperationResult<"error_log"> {
  return ctx.diagnostics.toJson(countArg(args, 20));
}
