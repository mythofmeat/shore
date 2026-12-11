// The wakes a character asked for with `shore self wake` that haven't started, as step 3 of the plan lists them.
// Step 4 uses its words and its listing line.

export const MOST_WAITING = 20;

export interface AskedWake {
  /** What `--call-off` takes and `shore self schedules` lists. */
  number: number;
  text: string;
  /** The thread it is attached to: the one it was asked from, or the one `--to` named. */
  thread: string;
  /** The thread it was asked in. A wake's opening and the Wakes page say where it was asked. */
  from: string;
  /** When it starts. Without `--when` it starts once the turn that asked is over. */
  at?: number | undefined;
  askedAt: number;
  /** Asked for from a wake, not in a conversation with the user. Only this kind is dropped if the character is dormant at its time. */
  fromWake: boolean;
  /** Set by `--run NAME`: the schedule it runs once, whether or not its check prints. */
  schedule?: string | undefined;
  limitMs: number;
}

export interface Ask {
  text: string;
  thread: string;
  from: string;
  at?: number | undefined;
  fromWake: boolean;
  schedule?: string | undefined;
  limitMs: number;
}

export interface Words {
  /** How the user is named: by name to the character, and "you" on the Wakes page, which the user reads. */
  user: string;
  /** The character's name, when the line is for the user to read. Without it the line is written to her. */
  her?: string | undefined;
  /** A time as Shore writes it for the character, like "Friday 2026-12-11 · 6:00 PM". */
  clock(instant: number): string;
  /** A length of time in words, like "30 minutes". */
  length(ms: number): string;
}

/** The character as a line names her. */
export interface Addressed {
  you: string;
  your: string;
  youAre: string;
  youHave: string;
  youDont: string;
}

/** The character in a line: "you" when it is written to her, and her name when the user reads it. */
export function addressed(words: Pick<Words, "her">): Addressed {
  const name = words.her;
  return name === undefined
    ? { you: "you", your: "your", youAre: "you are", youHave: "you have", youDont: "you don't" }
    : { you: name, your: `${name}'s`, youAre: `${name} is`, youHave: `${name} has`, youDont: `${name} doesn't` };
}

export type Asked = { refused: string } | { wake: AskedWake; waiting: AskedWake[]; answer: string };

/** A new wake takes the number after the highest one waiting, so numbers start again at 1 only when none is left. */
function nextNumber(waiting: readonly AskedWake[]): number {
  return Math.max(0, ...waiting.map((each) => each.number)) + 1;
}

export function ask(waiting: readonly AskedWake[], asked: Ask, now: number, around: { wakesOn: boolean }, words: Words): Asked {
  if (asked.text.trim() === "") return { refused: "a wake needs its text: what it is for" };
  if (!around.wakesOn) return { refused: `${words.user} has your wakes switched off, so nothing would wake you` };
  if (asked.at !== undefined && asked.at <= now) return { refused: `--when must be a time still to come, and ${words.clock(asked.at)} is not: it is ${words.clock(now)} now` };
  if (waiting.length >= MOST_WAITING) return { refused: `you have ${MOST_WAITING} wakes waiting, which is the most. Call one off first with \`shore self wake --call-off N\`; \`shore self schedules\` lists them` };
  const wake: AskedWake = { number: nextNumber(waiting), text: asked.text.trim(), thread: asked.thread, from: asked.from, at: asked.at, askedAt: now, fromWake: asked.fromWake, schedule: asked.schedule, limitMs: asked.limitMs };
  const starts = wake.at === undefined ? "once this turn is over" : words.clock(wake.at);
  const what = wake.schedule === undefined ? "" : `, for your schedule "${wake.schedule}", whether or not its check prints,`;
  const lines = [`Wake ${wake.number} starts ${starts}${what} and may run for ${words.length(wake.limitMs)}. What it sends is posted in "${wake.thread}".`];
  if (wake.at !== undefined && wake.fromWake) lines.push("If you are dormant then, it is dropped, and you are told.");
  return { wake, waiting: [...waiting, wake], answer: lines.join("\n") };
}

export type CalledOff = { refused: string } | { wake: AskedWake; waiting: AskedWake[]; answer: string };

export function callOff(waiting: readonly AskedWake[], number: number, words: Words): CalledOff {
  const wake = waiting.find((each) => each.number === number);
  if (wake === undefined) return { refused: `you have no wake ${number} waiting; \`shore self schedules\` lists the ones that are` };
  const was = wake.at === undefined ? "" : `, which was to start ${words.clock(wake.at)}`;
  return { wake, waiting: waiting.filter((each) => each !== wake), answer: `Called off wake ${number}${was}: ${wake.text}` };
}

const startsAt = (wake: AskedWake): number => wake.at ?? wake.askedAt;

/**
 * The next asked wake to start, if one's time has come. One asked for from a wake is dropped while the character is dormant; one asked
 * for in a conversation runs. One asked for in a conversation without a time waits while a reply of hers is being written, which is
 * what "once this turn is over" means: nothing else holds it to the turn that asked.
 */
export function due(waiting: readonly AskedWake[], now: number, dormant: boolean, replying = false): { start?: AskedWake | undefined; dropped: AskedWake[]; waiting: AskedWake[] } {
  const held = (each: AskedWake): boolean => replying && each.at === undefined && !each.fromWake;
  const ready = waiting.filter((each) => startsAt(each) <= now && !held(each)).sort((a, b) => startsAt(a) - startsAt(b) || a.number - b.number);
  const dropped = dormant ? ready.filter((each) => each.fromWake) : [];
  const start = ready.find((each) => !dropped.includes(each));
  return { start, dropped, waiting: waiting.filter((each) => each !== start && !dropped.includes(each)) };
}

/** One line for `shore self schedules` and the Wakes page. */
export function listed(wake: AskedWake, words: Words): string {
  const what = wake.schedule === undefined ? wake.text : `your schedule "${wake.schedule}", once`;
  return `${wake.number}. ${wake.at === undefined ? "once this turn is over" : words.clock(wake.at)}, posts in "${wake.thread}": ${what}`;
}

/** At the upgrade: the wakes waiting one per thread get numbers in the order they were asked, and count as asked in a conversation. */
export function numbered(old: readonly { thread: string; from: string; reason: string; at?: number | undefined; askedAt: number; limitMs: number }[]): AskedWake[] {
  return [...old].sort((a, b) => a.askedAt - b.askedAt).map((each, index) => ({ number: index + 1, text: each.reason, thread: each.thread, from: each.from, at: each.at, askedAt: each.askedAt, fromWake: false, limitMs: each.limitMs }));
}
