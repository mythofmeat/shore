import { shoreLog } from "../log.ts";
import { resolveDisplayName } from "../config/app.ts";
import type { LoadedConfig } from "../config/loader.ts";
import { afterRinging, changeReminders, dueReminders, goesOffAgain, readReminders, wakeBegun, wakeFailed, wakePaused, type ReminderRecord, type ReminderWaking } from "../engine/reminders.ts";
import { formatWallClock } from "../engine/wall_clock.ts";
import { readProjects } from "../engine/projects.ts";
import type { ModelledThread, NewThread, ThreadRecord } from "../engine/threads.ts";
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
  paused: (character: string, thread: ModelledThread) => Promise<string | undefined>;
  wake: (character: string, thread: string, text: string, limitMs: number, again: boolean) => Promise<WakeEnd>;
  failed: (character: string, thread: string, why: string) => void;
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
  const at = Date.parse(iso ?? "");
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

type WakeResult = Exclude<WakeEnd, { kind: "out_of_time" }>;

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
    const due = () => dueReminders(readReminders(config.dirs.data, character), now);
    for (const { id } of due()) {
      const reminder = due().find((each) => each.id === id);
      if (reminder === undefined) continue;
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
      await this.#wakeUnlessPaused(ringing, reminder.waking, now);
      return;
    }
    const checked = await this.#check(config, character, reminder);
    const failed = checked?.kind === "failed" ? checked.problem : undefined;
    const output = checked?.kind === "printed" ? checked.output : undefined;
    if (checked?.kind === "quiet" || (failed !== undefined && goesOffAgain(reminder))) {
      await this.#moveOn(ringing, now, failed);
      return;
    }
    const rang = new Date(now).toISOString();
    await this.#wakeUnlessPaused(ringing, { rang, tries: 0, ...(output === undefined ? {} : { output }), ...(failed === undefined ? {} : { check_failed: failed }) }, now);
  }

  async #wakeUnlessPaused(ringing: Ringing, waking: ReminderWaking, now: number): Promise<void> {
    const { character, config, reminder } = ringing;
    const kept = this.#deps.threads(character).find((record) => record.id === waking.thread && record.archived === undefined);
    const why = await this.#pausedFor(ringing, kept);
    if (why === undefined) {
      if (goesOffAgain(reminder) && waking.thread === undefined) await this.#wakeOnce(ringing, waking, now);
      else await this.#tryWaking(ringing, waking, kept, now);
      return;
    }
    if (why === waking.paused) return;
    await changeReminders(config.dirs.data, character, (index) => ({ index: wakePaused(index, reminder.id, waking, why).index, value: undefined }));
    this.#deps.changed(character);
    shoreLog.info(`shore: reminder ${String(reminder.id)} for ${character} waits, since wakes are paused: ${why}`);
  }

  async #pausedFor(ringing: Ringing, kept: ThreadRecord | undefined): Promise<string | undefined> {
    const { character } = ringing;
    if (kept !== undefined && await this.#deps.standing(character, kept.id) === "answered") return undefined;
    return await this.#deps.paused(character, kept ?? { project: this.#project(ringing)?.id });
  }

  async #moveOn({ character, config, reminder }: Ringing, now: number, failed?: string): Promise<boolean> {
    const there = await changeReminders(config.dirs.data, character, (index) => ({
      index: afterRinging(index, reminder.id, now, this.#zone(), failed), value: index.reminders.some((each) => each.id === reminder.id),
    }));
    this.#deps.changed(character);
    return there;
  }

  async #wakeOnce(ringing: Ringing, { paused: _paused, ...waited }: ReminderWaking, now: number): Promise<void> {
    if (!await this.#moveOn(ringing, now)) return;
    const waking = { ...waited, rang: new Date(now).toISOString() };
    const thread = this.#freshThread(ringing);
    await this.#open(ringing, thread, waking.rang);
    const end = await this.#wake(ringing, thread, this.#openerOf(ringing, waking, now), false);
    if (end.kind === "failed") shoreLog.error(`shore: reminder ${String(ringing.reminder.id)} for ${ringing.character} failed: ${end.problem}`);
  }

  async #tryWaking(ringing: Ringing, begun: ReminderWaking, kept: ThreadRecord | undefined, now: number): Promise<void> {
    const { character, config, reminder } = ringing;
    const data = config.dirs.data;
    const thread = kept?.id ?? this.#freshThread(ringing);
    const tries = begun.tries + 1;
    const held = await changeReminders(data, character, (index) => {
      const next = wakeBegun(index, reminder.id, { ...begun, thread, tries }, now);
      return { index: next.index, value: next.reminder };
    });
    if (held === undefined) return;
    this.#deps.changed(character);
    let end: WakeResult;
    try {
      end = await this.#wakeIn(ringing, begun, thread, kept, now);
    } catch (error) {
      end = { kind: "failed", problem: describeError(error) };
    }
    if (end.kind === "over") {
      await changeReminders(data, character, (index) => ({ index: afterRinging(index, reminder.id, now, this.#zone()), value: undefined }));
      if (goesOffAgain(reminder)) this.#deps.changed(character);
      return;
    }
    const problem = cut(Texts.of(config), end.problem.trim(), CHECK_ERROR_CHARS);
    if (tries >= MAX_WAKE_RETRIES || SAFEGUARD_BLOCK.test(problem)) {
      await this.#moveOn(ringing, now, problem);
      shoreLog.error(`shore: reminder ${String(reminder.id)} for ${character} failed ${String(tries)} times (${problem}); stopping retries`);
      return;
    }
    const again = await changeReminders(data, character, (index) => {
      const next = wakeFailed(index, reminder.id, problem, (this.#deps.now ?? Date.now)());
      return { index: next.index, value: next.reminder };
    });
    this.#deps.changed(character);
    shoreLog.error(`shore: reminder ${String(reminder.id)} for ${character} failed: ${problem}${again === undefined ? "" : `; retrying at ${again.at}`}`);
  }

  async #wakeIn(ringing: Ringing, waking: ReminderWaking, thread: string, kept: ThreadRecord | undefined, now: number): Promise<WakeResult> {
    const { character, config, reminder } = ringing;
    const opener = this.#openerOf(ringing, waking, now);
    if (kept === undefined) await this.#open(ringing, thread, waking.rang);
    const told = kept === undefined || kept.quiet === true ? undefined : await this.#deps.wrote(character, thread);
    const standing = kept === undefined ? "unopened" : await this.#deps.ready(character, thread, opener);
    if (standing === "answered") {
      await this.#passOn(character, thread, told);
      return { kind: "over" };
    }
    const texts = Texts.of(config);
    const text = standing === "cut_off"
      ? texts.always("reminder_wake_again", { id: String(reminder.id), now: formatWallClock(texts, this.#time(now), this.#zone()), problem: waking.failed?.text })
      : standing === "unopened" ? opener : "";
    return await this.#wake(ringing, thread, text, waking.tries > 0, told);
  }

  #zone(): string {
    return this.#deps.zone?.() ?? hostZone();
  }

  #time(rung: number): number {
    return Math.max(rung, (this.#deps.now ?? Date.now)());
  }

  #project({ character, config, reminder }: Ringing): { id: string; name: string } | undefined {
    return reminder.project === undefined ? undefined : readProjects(config.dirs.data, character).projects.find((each) => each.id === reminder.project && each.archived === undefined);
  }

  #freshThread({ character, reminder }: Ringing): string {
    return threadIdFromText(reminder.note, this.#deps.threads(character).map((record) => record.id));
  }

  #openerOf(ringing: Ringing, waking: ReminderWaking, now: number): string {
    const { config, reminder } = ringing;
    return wakeOpener(Texts.of(config), reminder, {
      now: Date.parse(waking.rang), output: waking.output, failed: waking.check_failed,
      late: waking.tries === 0 && waking.paused === undefined ? undefined : { now: this.#time(now), problem: waking.paused ?? waking.failed?.text },
      zone: this.#zone(), user: resolveDisplayName(config.app.chat, this.#deps.env), project: this.#project(ringing)?.name,
    });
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

  async #wake({ character, config }: Ringing, thread: string, text: string, again: boolean, told?: string): Promise<WakeResult> {
    let end: WakeEnd;
    try {
      end = await this.#deps.wake(character, thread, text, config.app.wakes.time_limit.asMillis(), again);
    } finally {
      await this.#passOn(character, thread, told);
    }
    if (end.kind !== "out_of_time") return end;
    const reached = await this.#deps.standing(character, thread);
    if (reached !== "unopened" && reached !== "unanswered") return { kind: "over" };
    if (!again) this.#deps.failed(character, thread, OUT_OF_TIME);
    return { kind: "failed", problem: OUT_OF_TIME };
  }

  async #passOn(character: string, thread: string, told: string | undefined): Promise<void> {
    const wrote = await this.#deps.wrote(character, thread);
    const added = told !== undefined && wrote?.startsWith(told) === true ? wrote.slice(told.length).trim() : wrote;
    if (added === undefined || added === "") return;
    await this.#deps.notice(character, thread, added);
    this.#deps.changed(character, thread);
  }
}
