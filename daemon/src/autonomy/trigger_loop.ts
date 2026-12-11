import { join } from "node:path";

import { shoreLog } from "../log.ts";
import { readDocument, writeDocument } from "../storage/documents.ts";
import type { AskedWake, Words } from "./asked_list.ts";
import type { AskedNews } from "./asked_wakes.ts";
import type { TriggerFiring } from "./runner.ts";
import { inWords } from "./schedule_file.ts";
import { keptPauses, markOf, renamed, type Pause, type Problem, type Scan } from "./schedule_scan.ts";
import { standing, tell, type Around, type Kept, type Listing, type News } from "./schedule_status.ts";
import type { CheckOutcome } from "./trigger_check.ts";
import { coolingDown, inItsHours, nextFiring, scheduledAt, type ParsedTriggers, type Trigger } from "./triggers.ts";

const TRIGGER_STATE = "triggers.json";

export interface TriggerRecord {
  since: number;
  fired: number;
  lastFiredAt?: number;
  checkedAt?: number;
  problem?: string;
  failingSince?: number;
  wakeFailed?: { since: number; at: number; error: string };
  statusesSeen?: string[];
}

interface TriggerState {
  records: Record<string, TriggerRecord>;
  holders: Record<string, string>;
  pauses: Pause[];
  /** What the character was last told about each schedule, so nothing is told twice. */
  told: Record<string, string>;
  /** What Shore made of each schedule when the character was last told, by name. */
  made: Record<string, string>;
  /** Everything a schedule's file says but its name and place, by name, as of the last look: how a renamed file is known again. */
  marks: Record<string, string>;
}

export interface TriggerSettings {
  enabled: boolean;
  checks: boolean;
  wakeCooldownMs: number;
  checkLimitMs: number;
  maxWakeLimitMs: number;
  off: readonly string[];
}

export interface TriggerLoopDeps {
  characterDir: string;
  timeZone: string;
  now(): number;
  settings(): TriggerSettings;
  dormant(): boolean;
  statuses(): string[];
  scan(holders: Readonly<Record<string, string>>): Promise<Scan>;
  runCheck(trigger: Trigger, limitMs: number, statusesSeen: readonly string[] | undefined): Promise<CheckOutcome>;
  wake(firing: TriggerFiring): void;
  /** What is true around the schedules right now, apart from the time and the settings. */
  around?(): Pick<Around, "home" | "stopped" | "running" | "thread" | "budget">;
  folders?(): string;
  asked?(): readonly AskedWake[];
  /** What she has yet to be told about wakes she asked for. Asking takes it, so it is told once. */
  askedNews?(): AskedNews[];
  /** The record of changes. It is given the files of every look before anything is done with them. */
  seen?(files: Scan["files"], found: string | undefined): Promise<void>;
}

export interface TriggerView {
  trigger: Trigger;
  off: boolean;
  problem: string | undefined;
  fired: number;
  lastFiredAt: number | undefined;
  checkedAt: number | undefined;
  nextAt: number | undefined;
}

export interface TriggersView {
  enabled: boolean;
  triggers: TriggerView[];
  problems: string[];
  asked: readonly AskedWake[];
  listed?: { listing: Listing; around: Around } | undefined;
}

const key = (name: string): string => name.toLowerCase();

function record(raw: unknown): TriggerRecord | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { since, fired, lastFiredAt, checkedAt, problem, failingSince, wakeFailed, statusesSeen } = raw as Record<string, unknown>;
  if (typeof since !== "number" || typeof fired !== "number") return undefined;
  const failed = failure(wakeFailed);
  return {
    since,
    fired,
    ...(typeof lastFiredAt === "number" ? { lastFiredAt } : {}),
    ...(typeof checkedAt === "number" ? { checkedAt } : {}),
    ...(typeof problem === "string" ? { problem } : {}),
    ...(typeof failingSince === "number" ? { failingSince } : {}),
    ...(failed === undefined ? {} : { wakeFailed: failed }),
    ...(Array.isArray(statusesSeen) ? { statusesSeen: statusesSeen.filter((name) => typeof name === "string") } : {}),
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

function strings(raw: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries((raw ?? {}) as Record<string, unknown>).flatMap(([name, value]) => typeof value === "string" ? [[name, value] as const] : []));
}

interface Looked extends ParsedTriggers {
  /** What can't run, each with its file, for the list and for what the character is told. */
  unusable: Problem[];
}

