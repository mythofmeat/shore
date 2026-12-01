import { describe, expect, spyOn, test } from "bun:test";

import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount } from "./dom.ts";

const app = useApp();
const settle = async () => { await acting(() => Bun.sleep(5)); };

const report = {
  character: "ada", keepalive_halts: [], turn_count: 3, active_model: "anthropic:opus",
  config_dir: "/config", data_dir: "/data", cache_dir: "/cache",
  pending_deferred_edit_count: 0, pending_deferred_edits: [],
  tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
  autonomy: null, activity: null, history_index: null,
  triggers: {
    enabled: true,
    next_wake: { trigger: "lamp", at: "2026-11-18T13:00:00+00:00" },
    triggers: [{ name: "lamp", does: 'every 1h, wakes ada, "Trim the lamp."', status: "never fired" }],
    not_running: ["`tide` isn't running: no reason"],
    asked: [],
  },
  sections: ["tokens", "autonomy", "triggers", "activity", "history_index"],
};

describe("the diagnostics page", () => {
  test("shows the character's triggers as a status section of their own", async () => {
    const { DiagnosticsPage } = await import("../../src/browser/settings/Diagnostics.tsx");
    app.answer((request) => request["name"] === "status" ? report : undefined);
    const view = await mount(<DiagnosticsPage state={{ ...app.state().workspace.getSnapshot(), character: "ada" }} />);
    await settle();
    const select = view.host.querySelector<HTMLSelectElement>("select[aria-label='Status section']");
    expect([...select?.options ?? []].map((option) => option.value)).toContain("triggers");
    const section = [...view.host.querySelectorAll(".status-section")].find((each) => each.querySelector(".setting-label")?.textContent === "Triggers");
    expect(section?.textContent).toContain('lampDoesevery 1h, wakes ada, "Trim the lamp."Statusnever fired');
    expect(section?.textContent).toContain("Not running`tide` isn't running: no reason");
  });

  test("shows the wakes the character asked for that haven't started, and one that is next as the next wake", async () => {
    const { DiagnosticsPage } = await import("../../src/browser/settings/Diagnostics.tsx");
    const asked = {
      ...report,
      triggers: {
        ...report.triggers,
        next_wake: { trigger: "", thread: "ring", at: "2026-11-18T12:30:00+00:00" },
        asked: [{ thread: "ring", does: 'asked for from "main" at Wednesday 2026-11-18 · 11:00 AM: Tell part two.', status: "starts Wednesday 2026-11-18 · 12:30 PM" }],
      },
    };
    app.answer((request) => request["name"] === "status" ? asked : undefined);
    const view = await mount(<DiagnosticsPage state={{ ...app.state().workspace.getSnapshot(), character: "ada" }} />);
    await settle();
    const section = [...view.host.querySelectorAll(".status-section")].find((each) => each.querySelector(".setting-label")?.textContent === "Triggers");
    expect(section?.textContent).toContain("Next wakeTrigger(empty)ThreadringAt");
    expect(section?.textContent).toContain('AskedThreadring' + 'Doesasked for from "main" at Wednesday 2026-11-18 · 11:00 AM: Tell part two.Statusstarts Wednesday 2026-11-18 · 12:30 PM');
  });
});

const STARTED = "2026-11-18T12:00:00+00:00";
const at = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const call = (id: number, extra: Record<string, unknown> = {}) => ({
  id, call_id: `c${String(id)}`, ts: STARTED, call_type: "message", character: "ada", model: "opus", provider: "anthropic", finish_reason: "end_turn",
  usage: { input_tokens: 1, output_tokens: 2, cache_read_tokens: 0, cache_write_tokens: 0 }, duration_ms: 2400, error: null, request_bytes: 1, response_bytes: 2, ...extra,
});
const quiet = { errors: { count: 0, recent: [] }, key_fallbacks: { count: 0, recent: [] } };

