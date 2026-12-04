import { painted, sectionHeader, type Screen, screenOf } from "./drawing.ts";
import { connect } from "./session.ts";
import { flag, list, optional, text as given, type CommandSpec, type Invocation } from "./spec.ts";
import { printJson, type Tone } from "./terminal.ts";
import { formatTime, parseTimestamp } from "./transcript.ts";
import { count, empty, fixed, note, padEnd, Rows, row, section, type Tint, warning } from "./vocab.ts";

const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3_600;
const SECONDS_PER_DAY = 86_400;
const HOURS = 24;
const FAINT = 0.05;
const BLOCKS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
const SHADE = "░";
const HOUR_COLUMN = 15;
const TIME_COLUMN = 16;
const KIND_COLUMN = 17;
const RAW_TIME_CHARS = 8;
const DOT = "·";

const NOT_STARTED: Readonly<Record<string, string>> = {
  autonomy: `not started ${DOT} triggers start with your first message`,
  activity: `nothing recorded yet ${DOT} activity is learned from your messages`,
  history_index: "no history index for this character",
  mcp: "no MCP servers configured",
};

const KIND_TONES: Readonly<Record<string, Tone>> = {
  tick_fired: "active",
  message_sent: "good",
  wake: "good",
  message_skipped: "muted",
  dormant: "bad",
  call_failed: "bad",
  dormant_ping: "thinking",
  timeout: "warn",
  budget_paused: "warn",
};

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(data: unknown, key: string): unknown {
  return isRecord(data) && Object.hasOwn(data, key) ? data[key] : undefined;
}

function present(data: unknown, key: string): unknown {
  return field(data, key) ?? undefined;
}

function text(data: unknown, key: string): string {
  const value = field(data, key);
  return typeof value === "string" ? value : "";
}

function natural(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function whole(data: unknown, key: string): number {
  return natural(field(data, key)) ?? 0;
}

function signed(data: unknown, key: string): number | undefined {
  const value = field(data, key);
  return typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
}

function decimal(data: unknown, key: string): number {
  const value = field(data, key);
  return typeof value === "number" ? value : 0;
}

function listed(data: unknown, key: string): readonly unknown[] {
  const value = field(data, key);
  return Array.isArray(value) ? value : [];
}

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
  if (messages === 0) return `${sectionHeader(screen, "activity", "")}${note(screen, NOT_STARTED["activity"] ?? "")}\n`;
  const busiest = Math.max(0, ...histogram);
  const blocks = histogram.map((density, hour) => {
    const linear = busiest > 0 ? density / busiest : 0;
    return painted(screen, hourTone(classes[hour] ?? ""), densityBlock(Math.log10(1 + linear * 9)));
  });
  const engagement = decimal(activity, "engagement_score");
  const sessions = decimal(activity, "sessions_per_day");
  return [
    sectionHeader(screen, "activity", field(activity, "has_sufficient_heatmap") === true ? "" : "sparse"),
    `${painted(screen, "muted", " ".repeat(HOUR_COLUMN))}${blocks.join("")}\n`,
    `${painted(screen, "muted", `${" ".repeat(HOUR_COLUMN)}0  3  6  9  12 15 18 21`)}\n`,
    row(screen, "engagement", `${fixed(engagement, 2)} ${DOT} ${fixed(sessions, 1)} sessions/day ${DOT} ${String(messages)} ${messages === 1 ? "message" : "messages"}`),
    "\n",
  ].join("");
}

export function autonomyRows(rows: Rows, autonomy: unknown): void {
  const seconds = signed(autonomy, "seconds_since_user");
  if (seconds !== undefined) {
    const at = field(autonomy, "last_user_at");
    const absolute = typeof at === "string" ? localTimestamp(at) : "";
    const relative = `${compactDuration(seconds)} ago`;
    rows.add("last active", absolute === "" ? relative : `${relative}  (${absolute})`);
  }
  const state = field(autonomy, "state");
  if (typeof state === "string" && state.toLowerCase() === "dormant") {
    rows.add("wakes", "dormant — waiting for you");
    return;
  }
  const most = whole(autonomy, "dormant_after_wakes");
  rows.add("wakes", `${String(Math.max(most - whole(autonomy, "wakes_without_user"), 0))} of ${String(most)} left before going dormant`);
}

function recentEvents(autonomy: unknown): readonly unknown[] {
  return listed(autonomy, "recent_events").filter((event) => field(event, "kind") !== "tool_use");
}

