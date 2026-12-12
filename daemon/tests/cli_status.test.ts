import { afterEach, describe, expect, test } from "bun:test";

import { ROOT } from "../src/cli/commands.ts";
import { candidates, daemonLookup } from "../src/cli/completion.ts";
import type { Screen } from "../src/cli/drawing.ts";
import { activitySection, autonomyEvents, autonomySection, compactDuration, densityBlock, haltText, hourTone, localTimestamp, presenceText, statusSection, statusView, triggersRow, triggersSection } from "../src/cli/status.ts";
import { captured } from "./support/cli.ts";
import { output, standIn, type Call, type StandIn } from "./support/cli_stand_in.ts";

const running: StandIn[] = [];
const PLAIN: Screen = { coloured: false, decorated: false, width: 80 };
const COLOURED: Screen = { coloured: true, decorated: true, width: 80 };
const NARROW: Screen = { ...PLAIN, width: 40 };
const ESC = String.fromCharCode(27);
const TONES = { muted: 8, heading: 15, active: 14, good: 10, warn: 11, bad: 9, thinking: 13 } as const;
const NOW = new Date(1_795_521_600_000);
const SPREAD = Array.from({ length: 24 }, (_, hour) => [0, 1, 2, 4, 8][hour] ?? 0);
const STOPPED = "Stopped since this morning: no model calls, wakes or schedule checks until `shore resume`\n";

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

function answering(data: (call: Call) => unknown): StandIn {
  const daemon = standIn((call) => output(call, data(call)));
  running.push(daemon);
  return daemon;
}

function sent(daemon: StandIn): unknown[][] {
  return daemon.calls.map((call): unknown[] => [call.name, call.body]);
}

function toned(tone: keyof typeof TONES, text: string): string {
  return `${ESC}[38;5;${String(TONES[tone])}m${text}${ESC}[0m`;
}

function words(text: string): string[] {
  return text.replace(/\n$/, "").split("\n").map((line) => line.split(/\s+/).filter((word) => word !== "").join(" "));
}

function rule(title: string, width = 80): string {
  const head = `── ${title} `;
  return head + "─".repeat(width - Array.from(head).length);
}

function at(seconds: number): string {
  return new Date(NOW.getTime() + seconds * 1000).toISOString();
}

function day<T>(value: T): T[] {
  return Array.from({ length: 24 }, () => value);
}

function report(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    character: "ada", keepalive_halts: [], turn_count: 3, active_model: null, config_dir: "/config", data_dir: "/data", cache_dir: "/cache",
    pending_deferred_edit_count: 0, pending_deferred_edits: [], tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
    autonomy: null, activity: null, history_index: null, sections: [], ...more,
  };
}

function activity(histogram: readonly number[], classes: readonly string[], messages: number): Record<string, unknown> {
  return { hour_histogram: histogram, hour_classifications: classes, message_count: messages, has_sufficient_heatmap: true, engagement_score: 0.75, sessions_per_day: 2.5 };
}

const statusShown = (data: unknown, character = ""): string[] => words(statusView(PLAIN, data, character, NOW));
const sectionShown = (data: unknown, name: string): string[] => words(statusSection(PLAIN, data, name) ?? "").slice(1);

