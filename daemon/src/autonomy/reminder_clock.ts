import { shoreLog } from "../log.ts";
import { resolveDisplayName } from "../config/app.ts";
import type { LoadedConfig } from "../config/loader.ts";
import { afterRinging, changeReminders, dueReminders, goesOffAgain, readReminders, wakeBegun, wakeFailed, type ReminderRecord, type ReminderWaking } from "../engine/reminders.ts";
import { formatWallClock } from "../engine/wall_clock.ts";
import { readProjects } from "../engine/projects.ts";
import type { NewThread, ThreadRecord } from "../engine/threads.ts";
import type { WakeEnd, WakeStanding } from "../engine/wake_standing.ts";
import { hostZone } from "../ledger/zoned.ts";
import { describeError } from "../llm/errors.ts";
import { characterWorkspace, type CharacterWorkspace } from "../tools/character_workspace.ts";
import { Texts } from "../texts/texts.ts";
import { threadIdFromText } from "../util/thread_names.ts";
import { CHECK_ERROR_CHARS, cut, runReminderCheck, type CheckOutcome } from "./reminder_check.ts";

export interface ReminderClockDeps {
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

function wallClockOf(texts: Texts, iso: string | undefined, zone: string): string | undefined {
  if (iso === undefined) return undefined;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? iso : formatWallClock(texts, at, zone);
}

export function wakeOpener(texts: Texts, reminder: ReminderRecord, extra: WakeOpening): string {
  return texts.always("reminder_wake", {
    id: String(reminder.id),
    now: formatWallClock(texts, extra.now, extra.zone),
    set: wallClockOf(texts, reminder.created_at, extra.zone),
    from: reminder.created_in,
    every: reminder.every,
    changed: wallClockOf(texts, reminder.changed_at, extra.zone),
    by_user: reminder.changed_by === "user" ? "yes" : undefined,
    late: extra.late === undefined ? undefined : formatWallClock(texts, extra.late.now, extra.zone),
    problem: extra.late?.problem,
    check: reminder.check,
    failed: extra.failed,
    note: reminder.note,
    output: extra.output,
    project: extra.project,
    user: extra.user,
  });
}

interface Ringing {
  character: string;
  config: LoadedConfig;
  reminder: ReminderRecord;
}

const OUT_OF_TIME = "Timed out before the character responded";
const MAX_WAKE_RETRIES = 5;
const SAFEGUARD_BLOCK = /safeguards flagged this message/i;

export class ReminderClock {
  readonly #deps: ReminderClockDeps;

  constructor(deps: ReminderClockDeps) {
    this.#deps = deps;
  }

  async ring(character: string, now: number): Promise<void> {
    const config = this.#deps.config(character);
    if (!config.app.wakes.enabled) return;
    const data = config.dirs.data;
    for (const reminder of dueReminders(readReminders(data, character), now)) {
      try {
        await this.#ringOne(character, config, reminder, now);
      } catch (error) {
        shoreLog.error(`shore: reminder ${String(reminder.id)} for ${character} failed: ${String(error)}`);
      }
    }
  }

  async #check(config: LoadedConfig, character: string, reminder: ReminderRecord): Promise<CheckOutcome | undefined> {
    if (reminder.check === undefined) return undefined;
    const workspace = (this.#deps.workspace ?? characterWorkspace)(config, character);
    return await runReminderCheck({ workspace, character, reminder: reminder.id, cwd: reminder.cwd, command: reminder.check });
  }

