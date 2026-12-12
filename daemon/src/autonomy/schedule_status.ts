import { addressed, askedFor, listed, type AskedWake, type Words } from "./asked_list.ts";
import type { Texts } from "../texts/texts.ts";
import { inWords, type Schedule } from "./schedule_file.ts";
import { folderInWords, paused, type Pause, type Problem } from "./schedule_scan.ts";

export interface Kept {
  nextAt?: number | undefined;
  held?: "hours" | "cooldown" | undefined;
  lastWokeAt?: number | undefined;
  lastRanAt?: number | undefined;
  printed?: string | undefined;
  checkFailing?: { since: number; how: string };
  wakeFailed?: { since: number; at: number; error: string };
  unread?: { why: string; folder?: string };
}

export interface Around {
  now: number;
  home: string;
  stopped: boolean;
  wakesOn: boolean;
  dormant: boolean;
  running?: { schedule?: string | undefined; since: number };
  thread(id: string): "open" | "on hold" | "archived" | "missing";
  feed(schedule: string): string | undefined;
  budget(schedule: Schedule): { name: string; until?: number | undefined } | undefined;
}

export type Standing =
  | { is: "stopped" }
  | { is: "running"; since: number }
  | { is: "off" }
  | { is: "paused"; until?: number | undefined }
  | { is: "dormant" }
  | { is: "thread"; thread: string; state: "on hold" | "archived" | "missing" }
  | { is: "budget"; name: string; until?: number | undefined }
  | { is: "unread"; why: string; folder?: string | undefined }
  | { is: "behind" }
  | { is: "next"; at?: number | undefined; held?: "hours" | "cooldown" | undefined };

export function standing(schedule: Schedule, kept: Kept, pauses: readonly Pause[], around: Around): Standing {
  if (around.stopped) return { is: "stopped" };
  if (around.running !== undefined && around.running.schedule === schedule.name) return { is: "running", since: around.running.since };
  if (!around.wakesOn) return { is: "off" };
  const pause = paused(schedule, pauses, around.now);
  if (pause !== undefined) return { is: "paused", until: pause.until };
  if (around.dormant) return { is: "dormant" };
  if (schedule.wakes) {
    const thread = around.feed(schedule.name);
    const state = thread === undefined ? "open" : around.thread(thread);
    if (thread !== undefined && state !== "open") return { is: "thread", thread, state };
    const budget = around.budget(schedule);
    if (budget !== undefined) return { is: "budget", name: budget.name, until: budget.until };
  }
  if (kept.unread !== undefined) return { is: "unread", why: kept.unread.why, folder: kept.unread.folder };
  if (schedule.wakes && kept.nextAt !== undefined && kept.nextAt <= around.now && around.running !== undefined) return { is: "behind" };
  return { is: "next", at: kept.nextAt, held: kept.held };
}

export function away(texts: Texts, thread: string, state: string, many: boolean, youHave = "you have"): string {
  return texts.render("schedule_thread_away", { missing: state === "missing" ? "yes" : undefined, you_have: youHave, many: many ? "yes" : undefined, thread, state }) ?? "";
}