describe("the status view", () => {
  test("says first when shore is stopped, and how to start it again", () => {
    expect(statusShown({ character: "ada", turn_count: 1, halted_since: "this morning" }).slice(1, 3)).toEqual([
      "stopped since this morning: no model calls, wakes or schedule checks until `shore resume`",
      "model (none set)",
    ]);
    expect(statusView(COLOURED, { character: "ada", halted_since: "now" }, "", NOW)).toContain(toned("bad", "since now: no model calls, wakes or schedule checks until `shore resume`"));
  });

  test("names the character and says what it runs and how much history it holds", () => {
    expect(statusShown({ character: "ada", turn_count: 1 }).slice(0, 3)).toEqual([rule("ada"), "model (none set)", "session 1 turn in history"]);
    expect(statusShown({ character: "ada", active_model: "opus", turn_count: 3, context_tokens: 12_500, pending_deferred_edit_count: 0, autonomy: null, running: null, keepalive_halts: [], history_index: null }, "bo")).toEqual([
      rule("bo"), "model opus", "session 3 turns · 12.5K tokens in history",
    ]);
    const coloured = statusView(COLOURED, { character: "ada", active_model: "opus" }, "", NOW);
    expect(coloured).toContain(`  opus\n`);
    expect(statusView(COLOURED, { character: "ada" }, "", NOW)).toContain(toned("warn", "(none set)"));
  });

  test("adds what is pending, running, halted and indexed when there is any", () => {
    const data = {
      character: "ada", active_model: "opus", turn_count: 0, pending_deferred_edit_count: 2,
      mcp: { configured: 3, connected: 2, unavailable: 1 },
      running: { work: [{ kind: "wake", character: "ada", running_secs: 75 }], shutdown: { deadline: "soon" } },
      keepalive_halts: [{ character: "ada", model: "opus", reason: "cache cold" }, { character: "bo" }],
      autonomy: { state: "Active", wakes_without_user: 1, dormant_after_wakes: 3, recent_events: [{ timestamp: "earlier", kind: "wake", detail: "woke up" }] },
      history_index: { messages: 40 },
    };
    expect(statusShown(data).slice(1)).toEqual([
      "model opus",
      "session 0 turns in history",
      "wakes 2 of 3 left before going dormant",
      "pending edits 2",
      "running wake for ada · 1m · stopping once this finishes, by soon at the latest",
      "mcp 2/3 connected · 1 unavailable",
      "",
      "! keepalive halted for opus on ada: cache cold",
      "! keepalive halted for bo",
      "",
      "Recent events:",
      "earlier wake woke up",
      "",
      rule("chat logs"),
      "messages 40",
    ]);
    expect(statusView(COLOURED, data, "", NOW)).toContain(toned("warn", "2"));
    expect(statusShown({ character: "ada", pending_deferred_edit_count: 1 })).toContain("pending edits 1");
    expect(statusShown({ character: "ada", keepalive_halts: [{ character: "ada", model: "", reason: "" }] }).slice(-2)).toEqual(["", "! keepalive halted for ada"]);
  });

  test("a count that isn't a whole number of zero or more counts as none", () => {
    expect(statusShown({ character: "ada", turn_count: -2, context_tokens: 1.5 })[2]).toBe("session 0 turns in history");
    expect(statusShown({ character: "ada", turn_count: 2.5, context_tokens: -100 })[2]).toBe("session 0 turns in history");
  });

  test("leaves out the parts the daemon sent nothing for", () => {
    expect(statusShown({ character: "ada", autonomy: { state: "Dormant", recent_events: [{ timestamp: "t", kind: "tool_use", detail: "read" }] }, keepalive_halts: [] })).toEqual([
      rule("ada"), "model (none set)", "session 0 turns in history", "wakes dormant until you write",
    ]);
  });

  test("sums up MCP servers only when some are configured, and warns when one is down", () => {
    const mcpRow = (mcp: unknown): string | undefined => statusShown({ character: "ada", mcp }).find((line) => line.startsWith("mcp "));
    expect(mcpRow({ configured: 2, connected: 2, unavailable: 0 })).toBe("mcp 2/2 servers connected");
    expect(mcpRow({ configured: 1, connected: 1, unavailable: 0 })).toBe("mcp 1/1 servers connected");
    expect(mcpRow({ configured: 0, connected: 0, unavailable: 0 })).toBeUndefined();
    const colour = (mcp: unknown): string => statusView(COLOURED, { character: "ada", mcp }, "", NOW);
    expect(colour({ configured: 2, connected: 2, unavailable: 0 })).toContain("  2/2 servers connected\n");
    expect(colour({ configured: 2, connected: 1, unavailable: 1 })).toContain(toned("warn", "1/2 connected · 1 unavailable"));
  });

  test("the running row says whether it is safe to restart", () => {
    const runningRow = (state: unknown): string | undefined => statusShown({ character: "ada", running: state }).find((line) => line.startsWith("running "));
    expect(runningRow({ work: [] })).toBe("running nothing · safe to restart");
    expect(runningRow({ work: [{ kind: "wake", character: "ada" }] })).toBe("running wake for ada · 0s");
    expect(runningRow({ work: [], shutdown: { deadline: "soon" } })).toBe("running nothing · stopping");
    expect(runningRow({ work: [{ kind: "wake", character: "ada", running_secs: 75 }, { kind: "recap", character: "bo", running_secs: 5 }], shutdown: null })).toBe("running wake for ada · 1m, recap for bo · 5s");
    const colour = (state: unknown): string => statusView(COLOURED, { character: "ada", running: state }, "", NOW);
    expect(colour({ work: [] })).toContain(toned("good", "nothing · safe to restart"));
    expect(colour({ work: [], shutdown: { deadline: "soon" } })).toContain(toned("warn", "nothing · stopping"));
    expect(colour({ work: [{ kind: "wake", character: "ada", running_secs: 5 }] })).toContain(toned("active", "wake for ada · 5s"));
    expect(colour({ work: [{ kind: "wake", character: "ada", running_secs: 5 }], shutdown: { deadline: "soon" } })).toContain(toned("warn", "wake for ada · 5s · stopping once this finishes, by soon at the latest"));
  });

  test("a schedules report adds its row, named for the character shown", () => {
    const shown = statusShown({ character: "ada", triggers: { enabled: true, triggers: [], not_running: [] } }, "bo");
    expect(shown).toContain("schedules none · nothing wakes bo");
    expect(statusView(COLOURED, { character: "ada", triggers: { enabled: true, triggers: [{ name: "lamp" }], not_running: [] } }, "", NOW)).toContain("  1 · none due\n");
  });
});

