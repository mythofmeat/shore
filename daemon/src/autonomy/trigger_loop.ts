import { join } from "node:path";

import { shoreLog } from "../log.ts";
import { readDocument, writeDocument } from "../storage/documents.ts";
import type { AskedWake, Words } from "./asked_list.ts";
import type { AskedNews } from "./asked_wakes.ts";
import type { TriggerFiring } from "./runner.ts";
import { inWords, isCommandFile, type Schedule } from "./schedule_file.ts";
import { schedulePromptFiles } from "./schedule_files.ts";
import { keptPauses, markOf, problemInWords, renamed, shutProblem, type Known, type Pause, type Problem, type Scan, type Unread } from "./schedule_scan.ts";
import { standing, tell, unreadInWords, type Around, type Kept, type Listing, type News } from "./schedule_status.ts";
import type { CheckOutcome } from "./trigger_check.ts";
import { coolingDown, inItsHours, nextFiring, scheduledAt, type ParsedTriggers, type Trigger } from "./triggers.ts";
import type { Texts } from "../texts/texts.ts";

const TRIGGER_STATE = "triggers.json";

export interface TriggerRecord {
  since: number;
  fired: number;
  lastFiredAt?: number;
  wokeAt?: number;
  checkedAt?: number;
  problem?: string;
  failingSince?: number;
  wakeFailed?: { since: number; at: number; error: string };
  statusesSeen?: string[];
  printed?: string;
  quietFor?: number;
  pending?: true;
}

interface TriggerState {
  records: Record<string, TriggerRecord>;
  holders: Record<string, string>;
  last: Record<string, Schedule>;
  pauses: Pause[];
  told: Record<string, string>;
  made: Record<string, string>;
  marks: Record<string, string>;
}

export interface TriggerSettings {
  enabled: boolean;
  checks: boolean;
  wakeCooldownMs: number;
  checkLimitMs: number;
  maxWakeLimitMs: number;
}

export interface TriggerLoopDeps {
  characterDir: string;
  timeZone: string;
  now(): number;
  settings(): TriggerSettings;
  texts(): Texts;
  dormant(): boolean;
  statuses(): string[];
  lastUserAt?(): number | undefined;
  scan(known: Known): Promise<Scan>;
  runCheck(trigger: Trigger, limitMs: number, statusesSeen: readonly string[] | undefined): Promise<CheckOutcome>;
  wake(firing: TriggerFiring): void;
  around?(): Pick<Around, "home" | "stopped" | "running" | "thread" | "feed" | "budget">;
  folders?(): string;
  asked?(): readonly AskedWake[];
  askedNews?(): AskedNews[];
  renamed?(was: string, is: string): Promise<void>;
  filesMoved?(schedule: string, from: readonly string[], to: readonly string[]): Promise<void>;
}

export interface TriggerView {
  trigger: Trigger;
  problem: string | undefined;
  fired: number;
  lastFiredAt: number | undefined;
  checkedAt: number | undefined;
  nextAt: number | undefined;
}

export interface CantFire {
  cant: string;
  unread: { why: string; folder?: string };
}

export interface TriggersView {
  enabled: boolean;
  triggers: TriggerView[];
  problems: string[];
  asked: readonly AskedWake[];
  listed?: { listing: Listing; around: Around } | undefined;
}

const key = (name: string): string => name.toLowerCase();

function lastWoke(known: Pick<TriggerRecord, "lastFiredAt" | "wokeAt">): number | undefined {
  if (known.lastFiredAt === undefined || known.wokeAt === undefined) return known.lastFiredAt ?? known.wokeAt;
  return Math.max(known.lastFiredAt, known.wokeAt);
}

