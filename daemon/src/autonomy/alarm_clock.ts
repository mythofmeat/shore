import { shoreLog } from "../log.ts";
import { resolveDisplayName } from "../config/app.ts";
import type { LoadedConfig } from "../config/loader.ts";
import { afterRinging, changeAlarms, dueAlarms, goesOffAgain, readAlarms, wakeBegun, wakeFailed, type AlarmRecord, type AlarmWaking } from "../engine/alarms.ts";
import { formatWallClock } from "../engine/wall_clock.ts";
import { readProjects } from "../engine/projects.ts";
import type { NewThread, ThreadRecord } from "../engine/threads.ts";
import type { WakeEnd, WakeStanding } from "../engine/wake_standing.ts";
import { hostZone } from "../ledger/zoned.ts";
import { describeError } from "../llm/errors.ts";
import { characterWorkspace, type CharacterWorkspace } from "../tools/character_workspace.ts";
import { Texts } from "../texts/texts.ts";
import { threadIdFromText } from "../util/thread_names.ts";
import { CHECK_ERROR_CHARS, cut, runAlarmCheck, type CheckOutcome } from "./alarm_check.ts";

export interface AlarmClockDeps {
  config: (character: string) => LoadedConfig;
  threads: (character: string) => readonly ThreadRecord[];
  createThread: (character: string, id: string, options: NewThread) => Promise<void>;
  wake: (character: string, thread: string, text: string, limitMs: number, again: boolean) => Promise<WakeEnd>;
  ready: (character: string, thread: string, opener: string) => Promise<WakeStanding>;
  standing: (character: string, thread: string) => Promise<WakeStanding>;
  wrote: (character: string, thread: string) => Promise<string | undefined>;
  notice: (character: string, thread: string, wrote: string) => Promise<void>;
  changed: (character: string, thread?: string) => void;
  workspace?: (config: LoadedConfig, character: string) => CharacterWorkspace;
  env?: NodeJS.ProcessEnv | undefined;
  zone?: () => string;
  now?: () => number;
}

export interface WakeOpening {
  now: number;
  zone: string;
  user: string;
  project?: string | undefined;
  output?: string | undefined;
  failed?: string | undefined;
  late?: { now: number; problem: string | undefined } | undefined;
}

export function wakeOpener(texts: Texts, alarm: AlarmRecord, extra: WakeOpening): string {
  const created = Date.parse(alarm.created_at);
  return texts.always("alarm_wake", {
    id: String(alarm.id),
    now: formatWallClock(texts, extra.now, extra.zone),
    set: Number.isNaN(created) ? alarm.created_at : formatWallClock(texts, created, extra.zone),
    from: alarm.created_in,
    every: alarm.every,
    late: extra.late === undefined ? undefined : formatWallClock(texts, extra.late.now, extra.zone),
    problem: extra.late?.problem,
    check: alarm.check,
    failed: extra.failed,
    note: alarm.note,
    output: extra.output,
    project: extra.project,
    user: extra.user,
  });
}

interface Ringing {
  character: string;
  config: LoadedConfig;
  alarm: AlarmRecord;
}

const OUT_OF_TIME = "it ran out of time before the character had done anything";

export class AlarmClock {
  readonly #deps: AlarmClockDeps;

  constructor(deps: AlarmClockDeps) {
    this.#deps = deps;
  }

  async ring(character: string, now: number): Promise<void> {
    const config = this.#deps.config(character);
    if (!config.app.wakes.enabled) return;
    const data = config.dirs.data;
    for (const alarm of dueAlarms(readAlarms(data, character), now)) {
      try {
        await this.#ringOne(character, config, alarm, now);
      } catch (error) {
        shoreLog.error(`shore: alarm ${String(alarm.id)} for ${character} failed: ${String(error)}`);
      }
    }
  }

  async #check(config: LoadedConfig, character: string, alarm: AlarmRecord): Promise<CheckOutcome | undefined> {
    if (alarm.check === undefined) return undefined;
    const workspace = (this.#deps.workspace ?? characterWorkspace)(config, character);
    return await runAlarmCheck({ workspace, character, alarm: alarm.id, cwd: alarm.cwd, command: alarm.check });
  }