describe("status sections", () => {
  test("a section that has not started says what it waits on", () => {
    const data = { autonomy: null, activity: null, history_index: null, mcp: null, keepalive: null };
    expect(sectionShown(data, "autonomy")).toEqual(["(not started · schedules start with your first message)"]);
    expect(sectionShown(data, "activity")).toEqual(["(nothing recorded yet · activity is learned from your messages)"]);
    expect(sectionShown(data, "history_index")).toEqual(["(no history index for this character)"]);
    expect(sectionShown(data, "mcp")).toEqual(["(no MCP servers configured)"]);
    expect(sectionShown(data, "keepalive")).toEqual(["(not started)"]);
    expect(words(statusSection(PLAIN, data, "keepalive") ?? "")[0]).toBe(rule("keepalive"));
  });

  test("a section the daemon did not send is not written", () => {
    expect(statusSection(PLAIN, {}, "autonomy")).toBeUndefined();
  });

  test("the running section lists each piece of work and when the daemon will stop", () => {
    expect(sectionShown({ running: { work: [
      { kind: "wake", character: "ada", running_secs: 75, thread: "main", started_at: "earlier" },
      { kind: "recap", character: "bo", running_secs: 5, thread: "", started_at: "just now" },
    ], shutdown: { deadline: "soon" } } }, "running")).toEqual([
      "wake ada · 1m · thread main · since earlier",
      "recap bo · 5s · since just now",
      "shutdown stopping once this finishes, by soon at the latest",
    ]);
    expect(sectionShown({ running: { work: [], shutdown: { deadline: "soon" } } }, "running")).toEqual(["shutdown stopping once this finishes, by soon at the latest"]);
    expect(sectionShown({ running: { work: [], shutdown: null } }, "running")).toEqual(["(nothing running; safe to restart)"]);
    const coloured = statusSection(COLOURED, { running: { work: [{ kind: "wake", character: "ada", running_secs: 1, started_at: "x" }], shutdown: { deadline: "soon" } } }, "running") ?? "";
    expect(coloured).toContain(toned("active", "ada · 1s · since x"));
    expect(coloured).toContain(toned("warn", "stopping once this finishes, by soon at the latest"));
  });

  test("the chat log section says how many messages are indexed and why indexing fails", () => {
    const index = (history: unknown): string[] => sectionShown({ history_index: history }, "history_index");
    expect(index({ messages: 0 })).toEqual(["(no messages indexed yet)"]);
    expect(index({ messages: 12 })).toEqual(["messages 12"]);
    expect(index({ error: "locked" })).toEqual(["! the chat log index could not be read: locked"]);
    expect(index({ messages: 12, background: { last_error: "disk full", failures: 2, retry_in_secs: 30 } })).toEqual(["messages 12", "indexing failing", "last error disk full", "failures 2", "retrying in 30s"]);
    expect(index({ messages: 12, background: { last_error: "disk full" } })).toEqual(["messages 12", "indexing failing", "last error disk full", "failures 0"]);
    expect(index({ messages: 12, background: { failures: 3, retry_in_secs: 30 } })).toEqual(["messages 12"]);
    expect(index({ messages: 1, background: { last_error: "x", failures: 1, retry_in_secs: 0 } }).slice(-1)).toEqual(["retrying in 0s"]);
    expect(index({ messages: 1, background: { last_error: "x", retry_in_secs: -5 } }).slice(-1)).toEqual(["failures 0"]);
    expect(statusSection(COLOURED, { history_index: { messages: 1, background: { last_error: "x" } } }, "history_index")).toContain(toned("bad", "failing"));
  });

  test("the MCP section lists each server with its state, transport, tools and last error", () => {
    expect(sectionShown({ mcp: { servers: [] } }, "mcp")).toEqual(["(no MCP servers configured)"]);
    expect(sectionShown({ mcp: {} }, "mcp")).toEqual(["(no MCP servers configured)"]);
    const servers = { mcp: { servers: [
      { name: "files", state: "connected", transport: "stdio", connected_tools: 4 },
      { name: "web", state: "failed", transport: "", connected_tools: 0, next_retry_at: "12:00", last_error: "refused" },
    ] } };
    expect(sectionShown(servers, "mcp")).toEqual(["files connected · stdio · 4 tools", "web failed · retry 12:00 · refused"]);
    const coloured = statusSection(COLOURED, servers, "mcp") ?? "";
    expect(coloured).toContain("  connected · stdio · 4 tools\n");
    expect(coloured).toContain(toned("warn", "failed · retry 12:00 · refused"));
    expect(coloured).not.toContain(toned("warn", "connected · stdio · 4 tools"));
  });

  test("any other section lists its fields, or says 0 when every count is zero", () => {
    const other = (value: unknown): string[] => sectionShown({ keepalive: value }, "keepalive");
    expect(other({ pings: 0, misses: 0 })).toEqual(["0"]);
    expect(other({ pings: 3, misses: 0 })).toEqual(["pings 3", "misses 0"]);
    expect(other({ pings: -1 })).toEqual(["pings -1"]);
    expect(other({})).toEqual(["(nothing recorded)"]);
    expect(other("on")).toEqual(["(nothing recorded)"]);
    expect(other({ last_ping: null, enabled: true, model: "opus", targets: [1, 2], window: {}, rate: 2.5 })).toEqual([
      "last ping (none)", "enabled true", "model opus", "targets 2 entries", "window (table)", "rate 2.5",
    ]);
  });

  test("the schedules and autonomy sections are drawn in full, and the schedules section knows when the character is dormant", () => {
    const data = { character: "ada", autonomy: { state: "Dormant", recent_events: [] }, triggers: { enabled: true, triggers: [{ name: "lamp", does: "every 1h", status: "hasn't run yet" }], not_running: [] } };
    expect(sectionShown(data, "triggers")[0]).toBe("! ada is dormant, so nothing runs until you write");
    expect(sectionShown({ ...data, autonomy: { state: "Active" } }, "triggers")[0]).toBe("lamp every 1h");
    expect(words(statusSection(PLAIN, data, "autonomy") ?? "")).toEqual([rule("autonomy"), "wakes dormant until you write"]);
    expect(words(statusSection(NARROW, { activity: activity(SPREAD, day("normal"), 3) }, "activity") ?? "")[0]).toBe(rule("activity", 40));
  });
});

