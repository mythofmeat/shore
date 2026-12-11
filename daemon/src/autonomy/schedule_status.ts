// What one schedule is doing right now, and what the character is told about it. The clock that starts wakes, `shore self schedules`
// and the Wakes page all ask `standing`, so a status can't say one thing while Shore does another. Step 4 of the plan.
import { addressed, listed, type AskedWake, type Words } from "./asked_list.ts";
import { inWords, type Schedule } from "./schedule_file.ts";
import { folderInWords, paused, type Pause, type Problem } from "./schedule_scan.ts";

/** What Shore keeps about one schedule, by its name. */
export interface Kept {
  /** Its next time, from `every` or `at`, its hours and its cooldown, as today's clock works it out. */
  nextAt: number;
  /** Why the next time is later than `every` or `at` alone would make it. */
  held?: "hours" | "cooldown" | undefined;
  lastWokeAt?: number | undefined;
  lastRanAt?: number | undefined;
  /** Set while its check keeps failing: since when, and what the last try did, in the words Shore has for it today, like "exited with status 2: curl: (6) Could not resolve host". */
  checkFailing?: { since: number; how: string };
  /** Set while its latest wake is one that failed: since the first of the failures in a row, and when and how the latest one failed. */
  wakeFailed?: { since: number; at: number; error: string };
  /** Set while Shore can't read its file: why, and the folder Shore can't look in when that is the reason. The schedule stands as it was last read. */
  unread?: { why: string; folder?: string };
}

