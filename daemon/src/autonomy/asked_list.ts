import type { Texts } from "../texts/texts.ts";


export const MOST_WAITING = 20;

export interface AskedWake {
  number: number;
  text: string;
  thread: string;
  from: string;
  at?: number | undefined;
  askedAt: number;
  fromWake: boolean;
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
  texts: Texts;
  user: string;
  her?: string | undefined;
  clock(instant: number): string;
  length(ms: number): string;
}

export interface Addressed {
  you: string;
  your: string;
  youAre: string;
  youHave: string;
  youDont: string;
}

export function addressed(words: Pick<Words, "her">): Addressed {
  const name = words.her;
  return name === undefined
    ? { you: "you", your: "your", youAre: "you are", youHave: "you have", youDont: "you don't" }
    : { you: name, your: `${name}'s`, youAre: `${name} is`, youHave: `${name} has`, youDont: `${name} doesn't` };
}

export type Asked = { refused: string } | { wake: AskedWake; waiting: AskedWake[]; answer: string };

function nextNumber(waiting: readonly AskedWake[]): number {
  return Math.max(0, ...waiting.map((each) => each.number)) + 1;
}

export function ask(waiting: readonly AskedWake[], asked: Ask, now: number, around: { wakesOn: boolean }, words: Words): Asked {
  const { texts } = words;
  if (asked.text.trim() === "") return { refused: texts.always("wake_no_reason") };
  if (!around.wakesOn) return { refused: texts.always("wake_wakes_off", { user: words.user }) };
  if (asked.at !== undefined && asked.at <= now) return { refused: texts.always("wake_when_past", { when: words.clock(asked.at), now: words.clock(now) }) };
  if (waiting.length >= MOST_WAITING) return { refused: texts.always("wake_too_many", { most: String(MOST_WAITING) }) };
  const wake: AskedWake = { number: nextNumber(waiting), text: asked.text.trim(), thread: asked.thread, from: asked.from, at: asked.at, askedAt: now, fromWake: asked.fromWake, schedule: asked.schedule, limitMs: asked.limitMs };
  const answer = texts.render("wake_queued", {
    number: String(wake.number), at: wake.at === undefined ? undefined : words.clock(wake.at), schedule: wake.schedule,
    limit: words.length(wake.limitMs), thread: wake.thread, may_drop: wake.at !== undefined && wake.fromWake ? "yes" : undefined,
  }) ?? "";
  return { wake, waiting: [...waiting, wake], answer };
}

export type CalledOff = { refused: string } | { wake: AskedWake; waiting: AskedWake[]; answer: string };

export function callOff(waiting: readonly AskedWake[], number: number, words: Words): CalledOff {
  const wake = waiting.find((each) => each.number === number);
  if (wake === undefined) return { refused: words.texts.always("wake_nothing_to_call_off", { number: String(number) }) };
  const answer = words.texts.render("wake_called_off", { number: String(number), at: wake.at === undefined ? undefined : words.clock(wake.at), what: askedFor(words.texts, wake) }) ?? "";
  return { wake, waiting: waiting.filter((each) => each !== wake), answer };
}

export function askedFor(texts: Texts, wake: AskedWake): string {
  return texts.render("schedules_asked_what", { schedule: wake.schedule, text: wake.text, added: addedTo(wake) }) ?? wake.text;
}

export function addedTo(wake: Pick<AskedWake, "schedule" | "text">): string | undefined {
  return wake.schedule === undefined || wake.text === wake.schedule ? undefined : wake.text;
}

const startsAt = (wake: AskedWake): number => wake.at ?? wake.askedAt;

export function due(waiting: readonly AskedWake[], now: number, dormant: boolean, replying = false): { start?: AskedWake | undefined; dropped: AskedWake[]; waiting: AskedWake[] } {
  const held = (each: AskedWake): boolean => replying && each.at === undefined && !each.fromWake;
  const ready = waiting.filter((each) => startsAt(each) <= now && !held(each)).sort((a, b) => startsAt(a) - startsAt(b) || a.number - b.number);
  const dropped = dormant ? ready.filter((each) => each.fromWake) : [];
  const start = ready.find((each) => !dropped.includes(each));
  return { start, dropped, waiting: waiting.filter((each) => each !== start && !dropped.includes(each)) };
}

export function listed(wake: AskedWake, words: Words): string {
  return words.texts.render("schedules_asked_entry", { number: String(wake.number), at: wake.at === undefined ? undefined : words.clock(wake.at), thread: wake.thread, what: askedFor(words.texts, wake) }) ?? "";
}

export function numbered(old: readonly { thread: string; from: string; reason: string; at?: number | undefined; askedAt: number; limitMs: number }[]): AskedWake[] {
  return [...old].sort((a, b) => a.askedAt - b.askedAt).map((each, index) => ({ number: index + 1, text: each.reason, thread: each.thread, from: each.from, at: each.at, askedAt: each.askedAt, fromWake: false, limitMs: each.limitMs }));
}