async function diagnose(status: Record<string, unknown>, { calls = { enabled: true, entries: [] }, errors = quiet, character = "ada" }: { calls?: unknown; errors?: unknown; character?: string | null } = {}) {
  const asked: unknown[][] = [];
  app.answer((request) => {
    const name = request["name"];
    if (name === "status" || name === "call_log" || name === "error_log") asked.push([name, request["args"]]);
    return name === "status" ? status : name === "call_log" ? calls : name === "error_log" ? errors : undefined;
  });
  const { DiagnosticsPage } = await import("../../src/browser/settings/Diagnostics.tsx");
  const state = { ...app.state().workspace.getSnapshot(), character, thread: "story", status: "ready" as const };
  const view = await mount(<DiagnosticsPage state={state} />);
  await settle();
  const section = (title: string) => [...view.host.querySelectorAll(".settings-section")].find((each) => each.querySelector("h2")?.textContent === title);
  return {
    ...view, asked,
    titles: () => [...view.host.querySelectorAll(".settings-section h2")].map((title) => title.textContent),
    section,
    lines: (title: string) => [...(section(title)?.querySelectorAll(".diagnosis p") ?? [])].map((line) => [line.textContent, line.className]),
    table: (title: string, index = 0) => [...(section(title)?.querySelectorAll(".data-table")[index]?.querySelectorAll("tbody tr") ?? [])].map((row) => [row.className, ...[...row.querySelectorAll("td")].map((cell) => cell.textContent)]),
    thread: async (next: string) => { await view.update(<DiagnosticsPage state={{ ...state, thread: next }} />); await settle(); },
  };
}