/** What is true around a schedule right now. */
export interface Around {
  now: number;
  home: string;
  /** The user has stopped everything with `shore stop`: no model call, no wake and no check until `shore resume`. */
  stopped: boolean;
  /** The user's switch for all of the character's wakes. */
  wakesOn: boolean;
  dormant: boolean;
  /** The wake that is running: the schedule it is for, or none for a wake that was asked for. */
  running?: { schedule?: string | undefined; since: number };
  thread(id: string): "open" | "on hold" | "archived" | "missing";
  /** The usage budget that would hold this schedule's wake back, asked the way the cache keepalive asks before a ping. */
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
  | { is: "next"; at: number; held?: "hours" | "cooldown" | undefined };

/** The one thing a schedule is doing. The order is the order of the reasons: what lasts longest, or needs someone to act, comes first. */
export function standing(schedule: Schedule, kept: Kept, pauses: readonly Pause[], around: Around): Standing {
  if (around.stopped) return { is: "stopped" };
  if (around.running !== undefined && around.running.schedule === schedule.name) return { is: "running", since: around.running.since };
  if (!around.wakesOn) return { is: "off" };
  const pause = paused(schedule, pauses, around.now);
  if (pause !== undefined) return { is: "paused", until: pause.until };
  if (around.dormant) return { is: "dormant" };
  if (schedule.wakes) {
    const thread = schedule.thread ?? around.home;
    const state = around.thread(thread);
    if (state !== "open") return { is: "thread", thread, state };
    const budget = around.budget(schedule);
    if (budget !== undefined) return { is: "budget", name: budget.name, until: budget.until };
  }
  // Nobody decided that it should not run, so unlike the reasons above this one passes no time over: what comes due waits.
  if (kept.unread !== undefined) return { is: "unread", why: kept.unread.why, folder: kept.unread.folder };
  if (schedule.wakes && kept.nextAt <= around.now && around.running !== undefined) return { is: "behind" };
  return { is: "next", at: kept.nextAt, held: kept.held };
}

/** Whether the clock runs this schedule's check, and its wake if the check prints, on this tick. */
export function startsNow(each: Standing, now: number): boolean {
  return each.is === "next" && each.at <= now;
}

/** A thread can't be deleted, so one that isn't there is one the schedule's `thread` names and the character never had. */
export function away(thread: string, state: string, whose: "its" | "their", youHave = "you have"): string {
  return state === "missing" ? `${youHave} no thread "${thread}"` : `${whose} thread "${thread}" is ${state}`;
}

/** Why a schedule Shore can't read waits: in its status, in a refused `--run`, and in what she is told of a wake of it that couldn't start. */
export function unreadInWords(unread: { why: string; folder?: string | undefined }, your = "your"): string {
  return unread.folder === undefined ? `Shore can't read its file (${unread.why})` : `Shore can't look in ${folderInWords(unread.folder, your)} (${unread.why})`;
}

/**
 * The second line of a schedule in `shore self schedules` and on the Wakes page: when it is next due, or the one reason it isn't running.
 * It is one sentence for both readers. `words` says who reads it: the character, or the user, who is told of her by name.
 */
export function statusLine(schedule: Schedule, kept: Kept, each: Standing, words: Pick<Words, "user" | "her" | "clock">): string {
  const her = addressed(words);
  switch (each.is) {
    case "stopped": return "waiting: Shore is stopped";
    case "running": return `running since ${words.clock(each.since)}`;
    case "off": return `switched off by ${words.user}, with all ${her.your} wakes`;
    case "paused": return each.until === undefined ? `paused by ${words.user}` : `paused by ${words.user} until ${words.clock(each.until)}`;
    case "dormant": return `passing over its times while ${her.youAre} dormant`;
    case "thread": return `waiting: ${away(each.thread, each.state, "its", her.youHave)}`;
    case "budget": return each.until === undefined ? `waiting: the budget "${each.name}" is used up` : `waiting: the budget "${each.name}" is used up until ${words.clock(each.until)}`;
    case "unread": return `waiting: ${unreadInWords(each, her.your)}`;
    case "behind": return "waiting: another wake is running";
    case "next": {
      if (kept.checkFailing !== undefined) return `not running since ${words.clock(kept.checkFailing.since)}: its check ${kept.checkFailing.how}`;
      const held = each.held === "hours" ? ", when its hours open" : each.held === "cooldown" ? ", when its cooldown is over" : "";
      const last = kept.wakeFailed !== undefined ? `; its last wake failed ${words.clock(kept.wakeFailed.at)}: ${kept.wakeFailed.error}`
        : !schedule.wakes ? (kept.lastRanAt === undefined ? "" : `, last ran ${words.clock(kept.lastRanAt)}`)
        : kept.lastWokeAt === undefined ? `, hasn't woken ${her.you} yet` : `, last woke ${her.you} ${words.clock(kept.lastWokeAt)}`;
      return `${nextTime(schedule, each.at, words)}${held}${last}`;
    }
  }
}

function nextTime(schedule: Schedule, at: number, words: Pick<Words, "clock">): string {
  return `next ${!schedule.wakes ? "run" : schedule.check === undefined ? "wake" : "check"} ${words.clock(at)}`;
}

export interface Listing {
  folders: string;
  schedules: readonly { schedule: Schedule; kept: Kept }[];
  problems: readonly Problem[];
  asked: readonly AskedWake[];
  pauses: readonly Pause[];
}

/** Everything `shore self schedules` prints. */
export function list(listing: Listing, around: Around, words: Words): string {
  if (listing.schedules.length === 0 && listing.problems.length === 0 && listing.asked.length === 0) return `You have no schedules in ${listing.folders}, and no wake you asked for is waiting.`;
  const parts = [`Your schedules, from ${listing.folders}.`];
  for (const { schedule, kept } of listing.schedules) parts.push(`${schedule.name} (${schedule.file}): ${inWords(schedule, around.home)}\n  ${statusLine(schedule, kept, standing(schedule, kept, listing.pauses, around), words)}`);
  if (listing.problems.length > 0) parts.push(["Not running:", ...listing.problems.map((each) => each.folder === true ? `- ${each.problem}` : `- ${each.file}: ${each.problem}`)].join("\n"));
  if (listing.asked.length > 0) parts.push(["Wakes you asked for that haven't started:", ...listing.asked.map((each) => listed(each, words))].join("\n"));
  return parts.join("\n\n");
}

/** The most schedules told one by one when Shore reads them at the same time. More than this share one line that points to the list. */
export const MOST_READ = 20;

/** The most schedules named one by one in the line about a folder Shore can't look in. More than this are counted. */
export const MOST_NAMED = 5;

/** A pause she was told the end of, whose end has come: it needs no line, since she knew when it would lift. */
function ranOut(mark: string | undefined, now: number): boolean {
  const until = Number(mark?.slice("paused ".length));
  return until > 0 && until <= now;
}

/** Names as they are written in a line: "a", "b" and "c". */
function quoted(names: readonly string[]): string {
  const each = names.map((name) => `"${name}"`);
  return each.length === 1 ? (each[0] ?? "") : `${each.slice(0, -1).join(", ")} and ${each[each.length - 1]}`;
}

/** Things that happened which the character is told once and that are no standing of a schedule. */
export type News =
  | { about: "read"; name: string; fresh: boolean }
  /** The user stopped a running wake from the Wakes page: the wake of a schedule, one she asked for by its number, or any other, named by its thread. */
  | { about: "stopped"; thread: string; schedule?: string | undefined; asked?: number | undefined; at: number; ranMs: number }
  /** The user called off a wake she had asked for, from the Wakes page. */
  | { about: "called off"; wake: AskedWake }
  /** A wake she asked for that didn't start at its time: she had asked from a wake and was dormant, or its thread was away. */
  | { about: "dropped"; wake: AskedWake; why: "dormant" | "on hold" | "archived" }
  /** A wake she asked for that started and ended without doing its work: its model call failed, a usage budget refused it, or its thread was gone. */
  | { about: "failed"; wake: AskedWake; at: number; error: string };

/** What an asked wake was for, as the list and the told lines write it. */
function askedFor(wake: AskedWake): string {
  return wake.schedule === undefined ? wake.text : `your schedule "${wake.schedule}", once`;
}

/** What the character was last told, so nothing is told twice: by schedule name, by file for one that can't be used, and under "*" whether the user's switch was on or off. */
export type Told = Readonly<Record<string, string>>;

/**
 * The lines at the top of the user's next message, and what to remember having told.
 * - A schedule's trouble is told when it differs from what was last told about it: paused, its thread away, its check failing, its latest wake failed.
 * - It is forgotten once the trouble is over, so the same trouble is told anew only after the schedule has run. A pause that ended is told as resumed.
 * - What was true and is gone by now was never told: only what holds at this moment makes a line.
 * - A schedule Shore has just read gets one line that says what Shore made of it and how it stands, and no second line for the same thing.
 * - Schedules held by the same thread make one line between them, and so do all the schedules a budget holds.
 * - Schedules whose wakes failed for the same reason make one line between them, so an outage is told once and not once per schedule.
 * - The user's message ends her being dormant, so she is told how things stand with her awake.
 * - A pause is told whatever else holds the schedule, and one that ran out at the time she was told is not told as resumed.
 * - The user's switch is told when it changes, so a character whose wakes were never on is told nothing about it.
 * - More than MOST_READ schedules read at the same time share one line.
 * - A file or folder Shore can't read is told once, with the schedules that stand as they were and wait. What she was told about
 *   each of them before stays as it was, so nothing is told anew when the file can be read again.
 */
export function tell(listing: Listing, news: readonly News[], told: Told, asOf: Around, words: Words): { lines: string[]; told: Told } {
  const around: Around = { ...asOf, dormant: false };
  // The user's switch is told when it changes. One that was never on is no news. While it is off nothing else is told,
  // and what she was told before is kept as it is for when it comes back on.
  if (!around.wakesOn) return { lines: told["*"] === "on" ? [`[${words.user} switched your wakes off. No schedule runs and no wake you asked for starts until they switch them on.]`] : [], told: { ...told, "*": "off" } };
  const lines: string[] = [];
  const next: Record<string, string> = { "*": "on" };
  const say = (key: string, mark: string, line: string, silent = false): void => {
    next[key] = mark;
    if (told[key] !== mark && !silent) lines.push(`[${line}]`);
  };
  if (told["*"] === "off") lines.push(`[${words.user} switched your wakes on.]`);
  const budgets = new Map<string, number | undefined>();
  const held = new Map<string, { thread: string; state: string; names: string[] }>();
  const failed = new Map<string, { names: string[]; since: number; alone: string }>();
  const reads = new Map(news.flatMap((each) => (each.about === "read" ? [[each.name.toLowerCase(), each] as const] : [])));
  const many = listing.schedules.filter(({ schedule }) => reads.has(schedule.name.toLowerCase())).length;
  if (many > MOST_READ) lines.push(`[Shore read ${many} schedules of yours that are new or changed. \`shore self schedules\` lists them.]`);
  for (const { schedule, kept } of listing.schedules) {
    const each = standing(schedule, kept, listing.pauses, around);
    const pause = paused(schedule, listing.pauses, around.now);
    const name = schedule.name;
    const key = `s:${name.toLowerCase()}`;
    const read = many > MOST_READ ? undefined : reads.get(name.toLowerCase());
    // A file of its own that can't be read gets a line. A folder's line is below, one for all that was last read there.
    // One Shore has just read says how it stands in the line about that, and gets no second line for the same thing.
    if (kept.unread !== undefined && kept.unread.folder === undefined) say(`u:${schedule.file}`, kept.unread.why, `Shore can't read ${schedule.file}: ${kept.unread.why}. Your schedule "${name}" stands as it was last read and waits until Shore can read it.`, read !== undefined && each.is === "unread");
    if (read !== undefined) {
      const stands = each.is === "next" && kept.checkFailing === undefined ? `${nextTime(schedule, each.at, words).replace(/^n/, "N")}.` : `It is ${statusLine(schedule, kept, each, words)}.`;
      lines.push(`[Shore read ${read.fresh ? `your new schedule "${name}" from` : `your change to "${name}" in`} ${schedule.file}: ${inWords(schedule, around.home)}. ${stands}]`);
    }
    if (pause === undefined && told[key]?.startsWith("paused") === true && !ranOut(told[key], around.now)) lines.push(`[${words.user} resumed your schedule "${name}".]`);
    if (pause !== undefined) say(key, `paused ${pause.until ?? ""}`, pause.until === undefined ? `${words.user} paused your schedule "${name}".` : `${words.user} paused your schedule "${name}" until ${words.clock(pause.until)}.`, read !== undefined && each.is === "paused");
    else if (kept.unread !== undefined) {
      // It stands as it was, and so does what she was told of it, so nothing is told anew when the file can be read again.
      const before = told[key];
      if (before !== undefined && !before.startsWith("paused")) next[key] = before;
    }
    else if (each.is === "thread") {
      const mark = `thread ${each.thread} ${each.state}`;
      if (told[key] !== mark && read === undefined) held.set(mark, { thread: each.thread, state: each.state, names: [...(held.get(mark)?.names ?? []), name] });
      next[key] = mark;
    }
    else if (kept.checkFailing !== undefined) say(key, `check ${kept.checkFailing.since}`, `Your schedule "${name}" stopped running at ${words.clock(kept.checkFailing.since)}: its check ${kept.checkFailing.how}.`, read !== undefined && each.is === "next");
    else if (kept.wakeFailed !== undefined) {
      const mark = `wake ${kept.wakeFailed.since}`;
      if (told[key] !== mark) {
        const before = failed.get(kept.wakeFailed.error);
        const alone = `The wake of "${name}" at ${words.clock(kept.wakeFailed.at)} failed: ${kept.wakeFailed.error}.${each.is === "next" ? ` It comes due again ${words.clock(each.at)}.` : ""}`;
        failed.set(kept.wakeFailed.error, { names: [...(before?.names ?? []), name], since: Math.min(before?.since ?? Infinity, kept.wakeFailed.since), alone });
      }
      next[key] = mark;
    }
    if (each.is === "budget") budgets.set(each.name, each.until);
  }
  for (const { thread, state, names } of held.values()) lines.push(names.length === 1 ? `[Your schedule ${quoted(names)} is waiting: ${away(thread, state, "its")}.]` : `[Your schedules ${quoted(names)} are waiting: ${away(thread, state, "their")}.]`);
  for (const [error, { names, since, alone }] of failed) lines.push(names.length === 1 ? `[${alone}]` : `[The wakes of ${quoted(names)} have failed since ${words.clock(since)}: ${error}.]`);
  for (const [name, until] of budgets) say(`*budget ${name}`, "held", `A usage budget is holding your wakes back: "${name}" is used up${until === undefined ? "" : ` until ${words.clock(until)}`}. The schedules that wake you wait${until === undefined ? "" : " until then"}, and their checks don't run.`);
  for (const each of listing.problems) {
    if (each.folder !== true) {
      say(`f:${each.file}`, each.problem, `${each.file} isn't running as a schedule: ${each.problem}`);
      continue;
    }
    const names = listing.schedules.filter(({ kept }) => kept.unread?.folder === each.file).map(({ schedule }) => schedule.name);
    const waiting = names.length === 0 ? "" : names.length === 1 ? ` Your schedule ${quoted(names)}, last read there, stands as it was and waits until Shore can look.`
      : names.length <= MOST_NAMED ? ` Your schedules ${quoted(names)}, last read there, stand as they were and wait until Shore can look.`
      : ` Your ${String(names.length)} schedules last read there stand as they were and wait until Shore can look.`;
    say(`d:${each.file}`, each.problem, `${each.problem}${waiting}`);
  }
  for (const each of news) {
    if (each.about === "stopped") {
      const which = each.asked !== undefined ? `wake ${each.asked}, which you asked for,` : each.schedule !== undefined ? `the wake of "${each.schedule}"` : `your wake in "${each.thread}"`;
      lines.push(`[${words.user} stopped ${which} at ${words.clock(each.at)}, after ${words.length(each.ranMs)}. What it had sent was delivered, and it isn't picked up again.]`);
    }
    else if (each.about === "called off") lines.push(`[${words.user} called off wake ${each.wake.number}${each.wake.at === undefined ? "" : `, which was to start ${words.clock(each.wake.at)}`}. It was: ${askedFor(each.wake)}]`);
    else if (each.about === "dropped") {
      const why = each.why === "dormant" ? "you asked for it from a wake, and you were dormant" : `its thread "${each.wake.thread}" was ${each.why}`;
      lines.push(`[Wake ${each.wake.number} was dropped: ${why} at its time, ${words.clock(each.wake.at ?? each.wake.askedAt)}. It was: ${askedFor(each.wake)}]`);
    }
    else if (each.about === "failed") lines.push(`[Wake ${each.wake.number}, which you asked for, failed at ${words.clock(each.at)}: ${each.error}. It isn't tried again. It was: ${askedFor(each.wake)}]`);
  }
  return { lines, told: next };
}