describe("autonomy", () => {
  const rows = (autonomy: unknown): string[] => words(autonomySection(NARROW, autonomy)).slice(1);

  test("last active counts in the largest two units that fit", () => {
    const cases: readonly (readonly [number, string])[] = [[0, "0s"], [59, "59s"], [60, "1m"], [3599, "59m"], [3600, "1h 0m"], [86_399, "23h 59m"], [86_400, "1d 0h"], [90_061, "1d 1h"], [-61, "-1m"]];
    for (const [seconds, shown] of cases) expect([seconds, rows({ seconds_since_user: seconds, state: "Dormant" })[0]]).toEqual([seconds, `last active ${shown} ago`]);
    expect(compactDuration(-90_061)).toBe("-1d 1h");
  });

  test("last active adds the local time it was, when the daemon says", () => {
    const stamp = new Date(2026, 10, 17, 9, 5).toISOString();
    expect(rows({ seconds_since_user: 60, last_user_at: stamp, state: "Dormant" })[0]).toBe("last active 1m ago (2026-11-17 09:05)");
    expect(autonomySection(PLAIN, { seconds_since_user: 60, last_user_at: "later", state: "Dormant" })).toContain("1m ago  (later)\n");
    expect(rows({ seconds_since_user: 60, last_user_at: "", state: "Dormant" })[0]).toBe("last active 1m ago");
    expect(rows({ seconds_since_user: 1.5, state: "Dormant" })[0]).toBe("wakes dormant until you write");
  });

  test("an active character shows how many wakes it has left before going dormant", () => {
    expect(rows({ state: "Active", wakes_without_user: 1, dormant_after_wakes: 3, recent_events: [] })).toEqual(["wakes 2 of 3 left before going dormant"]);
    expect(rows({ state: "Active", wakes_without_user: 5, dormant_after_wakes: 3, recent_events: [] })).toEqual(["wakes 0 of 3 left before going dormant"]);
    expect(rows({ wakes_without_user: 1, dormant_after_wakes: 1 })).toEqual(["wakes 0 of 1 left before going dormant"]);
    expect(rows({ state: "dormant" })).toEqual(["wakes dormant until you write"]);
  });

  test("a dormant character is shown as waiting for the user", () => {
    expect(rows({ state: "Dormant", wakes_without_user: 3, dormant_after_wakes: 3, recent_events: [] })).toEqual(["wakes dormant until you write"]);
  });

  test("recent events are listed after the rows, newest last, without tool uses", () => {
    expect(rows({ state: "Dormant", recent_events: [{ timestamp: "earlier", kind: "wake", detail: "woke up" }, { timestamp: "earlier", kind: "tool_use", detail: "read a file" }] })).toEqual([
      "wakes dormant until you write", "", "Recent events:", "earlier wake woke up",
    ]);
    expect(rows({ state: "Dormant", recent_events: [{ timestamp: "earlier", kind: "tool_use", detail: "read a file" }] })).toEqual(["wakes dormant until you write"]);
    expect(autonomyEvents(PLAIN, { recent_events: [{ timestamp: "2026-11-17T09:00:00Z, long", kind: "wake" }, { kind: 3 }] })).toBe(
      `  Recent events:\n    ${" ".repeat(16)}?${" ".repeat(16)}\n    2026-11-        wake             \n`,
    );
  });

  test("an event's time drops the date until the day changes", () => {
    const local = (date: number, hour: number): string => new Date(2026, 10, date, hour, 0).toISOString();
    const drawn = autonomyEvents(PLAIN, { recent_events: [{ timestamp: local(18, 8), kind: "wake", detail: "c" }, { timestamp: local(17, 22), kind: "wake", detail: "b" }, { timestamp: local(17, 21), kind: "wake", detail: "a" }] });
    expect(words(drawn).slice(1)).toEqual(["21:00 wake a", "22:00 wake b", "Nov 18 · 08:00 wake c"]);
  });

  test("each kind of recent event is in its own colour", () => {
    const kinds = [["tick_fired", "active"], ["message_sent", "good"], ["wake", "good"], ["message_skipped", "muted"], ["dormant", "bad"], ["call_failed", "bad"], ["dormant_ping", "thinking"], ["timeout", "warn"], ["budget_paused", "warn"], ["recap_written", "heading"]] as const;
    const drawn = autonomyEvents(COLOURED, { recent_events: kinds.map(([kind]) => ({ timestamp: "2026-11-17T09:00:00Z", kind, detail: "d" })) });
    for (const [kind, tone] of kinds) expect([kind, drawn.includes(toned(tone, kind.padEnd(17)))]).toEqual([kind, true]);
    expect(drawn).toContain(toned("muted", "  Recent events:"));
  });
});

