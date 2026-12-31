import { afterEach, describe, expect, test } from "bun:test";

import { ROOT } from "../src/cli/commands.ts";
import { candidates, daemonLookup } from "../src/cli/completion.ts";
import type { Screen } from "../src/cli/drawing.ts";
import { activitySection, remindersRow, remindersSection, compactDuration, densityBlock, haltText, hourTone, localTimestamp, statusSection, statusView } from "../src/cli/status.ts";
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
const PAUSED = "Paused since this morning: model calls and reminders won’t run until `shore resume`\n";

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
    activity: null, history_index: null, sections: [], ...more,
  };
}

function activity(histogram: readonly number[], classes: readonly string[], messages: number): Record<string, unknown> {
  return { hour_histogram: histogram, hour_classifications: classes, message_count: messages, has_sufficient_heatmap: true, engagement_score: 0.75, sessions_per_day: 2.5 };
}

const statusShown = (data: unknown, character = ""): string[] => words(statusView(PLAIN, data, character, NOW));
const sectionShown = (data: unknown, name: string): string[] => words(statusSection(PLAIN, data, name) ?? "").slice(1);

describe("the status view", () => {
  test("says first when shore is paused, and how to resume it", () => {
    expect(statusShown({ character: "ada", turn_count: 1, halted_since: "this morning" }).slice(1, 3)).toEqual([
      "paused since this morning: model calls and reminders won’t run until `shore resume`",
      "model (none set)",
    ]);
    expect(statusView(COLOURED, { character: "ada", halted_since: "now" }, "", NOW)).toContain(toned("bad", "since now: model calls and reminders won’t run until `shore resume`"));
  });

  test("names the character and says what it runs and how much history it holds", () => {
    expect(statusShown({ character: "ada", turn_count: 1 }).slice(0, 3)).toEqual([rule("ada"), "model (none set)", "session 1 turn in history"]);
    expect(statusShown({ character: "ada", active_model: "opus", turn_count: 3, context_tokens: 12_500, pending_deferred_edit_count: 0, running: null, keepalive_halts: [], history_index: null }, "bo")).toEqual([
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
      reminders: [{ id: 2, at: at(90), note: "Trim the lamp." }],
      history_index: { messages: 40 },
    };
    expect(statusShown(data).slice(1)).toEqual([
      "model opus",
      "session 0 turns in history",
      "reminders 1 · next in 1m",
      "pending edits 2",
      "running wake for ada · 1m · draining until current work finishes (deadline: soon)",
      "mcp 2/3 connected · 1 unavailable",
      "",
      "! keepalive halted for opus on ada: cache cold",
      "! keepalive halted for bo",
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
    expect(statusShown({ character: "ada", keepalive_halts: [] })).toEqual([rule("ada"), "model (none set)", "session 0 turns in history"]);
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
    expect(runningRow({ work: [] })).toBe("running idle · safe to restart");
    expect(runningRow({ work: [{ kind: "wake", character: "ada" }] })).toBe("running wake for ada · 0s");
    expect(runningRow({ work: [], shutdown: { deadline: "soon" } })).toBe("running idle · shutting down");
    expect(runningRow({ work: [{ kind: "wake", character: "ada", running_secs: 75 }, { kind: "recap", character: "bo", running_secs: 5 }], shutdown: null })).toBe("running wake for ada · 1m, recap for bo · 5s");
    const colour = (state: unknown): string => statusView(COLOURED, { character: "ada", running: state }, "", NOW);
    expect(colour({ work: [] })).toContain(toned("good", "idle · safe to restart"));
    expect(colour({ work: [], shutdown: { deadline: "soon" } })).toContain(toned("warn", "idle · shutting down"));
    expect(colour({ work: [{ kind: "wake", character: "ada", running_secs: 5 }] })).toContain(toned("active", "wake for ada · 5s"));
    expect(colour({ work: [{ kind: "wake", character: "ada", running_secs: 5 }], shutdown: { deadline: "soon" } })).toContain(toned("warn", "wake for ada · 5s · draining until current work finishes (deadline: soon)"));
  });

  test("an reminders report adds its row, even when there are none", () => {
    expect(statusShown({ character: "ada", reminders: [] })).toContain("reminders none");
  });
});

describe("status sections", () => {
  test("a section that has not started says what it waits on", () => {
    const data = { activity: null, history_index: null, mcp: null, keepalive: null };
    expect(sectionShown(data, "activity")).toEqual(["(no activity recorded yet · tracked automatically from user messages)"]);
    expect(sectionShown(data, "history_index")).toEqual(["(no history index for this character)"]);
    expect(sectionShown(data, "mcp")).toEqual(["(no MCP servers configured)"]);
    expect(sectionShown(data, "keepalive")).toEqual(["(not started)"]);
    expect(words(statusSection(PLAIN, data, "keepalive") ?? "")[0]).toBe(rule("keepalive"));
  });

  test("a section the daemon did not send is not written", () => {
    expect(statusSection(PLAIN, {}, "reminders")).toBeUndefined();
  });

  test("the running section lists each piece of work and when the daemon will stop", () => {
    expect(sectionShown({ running: { work: [
      { kind: "wake", character: "ada", running_secs: 75, thread: "main", started_at: "earlier" },
      { kind: "recap", character: "bo", running_secs: 5, thread: "", started_at: "just now" },
    ], shutdown: { deadline: "soon" } } }, "running")).toEqual([
      "wake ada · 1m · thread main · since earlier",
      "recap bo · 5s · since just now",
      "shutdown draining until current work finishes (deadline: soon)",
    ]);
    expect(sectionShown({ running: { work: [], shutdown: { deadline: "soon" } } }, "running")).toEqual(["shutdown draining until current work finishes (deadline: soon)"]);
    expect(sectionShown({ running: { work: [], shutdown: null } }, "running")).toEqual(["(idle; safe to restart)"]);
    const coloured = statusSection(COLOURED, { running: { work: [{ kind: "wake", character: "ada", running_secs: 1, started_at: "x" }], shutdown: { deadline: "soon" } } }, "running") ?? "";
    expect(coloured).toContain(toned("active", "ada · 1s · since x"));
    expect(coloured).toContain(toned("warn", "draining until current work finishes (deadline: soon)"));
  });

  test("the chat log section says how many messages are indexed and why indexing fails", () => {
    const index = (history: unknown): string[] => sectionShown({ history_index: history }, "history_index");
    expect(index({ messages: 0 })).toEqual(["(no messages indexed yet)"]);
    expect(index({ messages: 12 })).toEqual(["messages 12"]);
    expect(index({ error: "locked" })).toEqual(["! failed to read chat log index: locked"]);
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

  test("the reminders section is drawn in full, and the activity section to the screen's width", () => {
    expect(sectionShown({ character: "ada", reminders: [] }, "reminders")).toEqual(["(no reminders scheduled)"]);
    expect(words(statusSection(NARROW, { activity: activity(SPREAD, day("normal"), 3) }, "activity") ?? "")[0]).toBe(rule("activity", 40));
  });
});

describe("durations", () => {
  test("count in the largest two units that fit", () => {
    const cases: readonly (readonly [number, string])[] = [[0, "0s"], [59, "59s"], [60, "1m"], [3599, "59m"], [3600, "1h 0m"], [86_399, "23h 59m"], [86_400, "1d 0h"], [90_061, "1d 1h"], [-61, "-1m"], [-90_061, "-1d 1h"]];
    for (const [seconds, shown] of cases) expect([seconds, compactDuration(seconds)]).toEqual([seconds, shown]);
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
    const [heading, ...drawn] = lines(NARROW, { ...activity(SPREAD, normal, 3), has_sufficient_heatmap: false });
    expect(heading).toBe(`── activity · sparse ${"─".repeat(19)}`);
    expect(drawn, "its hours are drawn all the same").toEqual(lines(NARROW, activity(SPREAD, normal, 3)).slice(1));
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
    expect(lines(NARROW, activity(SPREAD, normal, 0))).toEqual([rule("activity", 40), "  no activity recorded yet · tracked automatically from user messages", ""]);
    expect(activitySection(NARROW, activity(SPREAD.slice(0, 23), normal, 3))).toBe("");
    expect(activitySection(NARROW, activity(SPREAD, normal.slice(0, 23), 3))).toBe("");
    expect(activitySection(NARROW, activity([...SPREAD.slice(0, 23), "x" as unknown as number], normal, 3))).toBe("");
    expect(activitySection(NARROW, { ...activity(SPREAD, normal, 3), hour_classifications: [...normal.slice(0, 23), 7] })).toBe("");
  });
});

describe("reminders", () => {
  test("the row counts the reminders and says when the next one rings, and how many wait while wakes are paused", () => {
    expect(remindersRow([], NOW)).toEqual(["none", "plain"]);
    expect(remindersRow([{ id: 1, at: at(3_660) }, { id: 2, at: at(7_200) }], NOW)).toEqual(["2 · next in 1h 1m", "plain"]);
    expect(remindersRow([{ id: 1, at: at(0) }], NOW)).toEqual(["1 · next due now", "plain"]);
    expect(remindersRow([{ id: 1, at: at(-60) }], NOW)).toEqual(["1 · next due now", "plain"]);
    expect(remindersRow([{ id: 1, at: "whenever" }], NOW)).toEqual(["1 · next due now", "plain"]);
    const waiting = { id: 3, at: at(-60), wake_paused: "the plan is full" };
    expect(remindersRow([waiting, { id: 1, at: at(3_660) }, { id: 2, at: at(7_200) }], NOW)).toEqual(["3 · next in 1h 1m · 1 paused", "plain"]);
    expect(remindersRow([waiting, { ...waiting, id: 4 }], NOW)).toEqual(["2 · 2 paused", "plain"]);
  });

  test("the section lists each reminder by number with when it rings, how often, whether it waits while wakes are paused, and the first line of its note", () => {
    const stamp = new Date(2026, 10, 17, 9, 5).toISOString();
    expect(words(remindersSection(PLAIN, [{ id: 3, at: stamp, every: "1d", note: "Trim the lamp.\nAnd the wick." }, { id: 12, at: "later", note: "" }, { id: 13, at: stamp, note: "Water.", wake_paused: "the plan is full" }], "ada"))).toEqual([
      rule("reminders"), "#3 2026-11-17 09:05 · every 1d Trim the lamp.", "#12 later", "#13 2026-11-17 09:05 · paused Water.",
    ]);
    expect(words(remindersSection(PLAIN, [], "bo"))).toEqual([rule("reminders"), "(no reminders scheduled)"]);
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
    expect(await daemon.run(["stop"])).toEqual({ code: 0, stdout: PAUSED, stderr: "" });
    expect(sent(daemon)).toEqual([["halt", { on: true }]]);
    expect(haltText({ halted: true, since: new Date(2026, 10, 17, 9, 5).toISOString() })).toStartWith("Paused since 2026-11-17 09:05: ");
    expect(haltText({ halted: true })).toBe(PAUSED.replace(" since this morning", "").trimEnd());
  });

  test("resume asks the daemon to start again, and JSON prints what it answered", async () => {
    const daemon = answering(() => ({ halted: false }));
    expect(await daemon.run(["resume"])).toEqual({ code: 0, stdout: "Running: model calls and reminders enabled\n", stderr: "" });
    expect(sent(daemon)).toEqual([["halt", { on: false }]]);
    const raw = answering(() => ({ halted: true, since: "this morning" }));
    expect(JSON.parse((await raw.run(["stop", "--json"])).stdout)).toEqual({ halted: true, since: "this morning" });
    expect(JSON.parse((await raw.run(["resume", "--json"])).stdout)).toEqual({ halted: true, since: "this morning" });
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

  test("a character that isn't there is still the one asked about, and the daemon's refusal is the answer", async () => {
    const refusal = 'character "bo" not found (available: ["ada"])';
    const daemon = standIn(() => [{ type: "error", code: "invalid_request", message: refusal }], { character: null, thread: null });
    running.push(daemon);
    expect(await daemon.run(["--character", "bo", "status"])).toEqual({ code: 1, stdout: "", stderr: `error: ${refusal}\n` });
    expect(daemon.calls.map((call) => [call.name, call.query])).toEqual([["status", { character: "bo" }]]);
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
    expect((await none.run(["status", "--section", "activity"])).stdout).toContain("no activity recorded yet");
  });

  test("a section the daemon doesn't have is refused, and so is any section from a daemon that names none", async () => {
    const daemon = answering(() => report({ sections: ["activity", "mcp"] }));
    expect(await daemon.run(["status", "--section", "nope"])).toEqual({ code: 1, stdout: "", stderr: "error: unknown status section \"nope\"; available sections: activity, mcp\n" });
    const old = answering(() => report());
    expect((await old.run(["status", "--section", "activity"])).stderr).toBe("error: daemon does not support status sections (daemon is older than this CLI)\n");
  });
});

describe("status and its reminders", () => {
  const lines = async (data: Record<string, unknown>, argv: readonly string[]): Promise<string[]> => {
    const daemon = answering(() => data);
    const ran = await daemon.run(argv);
    expect([ran.code, sent(daemon)]).toEqual([0, [["status", {}]]]);
    return words(ran.stdout);
  };
  const rings = new Date(Date.now() + 90 * 60_000 + 30_000).toISOString();
  const withReminders = report({ active_model: "anthropic:opus", sections: ["reminders"], reminders: [{ id: 4, at: rings, note: "Water the garden.", every: "1d", created_at: at(-60), created_by: "user" }] });

  test("status has a row for the reminders saying when the next rings", async () => {
    expect(await lines(withReminders, ["status"])).toContain("reminders 1 · next in 1h 30m");
  });

  test("the reminders section lists each one", async () => {
    expect((await lines(withReminders, ["status", "--section", "reminders"])).slice(1)).toEqual([`#4 ${localTimestamp(rings)} · every 1d Water the garden.`]);
  });
});

describe("completing status command lines", () => {
  test("the daemon supplies the sections", async () => {
    const daemon = answering(() => report({ sections: ["reminders", "mcp"] }));
    expect(await daemonLookup(captured(daemon.env))("sections", { given: new Map<string, string>() })).toEqual([{ value: "reminders" }, { value: "mcp" }]);
  });

  test("each position offers the values it accepts", async () => {
    const offered = async (input: string): Promise<string[]> => {
      const parts = input.split(" ");
      const current = parts.pop() ?? "";
      return (await candidates(ROOT, parts.filter((word) => word !== ""), current, async (completes) => [{ value: completes }])).map((candidate) => candidate.value);
    };
    expect(await offered("status --section ")).toEqual(["sections"]);
  });
});
