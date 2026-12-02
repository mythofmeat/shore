import type { AutonomyService } from "../autonomy/service.ts";
import type { KeepaliveService } from "../cache/keepalive.ts";
import type { LastRequestCache } from "../cache/last_request.ts";
import type { RebuildDeps } from "../cache/rebuild.ts";
import type { LoadedConfig } from "../config/loader.ts";
import type { OperationResult } from "../operations/types.ts";
import { required } from "../util/required.ts";
import { rfc3339, untilSecs } from "./status.ts";

export interface SessionActivateContext {
  keepalive: KeepaliveService;
  lastRequest: LastRequestCache;
  autonomy: AutonomyService;
  register: (character: string, config: LoadedConfig) => Promise<boolean>;
  config: LoadedConfig;
  dataDir: string;
  rebuild: RebuildDeps;
  now?: () => number;
}

type ScheduledPing = import("../protocol/ScheduledKeepalivePing.ts").ScheduledKeepalivePing;
export type KeepaliveActivation = import("../protocol/KeepaliveActivation.ts").KeepaliveActivation;

async function ensurePrefix(
  character: string,
  ctx: SessionActivateContext,
): Promise<string | undefined> {
  if (ctx.lastRequest.get(character) !== undefined) return undefined;
  const decision = await ctx.lastRequest.reprimeFromDisk(
    character,
    ctx.dataDir,
    ctx.config,
    ctx.rebuild,
  );
  return decision.kind === "disarm" ? "no cached or rebuildable request" : undefined;
}

function scheduled(at: number, intervalMs: number, now: number): ScheduledPing {
  return {
    interval_secs: Math.trunc(intervalMs / 1000),
    next_ping_at: rfc3339(at),
    seconds_until_ping: untilSecs(at, now),
  };
}

async function activateKeepalive(
  character: string,
  ctx: SessionActivateContext,
): Promise<KeepaliveActivation> {
  const now = ctx.now ?? Date.now;
  const missing = await ensurePrefix(character, ctx);
  if (missing !== undefined) return { status: "unavailable", detail: missing };

  const intervalMs = ctx.keepalive.intervalFor(character);
  if (intervalMs === undefined) return { status: "off" };

  const alreadyScheduled = ctx.keepalive.nextPingAt(character);
  if (alreadyScheduled !== undefined) {
    return { status: "resumed", ...scheduled(alreadyScheduled, intervalMs, now()) };
  }

  const outcome = await ctx.keepalive.primeNow(character);
  if (outcome.status === "failed") return { status: "failed", detail: outcome.detail ?? "" };
  if (outcome.status === "skipped") return { status: "skipped", detail: outcome.detail ?? "" };

  const usage = required(outcome.usage);
  const created = usage.cache_creation_tokens;
  if (created === 0 && usage.cache_read_tokens === 0) {
    return { status: "skipped", detail: "The priming call was billed but read and wrote no cached tokens; keepalive remains disarmed" };
  }
  return {
    status: "primed",
    input_tokens: usage.input_tokens,
    cache_read_tokens: usage.cache_read_tokens,
    cache_creation_tokens: created,
    wrote_cache: created > 0,
    ...scheduled(ctx.keepalive.nextPingAt(character) ?? now() + intervalMs, intervalMs, now()),
  };
}

export async function sessionActivateCommand(
  character: string,
  ctx: SessionActivateContext,
): Promise<OperationResult<"session_activate">> {
  const registered = await ctx.register(character, ctx.config);
  const keepalive = await activateKeepalive(character, ctx);
  return { character, registered, keepalive, triggers: ctx.autonomy.status(character)?.state ?? null };
}
