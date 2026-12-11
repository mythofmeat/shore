import type { CalledOff, Words } from "../autonomy/asked_list.ts";
import { localDateTime } from "../autonomy/triggers.ts";
import { ConfigDuration } from "../config/duration.ts";
import { formatWallClock } from "../engine/prompt.ts";
import { isValidThreadId } from "../engine/threads.ts";
import { asNaive, hostZone, resolveInZone } from "../ledger/zoned.ts";
import { InvalidArgs, ToolIoError } from "./errors.ts";
import { wordsFor } from "./list_triggers.ts";
import type { Texts } from "../texts/texts.ts";

export interface WakeInThreadRequest {
  /** What the wake is for. It is all the wake is told. */
  text: string;
  /** The thread it is attached to: the one `--to` names, or the one it was asked in. */
  thread: string;
  limitMs: number | undefined;
  startsAt: number | undefined;
  /** `--run`: the schedule it wakes the character for, once. */
  schedule?: string | undefined;
  /** Asked for from a wake, not in a conversation with the user. */
  fromWake?: boolean | undefined;
}

export type WakeAsked =
  | { answer: string }
  | { refused: string }
  | { kind: "no_thread" }
  | { kind: "wakes_thread" };

export interface ScheduleToRun {
  name: string;
  thread: string;
  limitMs: number | undefined;
  wakes: boolean;
  /** Why it is waiting, when that is a reason no wake of it can start now: Shore can't read its file. */
  waiting?: string | undefined;
}

export interface WakeAsking {
  readonly ask?: ((request: WakeInThreadRequest, words: Words) => WakeAsked) | undefined;
  readonly callOff?: ((number: number, words: Words) => CalledOff) | undefined;
  readonly schedule?: ((name: string) => Promise<ScheduleToRun | undefined>) | undefined;
}

const MINUTE_MS = 60_000;

const DATE_TIME = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})\s*([ap]\.?m\.?)?$/i;

const LENGTH = /^(?:in\s+)?(\d+(?:\.\d+)?)\s*(?:(m)(?:ins?|inutes?)?|(h)(?:rs?|ours?)?|(d)(?:ays?)?)$/i;

function hour24(hour: string, meridiem: string | undefined): string {
  if (meridiem === undefined) return hour.padStart(2, "0");
  const twelve = Number(hour);
  if (twelve < 1 || twelve > 12) return "";
  return String((twelve % 12) + (/^p/i.test(meridiem) ? 12 : 0)).padStart(2, "0");
}

function atDateTime(text: string, timeZone: string): number | undefined {
  const written = text.replace(DATE_TIME, (_whole, date: string, hour: string, minute: string, meridiem: string | undefined) => `${date} ${hour24(hour, meridiem)}:${minute}`);
  const local = localDateTime(written);
  return local === undefined ? undefined : resolveInZone(asNaive(local), timeZone);
}

function afterLength(text: string, now: number): number | undefined {
  const match = LENGTH.exec(text);
  if (match === null) return undefined;
  const [, amount, minutes, hours, days] = match;
  const parsed = ConfigDuration.parse(`${amount ?? ""}${(minutes ?? hours ?? days ?? "").toLowerCase()}`);
  const at = "err" in parsed ? Number.NaN : now + parsed.ok.asMillis();
  return Number.isNaN(new Date(at).getTime()) ? undefined : at;
}

export function wakeStartsAt(texts: Texts, value: unknown, now: number, timeZone: string): number {
  const text = typeof value === "string" ? value.trim() : "";
  const at = atDateTime(text, timeZone) ?? afterLength(text, now);
  if (at === undefined) throw new InvalidArgs(texts.always("wake_when_form"));
  if (at <= now) throw new InvalidArgs(texts.always("wake_when_past", { when: formatWallClock(texts, at, timeZone), now: formatWallClock(texts, now, timeZone) }));
  return at;
}

function threadIn(texts: Texts, value: unknown): string {
  const thread = typeof value === "string" ? value.trim() : "";
  if (!isValidThreadId(thread)) throw new InvalidArgs(texts.always("arg_thread_id"));
  return thread;
}

