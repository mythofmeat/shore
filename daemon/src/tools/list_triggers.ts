import type { AskedWake, Words } from "../autonomy/asked_list.ts";
import { list } from "../autonomy/schedule_status.ts";
import { spanPhrase } from "../autonomy/wake_shape.ts";
import type { TriggersView, TriggerView } from "../autonomy/trigger_loop.ts";
import type { TriggerWhen } from "../autonomy/triggers.ts";
import { ConfigDuration } from "../config/duration.ts";
import { formatWallClock } from "../engine/prompt.ts";
import { hostZone } from "../ledger/zoned.ts";
import { ToolIoError } from "./errors.ts";
import type { Texts } from "../texts/texts.ts";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function length(ms: number): string {
  return ConfigDuration.fromMillis(ms).toString();
}

function clock(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

export interface TriggerVoice {
  wakes: (feed: string) => string;
  neverWakes: string;
}

export function userVoice(character: string): TriggerVoice {
  return {
    wakes: (feed) => `wakes ${character} in the scheduled conversation "${feed}"`,
    neverWakes: `never wakes ${character}`,
  };
}

function whenPhrase(texts: Texts, when: TriggerWhen): string | undefined {
  if (when.kind === "every") return texts.render("schedules_every", { length: length(when.everyMs) });
  if (when.kind === "follows") return texts.render("schedule_does_follows", { name: when.schedule });
  if (when.kind === "event") return texts.render("schedule_does_event", { quiet: when.event === "user_quiet" ? length(when.afterMs) : undefined, user: "you" });
  return texts.render("schedules_at", { every_day: when.weekdays.length === DAYS.length ? "yes" : undefined, days: when.weekdays.map((day) => DAYS[day]).join(", "), time: clock(when.minute) });
}

function checkStatus(texts: Texts, each: TriggerView, timeZone: string): (string | undefined)[] {
  if (each.trigger.check === undefined) return [];
  const at = each.checkedAt === undefined ? undefined : formatWallClock(texts, each.checkedAt, timeZone);
  if (each.problem !== undefined) return [texts.render("schedules_check_failing", { at, problem: each.problem })];
  if (at === undefined) return [texts.render("schedules_check_not_run")];
  return each.checkedAt === each.lastFiredAt ? [] : [texts.render("schedules_checked_quiet", { at })];
}

export type DescribedTrigger = {
  name: string;
  does: string;
  status: string;
};

function joined(parts: readonly (string | undefined)[], between: string): string {
  return parts.filter((part) => part !== undefined && part !== "").join(between);
}

export function describeTrigger(texts: Texts, each: TriggerView, voice: TriggerVoice, timeZone: string): DescribedTrigger {
  const { trigger } = each;
  const parts = [
    whenPhrase(texts, trigger.when),
    trigger.check === undefined ? undefined : texts.render(trigger.wakes ? "schedules_if_prints" : "schedules_runs", { check: trigger.check }),
    trigger.wakes ? voice.wakes(trigger.name) : voice.neverWakes,
    texts.render("schedules_file", { file: trigger.file }),
    trigger.between === undefined ? undefined : texts.render("schedules_between", { from: clock(trigger.between.startMinute), to: clock(trigger.between.endMinute) }),
    trigger.limitMs === undefined ? undefined : texts.render("schedules_limit", { length: length(trigger.limitMs) }),
    trigger.cooldownMs === 0 ? undefined : texts.render("schedules_cooldown", { length: length(trigger.cooldownMs) }),
  ];
  const status = [
    each.nextAt === undefined ? undefined : texts.render("schedules_next", { at: formatWallClock(texts, each.nextAt, timeZone) }),
    each.lastFiredAt === undefined
      ? texts.render("schedules_never_ran")
      : texts.render("schedules_ran", { count: String(each.fired), one: each.fired === 1 ? "yes" : undefined, at: formatWallClock(texts, each.lastFiredAt, timeZone) }),
    ...checkStatus(texts, each, timeZone),
  ];
  return { name: trigger.name, does: joined(parts, ", "), status: joined(status, " · ") };
}

export type DescribedAsk = {
  thread: string;
  does: string;
  status: string;
};

export function describeAsked(texts: Texts, wake: AskedWake, timeZone: string): DescribedAsk {
  return {
    thread: wake.thread,
    does: texts.render("wake_asked_for", { from: wake.from, at: formatWallClock(texts, wake.askedAt, timeZone), reason: wake.text }) ?? "",
    status: texts.render("schedules_starts", { at: wake.at === undefined ? undefined : formatWallClock(texts, wake.at, timeZone) }) ?? "",
  };
}

export function wordsFor(texts: Texts, userName: string, timeZone: string): Words {
  return { texts, user: userName, clock: (instant) => formatWallClock(texts, instant, timeZone), length: (ms) => spanPhrase(texts, ms) };
}

export async function handleListTriggers(texts: Texts, pending: Promise<TriggersView> | undefined, userName: string, timeZone: string = hostZone()): Promise<string> {
  const view = await pending;
  if (view?.listed === undefined) throw new ToolIoError(texts.always("schedules_unavailable"));
  return list(view.listed.listing, view.listed.around, wordsFor(texts, userName, timeZone));
}