export function autonomyEvents(screen: Screen, autonomy: unknown): string {
  const events = recentEvents(autonomy);
  if (events.length === 0) return "";
  let previous: string | undefined;
  const lines = events.toReversed().map((event) => {
    const stamp = text(event, "timestamp");
    const kind = typeof field(event, "kind") === "string" ? text(event, "kind") : "?";
    const date = parseTimestamp(stamp);
    let time = Array.from(stamp).slice(0, RAW_TIME_CHARS).join("");
    if (date !== undefined) {
      time = formatTime(date, previous);
      previous = date.toDateString();
    }
    return `${painted(screen, "muted", `    ${padEnd(time, TIME_COLUMN)}`)}${painted(screen, KIND_TONES[kind] ?? "heading", padEnd(kind, KIND_COLUMN))}${text(event, "detail")}\n`;
  });
  return `${painted(screen, "muted", "  Recent events:")}\n${lines.join("")}`;
}

export function autonomySection(screen: Screen, autonomy: unknown): string {
  const rows = new Rows();
  autonomyRows(rows, autonomy);
  const events = autonomyEvents(screen, autonomy);
  return `${sectionHeader(screen, "autonomy", "")}${rows.drawn(screen)}${events === "" ? "" : `\n${events}`}`;
}

function nextWake(next: unknown, now: Date): string {
  const thread = field(next, "thread");
  const name = typeof thread === "string" ? `wake asked for in "${thread}"` : text(next, "trigger");
  const at = parseTimestamp(text(next, "at"));
  if (at === undefined || at <= now) return `next ${name} due now`;
  return `next ${name} in ${compactDuration(Math.trunc((at.getTime() - now.getTime()) / 1000))}`;
}

export function triggersRow(triggers: unknown, character: string, now: Date): readonly [string, Tint] {
  const total = listed(triggers, "triggers").length;
  const notRunning = listed(triggers, "not_running").length;
  if (field(triggers, "enabled") === false) return [`switched off ${DOT} nothing fires`, "warn"];
  if (total === 0 && notRunning === 0 && listed(triggers, "asked").length === 0) return [`none ${DOT} nothing wakes ${character}`, "warn"];
  const next = field(triggers, "next_wake");
  const due = next === undefined ? "none due" : nextWake(next, now);
  if (notRunning === 0) return [`${String(total)} ${DOT} ${due}`, "plain"];
  return [`${String(total)} ${DOT} ${due} ${DOT} ${String(notRunning)} not running`, "warn"];
}

export function triggersSection(screen: Screen, triggers: unknown, character: string, dormant: boolean): string {
  let drawn = section(screen, "triggers", `TRIGGERS.toml in ${character}'s workspace`);
  if (field(triggers, "enabled") === false) drawn += warning(screen, "switched off, so nothing fires");
  else if (dormant) drawn += warning(screen, `${character} is dormant, so nothing fires until you write`);
  const each = listed(triggers, "triggers");
  const notRunning = listed(triggers, "not_running");
  const asked = listed(triggers, "asked");
  if (each.length === 0 && notRunning.length === 0 && asked.length === 0) return drawn + empty(screen, `none, so nothing wakes ${character} on its own`);
  const rows = new Rows();
  for (const trigger of each) {
    rows.add(text(trigger, "name"), text(trigger, "does"));
    rows.add("", text(trigger, "status"), { tone: "muted" });
  }
  for (const wake of asked) {
    rows.add(`"${text(wake, "thread")}"`, text(wake, "does"));
    rows.add("", text(wake, "status"), { tone: "muted" });
  }
  return drawn + rows.drawn(screen) + notRunning.map((problem) => warning(screen, typeof problem === "string" ? problem : "")).join("");
}

function elapsed(item: unknown): string {
  return compactDuration(signed(item, "running_secs") ?? 0);
}

function stopping(window: unknown): string {
  return `stopping once this finishes, by ${localTimestamp(text(window, "deadline"))} at the latest`;
}

export function runningRow(running: unknown): readonly [string, Tint] {
  const work = listed(running, "work");
  const window = present(running, "shutdown");
  const busy = work.map((item) => `${text(item, "kind")} for ${text(item, "character")} ${DOT} ${elapsed(item)}`).join(", ");
  if (window !== undefined) return [work.length === 0 ? `nothing ${DOT} stopping` : `${busy} ${DOT} ${stopping(window)}`, "warn"];
  return work.length === 0 ? [`nothing ${DOT} safe to restart`, "good"] : [busy, "active"];
}

