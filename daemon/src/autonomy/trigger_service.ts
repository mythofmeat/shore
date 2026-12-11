import { resolve } from "node:path";

import type { LoadedConfig } from "../config/loader.ts";
import { toolEnabled } from "../tools/registry.ts";
import { characterDataDir } from "../config/dirs.ts";
import { hostZone } from "../ledger/zoned.ts";
import { shoreLog, withLogFields } from "../log.ts";
import { characterWorkspace } from "../tools/character_workspace.ts";
import { localWallClock } from "./activity.ts";
import { lastSeen, presence, statusNames, type Status } from "./presence.ts";
import type { AutonomyService } from "./service.ts";
import { addressed, type Words } from "./asked_list.ts";
import type { ScheduleChangesResult, WakesView } from "../protocol/operations.ts";
import { unreadInWords } from "./schedule_status.ts";
import { cantRun, changesShown, wakesPage } from "./wakes_page.ts";
import { ChangeRecord, type Running } from "./change_record.ts";
import { scan, type Pause } from "./schedule_scan.ts";
import { runCheck } from "./trigger_check.ts";
import { CharacterTriggers, type TriggerSettings, type TriggersView } from "./trigger_loop.ts";
import type { Halt } from "../halt.ts";

const TRIGGER_TICK_MS = 30_000;

/** How many of the wakes that ran the Wakes page is given. */
export const WAKES_SHOWN = 40;

export interface TriggerServiceDeps {
  autonomy: Pick<AutonomyService, "characters" | "status" | "wakeFor" | "activityStats" | "onEvents" | "showTriggersFrom" | "askedWakes" | "takeAskedNews" | "wakeAhead" | "running" | "runningWake" | "pastWakes" | "callOffForUser" | "stopWake">;
  config(character: string): LoadedConfig;
  halt?: Pick<Halt, "halted" | "signal">;
  /** The character's home thread, and whether a thread is one a wake could post in. */
  threads?(character: string): { home: string; state(id: string): "open" | "on hold" | "archived" | "missing"; sealed?(id: string): boolean };
  /** The usage budget that would stop a wake in this thread before its first call. */
  budget?(character: string, thread: string): { name: string; until?: number | undefined } | undefined;
}

