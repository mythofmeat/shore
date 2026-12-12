import { resolve } from "node:path";

import type { LoadedConfig } from "../config/loader.ts";
import { toolEnabled } from "../tools/registry.ts";
import { characterDataDir } from "../config/dirs.ts";
import { hostZone } from "../ledger/zoned.ts";
import { shoreLog, withLogFields } from "../log.ts";
import { characterWorkspace } from "../tools/character_workspace.ts";
import type { Texts } from "../texts/texts.ts";
import { localWallClock } from "./activity.ts";
import { lastSeen, presence, statusNames, type Status } from "./presence.ts";
import type { AutonomyService } from "./service.ts";
import { addressed, type Words } from "./asked_list.ts";
import type { WakesView } from "../protocol/operations.ts";
import { unreadInWords } from "./schedule_status.ts";
import { cantRun, wakesPage } from "./wakes_page.ts";
import { scan, type Pause } from "./schedule_scan.ts";
import { runCheck } from "./trigger_check.ts";
import { CharacterTriggers, type TriggerSettings, type TriggersView } from "./trigger_loop.ts";
import type { Halt } from "../halt.ts";

const TRIGGER_TICK_MS = 30_000;

export const WAKES_SHOWN = 40;

export interface TriggerServiceDeps {
  autonomy: Pick<AutonomyService, "characters" | "status" | "wakeFor" | "activityStats" | "onEvents" | "showTriggersFrom" | "askedWakes" | "takeAskedNews" | "wakeAhead" | "runningWake" | "pastWakes" | "callOffForUser" | "stopWake">;
  config(character: string): LoadedConfig;
  halt?: Pick<Halt, "halted" | "signal">;
  threads?(character: string): { home: string; state(id: string): "open" | "on hold" | "archived" | "missing"; sealed?(id: string): boolean; feed?(schedule: string): string | undefined; renameFeed?(was: string, is: string): Promise<void>; followFiles?(schedule: string, from: readonly string[], to: readonly string[]): Promise<void> };
  budget?(character: string, thread: string): { name: string; until?: number | undefined } | undefined;
}

export function foldersInWords(folders: readonly string[], your = "your"): string {
  const all = [`${your} workspace`, ...folders];
  return all.length === 1 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1] ?? ""}`;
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
  const { wakes } = app;
  return {
    enabled: wakes.enabled,
    checks: toolEnabled(app.tools, "bash"),
    wakeCooldownMs: wakes.wake_cooldown.asMillis(),
    checkLimitMs: wakes.check_time_limit.asMillis(),
    maxWakeLimitMs: wakes.max_wake_limit.asMillis(),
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
      wakeDone: (names, failed, startedAt) => { void this.#for(character).wakeEnded(names, failed, startedAt); },
      scheduleFiring: async (name) => await this.#for(character).firingOf(name),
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

  async pause(character: string, name: string, until?: number): Promise<Pause | undefined> {
    return await this.#for(character).pause(name, until);
  }

  async resume(character: string, name: string): Promise<boolean> {
    return await this.#for(character).resume(name);
  }

  async page(character: string): Promise<WakesView | undefined> {
    const { listed } = await this.view(character);
    if (listed === undefined) return undefined;
    const status = this.#deps.autonomy.status(character);
    return wakesPage({
      texts: this.#texts(character),
      character,
      listing: listed.listing,
      around: listed.around,
      folders: foldersInWords(this.#deps.config(character).app.wakes.folders, `${character}'s`),
      running: this.#deps.autonomy.runningWake(character),
      recent: this.#deps.autonomy.pastWakes(character, WAKES_SHOWN),
      wakesLeft: status === undefined ? 0 : Math.max(status.max_idle_wakes - status.wakes_without_user, 0),
      sealed: (thread) => this.#sealed(character, thread),
    });
  }

  async runOnce(character: string, name: string): Promise<{ started: "queued" } | { refused: string }> {
    const her = addressed({ her: character });
    const gone = { refused: `${her.youHave} no schedule "${name}".` };
    const { listed } = await this.view(character);
    const found = listed?.listing.schedules.find(({ schedule }) => schedule.name.toLowerCase() === name.toLowerCase());
    if (listed === undefined || found === undefined) return gone;
    const texts = this.#texts(character);
    const refused = cantRun(texts, found.schedule, found.kept, listed.around, her);
    if (refused !== undefined) return { refused };
    const firing = await this.#for(character).firingOf(found.schedule.name);
    if (firing === undefined) return gone;
    if ("cant" in firing) return { refused: `${unreadInWords(texts, firing.unread, her)}.` };
    const started = this.#deps.autonomy.wakeFor(character, { ...firing, byHand: true });
    return started === undefined ? { refused: `Its scheduled conversation "${listed.around.feed(found.schedule.name) ?? found.schedule.name}" is away.` } : { started };
  }

  callOff(character: string, number: number): boolean {
    return this.#deps.autonomy.callOffForUser(character, number);
  }

  stopWake(character: string): boolean {
    return this.#deps.autonomy.stopWake(character);
  }

  #texts(character: string): Texts {
    return characterWorkspace(this.#deps.config(character), character).texts;
  }

  #sealed(character: string, thread: string): boolean {
    return this.#deps.threads?.(character).sealed?.(thread) === true;
  }

  async news(character: string, words: Words): Promise<string[]> {
    return await this.#for(character).news(words);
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
      texts: () => characterWorkspace(config(), character).texts,
      dormant: () => autonomy.status(character)?.state !== "Active",
      statuses: () => statusNames(presence(config().dirs.data)?.statuses ?? []),
      lastUserAt: () => autonomy.status(character)?.last_user_at,
      scan: async (seen) => await scan(characterWorkspace(config(), character), [".", ...config().app.wakes.folders], seen),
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
          folder: resolve(characterWorkspace(config(), character).dir, trigger.folder),
          command: trigger.check ?? "",
          ...checkFacts(now, { lastUserAt: autonomy.status(character)?.last_user_at, lastSeenAt: lastSeen(config().dirs.data), statuses: presence(config().dirs.data)?.statuses ?? [], statusesSeen }, activity),
          limitMs,
          signal: this.#checkSignal(),
        }));
      },
      wake: (firing) => { autonomy.wakeFor(character, firing); },
      around: () => {
        const threads = this.#deps.threads?.(character);
        const home = threads?.home ?? "main";
        const ahead = autonomy.wakeAhead(character);
        return {
          home,
          stopped: this.#halted(),
          ...(ahead === undefined ? {} : { running: { since: ahead.since, ...(ahead.firing?.file === undefined ? {} : { schedule: ahead.firing.name }) } }),
          thread: (id) => threads?.state(id) ?? "open",
          feed: (schedule) => threads?.feed?.(schedule),
          budget: (schedule) => this.#deps.budget?.(character, threads?.feed?.(schedule.name) ?? home),
        };
      },
      folders: () => foldersInWords(config().app.wakes.folders),
      asked: () => autonomy.askedWakes(character),
      askedNews: () => autonomy.takeAskedNews(character),
      renamed: async (was, is) => { await this.#deps.threads?.(character).renameFeed?.(was, is); },
      filesMoved: async (schedule, from, to) => { await this.#deps.threads?.(character).followFiles?.(schedule, from, to); },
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
