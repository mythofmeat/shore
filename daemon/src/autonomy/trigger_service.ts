import { join, resolve } from "node:path";

import type { LoadedConfig } from "../config/loader.ts";
import { toolEnabled } from "../tools/registry.ts";
import { characterDataDir } from "../config/dirs.ts";
import { hostZone } from "../ledger/zoned.ts";
import { shoreLog, withLogFields } from "../log.ts";
import { characterWorkspace } from "../tools/character_workspace.ts";
import { localWallClock } from "./activity.ts";
import { lastSeen, presence, statusNames, type Status } from "./presence.ts";
import type { AutonomyService } from "./service.ts";
import { runCheck } from "./trigger_check.ts";
import { CharacterTriggers, type TriggerSettings, type TriggersView } from "./trigger_loop.ts";
import { TRIGGERS_FILE } from "./triggers.ts";
import type { Halt } from "../halt.ts";

const TRIGGER_TICK_MS = 30_000;

const ABSENT = new Set(["ENOENT", "ENOTDIR"]);

export interface TriggerServiceDeps {
  autonomy: Pick<AutonomyService, "characters" | "status" | "wakeFor" | "activityStats" | "onEvents" | "showTriggersFrom" | "askedWakes">;
  config(character: string): LoadedConfig;
  halt?: Pick<Halt, "halted" | "signal">;
}

export interface CheckFacts {
  facts: Record<string, unknown>;
  env: Record<string, string>;
}

export interface UserFacts {
  lastUserAt: number | undefined;
  lastSeenAt: number | undefined;
  statuses: readonly Status[];
  statusesSeen?: readonly string[] | undefined;
}

export function checkFacts(now: number, user: UserFacts, activity: Record<string, unknown> | undefined): CheckFacts {
  const at = new Date(now).toISOString();
  const last = user.lastUserAt === undefined ? undefined : new Date(user.lastUserAt).toISOString();
  const quiet = user.lastUserAt === undefined ? undefined : Math.floor((now - user.lastUserAt) / 1000);
  const seen = user.lastSeenAt === undefined ? undefined : new Date(user.lastSeenAt).toISOString();
  const on = statusNames(user.statuses);
  const before = user.statusesSeen ?? on;
  const added = on.filter((name) => !before.includes(name));
  const removed = before.filter((name) => !on.includes(name));
  return {
    facts: {
      now: at,
      user: { last_message_at: last ?? null, quiet_secs: quiet ?? null, last_seen_at: seen ?? null, statuses: user.statuses, statuses_added: added, statuses_removed: removed },
      activity: activity ?? null,
    },
    env: {
      SHORE_NOW: at,
      SHORE_USER_LAST_MESSAGE_AT: last ?? "",
      SHORE_USER_QUIET_SECS: quiet === undefined ? "" : String(quiet),
      SHORE_USER_LAST_SEEN_AT: seen ?? "",
      SHORE_USER_STATUSES: on.join("\n"),
      SHORE_USER_STATUSES_ADDED: added.join("\n"),
      SHORE_USER_STATUSES_REMOVED: removed.join("\n"),
    },
  };
}

export function triggerSettings(app: LoadedConfig["app"]): TriggerSettings {
  const { triggers } = app;
  return {
    enabled: triggers.enabled,
    checks: toolEnabled(app.tools, "bash"),
    wakeCooldownMs: triggers.wake_cooldown.asMillis(),
    checkLimitMs: triggers.check_time_limit.asMillis(),
    maxWakeLimitMs: triggers.max_wake_limit.asMillis(),
    off: triggers.off,
  };
}

export class TriggerService {
  readonly #deps: TriggerServiceDeps;
  readonly #now = (): number => Date.now();
  readonly #stop = new AbortController();
  readonly #triggers = new Map<string, CharacterTriggers>();

  constructor(deps: TriggerServiceDeps) {
    this.#deps = deps;
    deps.autonomy.onEvents((character) => ({
      wakeDone: (names) => { void this.#for(character).finished(names); },
      triggerTimes: async () => await this.#for(character).times(),
    }));
    deps.autonomy.showTriggersFrom(async (character) => await this.view(character));
  }

  async tick(): Promise<void> {
    if (this.#halted()) return;
    await Promise.all(this.#deps.autonomy.characters().map(async (character) => { await this.#for(character).tick(); }));
  }

  async statusChanged(): Promise<void> {
    if (this.#halted()) return;
    await Promise.all(this.#deps.autonomy.characters().map(async (character) => { await this.#for(character).statusChanged(); }));
  }

  async view(character: string): Promise<TriggersView> {
    return { ...await this.#for(character).view(), asked: this.#deps.autonomy.askedWakes(character) };
  }

  stop(): void {
    this.#stop.abort(new Error("Shore is shutting down"));
  }

  #halted(): boolean {
    return this.#deps.halt?.halted === true;
  }

  #checkSignal(): AbortSignal {
    const halt = this.#deps.halt;
    return halt === undefined ? this.#stop.signal : AbortSignal.any([this.#stop.signal, halt.signal]);
  }

  #for(character: string): CharacterTriggers {
    const known = this.#triggers.get(character);
    if (known !== undefined) return known;
    const { autonomy } = this.#deps;
    const config = (): LoadedConfig => this.#deps.config(character);
    const made = new CharacterTriggers({
      characterDir: characterDataDir(config().dirs.data, character),
      timeZone: hostZone(),
      now: this.#now,
      settings: () => triggerSettings(config().app),
      dormant: () => autonomy.status(character)?.state !== "Active",
      lastUserAt: () => autonomy.status(character)?.last_user_at,
      statuses: () => statusNames(presence(config().dirs.data)?.statuses ?? []),
      readFile: async () => {
        const workspace = characterWorkspace(config(), character);
        const [read] = await workspace.call("readFiles", { paths: [join(resolve(workspace.dir), TRIGGERS_FILE)] });
        if (read === undefined || "data" in read) return read === undefined ? undefined : Buffer.from(read.data, "base64").toString("utf8");
        if (ABSENT.has(read.error.code ?? "")) return undefined;
        throw new Error(read.error.message);
      },
      texts: () => characterWorkspace(config(), character).texts,
      runCheck: async (trigger, limitMs, statusesSeen) => {
        const now = this.#now();
        const stats = autonomy.activityStats(character, localWallClock(now));
        const activity = stats === undefined ? undefined : {
          messages: stats.messageCount,
          share_of_messages_by_local_hour: stats.stats.pooledHourHistogram,
          median_secs_between_sessions: stats.stats.medianSessionGap ?? null,
        };
        return await withLogFields({ character }, async () => await runCheck({
          workspace: characterWorkspace(config(), character),
          character,
          trigger: trigger.name,
          command: trigger.check ?? "",
          ...checkFacts(now, { lastUserAt: autonomy.status(character)?.last_user_at, lastSeenAt: lastSeen(config().dirs.data), statuses: presence(config().dirs.data)?.statuses ?? [], statusesSeen }, activity),
          limitMs,
          signal: this.#checkSignal(),
        }));
      },
      wake: (firing) => { autonomy.wakeFor(character, firing); },
    });
    this.#triggers.set(character, made);
    return made;
  }
}

export function startTriggerTimer(service: TriggerService, everyMs: number = TRIGGER_TICK_MS): { stop: () => void } {
  const timer = setInterval(() => {
    void service.tick().catch((error: unknown) => {
      shoreLog.error(`shore: looking at triggers failed: ${String(error)}`);
    });
  }, everyMs);
  return { stop: () => { clearInterval(timer); } };
}
