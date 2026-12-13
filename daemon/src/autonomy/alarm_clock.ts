import { shoreLog } from "../log.ts";
import { resolveDisplayName } from "../config/app.ts";
import type { LoadedConfig } from "../config/loader.ts";
import { afterRinging, changeAlarms, dueAlarms, readAlarms, type AlarmRecord } from "../engine/alarms.ts";
import { formatWallClock } from "../engine/wall_clock.ts";
import { readProjects } from "../engine/projects.ts";
import type { NewThread, ThreadRecord } from "../engine/threads.ts";
import { hostZone } from "../ledger/zoned.ts";
import { characterWorkspace, type CharacterWorkspace } from "../tools/character_workspace.ts";
import { Texts } from "../texts/texts.ts";
import { threadIdFromText } from "../util/thread_names.ts";
import { runAlarmCheck, type CheckOutcome } from "./alarm_check.ts";

export interface AlarmClockDeps {
  config: (character: string) => LoadedConfig;
  threads: (character: string) => readonly ThreadRecord[];
  createThread: (character: string, id: string, options: NewThread) => Promise<void>;
  wake: (character: string, thread: string, text: string, limitMs: number) => Promise<void>;
  wrote: (character: string, thread: string) => Promise<string | undefined>;
  notice: (character: string, thread: string, wrote: string) => Promise<void>;
  changed: (character: string, thread?: string) => void;
  workspace?: (config: LoadedConfig, character: string) => CharacterWorkspace;
  env?: NodeJS.ProcessEnv | undefined;
  zone?: () => string;
}

export function wakeOpener(texts: Texts, alarm: AlarmRecord, extra: { now: number; zone: string; user: string; project?: string | undefined; output?: string | undefined }): string {
  const created = Date.parse(alarm.created_at);
  return texts.always("alarm_wake", {
    id: String(alarm.id),
    now: formatWallClock(texts, extra.now, extra.zone),
    set: Number.isNaN(created) ? alarm.created_at : formatWallClock(texts, created, extra.zone),
    from: alarm.created_in,
    every: alarm.every,
    note: alarm.note,
    output: extra.output,
    project: extra.project,
    user: extra.user,
  });
}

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
    const data = config.dirs.data;
    const zone = this.#deps.zone?.() ?? hostZone();
    const checked = await this.#check(config, character, alarm);
    const failed = checked?.kind === "failed" ? checked.problem : undefined;
    await changeAlarms(data, character, (index) => ({ index: afterRinging(index, alarm.id, now, zone, failed), value: undefined }));
    this.#deps.changed(character);
    if (checked !== undefined && checked.kind !== "printed") return;
    const project = alarm.project === undefined ? undefined : readProjects(data, character).projects.find((each) => each.id === alarm.project && each.archived === undefined);
    const thread = threadIdFromText(alarm.note, this.#deps.threads(character).map((record) => record.id));
    const at = new Date(now).toISOString();
    await this.#deps.createThread(character, thread, {
      auto_label: true,
      created_by: "character",
      ...(project === undefined ? {} : { project: project.id }),
      wake: { alarm: alarm.id, note: alarm.note, at, set: alarm.created_at, ...(alarm.every === undefined ? {} : { every: alarm.every }), ...(alarm.created_in === undefined ? {} : { from: alarm.created_in }) },
    });
    this.#deps.changed(character, thread);
    const texts = Texts.of(config);
    const text = wakeOpener(texts, alarm, {
      now,
      zone,
      user: resolveDisplayName(config.app.chat, this.#deps.env),
      project: project?.name,
      output: checked?.kind === "printed" ? checked.output : undefined,
    });
    try {
      await this.#deps.wake(character, thread, text, config.app.wakes.time_limit.asMillis());
    } finally {
      const wrote = await this.#deps.wrote(character, thread);
      if (wrote !== undefined) {
        await this.#deps.notice(character, thread, wrote);
        this.#deps.changed(character, thread);
      }
    }
  }
}
