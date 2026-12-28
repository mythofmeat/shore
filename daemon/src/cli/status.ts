import { painted, type Screen, screenOf } from "./drawing.ts";
import { decimal, field, isRecord, listed, natural, present, signed, text, whole } from "./fields.ts";
import { connect } from "./session.ts";
import { flag, text as given, type CommandSpec, type Invocation } from "./spec.ts";
import { printJson, type Tone } from "./terminal.ts";
import { parseTimestamp } from "./transcript.ts";
import { count, empty, fixed, note, Rows, row, section, type Tint, warning } from "./vocab.ts";

const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3_600;
const SECONDS_PER_DAY = 86_400;
const HOURS = 24;
const FAINT = 0.05;
const BLOCKS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
const SHADE = "░";
const HOUR_COLUMN = 15;
const DOT = "·";

const NOT_STARTED: Readonly<Record<string, string>> = {
  activity: `no activity recorded yet ${DOT} tracked automatically from user messages`,
  history_index: "no history index for this character",
  mcp: "no MCP servers configured",
};

export function compactDuration(seconds: number): string {
  let left = Math.abs(seconds);
  const days = Math.floor(left / SECONDS_PER_DAY);
  left %= SECONDS_PER_DAY;
  const hours = Math.floor(left / SECONDS_PER_HOUR);
  left %= SECONDS_PER_HOUR;
  const minutes = Math.floor(left / SECONDS_PER_MINUTE);
  let body = `${String(left % SECONDS_PER_MINUTE)}s`;
  if (days > 0) body = `${String(days)}d ${String(hours)}h`;
  else if (hours > 0) body = `${String(hours)}h ${String(minutes)}m`;
  else if (minutes > 0) body = `${String(minutes)}m`;
  return seconds < 0 ? `-${body}` : body;
}