// What a look at the files gives the clock: the schedules that can run, and a line for each that can't.
export function schedulesOf(found: Scan, settings: Pick<TriggerSettings, "checks" | "wakeCooldownMs">): Looked {
  const parsed: Looked = {
    triggers: [],
    problems: [...found.folders.map((each) => each.problem), ...found.problems.map((each) => `\`${each.file}\`: ${each.problem}`)],
    unusable: [...found.folders, ...found.problems],
  };
  for (const each of found.schedules) {
    if (each.check !== undefined && !settings.checks) {
      const problem = "Its `check` can't run, because you don't have the bash tool.";
      parsed.problems.push(`\`${each.file}\`: ${problem}`);
      parsed.unusable.push({ file: each.file, name: each.name, problem });
      continue;
    }
    parsed.triggers.push({
      name: each.name, file: each.file, folder: each.folder, schedule: each, when: each.when, wakes: each.wakes,
      reason: each.text === "" ? undefined : each.text, check: each.check,
      cooldownMs: each.cooldownMs ?? (each.wakes ? settings.wakeCooldownMs : 0),
      between: each.between, thread: each.thread, limitMs: each.limitMs,
    });
  }
  return parsed;
}

const NOTHING_AROUND: Pick<Around, "home" | "stopped" | "running" | "thread" | "budget"> = { home: "main", stopped: false, thread: () => "open", budget: () => undefined };

/** A schedule whose time has come and whose check is yet to run. */
interface Due {
  trigger: Trigger;
  known: TriggerRecord;
  settings: TriggerSettings;
}

export class CharacterTriggers {
  readonly #deps: TriggerLoopDeps;
  #parsed: Looked = { triggers: [], problems: [], unusable: [] };
  #turn: Promise<void> = Promise.resolve();
  #checks: Promise<void> = Promise.resolve();
  #wasOff = false;
  /** The user's switch was off at the last look, or kept a look from being made: what changed meanwhile isn't put down to what runs when it is found. */
  #unseen = false;
  // A look at her files failed, and none has worked since.
  #missed = false;
  /** One look at a time, so that what is read first is recorded first. */
  #looking: Promise<unknown> = Promise.resolve();

  constructor(deps: TriggerLoopDeps) {
    this.#deps = deps;
  }

  // One look by the clock. What Shore keeps is in hand only while it is read and written: a check runs with nothing held,
  // so a slow one keeps no message, no list and no pause waiting.
  async tick(): Promise<void> {
    await this.#oneAtATime(async () => {
      let names: string[] = [];
      let backOn = false;
      await this.#inTurn(async () => {
        const settings = this.#deps.settings();
        if (!this.#on(settings)) {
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
      let index = 0;
      while (index < names.length) {
        let due: Due | undefined;
        await this.#inTurn(async () => {
          const settings = this.#deps.settings();
          const state = this.#state();
          for (; index < names.length && due === undefined; index += 1) {
            // The schedule as the newest look has it. One that is gone since this look began is passed by.
            const trigger = this.#parsed.triggers.find((each) => key(each.name) === names[index]);
            if (trigger === undefined) continue;
            const now = this.#deps.now();
            const known = state.records[key(trigger.name)] ?? { since: now, fired: 0 };
            state.records[key(trigger.name)] = known;
            // Not due yet, or due behind its cooldown: the time stays due.
            if (now < scheduledAt(trigger.when, known.since, this.#deps.timeZone) || coolingDown(trigger.cooldownMs, known.lastFiredAt, now)) continue;
            const each = standing(trigger.schedule, this.#kept(trigger, known, now), state.pauses, this.#around(settings, now));
            // Behind a wake, or with Shore stopped: the time stays due, and comes once the wake is over.
            if (each.is === "behind" || each.is === "running" || each.is === "stopped") continue;
            // Its time has come. Paused, dormant, with its thread away, under a budget, outside its hours,
            // or come due while the user's switch was off, the time is passed over.
            const next: TriggerRecord = { ...known, since: now };
            state.records[key(trigger.name)] = next;
            if (each.is !== "next" || backOn || !inItsHours(trigger.between, now, this.#deps.timeZone)) continue;
            // Without a check there is nothing to wait for, and it fires here and now.
            if (trigger.check === undefined) this.#came(trigger, { outcome: { kind: "fired", output: "" } }, next, settings, state);
            else due = { trigger, known: next, settings };
          }
          this.#save(state);
        });
        if (due === undefined) break;
        const { trigger, known, settings } = due;
        const checked = { seen: this.#deps.statuses(), outcome: await this.#deps.runCheck(trigger, settings.checkLimitMs, known.statusesSeen) };
        await this.#inTurn(async () => {
          const state = this.#state();
          this.#came(trigger, checked, state.records[key(trigger.name)] ?? known, settings, state);
          this.#save(state);
        });
      }
    });
  }

  async view(): Promise<Omit<TriggersView, "asked">> {
    const settings = this.#deps.settings();
    const state = this.#state();
    const loaded = await this.#load(settings, state);
    const now = this.#deps.now();
    return {
      enabled: settings.enabled,
      problems: this.#parsed.problems,
      listed: loaded ? { listing: this.#listing(state, now), around: this.#around(settings, now) } : undefined,
      triggers: this.#parsed.triggers.map((trigger) => {
        const known = state.records[key(trigger.name)];
        return {
          trigger,
          off: false,
          problem: known?.problem,
          fired: known?.fired ?? 0,
          lastFiredAt: known?.lastFiredAt,
          checkedAt: known?.checkedAt,
          nextAt: known === undefined ? undefined : this.#nextAt(trigger, known),
        };
      }),
    };
  }