describe("the diagnostics page's answers", () => {
  test("lengths of time read in milliseconds, seconds, or minutes and seconds", async () => {
    const { seconds } = await import("../../src/browser/settings/Diagnostics.tsx");
    expect([0, 999, 1000, 2450, 59_940, 60_000, 61_500, 125_400].map(seconds)).toEqual(["0 ms", "999 ms", "1.0 s", "2.5 s", "59.9 s", "1 min 0 s", "1 min 2 s", "2 min 5 s"]);
  });

  test("right now says what the character is running here and how long for, whether the daemon is stopping, and whether it wakes on its own", async () => {
    const view = await diagnose({ ...report, running: { work: [
      { kind: "message", character: "ada", thread: "story", started_at: STARTED, running_secs: 12 },
      { kind: "wake", character: "ada", thread: null, started_at: STARTED, running_secs: 75 },
      { kind: "message", character: "ada", thread: "aside", started_at: STARTED, running_secs: 59 },
      { kind: "message", character: "bo", thread: "else", started_at: STARTED, running_secs: 3 },
    ], shutdown: { requested_at: STARTED, deadline: "2026-11-18T12:05:00+00:00" } }, autonomy: { state: "Active", wakes_without_user: 1, dormant_after_wakes: 3, dormant_after_idle_time_secs: 60, recent_events: [] } });
    expect(view.lines("Right now")).toEqual([
      [`Replying in “story” for 12.0 s, since ${at(STARTED)}.`, ""],
      [`Waking for 1 min 15 s, since ${at(STARTED)}.`, ""],
      [`Replying in “aside” for 59.0 s, since ${at(STARTED)}.`, ""],
      [`The daemon is stopping. Work already running has until ${at("2026-11-18T12:05:00+00:00")} to finish.`, "status-text wait"],
      ["Awake: ada wakes on its own, and rests after 3 wakes in a row without you. That count is at 1.", ""],
    ]);
    const resting = await diagnose({ ...report, running: { work: [], shutdown: null }, autonomy: { state: "Dormant", wakes_without_user: 3, dormant_after_wakes: 3, dormant_after_idle_time_secs: 60, recent_events: [] } });
    expect(resting.lines("Right now")).toEqual([["Not replying or waking.", ""], ["Resting: ada won’t wake on its own again until you write.", ""]]);
    const unknown = await diagnose({ ...report });
    expect(unknown.lines("Right now")).toEqual([["Not replying or waking.", ""]]);
  });

  test("the next wake says which and when, or that none is due or wakes are off, lists each wake with what it does, and the last few wakes newest first", async () => {
    const events = ["wake", "message_sent", "call_failed", "timeout", "tick_fired", "message_skipped"].map((kind, index) => ({ timestamp: `2026-11-18T1${String(index)}:00:00+00:00`, kind, detail: `detail ${String(index)}` }));
    const view = await diagnose({ ...report, autonomy: { state: "Active", wakes_without_user: 0, dormant_after_wakes: 3, dormant_after_idle_time_secs: 60, recent_events: events }, triggers: {
      enabled: true, next_wake: { trigger: "lamp", thread: "story", at: STARTED }, not_running: ["`tide` isn't running: no reason"],
      triggers: [{ name: "lamp", does: "every 1h", status: "fires next at noon" }], asked: [{ thread: "ring", does: "Tell part two.", status: "starts at one" }],
    } });
    expect(view.lines("Next wake")).toEqual([[`The trigger “lamp” in “story”, at ${at(STARTED)}.`, ""], ["`tide` isn't running: no reason", "status-text bad"]]);
    expect(view.table("Next wake")).toEqual([["", "lamp", "every 1h", "fires next at noon"], ["", "Asked for in “ring”", "Tell part two.", "starts at one"]]);
    expect(view.table("Next wake", 1)).toEqual([
      ["", at(events[5]?.timestamp ?? ""), "message skipped", "detail 5"],
      ["", at(events[4]?.timestamp ?? ""), "tick fired", "detail 4"],
      ["bad-row", at(events[3]?.timestamp ?? ""), "timeout", "detail 3"],
      ["bad-row", at(events[2]?.timestamp ?? ""), "call failed", "detail 2"],
      ["", at(events[1]?.timestamp ?? ""), "message sent", "detail 1"],
    ]);
    const asked = await diagnose({ ...report, triggers: { enabled: true, next_wake: { trigger: "", at: STARTED }, triggers: [], asked: [], not_running: [] } });
    expect([asked.lines("Next wake"), asked.section("Next wake")?.querySelectorAll(".data-table").length]).toEqual([[[`A wake it asked for, at ${at(STARTED)}.`, ""]], 0]);
    const none = await diagnose({ ...report, triggers: { enabled: true, triggers: [], asked: [], not_running: [] } });
    expect(none.lines("Next wake")).toEqual([["No wake is due.", ""]]);
    const off = await diagnose({ ...report, triggers: { enabled: false, next_wake: { trigger: "lamp", at: STARTED }, triggers: [], asked: [], not_running: [] } });
    expect(off.lines("Next wake")).toEqual([["Wakes are off for ada.", ""]]);
    const untracked = await diagnose({ ...report, triggers: undefined });
    expect(untracked.section("Next wake")).toBeUndefined();
  });

  test("the recent calls say what each was for, how long it took and how it ended, with failures and problems marked", async () => {
    const view = await diagnose({ ...report }, {
      calls: { enabled: true, entries: [
        call(1), call(2, { call_type: "tool_loop", finish_reason: "tool_use", duration_ms: 61_000 }), call(3, { call_type: "wake", finish_reason: "max_tokens", duration_ms: null }),
        call(4, { call_type: "keepalive", error: "Rate limited", model: null }), call(5, { call_type: "mystery", finish_reason: "odd" }), call(6, { call_type: null, finish_reason: null }),
        call(7, { call_type: "compaction", finish_reason: "stop" }), call(8, { call_type: "subagent", finish_reason: "length" }), call(9, { finish_reason: "tool_calls" }),
      ] },
      errors: { errors: { count: 1, recent: [{ timestamp: STARTED, error_type: "provider", message: "The provider was down", context: "x" }] }, key_fallbacks: { count: 1, recent: [{ timestamp: STARTED, provider: "anthropic", model: "opus", character: "ada", from_key: "main", kind: "quota", reason: "it was over its limit" }] } },
    });
    expect(view.table("Recent calls to the model")).toEqual([
      ["", at(STARTED), "Reply", "opus", "2.4 s", "Finished"],
      ["", at(STARTED), "Reply, after a tool", "opus", "1 min 1 s", "Asked for a tool"],
      ["", at(STARTED), "Wake", "opus", "—", "Stopped at the length limit"],
      ["bad-row", at(STARTED), "Cache keepalive", "—", "2.4 s", "Rate limited"],
      ["", at(STARTED), "mystery", "opus", "2.4 s", "odd"],
      ["", at(STARTED), "—", "opus", "2.4 s", "—"],
      ["", at(STARTED), "Compaction", "opus", "2.4 s", "Finished"],
      ["", at(STARTED), "Helper", "opus", "2.4 s", "Stopped at the length limit"],
      ["", at(STARTED), "Reply", "opus", "2.4 s", "Asked for a tool"],
    ]);
    expect(view.section("Recent calls to the model")?.querySelector("tr.bad-row td:last-child")?.className).toBe("form-error");
    expect(view.lines("Recent calls to the model")).toEqual([[`${at(STARTED)}: The provider was down`, "status-text bad"], [`${at(STARTED)}: anthropic moved from its key main to none for opus, because it was over its limit.`, ""]]);
    const empty = await diagnose({ ...report });
    expect([empty.section("Recent calls to the model")?.querySelector(".settings-empty")?.textContent, empty.lines("Recent calls to the model")]).toEqual(["No calls yet.", []]);
    const off = await diagnose({ ...report }, { calls: { enabled: false, entries: [] }, errors: { errors: { count: 0, recent: [] }, key_fallbacks: { count: 1, recent: [{ timestamp: STARTED, provider: "openai", model: "gpt", character: "ada", from_key: "a", to_key: "b", kind: "quota", reason: "full" }] } } });
    expect([[...(off.section("Recent calls to the model")?.querySelectorAll(".settings-empty") ?? [])].map((note) => note.textContent), off.lines("Recent calls to the model")]).toEqual([["Calls aren’t being kept.", "No calls yet."], [[`${at(STARTED)}: openai moved from its key a to b for gpt, because full.`, ""]]]);
    const one = await diagnose({ ...report }, { calls: { enabled: true, entries: [call(1)] }, errors: HOLD });
    expect([one.table("Recent calls to the model"), one.section("Recent calls to the model")?.querySelector(".diagnosis")]).toEqual([[["", at(STARTED), "Reply", "opus", "2.4 s", "Finished"]], null]);
    const inspected = await diagnose({ ...report }, { calls: { enabled: true, call: { ...call(1), request: { messages: [] }, response: "text" }, wire: [] } });
    expect([inspected.section("Recent calls to the model")?.querySelector("table"), inspected.section("Recent calls to the model")?.querySelector(".settings-empty")]).toEqual([null, null]);
  });

  test("tools and connections say how each MCP server is, which cache keepalives stopped, and what edits wait", async () => {
    const server = (name: string, state: string, extra: Record<string, unknown> = {}) => ({ name, transport: "stdio", state, connected_tools: 4, last_error: null, next_retry_at: null, ...extra });
    const view = await diagnose({ ...report, pending_deferred_edit_count: 2, keepalive_halts: [{ character: "ada", model: "opus", reason: "the cache went cold", at: STARTED }, { character: "bo", model: "haiku", reason: "theirs", at: STARTED }], mcp: { configured: 4, connected: 1, unavailable: 3, servers: [
      server("files", "connected"), server("web", "unavailable", { last_error: "no such command" }), server("mail", "retrying", { last_error: "refused", next_retry_at: STARTED }), server("odd", "invalid"),
    ] } });
    expect(view.lines("Tools and connections")).toEqual([
      ["files is connected, with 4 tools.", ""],
      ["web is unavailable: no such command.", "status-text bad"],
      [`mail is trying again: refused. It tries again at ${at(STARTED)}.`, "status-text bad"],
      ["odd is set up wrongly.", "status-text bad"],
      [`Keeping opus’s cache warm stopped at ${at(STARTED)}: the cache went cold`, "status-text bad"],
      ["2 edits wait for the reply that’s running to finish.", ""],
    ]);
    const one = await diagnose({ ...report, pending_deferred_edit_count: 1 });
    expect(one.lines("Tools and connections")).toEqual([["No MCP servers are set up.", ""], ["1 edit waits for the reply that’s running to finish.", ""]]);
  });

  test("the page asks for the status, the last ten calls and the last five problems, refreshes them together, and asks again for the status when the thread changes", async () => {
    const view = await diagnose({ ...report });
    expect(view.titles()).toEqual(["Right now", "Next wake", "Recent calls to the model", "Tools and connections", "Recent requests", "Everything the daemon reports"]);
    expect(view.asked).toEqual([["status", {}], ["call_log", { count: 10 }], ["error_log", { count: 5 }]]);
    await click(view.host.querySelector(":scope > .settings-section-head button"));
    await settle();
    expect(view.asked.length).toBe(6);
    await view.thread("side");
    expect(view.asked.slice(6)).toEqual([["status", {}]]);
    const none = await diagnose({ ...report }, { character: null });
    expect([none.asked, none.titles()]).toEqual([[], ["Recent requests"]]);
  });

  test("a status or call log that can't be read says why where it would be", async () => {
    app.answer((request) => { if (request["name"] === "status" || request["name"] === "call_log") throw new Error(`no ${request["name"] as string}`); return request["name"] === "error_log" ? quiet : undefined; });
    const { DiagnosticsPage } = await import("../../src/browser/settings/Diagnostics.tsx");
    const view = await mount(<DiagnosticsPage state={{ ...app.state().workspace.getSnapshot(), character: "ada", status: "ready" }} />);
    await settle();
    expect([...view.host.querySelectorAll("[role=alert]")].map((alert) => alert.textContent)).toEqual(["no status", "no call_log", "no status"]);
    expect([...view.host.querySelectorAll(".settings-section h2")].map((title) => title.textContent)).toEqual(["Recent requests", "Everything the daemon reports"]);
  });
});

