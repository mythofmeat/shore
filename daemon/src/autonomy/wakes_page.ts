import type { AskedWakeShown, LinePart, PastWakeShown, RunningWakeShown, ScheduleProblemShown, ScheduleShown, ScheduleState, WakeSetOffShown, WakesView } from "../protocol/operations.ts";
import { schedulePromptFiles } from "./schedule_files.ts";
import { addressed, type Addressed, type AskedWake, type Words } from "./asked_list.ts";
import { setOffBy, type RunningWake } from "./runner.ts";
import { inWords, runsInWords, type Schedule } from "./schedule_file.ts";
import type { Texts } from "../texts/texts.ts";
import { paused, problemInWords, type Problem } from "./schedule_scan.ts";
import { away, standing, statusLine, unreadInWords, type Around, type Kept, type Listing, type Standing } from "./schedule_status.ts";
import type { PastWake, WakeSetOff } from "./wake_log.ts";

const iso = (instant: number): string => new Date(instant).toISOString();


export function inParts(write: (clock: (instant: number) => string) => string): LinePart[] {
  const mark = `\u0000${crypto.randomUUID()}\u0000`;
  return write((instant) => `${mark}${iso(instant)}${mark}`).split(mark).flatMap((piece, index): LinePart[] => {
    if (index % 2 === 1) return [{ at: piece }];
    return piece === "" ? [] : [{ text: piece }];
  });
}

export function shownState(each: Standing, kept: Kept): ScheduleState {
  switch (each.is) {
    case "running": return "running";
    case "off": return "off";
    case "paused": return "paused";
    case "next": return kept.checkFailing !== undefined || kept.wakeFailed !== undefined ? "failing" : "next";
    case "stopped":
    case "dormant":
    case "thread":
    case "budget":
    case "unread":
    case "behind": return "waiting";
  }
}

export function cantRun(texts: Texts, schedule: Schedule, kept: Kept, around: Around, her: Addressed): string | undefined {
  if (!schedule.wakes) return `It never wakes ${her.you}, so there is no wake of it to run.`;
  if (around.stopped) return "Shore is stopped.";
  if (!around.wakesOn) return `${her.your} wakes are switched off.`;
  if (kept.unread !== undefined) return `${unreadInWords(texts, kept.unread, her)}.`;
  const thread = around.feed(schedule.name);
  const state = thread === undefined ? "open" : around.thread(thread);
  if (thread !== undefined && state !== "open") return `${away(texts, thread, state, her.youHave).replace(/^i/u, "I")}.`;
  const budget = around.budget(schedule);
  return budget === undefined ? undefined : `The budget "${budget.name}" is used up.`;
}

function scheduleShown(texts: Texts, schedule: Schedule, kept: Kept, listing: Listing, around: Around, her: string): ScheduleShown {
  const each = standing(schedule, kept, listing.pauses, around);
  const pause = paused(schedule, listing.pauses, around.now);
  const refused = cantRun(texts, schedule, kept, around, addressed({ her }));
  const feed = schedule.wakes ? around.feed(schedule.name) : undefined;
  return {
    name: schedule.name,
    file: schedule.file,
    when: runsInWords(texts, schedule, "you"),
    does: inWords(texts, schedule, her, "you"),
    wakes: schedule.wakes,
    ...(feed === undefined ? {} : { thread: feed }),
    status: inParts((clock) => statusLine(schedule, kept, each, userWords(texts, her, clock))),
    state: shownState(each, kept),
    paused: pause !== undefined,
    ...(pause?.until === undefined ? {} : { paused_until: iso(pause.until) }),
    text: schedule.text,
    prompt_files: schedule.wakes ? schedulePromptFiles(schedule) : [],
    ...(refused === undefined ? {} : { cant_run: refused }),
    ...(kept.printed === undefined ? {} : { last_printed: kept.printed }),
  };
}

export function userWords(texts: Texts, her: string, clock: Words["clock"]): Pick<Words, "texts" | "user" | "her" | "clock"> {
  return { texts, user: "you", her, clock };
}

function problemShown(texts: Texts, each: Problem, her: Addressed): ScheduleProblemShown {
  return { file: each.file, problem: each.made === undefined ? each.problem : problemInWords(texts, each.made, her), folder: each.folder === true };
}

function askedShown(wake: AskedWake, sealed: boolean): AskedWakeShown {
  const about = { number: wake.number, asked_at: iso(wake.askedAt), ...(wake.at === undefined ? {} : { at: iso(wake.at) }) };
  if (sealed) return { ...about, sealed: true };
  return { ...about, sealed: false, thread: wake.thread, from: wake.from, ...(wake.schedule === undefined ? { text: wake.text } : { schedule: wake.schedule }) };
}

function setOffShown(setOff: WakeSetOff): WakeSetOffShown {
  return {
    schedules: setOff.schedules,
    ...(setOff.asked === undefined ? {} : { asked: setOff.asked }),
    ...(setOff.asked_from === undefined ? {} : { asked_from: setOff.asked_from }),
    by_hand: setOff.by_hand === true,
  };
}

const NOTHING_SAID: WakeSetOffShown = { schedules: [], by_hand: false };

function runningShown(wake: RunningWake, sealed: boolean): RunningWakeShown {
  const about = { since: iso(wake.startedAt), stopping: wake.stopping === true };
  if (sealed) return { ...about, sealed: true, set_off: NOTHING_SAID };
  return { ...about, sealed: false, thread: wake.thread, set_off: setOffShown(setOffBy(wake.thread, wake.firings ?? [])) };
}

function pastShown(wake: PastWake, sealed: boolean): PastWakeShown {
  const about = { at: wake.at, started_at: wake.startedAt, ended_at: wake.endedAt, ended: wake.ended };
  if (sealed) return { ...about, sealed: true, tool_calls: 0, tools: [], sent: wake.sent.map(() => "") };
  return {
    ...about,
    sealed: false,
    thread: wake.thread,
    ...(wake.setOff === undefined ? { woken: wake.woken } : { set_off: setOffShown(wake.setOff) }),
    tool_calls: wake.toolCalls,
    tools: wake.tools,
    sent: wake.sent,
    ...(wake.why === undefined ? {} : { why: wake.why }),
  };
}

export interface PageFacts {
  texts: Texts;
  character: string;
  listing: Listing;
  around: Around;
  folders: string;
  running: RunningWake | undefined;
  recent: readonly PastWake[];
  wakesLeft: number;
  sealed(thread: string): boolean;
}

export function wakesPage(facts: PageFacts): WakesView {
  const { listing, around } = facts;
  const her = addressed({ her: facts.character });
  const schedules = listing.schedules.map(({ schedule, kept }) => scheduleShown(facts.texts, schedule, kept, listing, around, facts.character));
  const problems = listing.problems.map((each) => problemShown(facts.texts, each, her));
  return {
    character: facts.character,
    home: around.home,
    wakes_on: around.wakesOn,
    stopped: around.stopped,
    dormant: around.dormant,
    wakes_left: facts.wakesLeft,
    folders: facts.folders,
    attention: schedules.some((each) => each.state === "failing") || problems.length > 0,
    running: facts.running === undefined ? null : runningShown(facts.running, facts.sealed(facts.running.thread)),
    schedules,
    problems,
    asked: listing.asked.map((wake) => askedShown(wake, facts.sealed(wake.thread))),
    recent: facts.recent.map((wake) => pastShown(wake, facts.sealed(wake.thread))),
  };
}