  async times(): Promise<ReadonlyMap<string, string> | undefined> {
    if (!await this.#load(this.#deps.settings(), this.#state())) return undefined;
    return new Map(this.#parsed.triggers.map((each) => [each.name, JSON.stringify(each.when)]));
  }

  // The user's pause: for a schedule's name and for its file, until they resume it or until a time.
  async pause(name: string, until?: number): Promise<Pause | undefined> {
    let made: Pause | undefined;
    await this.#inTurn(async () => {
      const state = this.#state();
      if (!await this.#load(this.#deps.settings(), state)) return;
      const found = this.#parsed.triggers.find((each) => key(each.name) === key(name));
      if (found === undefined) return;
      made = { name: found.name, file: found.file, ...(until === undefined ? {} : { until }) };
      state.pauses = [...state.pauses.filter((each) => key(each.name) !== key(found.name) && each.file !== found.file), made];
      this.#save(state);
    });
    return made;
  }

  async resume(name: string): Promise<boolean> {
    let lifted = false;
    await this.#inTurn(async () => {
      const state = this.#state();
      await this.#load(this.#deps.settings(), state);
      const file = this.#parsed.triggers.find((each) => key(each.name) === key(name))?.file;
      const kept = state.pauses.filter((each) => key(each.name) !== key(name) && each.file !== file);
      lifted = kept.length < state.pauses.length;
      state.pauses = kept;
      this.#save(state);
    });
    return lifted;
  }

  // A wake is over. One that failed is kept with its schedule until a later wake of it works; failures one after another count from the first.
  async wakeEnded(names: readonly string[], failed: string | undefined): Promise<void> {
    await this.#inTurn(async () => {
      const state = this.#state();
      const now = this.#deps.now();
      for (const name of names) {
        const known = state.records[key(name)];
        if (known === undefined) continue;
        const { wakeFailed: before, ...sound } = known;
        state.records[key(name)] = failed === undefined ? sound : { ...sound, wakeFailed: { since: before?.since ?? now, at: now, error: failed } };
      }
      this.#save(state);
    });
  }

  // The end of a reply or of a wake: one more look, so that what it changed is recorded while it still counts as running.
  // Only the files are read, and nothing is done with them here, so this waits for no check and for no wake.
  async look(): Promise<void> {
    const settings = this.#deps.settings();
    // After a look that failed, looking is left to the clock and the list until one works: a folder that hangs holds up one reply, not every one.
    if (!this.#on(settings) || this.#missed) return;
    await this.#looked(settings, this.#state().holders).catch((error: unknown) => {
      shoreLog.warn(`shore: could not look for schedules at ${this.#deps.characterDir}: ${String(error)}`);
    });
  }

  // `shore self wake --run`: what sets off one wake of a schedule now. Its check is run for what it prints, and the wake starts
  // either way. Nothing of the schedule's own record changes: its times, its cooldown and its count stay as they were.
  async firingOf(name: string): Promise<TriggerFiring | undefined> {
    let firing: TriggerFiring | undefined;
    await this.#oneAtATime(async () => {
      const settings = this.#deps.settings();
      let trigger: Trigger | undefined;
      let statusesSeen: readonly string[] | undefined;
      await this.#inTurn(async () => {
        const state = this.#state();
        if (!await this.#load(settings, state)) return;
        trigger = this.#parsed.triggers.find((each) => key(each.name) === key(name));
        statusesSeen = trigger === undefined ? undefined : state.records[key(trigger.name)]?.statusesSeen;
      });
      if (trigger === undefined || !trigger.wakes) return;
      const outcome = trigger.check === undefined ? undefined : await this.#deps.runCheck(trigger, settings.checkLimitMs, statusesSeen);
      firing = {
        name: trigger.name, reason: trigger.reason ?? "", at: this.#deps.now(), file: trigger.file,
        ...(outcome?.kind === "fired" && outcome.output !== "" ? { printed: outcome.output } : {}),
        ...(trigger.thread === undefined ? {} : { thread: trigger.thread }),
        ...(trigger.limitMs === undefined ? {} : { limitMs: Math.min(trigger.limitMs, settings.maxWakeLimitMs) }),
      };
    });
    return firing;
  }

  // The lines for the top of the user's next message. What they say is remembered, so each is told once.
  async news(words: Words): Promise<string[]> {
    let lines: string[] = [];
    await this.#inTurn(async () => {
      const settings = this.#deps.settings();
      const state = this.#state();
      const now = this.#deps.now();
      if (!this.#on(settings)) {
        // With the user's switch off nothing is looked at. She is told once that it went off, if it was on when she was last told.
        const off = tell({ folders: "", schedules: [], problems: [], asked: [], pauses: [] }, [], state.told, this.#around(settings, now), words);
        if (off.told["*"] !== state.told["*"]) {
          state.told = { ...off.told };
          this.#save(state);
        }
        lines = off.lines;
        return;
      }
      // Her message doesn't wait for a folder that failed a moment ago. She is told when a look has worked again.
      if (this.#missed || !await this.#load(settings, state)) return;
      // A schedule that has just been read gets its record here, so the time she is told is the time the clock keeps.
      for (const trigger of this.#parsed.triggers) state.records[key(trigger.name)] ??= { since: now, fired: 0 };
      const listing = this.#listing(state, now);
      const around = this.#around(settings, now);
      const made = Object.fromEntries(listing.schedules.map(({ schedule }) => [key(schedule.name), `${schedule.file}: ${inWords(schedule, around.home)}`]));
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

  #nextAt(trigger: Trigger, known: TriggerRecord): number | undefined {
    const due = scheduledAt(trigger.when, known.since, this.#deps.timeZone);
    const cooled = known.lastFiredAt === undefined ? due : Math.max(due, known.lastFiredAt + trigger.cooldownMs);
    return nextFiring(trigger, cooled, this.#deps.timeZone);
  }

  #kept(trigger: Trigger, known: TriggerRecord, now: number): Kept {
    const due = scheduledAt(trigger.when, known.since, this.#deps.timeZone);
    const cooled = known.lastFiredAt === undefined ? due : Math.max(due, known.lastFiredAt + trigger.cooldownMs);
    const nextAt = nextFiring(trigger, cooled, this.#deps.timeZone) ?? cooled;
    return {
      nextAt,
      ...(nextAt > cooled ? { held: "hours" as const } : cooled > due ? { held: "cooldown" as const } : {}),
      ...(trigger.wakes && known.lastFiredAt !== undefined ? { lastWokeAt: known.lastFiredAt } : {}),
      ...(known.checkedAt === undefined ? {} : { lastRanAt: known.checkedAt }),
      ...(known.problem === undefined ? {} : { checkFailing: { since: known.failingSince ?? known.checkedAt ?? now, how: known.problem.replace(/^it /u, "") } }),
      ...(known.wakeFailed === undefined ? {} : { wakeFailed: known.wakeFailed }),
    };
  }

  #listing(state: TriggerState, now: number): Listing {
    return {
      folders: this.#deps.folders?.() ?? "your workspace",
      schedules: this.#parsed.triggers.map((trigger) => ({ schedule: trigger.schedule, kept: this.#kept(trigger, state.records[key(trigger.name)] ?? { since: now, fired: 0 }, now) })),
      problems: this.#parsed.unusable,
      asked: this.#deps.asked?.() ?? [],
      pauses: state.pauses,
    };
  }

  // One check at a time: the clock's looks and `--run` take turns here, apart from the turn in which what Shore keeps is read and written.
  async #oneAtATime(work: () => Promise<void>): Promise<void> {
    const turn = this.#checks.then(work);
    this.#checks = turn.catch((error: unknown) => {
      shoreLog.error(`shore: schedules at ${this.#deps.characterDir} failed: ${String(error)}`);
    });
    await this.#checks;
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
      found = await this.#looked(settings, state.holders);
    } catch (error) {
      shoreLog.warn(`shore: could not look for schedules at ${this.#deps.characterDir}: ${String(error)}`);
      return false;
    }
    for (const [was, is] of renamed(state.marks, found.schedules, found.holders)) {
      const now = key(is.name);
      const known = state.records[was];
      if (known !== undefined) state.records[now] = known;
      if (state.told[`s:${was}`] !== undefined) state.told[`s:${now}`] = state.told[`s:${was}`] ?? "";
      if (state.made[was] !== undefined) state.made[now] = state.made[was] ?? "";
      state.pauses = state.pauses.map((each) => key(each.name) === was ? { ...each, name: is.name, file: is.file } : each);
    }
    state.holders = found.holders;
    state.marks = Object.fromEntries(found.schedules.map((each) => [key(each.name), markOf(each)]));
    this.#parsed = schedulesOf(found, settings);
    state.pauses = keptPauses(found.schedules, state.pauses, this.#deps.now());
    return true;
  }

  // With the user's switch off, the clock, a message and the end of a turn look at nothing. What changes meanwhile is found later.
  #on(settings: TriggerSettings): boolean {
    if (!settings.enabled) this.#unseen = true;
    return settings.enabled;
  }

  // One look at her files. The record of changes is given what was read before the look is over, so nothing a caller
  // does with it comes first.
  async #looked(settings: TriggerSettings, holders: TriggerState["holders"]): Promise<Scan> {
    const look = this.#looking.then(async () => {
      let found: Scan;
      try {
        found = await this.#deps.scan(holders);
      } catch (error) {
        this.#missed = true;
        throw error;
      }
      // What is found after a look was missed can't be put down to whatever is running now.
      const why = !settings.enabled ? "while her wakes were off" : this.#unseen ? "after her wakes had been off" : this.#missed ? "after a look at her files failed" : undefined;
      this.#unseen = !settings.enabled;
      this.#missed = false;
      await this.#deps.seen?.(found.files, why);
      return found;
    });
    this.#looking = look.catch(() => undefined);
    return await look;
  }

  #state(): TriggerState {
    try {
      const parsed = JSON.parse(readDocument(join(this.#deps.characterDir, TRIGGER_STATE)) ?? "{}") as Record<string, unknown>;
      const records = Object.entries((parsed["records"] ?? {}) as Record<string, unknown>).flatMap(([name, raw]) => {
        const known = record(raw);
        return known === undefined ? [] : [[key(name), known] as const];
      });
      const pauses = (Array.isArray(parsed["pauses"]) ? parsed["pauses"] : []).flatMap((raw) => pause(raw) ?? []);
      return { records: Object.fromEntries(records), holders: strings(parsed["holders"]), pauses, told: strings(parsed["told"]), made: strings(parsed["made"]), marks: strings(parsed["marks"]) };
    } catch (error) {
      shoreLog.error(`shore: could not read schedule state at ${this.#deps.characterDir}: ${String(error)}`);
      return { records: {}, holders: {}, pauses: [], told: {}, made: {}, marks: {} };
    }
  }

  #save(state: TriggerState): void {
    writeDocument(join(this.#deps.characterDir, TRIGGER_STATE), JSON.stringify(state));
  }

  // What came of a schedule's time: its check failed, stayed quiet, or it fires. `seen` is there when a check ran.
  #came(trigger: Trigger, { seen, outcome }: { seen?: string[]; outcome: CheckOutcome }, known: TriggerRecord, settings: TriggerSettings, state: TriggerState): void {
    const id = key(trigger.name);
    const now = this.#deps.now();
    const { problem: _before, failingSince, ...before } = known;
    const sound: TriggerRecord = seen === undefined ? before : { ...before, checkedAt: now };
    if (outcome.kind === "failed") {
      state.records[id] = { ...sound, problem: outcome.problem, failingSince: failingSince ?? now };
      return;
    }
    state.records[id] = seen === undefined ? sound : { ...sound, statusesSeen: seen };
    if (outcome.kind === "quiet") return;
    state.records[id] = { ...state.records[id] ?? sound, fired: sound.fired + 1, lastFiredAt: now };
    if (!trigger.wakes) return;
    this.#deps.wake({
      name: trigger.name, reason: trigger.reason ?? "", at: now, file: trigger.file,
      ...(outcome.output === "" ? {} : { printed: outcome.output }),
      ...(trigger.thread === undefined ? {} : { thread: trigger.thread }),
      ...(trigger.limitMs === undefined ? {} : { limitMs: Math.min(trigger.limitMs, settings.maxWakeLimitMs) }),
    });
  }
}