// How the folders Shore looks in are named in the list: the workspace, then each folder the user added.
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
  readonly #records = new Map<string, ChangeRecord>();
  // Characters whose wake has begun and done nothing yet.
  readonly #starting = new Set<string>();

  constructor(deps: TriggerServiceDeps) {
    this.#deps = deps;
    deps.autonomy.onEvents((character) => ({
      wakeDone: (names, failed, startedAt) => { void this.#for(character).wakeEnded(names, failed, startedAt); },
      triggerTimes: async () => await this.#for(character).times(),
      scheduleFiring: async (name) => await this.#for(character).firingOf(name),
      // What changed before a wake did anything is not put down to it: Shore looks first, and that look doesn't name the wake.
      wakeStarting: async () => {
        this.#starting.add(character);
        try {
          await this.#for(character).look();
        } finally {
          this.#starting.delete(character);
        }
      },
      wakeEnding: async () => { await this.#for(character).look(); },
      asked: (wake) => {
        // Of a wake for a sealed thread the record has its number and nothing else.
        const about = this.#sealed(character, wake.thread) ? {} : { thread: wake.thread, due: wake.at, schedule: wake.schedule };
        void this.record(character).note({ what: "asked", number: wake.number, ...about }, this.#running(character));
      },
      calledOff: (wake, by) => { void this.record(character).note({ what: "called off", number: wake.number, by }, this.#running(character)); },
    }));
    deps.autonomy.showTriggersFrom(async (character) => await this.view(character));
  }

  async tick(): Promise<void> {
    if (this.#halted()) return;
    await Promise.all(this.#deps.autonomy.characters().map(async (character) => { await this.#for(character).tick(); }));
  }

  async view(character: string): Promise<TriggersView> {
    return { ...await this.#for(character).view(), asked: this.#deps.autonomy.askedWakes(character) };
  }

  // The user's pause of one schedule. With a time it lifts by itself then; without one it holds until they resume it.
  async pause(character: string, name: string, until?: number): Promise<Pause | undefined> {
    const made = await this.#for(character).pause(name, until);
    if (made !== undefined) await this.record(character).note({ what: "paused", schedule: made.name, until: made.until }, this.#running(character));
    return made;
  }

  async resume(character: string, name: string): Promise<boolean> {
    const lifted = await this.#for(character).resume(name);
    if (lifted) await this.record(character).note({ what: "resumed", schedule: name }, this.#running(character));
    return lifted;
  }

  // What the Wakes page shows of this character. Nothing when Shore could not look for her schedules at all.
  async page(character: string): Promise<WakesView | undefined> {
    const { listed } = await this.view(character);
    if (listed === undefined) return undefined;
    const status = this.#deps.autonomy.status(character);
    return wakesPage({
      character,
      listing: listed.listing,
      around: listed.around,
      folders: foldersInWords(this.#deps.config(character).app.triggers.folders, `${character}'s`),
      running: this.#deps.autonomy.runningWake(character),
      recent: this.#deps.autonomy.pastWakes(character, WAKES_SHOWN),
      wakesLeft: status === undefined ? 0 : Math.max(status.max_idle_wakes - status.wakes_without_user, 0),
      record: await this.record(character).state(),
      sealed: (thread) => this.#sealed(character, thread),
    });
  }

  // The record of changes as its tab on the Wakes page shows it. `seen` is the newest entry this browser was shown before.
  async changes(character: string, count: number, seen: string | undefined): Promise<ScheduleChangesResult> {
    const record = this.record(character);
    const entries = await record.entries(count);
    return changesShown(entries, await record.state(), seen !== undefined && !await record.has(seen));
  }

  // The user's Run once now: one wake of the schedule whether or not its check prints, as `--run` gives her. It starts
  // while she is dormant and while the schedule is paused, since the user is there asking for it.
  async runOnce(character: string, name: string): Promise<{ started: "handed" | "queued" } | { refused: string }> {
    const her = addressed({ her: character });
    const gone = { refused: `${her.youHave} no schedule "${name}".` };
    const { listed } = await this.view(character);
    const found = listed?.listing.schedules.find(({ schedule }) => schedule.name.toLowerCase() === name.toLowerCase());
    if (listed === undefined || found === undefined) return gone;
    const refused = cantRun(found.schedule, found.kept, listed.around, her);
    if (refused !== undefined) return { refused };
    const firing = await this.#for(character).firingOf(found.schedule.name);
    if (firing === undefined) return gone;
    if ("cant" in firing) return { refused: `${unreadInWords(firing.unread, her.your)}.` };
    const started = this.#deps.autonomy.wakeFor(character, { ...firing, byHand: true });
    return started === undefined ? { refused: `Its thread "${firing.thread ?? listed.around.home}" is away.` } : { started };
  }

  // The user's call-off of a wake she asked for, and their stop of the wake that is running. Each says whether there was one.
  callOff(character: string, number: number): boolean {
    return this.#deps.autonomy.callOffForUser(character, number);
  }

  stopWake(character: string): boolean {
    return this.#deps.autonomy.stopWake(character);
  }

  // The end of a reply: one more look at her files, so that what the reply changed is recorded while it still counts as running.
  async look(character: string): Promise<void> {
    await this.#for(character).look();
  }

  // Shore's own record of what her schedules were and what was asked of them. Only Shore writes it.
  record(character: string): ChangeRecord {
    const known = this.#records.get(character);
    if (known !== undefined) return known;
    const config = (): LoadedConfig => this.#deps.config(character);
    const made = new ChangeRecord({ dir: characterDataDir(config().dirs.data, character), now: this.#now, remote: () => config().app.triggers.record_remote });
    this.#records.set(character, made);
    return made;
  }

  // Until a sealed thread opens, the user sees that a wake was asked for or ran there and nothing of what it is for.
  // So such an entry has the wake's number alone, and what runs there is named only as a wake.
  #sealed(character: string, thread: string): boolean {
    return this.#deps.threads?.(character).sealed?.(thread) === true;
  }

  #running(character: string): Running {
    const { replies, wake: live } = this.#deps.autonomy.running(character);
    const wake = this.#starting.has(character) ? undefined : live;
    return {
      replies: replies.filter((thread) => !this.#sealed(character, thread)),
      ...(wake === undefined ? {} : { wake: this.#sealed(character, wake.thread) ? "a wake" : wake.words }),
    };
  }

  // The lines for the top of the user's next message to this character. Each is given once.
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
      dormant: () => autonomy.status(character)?.state !== "Active",
      statuses: () => statusNames(presence(config().dirs.data)?.statuses ?? []),
      scan: async (before) => await scan(characterWorkspace(config(), character), [".", ...config().app.triggers.folders], before),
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
          budget: (schedule) => this.#deps.budget?.(character, schedule.thread ?? home),
        };
      },
      folders: () => foldersInWords(config().app.triggers.folders),
      asked: () => autonomy.askedWakes(character),
      askedNews: () => autonomy.takeAskedNews(character),
      seen: async (files, found, unread, unseen) => { await this.record(character).seen(files, this.#running(character), { found, unread, unseen }); },
    });
    this.#triggers.set(character, made);
    return made;
  }
}

// A reply counts as running from here until what it changed in her schedule files has been recorded.
export async function whileReplying<T>(autonomy: Pick<AutonomyService, "beginForeground">, triggers: Pick<TriggerService, "look">, character: string, thread: string, run: () => Promise<T>): Promise<T> {
  // Shore looks before the reply counts as running and once more while it still does. So what changed in between is
  // put down to it, and what had changed before it began is not.
  await triggers.look(character).catch(() => undefined);
  const end = autonomy.beginForeground(character, thread);
  try {
    return await run();
  } finally {
    await triggers.look(character).catch(() => undefined);
    end();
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