function given(value: unknown): boolean {
  return value !== undefined && value !== null;
}

// A wake with its own text: attached to the thread `--to` names, or to the one it is asked in.
export function wakeInThreadRequest(texts: Texts, input: Record<string, unknown>, here: string | undefined, now: number, timeZone: string): WakeInThreadRequest {
  const thread = threadIn(texts, given(input["to"]) ? input["to"] : here);
  const text = typeof input["text"] === "string" ? input["text"].trim() : "";
  if (text === "") throw new InvalidArgs(texts.always("wake_no_reason"));
  const when = input["when"];
  const startsAt = given(when) ? wakeStartsAt(texts, when, now, timeZone) : undefined;
  const limit = input["limit"];
  if (!given(limit)) return { text, thread, limitMs: undefined, startsAt };
  const parsed = ConfigDuration.deserialize(limit);
  if ("err" in parsed) throw new InvalidArgs(texts.always("wake_limit_form"));
  if (parsed.ok.asMillis() < MINUTE_MS) throw new InvalidArgs(texts.always("wake_limit_short"));
  return { text, thread, limitMs: parsed.ok.asMillis(), startsAt };
}

// `--run NAME`: one wake of that schedule, in its thread and with its limit, whether or not its check prints.
async function runRequest(input: Record<string, unknown>, schedule: WakeAsking["schedule"]): Promise<WakeInThreadRequest> {
  const name = typeof input["run"] === "string" ? input["run"].trim() : "";
  const found = await schedule?.(name);
  if (found === undefined) throw new ToolIoError(`you have no schedule "${name}"; \`shore self schedules\` lists the ones you have`);
  if (!found.wakes) throw new ToolIoError(`your schedule "${found.name}" never wakes you, so there is no wake of it to run`);
  if (found.waiting !== undefined) throw new ToolIoError(`your schedule "${found.name}" can't be run while it is waiting: ${found.waiting}`);
  return { text: found.name, thread: found.thread, limitMs: found.limitMs, startsAt: undefined, schedule: found.name };
}

function callOffWake(texts: Texts, input: Record<string, unknown>, callOff: WakeAsking["callOff"], words: Words): string {
  if (callOff === undefined) throw new ToolIoError(texts.always("wake_call_off_unavailable"));
  const number = Number(input["call_off"]);
  if (!Number.isInteger(number) || number < 1) throw new InvalidArgs("`--call-off` takes the number of a wake that is waiting, like 3; `shore self schedules` lists them");
  const made = callOff(number, words);
  if ("refused" in made) throw new ToolIoError(made.refused);
  return made.answer;
}

export async function handleWakeInThread(
  texts: Texts,
  input: Record<string, unknown>,
  here: string | undefined,
  wakes: WakeAsking,
  userName: string,
  timeZone: string = hostZone(),
  now: number = Date.now(),
): Promise<string> {
  const words = wordsFor(texts, userName, timeZone);
  // A wake for a schedule has the schedule's text, and a call-off needs only the number.
  if ((given(input["run"]) || given(input["call_off"])) && given(input["text"])) throw new InvalidArgs(`\`${given(input["run"]) ? "--run" : "--call-off"}\` takes no text of its own`);
  if (given(input["call_off"])) return callOffWake(texts, input, wakes.callOff, words);
  const ask = wakes.ask;
  if (ask === undefined) throw new ToolIoError(texts.always("wake_unavailable"));
  const request = given(input["run"]) ? await runRequest(input, wakes.schedule) : wakeInThreadRequest(texts, input, here, now, timeZone);
  const outcome = ask(request, words);
  if ("answer" in outcome) return outcome.answer;
  if ("refused" in outcome) throw new ToolIoError(outcome.refused);
  if (outcome.kind === "no_thread") throw new ToolIoError(texts.always("wake_no_thread", { thread: request.thread }));
  throw new ToolIoError(texts.always("wake_in_wakes", { thread: request.thread }));
}