describe("the recent requests", () => {
  test("say nothing until the list arrives, show only the newest list asked for, and clear a failure once the list reads", async () => {
    const answers: ((response: Response) => void)[] = [];
    const fetches = spyOn(globalThis, "fetch").mockImplementation((async () => await new Promise<Response>((resolve) => { answers.push(resolve); })) as unknown as typeof fetch);
    app.restores.push(() => { fetches.mockRestore(); });
    const listing = (...labels: string[]) => Response.json({ max_records: 50, max_result_bytes: 1024, requests: labels.map((label, index) => ({
      id: String(index), rid: `r_${String(index)}`, operation: "message", label, character: "ada", thread: "story", started_at: Date.UTC(2026, 10, 10), expires_at: 0, phase: "completed", result_omitted: false,
    })) });
    const { DiagnosticsPage } = await import("../../src/browser/settings/Diagnostics.tsx");
    const view = await mount(<DiagnosticsPage state={{ ...app.state().workspace.getSnapshot(), character: null, status: "ready" }} />);
    await settle();
    const seen = () => [
      view.host.querySelector("[role=alert]")?.textContent ?? null, view.host.querySelector(".settings-empty")?.textContent ?? null,
      [...view.host.querySelectorAll(".archive .setting-label")].map((label) => label.textContent),
    ];
    const answer = async (index: number, response: Response) => { await acting(async () => { answers[index]?.(response); await Bun.sleep(5); }); };
    expect([answers.length, seen()]).toEqual([1, [null, null, []]]);
    await answer(0, new Response("", { status: 500 }));
    expect(seen()).toEqual(["Couldn’t load request history. Try again after reconnecting.", null, []]);
    await click(button(view.host, "Refresh"));
    await click(button(view.host, "Refresh"));
    await answer(2, listing("Send a message"));
    expect([answers.length, seen()]).toEqual([3, [null, null, ["Send a message"]]]);
    await answer(1, listing());
    expect(seen()).toEqual([null, null, ["Send a message"]]);
  });
});