function record(raw: unknown): TriggerRecord | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { since, fired, lastFiredAt, wokeAt, checkedAt, problem, failingSince, wakeFailed, statusesSeen, printed, quietFor, pending } = raw as Record<string, unknown>;
  if (typeof since !== "number" || typeof fired !== "number") return undefined;
  const failed = failure(wakeFailed);
  return {
    since,
    fired,
    ...(typeof lastFiredAt === "number" ? { lastFiredAt } : {}),
    ...(typeof wokeAt === "number" ? { wokeAt } : {}),
    ...(typeof checkedAt === "number" ? { checkedAt } : {}),
    ...(typeof problem === "string" ? { problem } : {}),
    ...(typeof failingSince === "number" ? { failingSince } : {}),
    ...(failed === undefined ? {} : { wakeFailed: failed }),
    ...(Array.isArray(statusesSeen) ? { statusesSeen: statusesSeen.filter((name) => typeof name === "string") } : {}),
    ...(typeof printed === "string" ? { printed } : {}),
    ...(typeof quietFor === "number" ? { quietFor } : {}),
    ...(pending === true ? { pending } : {}),
  };
}

function failure(raw: unknown): TriggerRecord["wakeFailed"] {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { since, at, error } = raw as Record<string, unknown>;
  return typeof since === "number" && typeof at === "number" && typeof error === "string" ? { since, at, error } : undefined;
}

function pause(raw: unknown): Pause | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { name, file, until } = raw as Record<string, unknown>;
  if (typeof name !== "string" || typeof file !== "string") return undefined;
  return { name, file, ...(typeof until === "number" ? { until } : {}) };
}

function lastRead(raw: unknown): Record<string, Schedule> {
  return Object.fromEntries(Object.entries((raw ?? {}) as Record<string, unknown>).flatMap(([name, value]) => typeof value === "object" && value !== null && typeof (value as Partial<Schedule>).name === "string" && typeof (value as Partial<Schedule>).file === "string" && typeof (value as Partial<Schedule>).when === "object" ? [[name, value as Schedule] as const] : []));
}

function strings(raw: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries((raw ?? {}) as Record<string, unknown>).flatMap(([name, value]) => typeof value === "string" ? [[name, value] as const] : []));
}

interface Looked extends ParsedTriggers {
  unusable: Problem[];
  unread: ReadonlyMap<string, Unread>;
}

export function schedulesOf(texts: Texts, found: Scan, settings: Pick<TriggerSettings, "checks" | "wakeCooldownMs">): Looked {
  const notRunning = (file: string, problem: string): string => texts.always("schedule_file_not_running", { file, problem });
  const parsed: Looked = {
    triggers: [],
    problems: [...found.folders.map((each) => shutProblem(texts, each).problem), ...found.problems.map((each) => notRunning(each.file, each.problem))],
    unusable: [...found.folders.map((each) => shutProblem(texts, each)), ...found.problems],
    unread: new Map(found.unread.map((each) => [each.name, each])),
  };
  for (const each of found.schedules) {
    if ((each.check !== undefined || each.files.some(isCommandFile)) && !settings.checks) {
      const made = { of: "no bash" } as const;
      const problem = problemInWords(texts, made);
      parsed.problems.push(notRunning(each.file, problem));
      parsed.unusable.push({ file: each.file, name: each.name, problem, made });
      continue;
    }
    parsed.triggers.push({
      name: each.name, file: each.file, folder: each.folder, schedule: each, when: each.when, wakes: each.wakes,
      reason: each.text === "" ? undefined : each.text, check: each.check,
      cooldownMs: each.cooldownMs ?? (each.wakes ? settings.wakeCooldownMs : 0),
      between: each.between, files: each.files, limitMs: each.limitMs,
    });
  }
  return parsed;
}

const NOTHING_AROUND: Pick<Around, "home" | "stopped" | "running" | "thread" | "feed" | "budget"> = { home: "main", stopped: false, thread: () => "open", feed: () => undefined, budget: () => undefined };