  async #ringOne(character: string, config: LoadedConfig, alarm: AlarmRecord, now: number): Promise<void> {
    const ringing = { character, config, alarm };
    if (alarm.waking !== undefined) {
      await this.#tryWaking(ringing, alarm.waking, now);
      return;
    }
    const checked = await this.#check(config, character, alarm);
    const failed = checked?.kind === "failed" ? checked.problem : undefined;
    const output = checked?.kind === "printed" ? checked.output : undefined;
    const rang = new Date(now).toISOString();
    if (!goesOffAgain(alarm) && checked?.kind !== "quiet") {
      await this.#tryWaking(ringing, { rang, tries: 0, ...(output === undefined ? {} : { output }), ...(failed === undefined ? {} : { check_failed: failed }) }, now);
      return;
    }
    await changeAlarms(config.dirs.data, character, (index) => ({ index: afterRinging(index, alarm.id, now, this.#zone(), failed), value: undefined }));
    this.#deps.changed(character);
    if (checked !== undefined && checked.kind !== "printed") return;
    const thread = this.#freshThread(ringing);
    await this.#open(ringing, thread, rang);
    await this.#wake(ringing, thread, this.#opener(ringing, { now, output }), false);
  }

  async #tryWaking(ringing: Ringing, begun: Omit<AlarmWaking, "thread"> & { thread?: string }, now: number): Promise<void> {
    const { character, config, alarm } = ringing;
    const data = config.dirs.data;
    const kept = this.#deps.threads(character).find((record) => record.id === begun.thread && record.archived === undefined);
    const waking: AlarmWaking = { ...begun, thread: kept?.id ?? this.#freshThread(ringing), tries: begun.tries + 1 };
    const held = await changeAlarms(data, character, (index) => {
      const next = wakeBegun(index, alarm.id, waking, now);
      return { index: next.index, value: next.alarm };
    });
    if (held === undefined) return;
    this.#deps.changed(character);
    let end: WakeEnd;
    try {
      end = await this.#wakeIn(ringing, waking, kept, now);
    } catch (error) {
      end = { kind: "failed", problem: describeError(error) };
    }
    if (end.kind === "over") {
      await changeAlarms(data, character, (index) => ({ index: afterRinging(index, alarm.id, now, this.#zone()), value: undefined }));
      return;
    }
    const problem = cut(Texts.of(config), end.kind === "failed" ? end.problem.trim() : OUT_OF_TIME, CHECK_ERROR_CHARS);
    const again = await changeAlarms(data, character, (index) => {
      const next = wakeFailed(index, alarm.id, problem, (this.#deps.now ?? Date.now)());
      return { index: next.index, value: next.alarm };
    });
    this.#deps.changed(character);
    shoreLog.error(`shore: alarm ${String(alarm.id)} for ${character} failed: ${problem}${again === undefined ? "" : `; trying again at ${again.at}`}`);
  }

  async #wakeIn(ringing: Ringing, waking: AlarmWaking, kept: ThreadRecord | undefined, now: number): Promise<WakeEnd> {
    const { character, config, alarm } = ringing;
    const { thread } = waking;
    const late = waking.tries === 1 ? undefined : { now, problem: waking.failed?.text };
    const opener = this.#opener(ringing, { now: Date.parse(waking.rang), output: waking.output, failed: waking.check_failed, late });
    if (kept === undefined) await this.#open(ringing, thread, waking.rang);
    const told = kept === undefined || kept.quiet === true ? undefined : await this.#deps.wrote(character, thread);
    const standing = kept === undefined ? "unopened" : await this.#deps.ready(character, thread, opener);
    if (standing === "answered") {
      await this.#passOn(character, thread, told);
      return { kind: "over" };
    }
    const texts = Texts.of(config);
    const text = standing === "cut_off"
      ? texts.always("alarm_wake_again", { id: String(alarm.id), now: formatWallClock(texts, now, this.#zone()), problem: waking.failed?.text })
      : standing === "unopened" ? opener : "";
    const end = await this.#wake(ringing, thread, text, waking.tries > 1, told);
    if (end.kind !== "out_of_time") return end;
    const reached = await this.#deps.standing(character, thread);
    return reached === "unopened" || reached === "unanswered" ? end : { kind: "over" };
  }

  #zone(): string {
    return this.#deps.zone?.() ?? hostZone();
  }

  #project({ character, config, alarm }: Ringing): { id: string; name: string } | undefined {
    return alarm.project === undefined ? undefined : readProjects(config.dirs.data, character).projects.find((each) => each.id === alarm.project && each.archived === undefined);
  }

  #freshThread({ character, alarm }: Ringing): string {
    return threadIdFromText(alarm.note, this.#deps.threads(character).map((record) => record.id));
  }

  #opener(ringing: Ringing, extra: Pick<WakeOpening, "now" | "output" | "failed" | "late">): string {
    const { config, alarm } = ringing;
    return wakeOpener(Texts.of(config), alarm, { ...extra, zone: this.#zone(), user: resolveDisplayName(config.app.chat, this.#deps.env), project: this.#project(ringing)?.name });
  }

  async #open(ringing: Ringing, thread: string, at: string): Promise<void> {
    const { character, alarm } = ringing;
    const project = this.#project(ringing);
    await this.#deps.createThread(character, thread, {
      auto_label: true,
      created_by: "character",
      ...(project === undefined ? {} : { project: project.id }),
      wake: { alarm: alarm.id, note: alarm.note, at, set: alarm.created_at, ...(alarm.every === undefined ? {} : { every: alarm.every }), ...(alarm.created_in === undefined ? {} : { from: alarm.created_in }) },
    });
    this.#deps.changed(character, thread);
  }

  async #wake({ character, config }: Ringing, thread: string, text: string, again: boolean, told?: string): Promise<WakeEnd> {
    try {
      return await this.#deps.wake(character, thread, text, config.app.wakes.time_limit.asMillis(), again);
    } finally {
      await this.#passOn(character, thread, told);
    }
  }

  async #passOn(character: string, thread: string, told: string | undefined): Promise<void> {
    const wrote = await this.#deps.wrote(character, thread);
    const added = told !== undefined && wrote?.startsWith(told) === true ? wrote.slice(told.length).trim() : wrote;
    if (added === undefined || added === "") return;
    await this.#deps.notice(character, thread, added);
    this.#deps.changed(character, thread);
  }
}