export function localTimestamp(rfc3339: string): string {
  const date = parseTimestamp(rfc3339);
  if (date === undefined) return rfc3339;
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

export function densityBlock(normalized: number): string {
  if (normalized < FAINT) return SHADE;
  return BLOCKS[Math.round(normalized * (BLOCKS.length - 1))] ?? "█";
}

export function hourTone(classification: string): Tone {
  if (classification === "peak") return "active";
  return classification === "trough" ? "muted" : "heading";
}

export function activitySection(screen: Screen, activity: unknown): string {
  const histogram = listed(activity, "hour_histogram").filter((density) => typeof density === "number");
  const classes = listed(activity, "hour_classifications").filter((name) => typeof name === "string");
  if (histogram.length !== HOURS || classes.length !== HOURS) return "";
  const messages = whole(activity, "message_count");
  if (messages === 0) return `${section(screen, "activity")}${note(screen, NOT_STARTED["activity"] ?? "")}\n`;
  const busiest = Math.max(0, ...histogram);
  const blocks = histogram.map((density, hour) => {
    const linear = busiest > 0 ? density / busiest : 0;
    return painted(screen, hourTone(classes[hour] ?? ""), densityBlock(Math.log10(1 + linear * 9)));
  });
  const engagement = decimal(activity, "engagement_score");
  const sessions = decimal(activity, "sessions_per_day");
  return [
    section(screen, "activity", field(activity, "has_sufficient_heatmap") === true ? "" : "sparse"),
    `${painted(screen, "muted", " ".repeat(HOUR_COLUMN))}${blocks.join("")}\n`,
    `${painted(screen, "muted", `${" ".repeat(HOUR_COLUMN)}0  3  6  9  12 15 18 21`)}\n`,
    row(screen, "engagement", `${fixed(engagement, 2)} ${DOT} ${fixed(sessions, 1)} sessions/day ${DOT} ${String(messages)} ${messages === 1 ? "message" : "messages"}`),
    "\n",
  ].join("");
}

export function remindersRow(reminders: readonly unknown[], now: Date): readonly [string, Tint] {
  if (reminders.length === 0) return ["none", "plain"];
  const due = reminders.filter((reminder) => present(reminder, "wake_paused") === undefined);
  const at = parseTimestamp(text(due[0], "at"));
  const next = at === undefined || at <= now ? "next due now" : `next in ${compactDuration(Math.trunc((at.getTime() - now.getTime()) / 1000))}`;
  const paused = reminders.length - due.length;
  return [[String(reminders.length), ...(due.length === 0 ? [] : [next]), ...(paused === 0 ? [] : [`${String(paused)} paused`])].join(` ${DOT} `), "plain"];
}

export function remindersSection(screen: Screen, reminders: readonly unknown[], _character: string): string {
  const drawn = section(screen, "reminders");
  if (reminders.length === 0) return drawn + empty(screen, "no reminders scheduled");
  const rows = new Rows();
  for (const reminder of reminders) {
    const every = text(reminder, "every");
    rows.add(`#${String(whole(reminder, "id"))}`, `${localTimestamp(text(reminder, "at"))}${every === "" ? "" : ` ${DOT} every ${every}`}${present(reminder, "wake_paused") === undefined ? "" : ` ${DOT} paused`}`, { note: text(reminder, "note").split("\n")[0] ?? "" });
  }
  return drawn + rows.drawn(screen);
}

function elapsed(item: unknown): string {
  return compactDuration(signed(item, "running_secs") ?? 0);
}

function stopping(window: unknown): string {
  return `draining until current work finishes (deadline: ${localTimestamp(text(window, "deadline"))})`;
}

export function runningRow(running: unknown): readonly [string, Tint] {
  const work = listed(running, "work");
  const window = present(running, "shutdown");
  const busy = work.map((item) => `${text(item, "kind")} for ${text(item, "character")} ${DOT} ${elapsed(item)}`).join(", ");
  if (window !== undefined) return [work.length === 0 ? `idle ${DOT} shutting down` : `${busy} ${DOT} ${stopping(window)}`, "warn"];
  return work.length === 0 ? [`idle ${DOT} safe to restart`, "good"] : [busy, "active"];
}

export function runningSection(screen: Screen, running: unknown): string {
  const work = listed(running, "work");
  const window = present(running, "shutdown");
  if (work.length === 0 && window === undefined) return section(screen, "running") + empty(screen, "idle; safe to restart");
  const rows = new Rows();
  for (const item of work) {
    const thread = text(item, "thread");
    rows.add(text(item, "kind"), `${text(item, "character")} ${DOT} ${elapsed(item)}${thread === "" ? "" : ` ${DOT} thread ${thread}`} ${DOT} since ${localTimestamp(text(item, "started_at"))}`, { tone: "active" });
  }
  if (window !== undefined) rows.add("shutdown", stopping(window), { tone: "warn" });
  return section(screen, "running") + rows.drawn(screen);
}

export function historySection(screen: Screen, index: unknown): string {
  let drawn = section(screen, "chat logs");
  const error = field(index, "error");
  if (typeof error === "string") return drawn + warning(screen, `failed to read chat log index: ${error}`);
  const messages = whole(index, "messages");
  drawn += messages === 0 ? empty(screen, "no messages indexed yet") : row(screen, "messages", String(messages));
  const background = field(index, "background");
  const failing = field(background, "last_error");
  if (typeof failing !== "string") return drawn;
  drawn += row(screen, "indexing", "failing", "bad") + row(screen, "last error", failing) + row(screen, "failures", String(whole(background, "failures")));
  const retry = natural(field(background, "retry_in_secs"));
  return retry === undefined ? drawn : drawn + row(screen, "retrying in", `${String(retry)}s`);
}

export function mcpSection(screen: Screen, mcp: unknown): string {
  const servers = listed(mcp, "servers");
  if (servers.length === 0) return section(screen, "mcp") + empty(screen, NOT_STARTED["mcp"] ?? "");
  const rows = new Rows();
  for (const server of servers) {
    const state = text(server, "state");
    const transport = text(server, "transport");
    let detail = transport === "" ? state : `${state} ${DOT} ${transport}`;
    if (state === "connected") detail += ` ${DOT} ${String(whole(server, "connected_tools"))} tools`;
    const retry = field(server, "next_retry_at");
    if (typeof retry === "string") detail += ` ${DOT} retry ${retry}`;
    const error = field(server, "last_error");
    if (typeof error === "string") detail += ` ${DOT} ${error}`;
    rows.add(text(server, "name"), detail, { tone: state === "connected" ? "plain" : "warn" });
  }
  return section(screen, "mcp") + rows.drawn(screen);
}

function sessionLine(data: unknown): string {
  const turns = whole(data, "turn_count");
  const context = whole(data, "context_tokens");
  const held = `${String(turns)} ${turns === 1 ? "turn" : "turns"}`;
  return context === 0 ? `${held} in history` : `${held} ${DOT} ${count(context)} tokens in history`;
}

function mcpRow(rows: Rows, mcp: unknown): void {
  const configured = whole(mcp, "configured");
  if (configured === 0) return;
  const connected = whole(mcp, "connected");
  const unavailable = whole(mcp, "unavailable");
  if (unavailable === 0) rows.add("mcp", `${String(connected)}/${String(configured)} servers connected`);
  else rows.add("mcp", `${String(connected)}/${String(configured)} connected ${DOT} ${String(unavailable)} unavailable`, { tone: "warn" });
}

function halted(halt: unknown): string {
  const model = text(halt, "model");
  const reason = text(halt, "reason");
  const who = model === "" ? text(halt, "character") : `${model} on ${text(halt, "character")}`;
  return `keepalive halted for ${who}${reason === "" ? "" : `: ${reason}`}`;
}

const UNTIL_RESUMED = "model calls and reminders won’t run until `shore resume`";

export function statusView(screen: Screen, data: unknown, character: string, now: Date): string {
  const name = character === "" ? text(data, "character") : character;
  const rows = new Rows();
  const since = field(data, "halted_since");
  if (typeof since === "string") rows.add("paused", `since ${localTimestamp(since)}: ${UNTIL_RESUMED}`, { tone: "bad" });
  const model = text(data, "active_model");
  rows.add("model", model === "" ? "(none set)" : model, { tone: model === "" ? "warn" : "plain" });
  rows.add("session", sessionLine(data));
  if (field(data, "reminders") !== undefined) {
    const [line, tone] = remindersRow(listed(data, "reminders"), now);
    rows.add("reminders", line, { tone });
  }
  const pending = whole(data, "pending_deferred_edit_count");
  if (pending > 0) rows.add("pending edits", String(pending), { tone: "warn" });
  const running = present(data, "running");
  if (running !== undefined) {
    const [line, tone] = runningRow(running);
    rows.add("running", line, { tone });
  }
  const mcp = field(data, "mcp");
  if (mcp !== undefined) mcpRow(rows, mcp);
  let drawn = section(screen, name) + rows.drawn(screen);
  const halts = listed(data, "keepalive_halts");
  if (halts.length > 0) drawn += `\n${halts.map((halt) => warning(screen, halted(halt))).join("")}`;
  const index = present(data, "history_index");
  if (index !== undefined) drawn += `\n${historySection(screen, index)}`;
  return drawn;
}

export function sectionsOf(data: unknown): string[] {
  return listed(data, "sections").filter((name) => typeof name === "string");
}

function shownValue(value: unknown): string {
  if (value === null) return "(none)";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return `${String(value.length)} entries`;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "(table)";
}

function otherSection(screen: Screen, name: string, value: unknown): string {
  const head = section(screen, name);
  if (!isRecord(value)) return head + empty(screen, "nothing recorded");
  const entries = Object.entries(value);
  if (entries.length === 0) return head + empty(screen, "nothing recorded");
  if (entries.every(([, entry]) => entry === 0)) return head + note(screen, "0");
  const rows = new Rows();
  for (const [key, entry] of entries) rows.add(key.replaceAll("_", " "), shownValue(entry));
  return head + rows.drawn(screen);
}

export function statusSection(screen: Screen, data: unknown, name: string): string | undefined {
  const raw = field(data, name);
  if (raw === undefined) return undefined;
  if (raw === null) return section(screen, name) + empty(screen, NOT_STARTED[name] ?? "not started");
  if (name === "activity") return activitySection(screen, raw);
  if (name === "reminders") return remindersSection(screen, listed(data, "reminders"), text(data, "character"));
  if (name === "history_index") return historySection(screen, raw);
  if (name === "mcp") return mcpSection(screen, raw);
  if (name === "running") return runningSection(screen, raw);
  return otherSection(screen, name, raw);
}

export function haltText(data: unknown): string {
  if (field(data, "halted") !== true) return "Running: model calls and reminders enabled";
  const at = field(data, "since");
  return `Paused${typeof at === "string" ? ` since ${localTimestamp(at)}` : ""}: ${UNTIL_RESUMED}`;
}

async function showStatus(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection, character } = await connect(invocation);
  const data = await connection.operation("status", {}, terminal);
  const asked = given(invocation, "section");
  const json = flag(invocation, "json");
  if (asked === undefined) {
    if (json) printJson(terminal, data);
    else terminal.out(statusView(screenOf(terminal), data, character, new Date()));
    return;
  }
  const known = sectionsOf(data);
  if (known.length === 0) throw new Error("daemon does not support status sections (daemon is older than this CLI)");
  if (!known.includes(asked)) throw new Error(`unknown status section ${JSON.stringify(asked)}; available sections: ${known.join(", ")}`);
  if (json) printJson(terminal, field(data, asked) ?? null);
  else terminal.out(statusSection(screenOf(terminal), data, asked) ?? "");
}

async function setHalt(invocation: Invocation, on: boolean): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation("halt", { on }, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(`${haltText(data)}\n`);
}

const JSON_OPTION = { long: "json", help: "Output raw JSON" };

export const STATUS: CommandSpec = {
  name: "status",
  about: "Show character and daemon status",
  options: [{ long: "section", value: "SECTION", help: "Show a single status section", completes: "sections" }, JSON_OPTION],
  run: showStatus,
};

export const STOP: CommandSpec = {
  name: "stop",
  about: "Pause all model calls and reminders until `shore resume`",
  more: "Cancels in-flight model calls and blocks new calls and reminders until resumed.",
  options: [JSON_OPTION],
  run: (invocation) => setHalt(invocation, true),
};

export const RESUME: CommandSpec = {
  name: "resume",
  about: "Resume model calls and reminders after `shore stop`",
  options: [JSON_OPTION],
  run: (invocation) => setHalt(invocation, false),
};

export const STATUS_COMMANDS: readonly CommandSpec[] = [STATUS, STOP, RESUME];