export class CharacterTriggers {
  readonly #deps: TriggerLoopDeps;
  #parsed: Looked = { triggers: [], problems: [], unusable: [], unread: new Map() };
  #turn: Promise<void> = Promise.resolve();
  #ticking: Promise<void> = Promise.resolve();
  #wasOff = false;

  constructor(deps: TriggerLoopDeps) {
    this.#deps = deps;
  }

  async tick(): Promise<void> {
    await this.#oneAtATime(async () => {
      let names: string[] = [];
      let backOn: boolean | undefined;
      const fired: TriggerFiring[] = [];
      await this.#inTurn(async () => {
        const settings = this.#deps.settings();
        if (!settings.enabled) {
          this.#wasOff = true;
          return;
        }
        const state = this.#state();
        if (!await this.#load(settings, state)) return;
        backOn = this.#wasOff;
        this.#wasOff = false;
        state.records = Object.fromEntries(Object.entries(state.records).filter(([name]) => name in state.holders));
        names = this.#parsed.triggers.map((each) => key(each.name));
        this.#save(state);
      });
      try {
        for (const name of names) {
          const due = await this.#dueNow(name, backOn === true);
          if (due === undefined) continue;
          const seen = due.trigger.check === undefined ? undefined : this.#deps.statuses();
          let outcome: CheckOutcome;
          try {
            outcome = due.trigger.check === undefined ? { kind: "fired", output: "" } : await this.#deps.runCheck(due.trigger, due.settings.checkLimitMs, due.known.statusesSeen);
          } catch (error) {
            await this.#inTurn(async () => {
              const state = this.#state();
              state.records[name] = due.was;
              this.#save(state);
            });
            throw error;
          }
          await this.#inTurn(async () => {
            const state = this.#state();
            const firing = this.#came(due.trigger, seen, outcome, state.records[name] ?? due.known, due.settings, state);
            if (firing !== undefined) fired.push(firing);
            this.#save(state);
          });
        }
      } finally {
        for (const firing of fired) this.#deps.wake(firing);
      }
    });
  }

  async #dueNow(name: string, backOn: boolean): Promise<{ trigger: Trigger; known: TriggerRecord; was: TriggerRecord; settings: TriggerSettings } | undefined> {
    let due: { trigger: Trigger; known: TriggerRecord; was: TriggerRecord; settings: TriggerSettings } | undefined;
    await this.#inTurn(async () => {
      const settings = this.#deps.settings();
      const trigger = this.#parsed.triggers.find((each) => key(each.name) === name);
      if (trigger === undefined) return;
      const state = this.#state();
      const now = this.#deps.now();
      const found = state.records[name] ?? { since: now, fired: 0 };
      const watching = trigger.when.kind === "event" && trigger.when.event === "status_changed";
      const known = watching && found.statusesSeen === undefined ? { ...found, statusesSeen: this.#deps.statuses() } : found;
      state.records[name] = known;
      const each = standing(trigger.schedule, this.#kept(trigger, known, now), state.pauses, this.#around(settings, now));
      const dueAt = this.#dueAt(trigger, known);
      const waits = dueAt === undefined || now < dueAt || coolingDown(trigger.cooldownMs, known.lastFiredAt, now)
        || each.is === "behind" || each.is === "running" || each.is === "stopped" || each.is === "unread";
      if (!waits) {
        const { pending: _was, ...rest } = known;
        const last = this.#deps.lastUserAt?.();
        const next: TriggerRecord = { ...rest, since: now, ...(last === undefined ? {} : { quietFor: last }) };
        state.records[name] = next;
        if (each.is === "next" && !backOn && inItsHours(trigger.between, now, this.#deps.timeZone)) due = { trigger, known: next, was: known, settings };
      }
      this.#save(state);
    });
    return due;
  }

  async statusChanged(): Promise<void> {
    await this.#inTurn(async () => {
      const settings = this.#deps.settings();
      const state = this.#state();
      if (!settings.enabled) return;
      await this.#load(settings, state);
      const now = this.#deps.now();
      for (const trigger of this.#parsed.triggers) {
        if (trigger.when.kind === "event" && trigger.when.event === "status_changed") state.records[key(trigger.name)] = { ...state.records[key(trigger.name)] ?? { since: now, fired: 0 }, pending: true };
      }
      this.#save(state);
    });
  }

  #letFollow(state: TriggerState, names: readonly string[]): void {
    const now = this.#deps.now();
    const done = new Set(names.map(key));
    for (const follower of this.#parsed.triggers) {
      if (follower.when.kind === "follows" && done.has(key(follower.when.schedule))) state.records[key(follower.name)] = { ...state.records[key(follower.name)] ?? { since: now, fired: 0 }, pending: true };
    }
  }

  async view(): Promise<Omit<TriggersView, "asked">> {
    const settings = this.#deps.settings();
    const state = this.#state();
    const loaded = await this.#load(settings, state);
    if (loaded && settings.enabled) await this.#firstShown(state);
    const now = this.#deps.now();
    return {
      enabled: settings.enabled,
      problems: this.#parsed.problems,
      listed: loaded ? { listing: this.#listing(state, now), around: this.#around(settings, now) } : undefined,
      triggers: this.#parsed.triggers.map((trigger) => {
        const known = state.records[key(trigger.name)];
        return {
          trigger,
          problem: known?.problem,
          fired: known?.fired ?? 0,
          lastFiredAt: known?.lastFiredAt,
          checkedAt: known?.checkedAt,
          nextAt: known === undefined ? undefined : this.#nextAt(trigger, known),
        };
      }),
    };
  }

  async #firstShown(shown: TriggerState): Promise<void> {
    const fresh = this.#parsed.triggers.filter((trigger) => shown.records[key(trigger.name)] === undefined);
    if (fresh.length === 0) return;
    await this.#inTurn(async () => {
      const state = this.#state();
      const now = this.#deps.now();
      for (const trigger of fresh) shown.records[key(trigger.name)] = state.records[key(trigger.name)] ??= { since: now, fired: 0 };
      this.#save(state);
    });
  }

  async pause(name: string, until?: number): Promise<Pause | undefined> {
    let made: Pause | undefined;
    await this.#inTurn(async () => {
      const state = this.#state();
      if (!await this.#load(this.#deps.settings(), state)) return;
      const found = this.#parsed.triggers.find((each) => key(each.name) === key(name));
      if (found === undefined) return;
      made = { name: found.name, file: found.file, ...(until === undefined ? {} : { until }) };
      state.pauses = [...state.pauses.filter((each) => key(each.name) !== key(found.name)), made];
      this.#save(state);
    });
    return made;
  }

  async resume(name: string): Promise<boolean> {
    let lifted: boolean | undefined;
    await this.#inTurn(async () => {
      const state = this.#state();
      await this.#load(this.#deps.settings(), state);
      const kept = state.pauses.filter((each) => key(each.name) !== key(name));
      lifted = kept.length < state.pauses.length;
      state.pauses = kept;
      this.#save(state);
    });
    return lifted === true;
  }

  async wakeEnded(names: readonly string[], failed: string | undefined, startedAt?: number): Promise<void> {
    await this.#inTurn(async () => {
      const state = this.#state();
      const now = this.#deps.now();
      for (const name of names) {
        const known = state.records[key(name)];
        if (known === undefined) continue;
        const { wakeFailed: before, ...rest } = known;
        const sound = startedAt === undefined ? rest : { ...rest, wokeAt: startedAt };
        state.records[key(name)] = failed === undefined ? sound : { ...sound, wakeFailed: { since: before?.since ?? now, at: now, error: failed } };
      }
      this.#letFollow(state, names);
      this.#save(state);
    });
  }

  async firingOf(name: string): Promise<TriggerFiring | CantFire | undefined> {
    let found: { trigger: Trigger; settings: TriggerSettings; seen: readonly string[] | undefined } | CantFire | undefined;
    await this.#inTurn(async () => {
      const settings = this.#deps.settings();
      const state = this.#state();
      if (!await this.#load(settings, state)) return;
      const trigger = this.#parsed.triggers.find((each) => key(each.name) === key(name));
      if (trigger === undefined || !trigger.wakes) return;
      const unread = this.#parsed.unread.get(key(trigger.name));
      found = unread === undefined ? { trigger, settings, seen: state.records[key(trigger.name)]?.statusesSeen } : { cant: unreadInWords(this.#deps.texts(), unread), unread: { why: unread.why, ...(unread.folder === undefined ? {} : { folder: unread.folder }) } };
    });
    if (found === undefined || "cant" in found) return found;
    const { trigger, settings, seen } = found;
    const outcome = trigger.check === undefined ? undefined : await this.#deps.runCheck(trigger, settings.checkLimitMs, seen);
    return {
      name: trigger.name, reason: trigger.reason ?? "", at: this.#deps.now(), file: trigger.file,
      ...(outcome?.kind === "fired" && outcome.output !== "" ? { printed: outcome.output } : {}),
      ...(trigger.files.length === 0 ? {} : { files: trigger.files }),
      ...(trigger.limitMs === undefined ? {} : { limitMs: Math.min(trigger.limitMs, settings.maxWakeLimitMs) }),
    };
  }

  async news(words: Words): Promise<string[]> {
    let lines: string[] = [];
    await this.#inTurn(async () => {
      const settings = this.#deps.settings();
      const state = this.#state();
      const now = this.#deps.now();
      if (!settings.enabled) {
        const off = tell({ folders: "", schedules: [], problems: [], asked: [], pauses: [] }, [], state.told, this.#around(settings, now), words);
        if (off.told["*"] !== state.told["*"]) {
          state.told = { ...off.told };
          this.#save(state);
        }
        lines = off.lines;
        return;
      }
      if (!await this.#load(settings, state)) return;
      for (const trigger of this.#parsed.triggers) state.records[key(trigger.name)] ??= { since: now, fired: 0 };
      const listing = this.#listing(state, now);
      const around = this.#around(settings, now);
      const made = Object.fromEntries(listing.schedules.map(({ schedule }) => [key(schedule.name), `${schedule.file}: ${inWords(this.#deps.texts(), schedule)}`]));
      const reads: News[] = listing.schedules.flatMap(({ schedule }) => {
        const was = state.made[key(schedule.name)];
        return was === made[key(schedule.name)] ? [] : [{ about: "read" as const, name: schedule.name, fresh: was === undefined }];
      });
      const told = tell(listing, [...reads, ...(this.#deps.askedNews?.() ?? [])], state.told, around, words);
      state.told = { ...told.told };
      state.made = made;
      this.#save(state);
      lines = told.lines;
    });
    return lines;
  }

  #around(settings: TriggerSettings, now: number): Around {
    return { ...(this.#deps.around?.() ?? NOTHING_AROUND), now, wakesOn: settings.enabled, dormant: this.#deps.dormant() };
  }

  #dueAt(trigger: Trigger, known: Omit<TriggerRecord, "fired">): number | undefined {
    const { when } = trigger;
    if (when.kind === "every" || when.kind === "at") return scheduledAt(when, known.since, this.#deps.timeZone);
    if (when.kind === "follows" || when.event === "status_changed") return known.pending === true ? known.since : undefined;
    const last = this.#deps.lastUserAt?.();
    return last === undefined || known.quietFor === last ? undefined : last + when.afterMs;
  }

  #times(trigger: Trigger, known: Omit<TriggerRecord, "fired">): { due: number; cooled: number } | undefined {
    const due = this.#dueAt(trigger, known);
    if (due === undefined) return undefined;
    return { due, cooled: known.lastFiredAt === undefined ? due : Math.max(due, known.lastFiredAt + trigger.cooldownMs) };
  }

  #nextAt(trigger: Trigger, known: TriggerRecord): number | undefined {
    const times = this.#times(trigger, known);
    return times === undefined ? undefined : nextFiring(trigger, times.cooled, this.#deps.timeZone);
  }

  #next(trigger: Trigger, known: Omit<TriggerRecord, "fired">): Pick<Kept, "nextAt" | "held"> {
    const times = this.#times(trigger, known);
    if (times === undefined) return {};
    const nextAt = nextFiring(trigger, times.cooled, this.#deps.timeZone) ?? times.cooled;
    return { nextAt, ...(nextAt > times.cooled ? { held: "hours" as const } : times.cooled > times.due ? { held: "cooldown" as const } : {}) };
  }

  #kept(trigger: Trigger, known: Omit<TriggerRecord, "fired">, now: number): Kept {
    const unread = this.#parsed.unread.get(key(trigger.name));
    return {
      ...this.#next(trigger, known),
      ...(trigger.wakes && lastWoke(known) !== undefined ? { lastWokeAt: lastWoke(known) } : {}),
      ...(known.checkedAt === undefined ? {} : { lastRanAt: known.checkedAt }),
      ...(trigger.wakes || known.printed === undefined ? {} : { printed: known.printed }),
      ...(known.problem === undefined ? {} : { checkFailing: { since: known.failingSince ?? known.checkedAt ?? now, how: known.problem.replace(/^it /u, "") } }),
      ...(known.wakeFailed === undefined ? {} : { wakeFailed: known.wakeFailed }),
      ...(unread === undefined ? {} : { unread: { why: unread.why, ...(unread.folder === undefined ? {} : { folder: unread.folder }) } }),
    };
  }

  #listing(state: TriggerState, now: number): Listing {
    return {
      folders: this.#deps.folders?.() ?? "your workspace",
      schedules: this.#parsed.triggers.map((trigger) => ({ schedule: trigger.schedule, kept: this.#kept(trigger, state.records[key(trigger.name)] ?? { since: now }, now) })),
      problems: this.#parsed.unusable,
      asked: this.#deps.asked?.() ?? [],
      pauses: state.pauses,
    };
  }

  async #oneAtATime(work: () => Promise<void>): Promise<void> {
    const tick = this.#ticking.then(work);
    this.#ticking = tick.catch((error: unknown) => {
      shoreLog.error(`shore: schedules at ${this.#deps.characterDir} failed: ${String(error)}`);
    });
    await this.#ticking;
  }

  async #inTurn(work: () => Promise<void>): Promise<void> {
    const turn = this.#turn.then(work);
    this.#turn = turn.catch((error: unknown) => {
      shoreLog.error(`shore: schedules at ${this.#deps.characterDir} failed: ${String(error)}`);
    });
    await this.#turn;
  }

  async #load(settings: TriggerSettings, state: TriggerState): Promise<boolean> {
    let found: Scan;
    try {
      found = await this.#deps.scan({ holders: state.holders, last: state.last });
    } catch (error) {
      shoreLog.warn(`shore: could not look for schedules at ${this.#deps.characterDir}: ${String(error)}`);
      return false;
    }
    const moves = renamed(state.marks, found.schedules, found.holders);
    for (const [was, is] of moves) {
      const now = key(is.name);
      const known = state.records[was];
      if (known !== undefined) state.records[now] = known;
      if (state.told[`s:${was}`] !== undefined) state.told[`s:${now}`] = state.told[`s:${was}`] ?? "";
      if (state.made[was] !== undefined) state.made[now] = state.made[was] ?? "";
      state.pauses = state.pauses.map((each) => key(each.name) === was ? { ...each, name: is.name, file: is.file } : each);
      await this.#deps.renamed?.(was, is.name).catch((error: unknown) => {
        shoreLog.warn(`shore: could not move the scheduled conversation of "${was}" to "${is.name}": ${String(error)}`);
      });
    }
    const movedFrom = new Map([...moves].map(([was, is]) => [key(is.name), was]));
    for (const schedule of found.schedules) {
      const before = state.last[movedFrom.get(key(schedule.name)) ?? key(schedule.name)];
      if (before === undefined) continue;
      const from = schedulePromptFiles({ file: before.file, files: Array.isArray(before.files) ? before.files : [] });
      const to = schedulePromptFiles(schedule);
      if (from.join("\n") === to.join("\n")) continue;
      await this.#deps.filesMoved?.(schedule.name, from, to).catch((error: unknown) => {
        shoreLog.warn(`shore: could not move the prompt files of the threads answering "${schedule.name}": ${String(error)}`);
      });
    }
    state.holders = found.holders;
    state.marks = Object.fromEntries(found.schedules.map((each) => [key(each.name), markOf(each)]));
    state.last = Object.fromEntries(found.schedules.map((each) => [key(each.name), each]));
    this.#parsed = schedulesOf(this.#deps.texts(), found, settings);
    state.pauses = keptPauses(found.schedules, state.pauses, this.#deps.now());
    return true;
  }

  #state(): TriggerState {
    try {
      const parsed = JSON.parse(readDocument(join(this.#deps.characterDir, TRIGGER_STATE)) ?? "{}") as Record<string, unknown>;
      const records = Object.entries((parsed["records"] ?? {}) as Record<string, unknown>).flatMap(([name, raw]) => {
        const known = record(raw);
        return known === undefined ? [] : [[key(name), known] as const];
      });
      const pauses = (Array.isArray(parsed["pauses"]) ? parsed["pauses"] : []).flatMap((raw) => pause(raw) ?? []);
      return { records: Object.fromEntries(records), holders: strings(parsed["holders"]), last: lastRead(parsed["last"]), pauses, told: strings(parsed["told"]), made: strings(parsed["made"]), marks: strings(parsed["marks"]) };
    } catch (error) {
      shoreLog.error(`shore: could not read schedule state at ${this.#deps.characterDir}: ${String(error)}`);
      return { records: {}, holders: {}, last: {}, pauses: [], told: {}, made: {}, marks: {} };
    }
  }

  #save(state: TriggerState): void {
    writeDocument(join(this.#deps.characterDir, TRIGGER_STATE), JSON.stringify(state));
  }

  #came(trigger: Trigger, seen: string[] | undefined, outcome: CheckOutcome, known: TriggerRecord, settings: TriggerSettings, state: TriggerState): TriggerFiring | undefined {
    const id = key(trigger.name);
    const now = this.#deps.now();
    const { problem: _before, failingSince, ...before } = known;
    const sound: TriggerRecord = seen === undefined ? before : { ...before, checkedAt: now };
    if (outcome.kind === "failed") {
      state.records[id] = { ...sound, problem: outcome.problem, failingSince: failingSince ?? now };
      return undefined;
    }
    const printed = trigger.wakes ? {} : { printed: outcome.kind === "fired" ? outcome.output : "" };
    state.records[id] = { ...(seen === undefined ? sound : { ...sound, statusesSeen: seen }), ...printed };
    if (outcome.kind === "quiet") return undefined;
    state.records[id] = { ...state.records[id] ?? sound, fired: sound.fired + 1, lastFiredAt: now };
    if (!trigger.wakes) {
      this.#letFollow(state, [trigger.name]);
      return undefined;
    }
    return {
      name: trigger.name, reason: trigger.reason ?? "", at: now, file: trigger.file,
      ...(outcome.output === "" ? {} : { printed: outcome.output }),
      ...(trigger.files.length === 0 ? {} : { files: trigger.files }),
      ...(trigger.limitMs === undefined ? {} : { limitMs: Math.min(trigger.limitMs, settings.maxWakeLimitMs) }),
    };
  }
}
