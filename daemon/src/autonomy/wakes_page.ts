// What the Wakes page shows the user: every schedule with the one thing it is doing, the wakes she asked for, the wake that is
// running and the wakes that ran. Each status is the sentence `shore self schedules` gives her, written of her by name, and each
// time in it is left as an instant, which the browser writes in the reader's own zone. Step 5 of the plan.
import type { AskedWakeShown, LinePart, PastWakeShown, RunningWakeShown, ScheduleChange, ScheduleChangesResult, ScheduleProblemShown, ScheduleShown, ScheduleState, WakeSetOffShown, WakesView } from "../protocol/operations.ts";
import { addressed, type Addressed, type AskedWake, type Words } from "./asked_list.ts";
import type { Change, RecordState } from "./change_record.ts";
import { setOffBy, type RunningWake } from "./runner.ts";
import { inWords, type Schedule } from "./schedule_file.ts";
import { paused, problemInWords, type Problem } from "./schedule_scan.ts";
import { away, standing, statusLine, unreadInWords, type Around, type Kept, type Listing, type Standing } from "./schedule_status.ts";
import type { PastWake, WakeSetOff } from "./wake_log.ts";

const iso = (instant: number): string => new Date(instant).toISOString();

/** A line with every time in it as a part of its own. Nothing a schedule holds can be taken for a time: the mark is made anew for each line. */
export function inParts(write: (clock: (instant: number) => string) => string): LinePart[] {
  const mark = `\u0000${crypto.randomUUID()}\u0000`;
  return write((instant) => `${mark}${iso(instant)}${mark}`).split(mark).flatMap((piece, index): LinePart[] => {
    if (index % 2 === 1) return [{ at: piece }];
    return piece === "" ? [] : [{ text: piece }];
  });
}

/** How the page marks a schedule: by what it is doing, and as failing when it would run and its check or its last wake failed. */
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

/** Why the user can't run a schedule once right now, as a sentence. Her being dormant is no reason, and neither is the user's pause. */
export function cantRun(schedule: Schedule, kept: Kept, around: Around, her: Addressed): string | undefined {
  if (!schedule.wakes) return `It never wakes ${her.you}, so there is no wake of it to run.`;
  if (around.stopped) return "Shore is stopped.";
  if (!around.wakesOn) return `${her.your} wakes are switched off.`;
  if (kept.unread !== undefined) return `${unreadInWords(kept.unread, her.your)}.`;
  const thread = schedule.thread ?? around.home;
  const state = around.thread(thread);
  if (state !== "open") return `${away(thread, state, "its", her.youHave).replace(/^i/u, "I")}.`;
  const budget = around.budget(schedule);
  return budget === undefined ? undefined : `The budget "${budget.name}" is used up.`;
}

function scheduleShown(schedule: Schedule, kept: Kept, listing: Listing, around: Around, her: string): ScheduleShown {
  const each = standing(schedule, kept, listing.pauses, around);
  const pause = paused(schedule, listing.pauses, around.now);
  const refused = cantRun(schedule, kept, around, addressed({ her }));
  return {
    name: schedule.name,
    file: schedule.file,
    does: inWords(schedule, around.home, her),
    wakes: schedule.wakes,
    ...(schedule.wakes ? { thread: schedule.thread ?? around.home } : {}),
    status: inParts((clock) => statusLine(schedule, kept, each, userWords(her, clock))),
    state: shownState(each, kept),
    paused: pause !== undefined,
    ...(pause?.until === undefined ? {} : { paused_until: iso(pause.until) }),
    text: schedule.text,
    ...(refused === undefined ? {} : { cant_run: refused }),
  };
}

/** The words of a line the user reads: they are "you", and she is named. */
export function userWords(her: string, clock: Words["clock"]): Pick<Words, "user" | "her" | "clock"> {
  return { user: "you", her, clock };
}

function problemShown(each: Problem, her: Addressed): ScheduleProblemShown {
  return { file: each.file, problem: each.made === undefined ? each.problem : problemInWords(each.made, her), folder: each.folder === true };
}

function askedShown(wake: AskedWake, sealed: boolean): AskedWakeShown {
  const about = { number: wake.number, asked_at: iso(wake.askedAt), ...(wake.at === undefined ? {} : { at: iso(wake.at) }) };
  // Until a sealed thread opens, the user sees that a wake was asked for there and nothing of what it is for.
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
  character: string;
  listing: Listing;
  around: Around;
  /** The folders the user added, as the config names them. */
  folders: string;
  running: RunningWake | undefined;
  recent: readonly PastWake[];
  /** How many more wakes without the user before she goes dormant. */
  wakesLeft: number;
  /** How the record of changes stands, when it could be asked. */
  record: RecordState | undefined;
  sealed(thread: string): boolean;
}

/** Everything on the Wakes page but the record of changes, which is asked for when its tab is opened. */
export function wakesPage(facts: PageFacts): WakesView {
  const { listing, around } = facts;
  const her = addressed({ her: facts.character });
  const schedules = listing.schedules.map(({ schedule, kept }) => scheduleShown(schedule, kept, listing, around, facts.character));
  const problems = listing.problems.map((each) => problemShown(each, her));
  return {
    character: facts.character,
    home: around.home,
    wakes_on: around.wakesOn,
    stopped: around.stopped,
    dormant: around.dormant,
    wakes_left: facts.wakesLeft,
    folders: facts.folders,
    // What the dot beside Wakes in the sidebar is for: something that won't right itself.
    attention: schedules.some((each) => each.state === "failing") || problems.length > 0 || facts.record?.failing !== undefined || facts.record?.touched?.rewritten === true,
    running: facts.running === undefined ? null : runningShown(facts.running, facts.sealed(facts.running.thread)),
    schedules,
    problems,
    asked: listing.asked.map((wake) => askedShown(wake, facts.sealed(wake.thread))),
    recent: facts.recent.map((wake) => pastShown(wake, facts.sealed(wake.thread))),
  };
}

function changeShown(change: Change): ScheduleChange {
  return {
    id: change.id,
    at: iso(change.at),
    what: change.what,
    during: change.during,
    ...(change.found === undefined ? {} : { found: change.found }),
    files: change.files,
    facts: change.facts,
    ...(change.gap === undefined ? {} : { gap: change.gap }),
  };
}

/** The record of changes as its tab shows it: the newest entries, how the record stands, and whether an entry this browser was shown before is gone from it. */
export function changesShown(entries: readonly Change[], state: RecordState, seenIsGone: boolean): ScheduleChangesResult {
  const since = (each: { since: number; why: string }): { since: string; why: string } => ({ since: iso(each.since), why: each.why });
  return {
    entries: entries.map(changeShown),
    record: {
      remote: state.remote,
      ...(state.failing === undefined ? {} : { failing: since(state.failing) }),
      ...(state.touched === undefined ? {} : { touched: { at: iso(state.touched.at), was: state.touched.was, is: state.touched.is, rewritten: state.touched.rewritten } }),
      ...(state.unpushed === undefined ? {} : { unpushed: since(state.unpushed) }),
    },
    seen_is_gone: seenIsGone,
  };
}