describe("the activity heatmap", () => {
  const lines = (screen: Screen, data: unknown): string[] => activitySection(screen, data).split("\n").slice(0, -1);
  const normal = day("normal");

  test("a density is drawn as one of eight rising blocks, or a shade when next to nothing", () => {
    const cases: readonly (readonly [number, string])[] = [[0, "░"], [0.049, "░"], [0.05, "▁"], [1 / 7, "▂"], [2 / 7, "▃"], [3 / 7, "▄"], [4 / 7, "▅"], [5 / 7, "▆"], [6 / 7, "▇"], [1, "█"], [1.5, "█"], [0.5, "▅"]];
    for (const [density, block] of cases) expect([density, densityBlock(density)]).toEqual([density, block]);
  });

  test("draws each hour on a log scale of the busiest hour", () => {
    expect(lines(NARROW, activity(SPREAD, normal, 3))).toEqual([
      rule("activity", 40),
      `${" ".repeat(15)}░▃▅▆█${"░".repeat(19)}`,
      "               0  3  6  9  12 15 18 21",
      "  engagement   0.75 · 2.5 sessions/day · 3 messages",
      "",
    ]);
    expect(lines(NARROW, activity(day(0), normal, 1))).toEqual([
      rule("activity", 40),
      `${" ".repeat(15)}${"░".repeat(24)}`,
      "               0  3  6  9  12 15 18 21",
      "  engagement   0.75 · 2.5 sessions/day · 1 message",
      "",
    ]);
  });

  test("each hour is scaled against the busiest one, however small", () => {
    const blocks = (histogram: readonly number[]): string => (lines(NARROW, activity(histogram, normal, 3))[1] ?? "").trim().slice(0, 3);
    expect(blocks([0.5, 0.25, ...day(0).slice(2)])).toBe("█▆░");
    expect(blocks([6, 8, ...day(0).slice(2)])).toBe("▇█░");
  });

  test("a heatmap with too little behind it says it is sparse", () => {
    expect(lines(NARROW, { ...activity(SPREAD, normal, 3), has_sufficient_heatmap: false })[0]).toBe(`── activity · sparse ${"─".repeat(19)}`);
    expect(lines(NARROW, { ...activity(SPREAD, normal, 3), engagement_score: "high", sessions_per_day: null })[3]).toBe("  engagement   0.00 · 0.0 sessions/day · 3 messages");
  });

  test("colours peak hours and mutes quiet ones", () => {
    const classes = normal.map((name, hour) => (hour === 3 ? "peak" : hour === 5 ? "trough" : name));
    const blocks = ["░", "▃", "▅", "▆", "█"];
    const expected = classes.map((name, hour) => toned(name === "peak" ? "active" : name === "trough" ? "muted" : "heading", blocks[hour] ?? "░")).join("");
    const drawn = activitySection({ ...COLOURED, width: 40 }, activity(SPREAD, classes, 3));
    expect(drawn).toContain(`${toned("muted", " ".repeat(15))}${expected}\n`);
    expect(drawn).toContain(toned("muted", "               0  3  6  9  12 15 18 21"));
    expect([hourTone("peak"), hourTone("trough"), hourTone("normal")]).toEqual(["active", "muted", "heading"]);
  });

  test("with no messages it says so, and a malformed day shows nothing", () => {
    expect(lines(NARROW, activity(SPREAD, normal, 0))).toEqual([rule("activity", 40), "  nothing recorded yet · activity is learned from your messages", ""]);
    expect(activitySection(NARROW, activity(SPREAD.slice(0, 23), normal, 3))).toBe("");
    expect(activitySection(NARROW, activity(SPREAD, normal.slice(0, 23), 3))).toBe("");
    expect(activitySection(NARROW, activity([...SPREAD.slice(0, 23), "x" as unknown as number], normal, 3))).toBe("");
    expect(activitySection(NARROW, { ...activity(SPREAD, normal, 3), hour_classifications: [...normal.slice(0, 23), 7] })).toBe("");
  });
});