export function unreadInWords(texts: Texts, unread: { why: string; folder?: string | undefined }, her = addressed({})): string {
  return texts.render("schedule_unread", { folder: unread.folder === undefined ? undefined : folderInWords(texts, unread.folder, her), why: unread.why }) ?? "";
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export function statusLine(schedule: Schedule, kept: Kept, each: Standing, words: Pick<Words, "texts" | "user" | "her" | "clock">): string {
  const { texts } = words;
  const her = addressed(words);
  const say = (name: string, values: Record<string, string | undefined> = {}): string => texts.render(name, values) ?? "";
  const until = (at: number | undefined): string | undefined => at === undefined ? undefined : words.clock(at);
  switch (each.is) {
    case "stopped": return say("schedule_status_stopped");
    case "running": return say("schedule_status_running", { since: words.clock(each.since) });
    case "off": return say("schedule_status_off", { user: words.user, your: her.your });
    case "paused": return say("schedule_status_paused", { user: words.user, until: until(each.until) });
    case "dormant": return say("schedule_status_dormant", { you_are: her.youAre });
    case "thread": return say("schedule_status_waiting", { why: away(texts, each.thread, each.state, false, her.youHave) });
    case "budget": return say("schedule_status_budget", { name: each.name, until: until(each.until) });
    case "unread": return say("schedule_status_waiting", { why: unreadInWords(texts, each, her) });
    case "behind": return say("schedule_status_behind");
    case "next": {
      if (kept.checkFailing !== undefined) return say("schedule_status_check_failing", { since: words.clock(kept.checkFailing.since), how: kept.checkFailing.how });
      const held = each.held === undefined ? "" : say("schedule_status_held", { hours: each.held === "hours" ? "yes" : undefined });
      const last = kept.wakeFailed !== undefined ? say("schedule_status_wake_failed", { at: words.clock(kept.wakeFailed.at), error: kept.wakeFailed.error })
        : !schedule.wakes ? (kept.lastRanAt === undefined ? "" : say("schedule_status_last_ran", { at: words.clock(kept.lastRanAt) }))
        : say("schedule_status_last_woke", { you: her.you, at: until(kept.lastWokeAt) });
      return `${nextTime(schedule, each.at, words)}${held}${last}`;
    }
  }
}

function nextTime(schedule: Schedule, at: number | undefined, words: Pick<Words, "texts" | "clock">): string {
  return words.texts.render("schedule_status_next", { runs: schedule.wakes ? undefined : "yes", checks: schedule.wakes && schedule.check !== undefined ? "yes" : undefined, at: at === undefined ? undefined : words.clock(at) }) ?? "";
}

export interface Listing {
  folders: string;
  schedules: readonly { schedule: Schedule; kept: Kept }[];
  problems: readonly Problem[];
  asked: readonly AskedWake[];
  pauses: readonly Pause[];
}

export function list(listing: Listing, around: Around, words: Words): string {
  const { texts } = words;
  if (listing.schedules.length === 0 && listing.problems.length === 0 && listing.asked.length === 0) return texts.render("schedules_none", { folders: listing.folders }) ?? "";
  const parts = [texts.render("schedules_heading", { folders: listing.folders })];
  for (const { schedule, kept } of listing.schedules) {
    parts.push(texts.render("schedules_entry", { name: schedule.name, file: schedule.file, does: inWords(texts, schedule, "you", words.user), status: statusLine(schedule, kept, standing(schedule, kept, listing.pauses, around), words) }));
  }
  if (listing.problems.length > 0) parts.push(texts.render("schedules_problems", { problems: listing.problems.map((each) => each.folder === true ? `- ${each.problem}` : `- ${each.file}: ${each.problem}`).join("\n") }));
  if (listing.asked.length > 0) parts.push(texts.render("schedules_asked", { asked: listing.asked.map((each) => listed(each, words)).join("\n") }));
  return parts.filter((part) => part !== undefined && part !== "").join("\n\n");
}

export const MOST_READ = 20;

export const MOST_NAMED = 5;

function ranOut(mark: string | undefined, now: number): boolean {
  const until = mark?.slice("paused ".length);
  return until !== undefined && until !== "" && Number(until) <= now;
}

function quoted(names: readonly string[]): string {
  const each = names.map((name) => `"${name}"`);
  return each.length === 1 ? (each[0] ?? "") : `${each.slice(0, -1).join(", ")} and ${each[each.length - 1] ?? ""}`;
}

export type News =
  | { about: "read"; name: string; fresh: boolean }
  | { about: "stopped"; thread: string; schedule?: string | undefined; asked?: number | undefined; at: number; ranMs: number }
  | { about: "called off"; wake: AskedWake }
  | { about: "dropped"; wake: AskedWake; why: "dormant" | "on hold" | "archived" }
  | { about: "failed"; wake: AskedWake; at: number; error: string };

export type Told = Readonly<Record<string, string>>;

export function tell(listing: Listing, news: readonly News[], told: Told, asOf: Around, words: Words): { lines: string[]; told: Told } {
  const { texts } = words;
  const around: Around = { ...asOf, dormant: false };
  const line = (name: string, values: Record<string, string | undefined>): string | undefined => texts.render(name, values);
  if (!around.wakesOn) {
    const off = told["*"] === "on" ? line("told_wakes_off", { user: words.user }) : undefined;
    return { lines: off === undefined ? [] : [off], told: { ...told, "*": "off" } };
  }
  const lines: string[] = [];
  const push = (said: string | undefined): void => {
    if (said !== undefined) lines.push(said);
  };
  const next: Record<string, string> = { "*": "on" };
  const say = (key: string, mark: string, said: () => string | undefined, silent = false): void => {
    next[key] = mark;
    if (told[key] !== mark && !silent) push(said());
  };
  if (told["*"] === "off") push(line("told_wakes_on", { user: words.user }));
  const budgets = new Map<string, number | undefined>();
  const held = new Map<string, { thread: string; state: string; names: string[] }>();
  const failed = new Map<string, { names: string[]; since: number; alone: string | undefined }>();
  const reads = new Map(news.flatMap((each) => (each.about === "read" ? [[each.name.toLowerCase(), each] as const] : [])));
  const many = listing.schedules.filter(({ schedule }) => reads.has(schedule.name.toLowerCase())).length;
  if (many > MOST_READ) push(line("told_many_read", { count: String(many) }));
  for (const { schedule, kept } of listing.schedules) {
    const each = standing(schedule, kept, listing.pauses, around);
    const pause = paused(schedule, listing.pauses, around.now);
    const name = schedule.name;
    const key = `s:${name.toLowerCase()}`;
    const read = many > MOST_READ ? undefined : reads.get(name.toLowerCase());
    if (kept.unread !== undefined && kept.unread.folder === undefined) {
      const why = kept.unread.why;
      say(`u:${schedule.file}`, why, () => line("told_unread_file", { file: schedule.file, why, name }), read !== undefined && each.is === "unread");
    }
    if (read !== undefined) {
      const first = each.is === "next" && kept.checkFailing === undefined;
      push(line("told_read", {
        fresh: read.fresh ? "yes" : undefined, name, file: schedule.file, does: inWords(texts, schedule, "you", words.user),
        next: first ? capital(nextTime(schedule, each.at, words)) : undefined, status: first ? undefined : statusLine(schedule, kept, each, words),
      }));
    }
    if (pause === undefined && told[key]?.startsWith("paused") === true && !ranOut(told[key], around.now)) push(line("told_resumed", { user: words.user, name }));
    if (pause !== undefined) say(key, `paused ${pause.until ?? ""}`, () => line("told_paused", { user: words.user, name, until: pause.until === undefined ? undefined : words.clock(pause.until) }), read !== undefined && each.is === "paused");
    else if (kept.unread !== undefined) {
      const before = told[key];
      if (before !== undefined && !before.startsWith("paused")) next[key] = before;
    }
    else if (each.is === "thread") {
      const mark = `thread ${each.thread} ${each.state}`;
      if (told[key] !== mark && read === undefined) held.set(mark, { thread: each.thread, state: each.state, names: [...(held.get(mark)?.names ?? []), name] });
      next[key] = mark;
    }
    else if (kept.checkFailing !== undefined) {
      const failing = kept.checkFailing;
      say(key, `check ${failing.since}`, () => line("told_check_failing", { name, since: words.clock(failing.since), how: failing.how }), read !== undefined && each.is === "next");
    }
    else if (kept.wakeFailed !== undefined) {
      const mark = `wake ${kept.wakeFailed.since}`;
      if (told[key] !== mark) {
        const before = failed.get(kept.wakeFailed.error);
        const alone = line("told_wake_failed", { name, at: words.clock(kept.wakeFailed.at), error: kept.wakeFailed.error, next: each.is === "next" && each.at !== undefined ? words.clock(each.at) : undefined });
        failed.set(kept.wakeFailed.error, { names: [...(before?.names ?? []), name], since: Math.min(before?.since ?? Infinity, kept.wakeFailed.since), alone });
      }
      next[key] = mark;
    }
    if (each.is === "budget") budgets.set(each.name, each.until);
  }
  for (const { thread, state, names } of held.values()) push(line("told_thread_away", { many: names.length > 1 ? "yes" : undefined, names: quoted(names), why: away(texts, thread, state, names.length > 1) }));
  for (const [error, { names, since, alone }] of failed) push(names.length === 1 ? alone : line("told_wakes_failed", { names: quoted(names), since: words.clock(since), error }));
  for (const [name, until] of budgets) say(`*budget ${name}`, "held", () => line("told_budget", { name, until: until === undefined ? undefined : words.clock(until) }));
  for (const each of listing.problems) {
    if (each.folder !== true) {
      say(`f:${each.file}`, each.problem, () => line("told_not_running", { file: each.file, problem: each.problem }));
      continue;
    }
    const names = listing.schedules.filter(({ kept }) => kept.unread?.folder === each.file).map(({ schedule }) => schedule.name);
    const counted = names.length > MOST_NAMED;
    say(`d:${each.file}`, each.problem, () => line("told_cant_look", {
      problem: each.problem, names: names.length === 0 || counted ? undefined : quoted(names), many: names.length > 1 && !counted ? "yes" : undefined, count: counted ? String(names.length) : undefined,
    }));
  }
  for (const each of news) {
    if (each.about === "stopped") push(line("told_stopped", { user: words.user, asked: each.asked === undefined ? undefined : String(each.asked), schedule: each.schedule, thread: each.thread, at: words.clock(each.at), length: words.length(each.ranMs) }));
    else if (each.about === "called off") push(line("told_called_off", { user: words.user, number: String(each.wake.number), at: each.wake.at === undefined ? undefined : words.clock(each.wake.at), what: askedFor(texts, each.wake) }));
    else if (each.about === "dropped") push(line("told_dropped", { number: String(each.wake.number), dormant: each.why === "dormant" ? "yes" : undefined, thread: each.wake.thread, state: each.why, at: words.clock(each.wake.at ?? each.wake.askedAt), what: askedFor(texts, each.wake) }));
    else if (each.about === "failed") push(line("told_failed", { number: String(each.wake.number), at: words.clock(each.at), error: each.error, what: askedFor(texts, each.wake) }));
  }
  return { lines, told: next };
}