  async #ringOne(character: string, config: LoadedConfig, reminder: ReminderRecord, now: number): Promise<void> {
    const ringing = { character, config, reminder };
    if (reminder.waking !== undefined) {
      await this.#tryWaking(ringing, reminder.waking, now);
      return;
    }
    const checked = await this.#check(config, character, reminder);
    const failed = checked?.kind === "failed" ? checked.problem : undefined;
    const output = checked?.kind === "printed" ? checked.output : undefined;
    const rang = new Date(now).toISOString();
    if (!goesOffAgain(reminder) && checked?.kind !== "quiet") {
      await this.#tryWaking(ringing, { rang, tries: 0, ...(output === undefined ? {} : { output }), ...(failed === undefined ? {} : { check_failed: failed }) }, now);
      return;
    }
    await changeReminders(config.dirs.data, character, (index) => ({ index: afterRinging(index, reminder.id, now, this.#zone(), failed), value: undefined }));
    this.#deps.changed(character);
    if (checked !== undefined && checked.kind !== "printed") return;
    const thread = this.#freshThread(ringing);
    await this.#open(ringing, thread, rang);
    await this.#wake(ringing, thread, this.#opener(ringing, { now, output }), false);
  }

  async #tryWaking(ringing: Ringing, begun: Omit<ReminderWaking, "thread"> & { thread?: string }, now: number): Promise<void> {
    const { character, config, reminder } = ringing;
    const data = config.dirs.data;
    const kept = this.#deps.threads(character).find((record) => record.id === begun.thread && record.archived === undefined);
    const waking: ReminderWaking = { ...begun, thread: kept?.id ?? this.#freshThread(ringing), tries: begun.tries + 1 };
    const held = await changeReminders(data, character, (index) => {
      const next = wakeBegun(index, reminder.id, waking, now);
      return { index: next.index, value: next.reminder };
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
      await changeReminders(data, character, (index) => ({ index: afterRinging(index, reminder.id, now, this.#zone()), value: undefined }));
      return;
    }
    const problem = cut(Texts.of(config), end.kind === "failed" ? end.problem.trim() : OUT_OF_TIME, CHECK_ERROR_CHARS);
    if (waking.tries >= MAX_WAKE_RETRIES || SAFEGUARD_BLOCK.test(problem)) {
      await changeReminders(data, character, (index) => ({ index: afterRinging(index, reminder.id, now, this.#zone(), problem), value: undefined }));
      this.#deps.changed(character);
      shoreLog.error(`shore: reminder ${String(reminder.id)} for ${character} failed ${String(waking.tries)} times (${problem}); stopping retries`);
      return;
    }
    const again = await changeReminders(data, character, (index) => {
      const next = wakeFailed(index, reminder.id, problem, (this.#deps.now ?? Date.now)());
      return { index: next.index, value: next.reminder };
    });
    this.#deps.changed(character);
    shoreLog.error(`shore: reminder ${String(reminder.id)} for ${character} failed: ${problem}${again === undefined ? "" : `; retrying at ${again.at}`}`);
  }

  async #wakeIn(ringing: Ringing, waking: ReminderWaking, kept: ThreadRecord | undefined, now: number): Promise<WakeEnd> {
    const { character, config, reminder } = ringing;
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
      ? texts.always("reminder_wake_again", { id: String(reminder.id), now: formatWallClock(texts, now, this.#zone()), problem: waking.failed?.text })
      : standing === "unopened" ? opener : "";
    const end = await this.#wake(ringing, thread, text, waking.tries > 1, told);
    if (end.kind !== "out_of_time") return end;
    const reached = await this.#deps.standing(character, thread);
    return reached === "unopened" || reached === "unanswered" ? end : { kind: "over" };
  }

  #zone(): string {
    return this.#deps.zone?.() ?? hostZone();
  }

  #project({ character, config, reminder }: Ringing): { id: string; name: string } | undefined {
    return reminder.project === undefined ? undefined : readProjects(config.dirs.data, character).projects.find((each) => each.id === reminder.project && each.archived === undefined);
  }

  #freshThread({ character, reminder }: Ringing): string {
    return threadIdFromText(reminder.note, this.#deps.threads(character).map((record) => record.id));
  }

  #opener(ringing: Ringing, extra: Pick<WakeOpening, "now" | "output" | "failed" | "late">): string {
    const { config, reminder } = ringing;
    return wakeOpener(Texts.of(config), reminder, { ...extra, zone: this.#zone(), user: resolveDisplayName(config.app.chat, this.#deps.env), project: this.#project(ringing)?.name });
  }

  async #open(ringing: Ringing, thread: string, at: string): Promise<void> {
    const { character, reminder } = ringing;
    const project = this.#project(ringing);
    await this.#deps.createThread(character, thread, {
      auto_label: true,
      created_by: "character",
      ...(project === undefined ? {} : { project: project.id }),
      wake: { reminder: reminder.id, note: reminder.note, at, set: reminder.created_at, ...(reminder.every === undefined ? {} : { every: reminder.every }), ...(reminder.created_in === undefined ? {} : { from: reminder.created_in }) },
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