export function runningSection(screen: Screen, running: unknown): string {
  const work = listed(running, "work");
  const window = present(running, "shutdown");
  if (work.length === 0 && window === undefined) return section(screen, "running") + empty(screen, "nothing running; safe to restart");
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
  if (typeof error === "string") return drawn + warning(screen, `the chat log index could not be read: ${error}`);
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

export function statusView(screen: Screen, data: unknown, character: string, now: Date): string {
  const name = character === "" ? text(data, "character") : character;
  const rows = new Rows();
  const since = field(data, "halted_since");
  if (typeof since === "string") rows.add("stopped", `since ${localTimestamp(since)}: no model calls, wakes or trigger checks until \`shore resume\``, { tone: "bad" });
  const model = text(data, "active_model");
  rows.add("model", model === "" ? "(none set)" : model, { tone: model === "" ? "warn" : "plain" });
  rows.add("session", sessionLine(data));
  const autonomy = present(data, "autonomy");
  if (autonomy !== undefined) autonomyRows(rows, autonomy);
  const triggers = field(data, "triggers");
  if (triggers !== undefined) {
    const [line, tone] = triggersRow(triggers, name, now);
    rows.add("triggers", line, { tone });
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
  const events = autonomy === undefined ? "" : autonomyEvents(screen, autonomy);
  if (events !== "") drawn += `\n${events}`;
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
  if (name === "autonomy") return autonomySection(screen, raw);
  if (name === "history_index") return historySection(screen, raw);
  if (name === "mcp") return mcpSection(screen, raw);
  if (name === "running") return runningSection(screen, raw);
  if (name === "triggers") return triggersSection(screen, raw, text(data, "character"), text(field(data, "autonomy"), "state") === "Dormant");
  return otherSection(screen, name, raw);
}

export function haltText(data: unknown): string {
  if (field(data, "halted") !== true) return "Running. Shore may call models and start wakes and trigger checks again.";
  const at = field(data, "since");
  return `Stopped${typeof at === "string" ? ` since ${localTimestamp(at)}` : ""}. Shore calls no model and starts no wake or trigger check until \`shore resume\`.`;
}

export function presenceText(data: unknown): string {
  const on = listed(data, "statuses").flatMap((status) => {
    const name = field(status, "status");
    const at = field(status, "set_at");
    return typeof name === "string" && typeof at === "string" ? [[name, at] as const] : [];
  });
  const used = listed(data, "history").filter((name): name is string => typeof name === "string" && !on.some(([status]) => status === name));
  const now = on.length === 0 ? "No status is on." : `On: ${on.map(([status, at]) => `"${status}" since ${localTimestamp(at)}`).join(", ")}.`;
  return used.length === 0 ? now : `${now}\nUsed before: ${used.join(", ")}.`;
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
  if (known.length === 0) throw new Error("this daemon does not report status sections; it is older than the client");
  if (!known.includes(asked)) throw new Error(`no status section named ${JSON.stringify(asked)}; shore has ${known.join(", ")}`);
  if (json) printJson(terminal, field(data, asked) ?? null);
  else terminal.out(statusSection(screenOf(terminal), data, asked) ?? "");
}

async function setPresence(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const nonEmpty = (name: string): string[] | undefined => (list(invocation, name).length === 0 ? undefined : [...list(invocation, name)]);
  const data = await connection.operation("presence", {
    ...optional("on", nonEmpty("status")),
    ...optional("off", nonEmpty("off")),
    ...optional("clear", flag(invocation, "clear") || undefined),
    ...optional("forget", nonEmpty("forget")),
  }, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(`${presenceText(data)}\n`);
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
  about: "Show daemon and session status",
  options: [{ long: "section", value: "SECTION", help: "Show only one section; every section is shown by default", completes: "sections" }, JSON_OPTION],
  run: showStatus,
};

export const PRESENCE: CommandSpec = {
  name: "presence",
  about: "Show the statuses your characters see for you, and turn them on or off",
  args: [{ name: "STATUS", help: "Statuses to turn on, new or used before; one already on keeps its time", optional: true, many: true, completes: "statuses" }],
  options: [
    { long: "off", value: "STATUS", help: "A status to turn off; repeat it for more", repeats: true, completes: "statuses-on" },
    { long: "clear", help: "Turn every status off, apart from any this command turns on" },
    { long: "forget", value: "STATUS", help: "A status to stop offering, for a typo; repeat it for more", repeats: true, completes: "statuses" },
    JSON_OPTION,
  ],
  run: setPresence,
};

export const STOP: CommandSpec = {
  name: "stop",
  about: "Stop everything at once: cut off every model call in flight and start none, nor any wake or trigger check, until `shore resume`",
  options: [JSON_OPTION],
  run: (invocation) => setHalt(invocation, true),
};

export const RESUME: CommandSpec = {
  name: "resume",
  about: "Let Shore call models and start wakes and trigger checks again after `shore stop`",
  options: [JSON_OPTION],
  run: (invocation) => setHalt(invocation, false),
};

export const STATUS_COMMANDS: readonly CommandSpec[] = [STATUS, PRESENCE, STOP, RESUME];