describe("schedules", () => {
  const row = (triggers: unknown): readonly [string, unknown] => triggersRow(triggers, "ada", NOW);

  test("the row counts the schedules and says which is due next and when", () => {
    const listed = [{ name: "lamp" }, { name: "tide" }];
    expect(row({ enabled: true, next_wake: { trigger: "lamp", at: at(7_800) }, triggers: listed, not_running: [] })).toEqual(["2 · next lamp in 2h 10m", "plain"]);
    expect(row({ enabled: true, next_wake: { trigger: "lamp", at: at(0) }, triggers: listed, not_running: [] })[0]).toBe("2 · next lamp due now");
    expect(row({ enabled: true, next_wake: { trigger: "lamp", at: at(1) }, triggers: listed, not_running: [] })[0]).toBe("2 · next lamp in 1s");
    expect(row({ enabled: true, next_wake: { trigger: "lamp", at: "soon" }, triggers: listed, not_running: [] })[0]).toBe("2 · next lamp due now");
    expect(row({ enabled: true, triggers: listed, not_running: [] })).toEqual(["2 · none due", "plain"]);
  });

  test("the row warns when nothing can wake the character or some schedules are not running", () => {
    expect(row({ enabled: false, triggers: [{ name: "lamp" }], not_running: [] })).toEqual(["switched off · nothing runs", "warn"]);
    expect(row({ enabled: true, triggers: [], not_running: [] })).toEqual(["none · nothing wakes ada", "warn"]);
    expect(row({ enabled: true, triggers: [], not_running: ["`lamp.md`: It needs one of `every`, `at`, `when` and `follows`, and only one."] })).toEqual(["0 · none due · 1 not running", "warn"]);
    expect(row({ triggers: [{ name: "lamp" }] })).toEqual(["1 · none due", "plain"]);
  });

  test("the row names a wake the character asked for when it starts first", () => {
    expect(row({ enabled: true, next_wake: { trigger: "", thread: "ring", at: at(2_400) }, triggers: [{ name: "lamp" }], not_running: [] })).toEqual(["1 · next wake asked for in \"ring\" in 40m", "plain"]);
    expect(row({ enabled: true, next_wake: { trigger: "", thread: "ring", at: at(0) }, triggers: [], not_running: [], asked: [{ thread: "ring" }] })).toEqual(["0 · next wake asked for in \"ring\" due now", "plain"]);
  });

  const shown = (triggers: unknown, dormant: boolean): string[] => triggersSection(PLAIN, triggers, "ada", dormant).replace(/\n$/, "").split("\n").map((line) => line.trimEnd());

  test("the section lists each schedule with what it does and its status, then the ones not running", () => {
    const [header, ...body] = shown({
      enabled: true,
      triggers: [{ name: "lamp", does: "every 1h, wakes ada", status: "hasn't run yet" }, { name: "ferry", does: "every 2h, wakes ada in \"garden\"", status: "next soon" }],
      not_running: ["`tide.md`: It needs one of `every`, `at`, `when` and `follows`, and only one.", 7],
    }, false);
    expect(header).toStartWith("── schedules · ada's files with a scheduled section ─");
    expect(body).toEqual([
      "  lamp   every 1h, wakes ada",
      "         hasn't run yet",
      "  ferry  every 2h, wakes ada in \"garden\"",
      "         next soon",
      "  ! `tide.md`: It needs one of `every`, `at`, `when` and `follows`, and only one.",
      "  !",
    ]);
    expect(triggersSection(COLOURED, { triggers: [{ name: "lamp", does: "d", status: "s" }] }, "ada", false)).toContain(toned("muted", "s"));
  });

  test("the section lists the wakes the character asked for after its schedules", () => {
    const asked = [{ thread: "ring", does: "asked for from \"main\": Tell part two.", status: "starts at five" }];
    expect(shown({ enabled: true, triggers: [{ name: "lamp", does: "every 1h", status: "hasn't run yet" }], not_running: [], asked }, false).slice(1)).toEqual([
      "  lamp    every 1h", "          hasn't run yet", "  \"ring\"  asked for from \"main\": Tell part two.", "          starts at five",
    ]);
    expect(shown({ enabled: true, triggers: [], not_running: [], asked }, false)[1]).toBe("  \"ring\"  asked for from \"main\": Tell part two.");
  });

  test("the section says when nothing runs and when there are none", () => {
    const lamp = [{ name: "lamp", does: "every 1h", status: "hasn't run yet" }];
    expect(shown({ enabled: false, triggers: lamp, not_running: [] }, true)[1]).toBe("  ! switched off, so nothing runs");
    expect(shown({ enabled: true, triggers: lamp, not_running: [] }, true)[1]).toBe("  ! ada is dormant, so nothing runs until you write");
    expect(shown({ enabled: true, triggers: lamp, not_running: [] }, false)[1]).toBe("  lamp  every 1h");
    expect(shown({ enabled: true, triggers: [], not_running: [] }, false).slice(1)).toEqual(["  (none, so nothing wakes ada on its own)"]);
    expect(shown({ enabled: true, triggers: [], not_running: ["x"] }, false).slice(1)).toEqual(["  ! x"]);
  });
});

describe("times", () => {
  test("a timestamp is shown as local date and time, or as given when it can't be read", () => {
    expect(localTimestamp(new Date(2026, 0, 2, 3, 4).toISOString())).toBe("2026-01-02 03:04");
    expect(localTimestamp(new Date(2026, 11, 25, 23, 59).toISOString())).toBe("2026-12-25 23:59");
    expect(localTimestamp("this morning")).toBe("this morning");
  });
});

describe("stop and resume", () => {
  test("stop asks the daemon to stop everything, and says since when and how to start again", async () => {
    const daemon = answering(() => ({ halted: true, since: "this morning" }));
    expect(await daemon.run(["stop"])).toEqual({ code: 0, stdout: STOPPED, stderr: "" });
    expect(sent(daemon)).toEqual([["halt", { on: true }]]);
    expect(haltText({ halted: true, since: new Date(2026, 10, 17, 9, 5).toISOString() })).toStartWith("Stopped since 2026-11-17 09:05: ");
    expect(haltText({ halted: true })).toBe(STOPPED.replace(" since this morning", "").trimEnd());
  });

  test("resume asks the daemon to start again, and JSON prints what it answered", async () => {
    const daemon = answering(() => ({ halted: false }));
    expect(await daemon.run(["resume"])).toEqual({ code: 0, stdout: "Running: Shore can call models and start wakes and schedule checks again\n", stderr: "" });
    expect(sent(daemon)).toEqual([["halt", { on: false }]]);
    const raw = answering(() => ({ halted: true, since: "this morning" }));
    expect(JSON.parse((await raw.run(["stop", "--json"])).stdout)).toEqual({ halted: true, since: "this morning" });
    expect(JSON.parse((await raw.run(["resume", "--json"])).stdout)).toEqual({ halted: true, since: "this morning" });
  });
});

