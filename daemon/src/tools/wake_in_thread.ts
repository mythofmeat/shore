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
  text: string;
  thread: string | undefined;
  limitMs: number | undefined;
  startsAt: number | undefined;
  schedule?: string | undefined;
  fromWake?: boolean | undefined;
}

export type WakeAsked =
  | { answer: string }
  | { refused: string }
  | { kind: "no_thread" }
  | { kind: "wakes_thread" }
  | { kind: "chat_thread" };

export interface ScheduleToRun {
  name: string;
  limitMs: number | undefined;
  wakes: boolean;
  waiting?: string | undefined;
}

export interface WakeAsking {
  readonly ask?: ((request: WakeInThreadRequest, words: Words) => WakeAsked) | undefined;
  readonly callOff?: ((number: number, words: Words) => CalledOff) | undefined;
  readonly schedule?: ((name: string) => Promise<ScheduleToRun | undefined>) | undefined;
}

const MINUTE_MS = 60_000;

const DATE_TIME = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})\s*([ap]\.?m\.?)?$/i;

const LENGTH = /^(?:in\s+)?((?:\d+(?:\.\d+)?\s*(?:m(?:ins?|inutes?)?|h(?:rs?|ours?)?|d(?:ays?)?)\s*)+)$/i;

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
  const parsed = ConfigDuration.parse((match[1] ?? "").toLowerCase().replace(/\s*([mhd])[a-z]*/g, "$1"));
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

export function wakeInThreadRequest(texts: Texts, input: Record<string, unknown>, now: number, timeZone: string): WakeInThreadRequest {
  const thread = given(input["to"]) ? threadIn(texts, input["to"]) : undefined;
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

async function runRequest(texts: Texts, input: Record<string, unknown>, schedule: WakeAsking["schedule"]): Promise<WakeInThreadRequest> {
  const name = typeof input["run"] === "string" ? input["run"].trim() : "";
  const found = await schedule?.(name);
  if (found === undefined) throw new ToolIoError(texts.always("wake_run_no_schedule", { name }));
  if (!found.wakes) throw new ToolIoError(texts.always("wake_run_never_wakes", { name: found.name }));
  if (found.waiting !== undefined) throw new ToolIoError(texts.always("wake_run_waiting", { name: found.name, why: found.waiting }));
  const added = typeof input["text"] === "string" ? input["text"].trim() : "";
  return { text: added === "" ? found.name : added, thread: undefined, limitMs: found.limitMs, startsAt: undefined, schedule: found.name };
}

function callOffWake(texts: Texts, input: Record<string, unknown>, callOff: WakeAsking["callOff"], words: Words): string {
  if (callOff === undefined) throw new ToolIoError(texts.always("wake_call_off_unavailable"));
  const number = Number(input["call_off"]);
  if (!Number.isInteger(number) || number < 1) throw new InvalidArgs(texts.always("wake_call_off_number"));
  const made = callOff(number, words);
  if ("refused" in made) throw new ToolIoError(made.refused);
  return made.answer;
}

export async function handleWakeInThread(
  texts: Texts,
  input: Record<string, unknown>,
  wakes: WakeAsking,
  userName: string,
  timeZone: string = hostZone(),
  now: number = Date.now(),
): Promise<string> {
  const words = wordsFor(texts, userName, timeZone);
  if (given(input["call_off"]) && given(input["text"])) throw new InvalidArgs(texts.always("wake_no_text_with", { option: "--call-off" }));
  if (given(input["call_off"])) return callOffWake(texts, input, wakes.callOff, words);
  const ask = wakes.ask;
  if (ask === undefined) throw new ToolIoError(texts.always("wake_unavailable"));
  const request = given(input["run"]) ? await runRequest(texts, input, wakes.schedule) : wakeInThreadRequest(texts, input, now, timeZone);
  const outcome = ask(request, words);
  if ("answer" in outcome) return outcome.answer;
  if ("refused" in outcome) throw new ToolIoError(outcome.refused);
  const thread = request.thread ?? "";
  if (outcome.kind === "no_thread") throw new ToolIoError(texts.always("wake_no_thread", { thread }));
  if (outcome.kind === "chat_thread") throw new ToolIoError(texts.always("wake_to_chat", { thread }));
  throw new ToolIoError(texts.always("wake_in_wakes", { thread }));
}
