import { join } from "node:path";

import { shoreLog } from "../log.ts";
import { readDocument, writeDocument } from "../storage/documents.ts";
import type { TriggerFiring } from "./runner.ts";
import type { Scan } from "./schedule_scan.ts";
import type { CheckOutcome } from "./trigger_check.ts";
import { coolingDown, inItsHours, nextFiring, scheduledAt, type ParsedTriggers, type Trigger } from "./triggers.ts";

const TRIGGER_STATE = "triggers.json";

export interface TriggerRecord {
  since: number;
  fired: number;
  lastFiredAt?: number;
  checkedAt?: number;
  problem?: string;
  statusesSeen?: string[];
}

interface TriggerState {
  records: Record<string, TriggerRecord>;
  holders: Record<string, string>;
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
  asked: readonly TriggerFiring[];
}

const key = (name: string): string => name.toLowerCase();

function record(raw: unknown): TriggerRecord | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { since, fired, lastFiredAt, checkedAt, problem, statusesSeen } = raw as Record<string, unknown>;
  if (typeof since !== "number" || typeof fired !== "number") return undefined;
  return {
    since,
    fired,
    ...(typeof lastFiredAt === "number" ? { lastFiredAt } : {}),
    ...(typeof checkedAt === "number" ? { checkedAt } : {}),
    ...(typeof problem === "string" ? { problem } : {}),
    ...(Array.isArray(statusesSeen) ? { statusesSeen: statusesSeen.filter((name) => typeof name === "string") } : {}),
  };
}

// What a look at the files gives the clock: the schedules that can run, and a line for each that can't.
export function schedulesOf(found: Scan, settings: Pick<TriggerSettings, "checks" | "wakeCooldownMs">): ParsedTriggers {
  const parsed: ParsedTriggers = { triggers: [], problems: [...found.folders.map((each) => each.problem), ...found.problems.map((each) => `\`${each.file}\`: ${each.problem}`)] };
  for (const each of found.schedules) {
    if (each.check !== undefined && !settings.checks) {
      parsed.problems.push(`\`${each.file}\`: Its \`check\` can't run, because you don't have the bash tool.`);
      continue;
    }
    parsed.triggers.push({
      name: each.name, file: each.file, folder: each.folder, when: each.when, wakes: each.wakes,
      reason: each.text === "" ? undefined : each.text, check: each.check,
      cooldownMs: each.cooldownMs ?? (each.wakes ? settings.wakeCooldownMs : 0),
      between: each.between, thread: each.thread, limitMs: each.limitMs,
    });
  }
  return parsed;
}

export class CharacterTriggers {
  readonly #deps: TriggerLoopDeps;
  #parsed: ParsedTriggers = { triggers: [], problems: [] };
  #turn: Promise<void> = Promise.resolve();

  constructor(deps: TriggerLoopDeps) {
    this.#deps = deps;
  }

  async tick(): Promise<void> {
    await this.#inTurn(async () => {
      const settings = this.#deps.settings();
      if (!settings.enabled) return;
      const resting = this.#deps.dormant();
      const state = this.#state();
      if (!await this.#load(settings, state)) return;
      state.records = Object.fromEntries(Object.entries(state.records).filter(([name]) => name in state.holders));
      for (const trigger of this.#parsed.triggers) {
        if (settings.off.includes(trigger.name)) continue;
        const now = this.#deps.now();
        const known = state.records[key(trigger.name)] ?? { since: now, fired: 0 };
        state.records[key(trigger.name)] = known;
        if (now < scheduledAt(trigger.when, known.since, this.#deps.timeZone) || coolingDown(trigger.cooldownMs, known.lastFiredAt, now)) continue;
        const next: TriggerRecord = { ...known, since: now };
        state.records[key(trigger.name)] = next;
        if (!resting && inItsHours(trigger.between, now, this.#deps.timeZone)) await this.#run(trigger, next, settings, state);
      }
      this.#save(state);
    });
  }

  async view(): Promise<Omit<TriggersView, "asked">> {
    const settings = this.#deps.settings();
    const state = this.#state();
    await this.#load(settings, state);
    return {
      enabled: settings.enabled,
      problems: this.#parsed.problems,
      triggers: this.#parsed.triggers.map((trigger) => {
        const known = state.records[key(trigger.name)];
        const due = known === undefined ? undefined : scheduledAt(trigger.when, known.since, this.#deps.timeZone);
        const cooled = known?.lastFiredAt === undefined ? undefined : known.lastFiredAt + trigger.cooldownMs;
        return {
          trigger,
          off: settings.off.includes(trigger.name),
          problem: known?.problem,
          fired: known?.fired ?? 0,
          lastFiredAt: known?.lastFiredAt,
          checkedAt: known?.checkedAt,
          nextAt: due === undefined ? undefined : nextFiring(trigger, Math.max(due, cooled ?? due), this.#deps.timeZone),
        };
      }),
    };
  }

  async times(): Promise<ReadonlyMap<string, string> | undefined> {
    if (!await this.#load(this.#deps.settings(), this.#state())) return undefined;
    return new Map(this.#parsed.triggers.map((each) => [each.name, JSON.stringify(each.when)]));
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
      found = await this.#deps.scan(state.holders);
    } catch (error) {
      shoreLog.warn(`shore: could not look for schedules at ${this.#deps.characterDir}: ${String(error)}`);
      return false;
    }
    state.holders = found.holders;
    this.#parsed = schedulesOf(found, settings);
    return true;
  }

  #state(): TriggerState {
    try {
      const parsed = JSON.parse(readDocument(join(this.#deps.characterDir, TRIGGER_STATE)) ?? "{}") as Record<string, unknown>;
      const records = Object.entries((parsed["records"] ?? {}) as Record<string, unknown>).flatMap(([name, raw]) => {
        const known = record(raw);
        return known === undefined ? [] : [[name, known] as const];
      });
      const holders = Object.entries((parsed["holders"] ?? {}) as Record<string, unknown>).flatMap(([name, file]) => typeof file === "string" ? [[name, file] as const] : []);
      return { records: Object.fromEntries(records), holders: Object.fromEntries(holders) };
    } catch (error) {
      shoreLog.error(`shore: could not read schedule state at ${this.#deps.characterDir}: ${String(error)}`);
      return { records: {}, holders: {} };
    }
  }

  #save(state: TriggerState): void {
    writeDocument(join(this.#deps.characterDir, TRIGGER_STATE), JSON.stringify(state));
  }

  async #run(trigger: Trigger, known: TriggerRecord, settings: TriggerSettings, state: TriggerState): Promise<void> {
    const id = key(trigger.name);
    const seen = trigger.check === undefined ? undefined : this.#deps.statuses();
    const outcome: CheckOutcome = trigger.check === undefined ? { kind: "fired", output: "" } : await this.#deps.runCheck(trigger, settings.checkLimitMs, known.statusesSeen);
    const now = this.#deps.now();
    const { problem: _before, ...before } = known;
    const sound: TriggerRecord = seen === undefined ? before : { ...before, checkedAt: now };
    if (outcome.kind === "failed") {
      state.records[id] = { ...sound, problem: outcome.problem };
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