describe("presence", () => {
  test("turning statuses on sends them, and prints each one on with the others used before", async () => {
    const daemon = answering(() => ({ statuses: [{ status: "at work", set_at: "this morning" }, { status: "tired", set_at: "noon" }], history: ["tired", "at work", "asleep", "out"] }));
    expect(await daemon.run(["presence", "at work", "tired"])).toEqual({ code: 0, stdout: "On: \"at work\" since this morning, \"tired\" since noon\nUsed before: asleep, out\n", stderr: "" });
    expect(sent(daemon)).toEqual([["presence", { on: ["at work", "tired"] }]]);
  });

  test("off, clear and forget are sent together, and asking sends nothing", async () => {
    const swapped = answering(() => ({ statuses: [], history: ["asleep"] }));
    expect((await swapped.run(["presence", "in bed", "--off", "on the couch", "--clear", "--forget", "slep"])).stdout).toBe("No status is on\nUsed before: asleep\n");
    expect(sent(swapped)).toEqual([["presence", { on: ["in bed"], off: ["on the couch"], clear: true, forget: ["slep"] }]]);
    const shown = answering(() => ({ statuses: [{ status: "asleep", set_at: "last night" }], history: ["asleep"] }));
    expect((await shown.run(["presence"])).stdout).toBe("On: \"asleep\" since last night\n");
    expect(sent(shown)).toEqual([["presence", {}]]);
    expect((await answering(() => ({ statuses: [], history: [] })).run(["presence"])).stdout).toBe("No status is on\n");
    expect(JSON.parse((await answering(() => ({ statuses: [], history: ["asleep"] })).run(["presence", "--json"])).stdout)).toEqual({ statuses: [], history: ["asleep"] });
  });

  test("each presence command line sends exactly this", async () => {
    const daemon = answering(() => ({ statuses: [], history: [] }));
    const cases: readonly (readonly [readonly string[], Record<string, unknown>])[] = [
      [["presence"], {}],
      [["presence", "at work", "in bed"], { on: ["at work", "in bed"] }],
      [["presence", "--clear"], { clear: true }],
      [["presence", "in bed", "--off", "on the couch", "--off", "out"], { on: ["in bed"], off: ["on the couch", "out"] }],
      [["presence", "--forget", "slep"], { forget: ["slep"] }],
      [["presence", "--forget", "slep", "--forget", "tierd"], { forget: ["slep", "tierd"] }],
    ];
    for (const [argv] of cases) expect((await daemon.run(argv)).code).toBe(0);
    expect(sent(daemon)).toEqual(cases.map(([, body]) => ["presence", body]));
  });

  test("a status set at a readable time shows it in local time, and a malformed entry is skipped", () => {
    const stamp = new Date(2026, 10, 17, 9, 5).toISOString();
    expect(presenceText({ statuses: [{ status: "out", set_at: stamp }, { status: "half" }, { set_at: stamp }], history: ["out", 4, "in"] })).toBe("On: \"out\" since 2026-11-17 09:05\nUsed before: in");
  });

  test("a thread asked for with --thread isn't needed, so presence doesn't refuse it", async () => {
    const daemon = answering(() => ({ statuses: [], history: [] }));
    expect((await daemon.run(["--thread", "attic", "presence"])).code).toBe(0);
    const reading = await daemon.run(["--thread", "attic", "log"]);
    expect(reading.code).not.toBe(0);
    expect(reading.stderr).toContain("you asked for it with --thread");
  });
});

describe("the status command", () => {
  test("draws the daemon's report for the character it serves, or prints it as JSON", async () => {
    const daemon = answering(() => report({ active_model: "opus" }));
    expect(words((await daemon.run(["status"])).stdout)).toEqual([rule("ada"), "model opus", "session 3 turns in history"]);
    expect(JSON.parse((await daemon.run(["status", "--json"])).stdout)).toEqual(report({ active_model: "opus" }));
    expect(sent(daemon)).toEqual([["status", {}], ["status", {}]]);
  });

  test("a daemon's error is reported and nothing is printed", async () => {
    const daemon = standIn(() => [{ type: "error", code: "not_found", message: "no such thing" }]);
    running.push(daemon);
    expect(await daemon.run(["status"])).toEqual({ code: 1, stdout: "", stderr: "error: no such thing\n" });
  });

  test("a character the daemon is not serving is refused before anything is asked", async () => {
    const daemon = answering(() => report());
    const ran = await daemon.run(["--character", "bo", "status"]);
    expect([ran.code, ran.stderr]).toEqual([1, "error: no character named \"bo\"; `shore character` lists them\n"]);
    expect(daemon.calls).toEqual([]);
  });

  test("one section is shown alone, or printed as JSON", async () => {
    const daemon = answering(() => report({ sections: ["activity", "history_index"], activity: activity(day(0.5), day("normal"), 42) }));
    expect(words((await daemon.run(["status", "--section", "activity"])).stdout).join(" ")).toContain("sessions/day · 42 messages");
    expect(JSON.parse((await daemon.run(["status", "--section", "activity", "--json"])).stdout)).toMatchObject({ message_count: 42 });
    expect((await daemon.run(["status", "--section", "history_index", "--json"])).stdout).toBe("null\n");
    expect((await daemon.run(["status", "--section", "history_index"])).stdout).toBe(`${rule("history_index")}\n  (no history index for this character)\n`);
    const one = answering(() => report({ sections: ["activity"], activity: activity(day(0.5), day("normal"), 1) }));
    expect((await one.run(["status", "--section", "activity"])).stdout).toContain("sessions/day · 1 message\n");
    const none = answering(() => report({ sections: ["activity"], activity: activity(day(0.5), day("normal"), 0) }));
    expect((await none.run(["status", "--section", "activity"])).stdout).toContain("nothing recorded yet");
  });

  test("a section the daemon doesn't have is refused, and so is any section from a daemon that names none", async () => {
    const daemon = answering(() => report({ sections: ["activity", "mcp"] }));
    expect(await daemon.run(["status", "--section", "nope"])).toEqual({ code: 1, stdout: "", stderr: "error: no status section named \"nope\"; the sections are activity, mcp\n" });
    const old = answering(() => report());
    expect((await old.run(["status", "--section", "activity"])).stderr).toBe("error: this daemon doesn't report status sections; it is older than this CLI\n");
  });
});

describe("status and its schedules", () => {
  const LAMP = { name: "lamp", does: "every 1h, wakes ada, in `lamp.md`", status: "hasn't run yet" };
  const withTriggers = (state: string, nextWake: unknown, asked?: unknown): Record<string, unknown> => report({
    active_model: "anthropic:opus",
    autonomy: { state, wakes_without_user: 1, dormant_after_wakes: 3, dormant_after_idle_time_secs: 0, recent_events: [] },
    sections: ["autonomy", "triggers"],
    triggers: { enabled: true, next_wake: nextWake, triggers: [LAMP], not_running: [], asked: asked ?? [] },
  });
  const lamp = { trigger: "lamp", at: "2026-11-18T13:00:00+00:00" };
  const lines = async (data: Record<string, unknown>, argv: readonly string[]): Promise<string[]> => {
    const daemon = answering(() => data);
    const ran = await daemon.run(argv);
    expect([ran.code, sent(daemon)]).toEqual([0, [["status", {}]]]);
    return words(ran.stdout);
  };

  test("status has a row for the schedules saying which is due next", async () => {
    expect(await lines(withTriggers("Active", lamp), ["status"])).toContain("schedules 1 · next lamp due now");
  });

  test("the schedules section lists each one, and warns only while the character is dormant", async () => {
    expect((await lines(withTriggers("Active", lamp), ["status", "--section", "triggers"])).slice(1)).toEqual(["lamp every 1h, wakes ada, in `lamp.md`", "hasn't run yet"]);
    expect((await lines(withTriggers("Dormant", lamp), ["status", "--section", "triggers"]))[1]).toBe("! ada is dormant, so nothing runs until you write");
  });

  test("status names a wake the character asked for as next, and lists it in the schedules section", async () => {
    const reply = withTriggers("Active", { trigger: "", thread: "ring", at: "2026-11-18T13:00:00+00:00" }, [{ thread: "ring", does: "asked for from \"main\": Tell part two.", status: "starts Wednesday 2026-11-18 · 1:00 PM" }]);
    expect(await lines(reply, ["status"])).toContain("schedules 1 · next wake asked for in \"ring\" due now");
    expect((await lines(reply, ["status", "--section", "triggers"])).slice(3)).toEqual(["\"ring\" asked for from \"main\": Tell part two.", "starts Wednesday 2026-11-18 · 1:00 PM"]);
  });
});

describe("completing status and presence command lines", () => {
  test("the daemon supplies the sections, the statuses used before, and the ones on", async () => {
    const daemon = answering((call) => (call.name === "status" ? report({ sections: ["autonomy", "mcp"] }) : { statuses: [{ status: "tired", set_at: "noon" }], history: ["tired", "asleep"] }));
    const lookup = daemonLookup(captured(daemon.env));
    const none = { given: new Map<string, string>() };
    expect(await lookup("sections", none)).toEqual([{ value: "autonomy" }, { value: "mcp" }]);
    expect(await lookup("statuses", none)).toEqual([{ value: "tired" }, { value: "asleep" }]);
    expect(await lookup("statuses-on", none)).toEqual([{ value: "tired" }]);
  });

  test("each position offers the values it accepts", async () => {
    const offered = async (input: string): Promise<string[]> => {
      const parts = input.split(" ");
      const current = parts.pop() ?? "";
      return (await candidates(ROOT, parts.filter((word) => word !== ""), current, async (completes) => [{ value: completes }])).map((candidate) => candidate.value);
    };
    expect(await offered("status --section ")).toEqual(["sections"]);
    expect(await offered("presence ")).toEqual(["statuses"]);
    expect(await offered("presence --off ")).toEqual(["statuses-on"]);
    expect(await offered("presence --forget ")).toEqual(["statuses"]);
  });
});
