import { afterEach, describe, expect, setSystemTime, test } from "bun:test";

import type { AskedWakeShown, PastWakeShown, ScheduleShown, ThreadView, WakesView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();
const settle = async (ms = 5) => { await acting(() => Bun.sleep(ms)); };
const gone = (found: unknown): boolean => found === null || found === undefined;

const NOON = new Date(2026, 10, 18, 12, 0, 0);
const local = (day: number, hour: number, minute = 0): string => new Date(2026, 10, day, hour, minute).toISOString();
const clock = (iso: string): string => new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(iso));
const weekday = (at: number): string => new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(at);

const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", compaction: true, home: true, current: true };
const GARDEN: ThreadView = { id: "garden", created_at: "2026-11-02T00:00:00Z", compaction: false, home: false, current: false };
const WORKING: ThreadView = { id: "wakes", created_at: "2026-11-03T00:00:00Z", compaction: false, home: false, current: false, wakes: true };

const LAMP: ScheduleShown = {
  name: "lamp", file: "lamp.md", does: 'every 10m, if `echo low` prints, posts in "story"', wakes: true, thread: "story",
  status: [{ text: "next check " }, { at: local(18, 12, 10) }, { text: ", hasn't woken ada yet" }], state: "next", paused: false, text: "Trim the lamp.", prompt_files: ["lamp.md"],
};
const VIEW: WakesView = {
  character: "ada", home: "story", wakes_on: true, stopped: false, dormant: false, wakes_left: 3, folders: "ada's workspace", attention: false, running: null,
  schedules: [LAMP], problems: [], asked: [], recent: [],
};
const PAST: PastWakeShown = { at: local(18, 9, 0), started_at: local(18, 9, 0), ended_at: local(18, 9, 4), sealed: false, thread: "story", set_off: { schedules: ["lamp"], by_hand: false }, tool_calls: 2, tools: ["read", "bash"], sent: ["The lamp is trimmed."], ended: "finished" };
const { thread: _thread, set_off: _setOff, ...HIDDEN } = PAST;
const SEALED: PastWakeShown = { ...HIDDEN, sealed: true, tool_calls: 0, tools: [], sent: [""] };
type Watched = Pick<ChromeSnapshot, "character" | "status">;
const watched = (character: string | null, status: Watched["status"] = "ready"): Watched => ({ character, status });

afterEach(async () => {
  setSystemTime();
  const { navigate } = await import("../../src/browser/app/route.ts");
  await acting(() => { navigate({ view: "chat" }); });
  localStorage.clear();
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  await acting(() => { for (const shown of toasts.getSnapshot()) toasts.dismiss(shown.id); });
  const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
  forgetWakes();
});

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME, GARDEN], ...over };
}

type Asked = [string, unknown];

async function wakes(first: WakesView | undefined, over: { state?: Partial<ChromeSnapshot>; answer?: (name: string, args: Record<string, unknown>) => unknown } = {}) {
  setSystemTime(NOON);
  const asked: Asked[] = [];
  let shown = first;
  app.answer((request) => {
    const name = String(request["name"]);
    if (name !== "wakes" && !name.startsWith("schedule_") && !name.startsWith("wake_") && name !== "switch_thread") return undefined;
    asked.push([name, request["args"]]);
    const own = over.answer?.(name, request["args"] as Record<string, unknown>);
    if (own !== undefined) return own;
    const args = request["args"] as Record<string, unknown>;
    if (name === "wakes") return shown ?? HOLD;
    if (name === "switch_thread") return HOLD;
    if (name === "schedule_pause") return { name: args["name"], ...(typeof args["until"] === "string" ? { until: args["until"] } : {}) };
    if (name === "schedule_run") return { started: "queued" };
    return { done: true };
  });
  const { Wakes } = await import("../../src/browser/wakes/Wakes.tsx");
  const { Toasts } = await import("../../src/browser/ui/toast.tsx");
  const state = await chrome(over.state);
  const element = (next: ChromeSnapshot) => <><Wakes state={next} sidebarOpen mobile={false} toggleSidebar={() => {}} /><Toasts /></>;
  const view = await mount(element(state));
  await settle();
  const rows = () => [...view.host.querySelectorAll<HTMLElement>(".wk-row[data-state]")];
  const row = (name: string): HTMLElement => {
    const found = rows().find((each) => each.querySelector(".wk-name")?.textContent === name);
    if (found === undefined) throw new Error(`no schedule ${name} on the page`);
    return found;
  };
  return {
    ...view, asked,
    show: (next: WakesView) => { shown = next; },
    rerender: async (next: Partial<ChromeSnapshot>) => { await view.update(element({ ...state, ...next })); await settle(); },
    rows, row,
    text: (selector: string) => [...view.host.querySelectorAll(selector)].map((each) => each.textContent),
    toasts: () => [...view.host.querySelectorAll(".toast")].map((each) => [each.className, each.querySelector("span")?.textContent]),
    open: async (name: string) => { await click(row(name).querySelector(".wk-name")); },
    since: (index: number) => asked.slice(index),
  };
}

describe("how the Wakes page writes a time", () => {
  test("a time is a day and a clock time: today, yesterday, tomorrow, a weekday inside the week, then a date, with its year only when that differs", async () => {
    const { dayOf, dayHeading, daysFrom, fullTime, timeInLine, timeOfDay } = await import("../../src/browser/wakes/time.ts");
    const now = NOON.getTime();
    const on = (year: number, month: number, day: number, hour = 9, minute = 30) => new Date(year, month, day, hour, minute).getTime();
    expect([on(2026, 10, 18, 0, 0), on(2026, 10, 18, 23, 59), on(2026, 10, 17, 23, 59), on(2026, 10, 19, 0, 0)].map((each) => dayOf(each, now))).toEqual(["today", "today", "yesterday", "tomorrow"]);
    expect([on(2026, 10, 16), on(2026, 10, 20), on(2026, 10, 12), on(2026, 10, 24)].map((each) => dayOf(each, now))).toEqual([on(2026, 10, 16), on(2026, 10, 20), on(2026, 10, 12), on(2026, 10, 24)].map(weekday));
    const date = (at: number, year: boolean) => new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", ...(year ? { year: "numeric" as const } : {}) }).format(at);
    expect([on(2026, 10, 11), on(2026, 10, 25), on(2026, 0, 2)].map((each) => dayOf(each, now))).toEqual([date(on(2026, 10, 11), false), date(on(2026, 10, 25), false), date(on(2026, 0, 2), false)]);
    expect([on(2025, 10, 18), on(2027, 0, 2)].map((each) => dayOf(each, now))).toEqual([date(on(2025, 10, 18), true), date(on(2027, 0, 2), true)]);
    expect([on(2026, 10, 17, 23, 59), on(2026, 10, 18, 0, 0), on(2026, 10, 19, 0, 0), on(2026, 10, 25, 11, 0), on(2026, 10, 11, 13, 0)].map((each) => daysFrom(now, each))).toEqual([-1, 0, 1, 7, -7]);
    const afternoon = on(2026, 10, 18, 14, 40);
    expect([timeInLine(afternoon, now), timeOfDay(afternoon), dayHeading(afternoon, now), dayHeading(on(2026, 10, 17), now)]).toEqual([`today at ${clock(new Date(afternoon).toISOString())}`, clock(new Date(afternoon).toISOString()), "Today", "Yesterday"]);
    expect(fullTime(afternoon)).toBe(new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "short" }).format(afternoon));
  });

  test("a length reads in minutes and then hours, and how far off a time is reads the same before and after it", async () => {
    const { fromNow, lengthOf } = await import("../../src/browser/wakes/time.ts");
    const MINUTE = 60_000;
    expect([0, 29_000, 30_000, MINUTE, 59.4 * MINUTE, 59.5 * MINUTE, 65 * MINUTE, 179 * MINUTE, 180 * MINUTE].map(lengthOf)).toEqual(["under a minute", "under a minute", "1 min", "1 min", "59 min", "1 h", "1 h 5 min", "2 h 59 min", "3 h"]);
    const now = NOON.getTime();
    const HOUR = 60 * MINUTE;
    expect([30_000, -59_000, MINUTE, 59 * MINUTE + 59_000, HOUR, -(3 * HOUR + 30 * MINUTE), 23 * HOUR + 59 * MINUTE, 24 * HOUR, 49 * HOUR, -24 * HOUR, -72 * HOUR].map((away) => fromNow(now + away, now)))
      .toEqual(["now", "now", "in 1 min", "in 59 min", "in 1 h", "3 h ago", "in 23 h", "in 1 day", "in 2 days", "1 day ago", "3 days ago"]);
  });
});

describe("how the Wakes page words a wake", () => {
  test("what set a wake off is its schedule, the number it was asked for under, or that it was run by hand, and a sealed thread's wake says only that", async () => {
    const { setOffWords } = await import("../../src/browser/wakes/Wakes.tsx");
    expect([
      setOffWords({ sealed: false, set_off: { schedules: ["lamp"], by_hand: false } }),
      setOffWords({ sealed: false, set_off: { schedules: ["lamp", "mail"], by_hand: false } }),
      setOffWords({ sealed: false, set_off: { schedules: ["lamp"], by_hand: true } }),
      setOffWords({ sealed: false, set_off: { schedules: ["lamp"], asked: 4, asked_from: "garden", by_hand: false } }),
      setOffWords({ sealed: false, set_off: { schedules: [], asked: 5, by_hand: false } }),
      setOffWords({ sealed: false, set_off: { schedules: [], by_hand: true } }),
      setOffWords({ sealed: false, set_off: { schedules: [], by_hand: false } }),
      setOffWords({ sealed: false, woken: 'Woken in "story" by trigger "mail"' }),
      setOffWords({ sealed: false }),
      setOffWords({ sealed: true, set_off: { schedules: ["lamp"], asked: 4, by_hand: true }, woken: 'Woken in "gift" by its seal coming off' }),
    ]).toEqual([
      { by: "lamp", small: "" }, { by: "lamp, mail", small: "" }, { by: "lamp", small: "run by hand" }, { by: "lamp", small: "wake 4, asked in garden" }, { by: "Asked for", small: "wake 5" },
      { by: "Started by hand", small: "" }, { by: "A wake", small: "" }, { by: 'Trigger "mail"', small: "" }, { by: "", small: "" }, { by: "In a sealed thread", small: "" },
    ]);
  });

  test("how a wake ended is one phrase, with what it sent beside a limit or a stop, and only a failure is marked bad", async () => {
    const { outcome, toolsUsed } = await import("../../src/browser/wakes/Wakes.tsx");
    const ended = (over: Partial<PastWakeShown>) => outcome({ ...PAST, sent: [], ...over });
    expect([
      ended({}), ended({ sent: ["a"] }), ended({ sent: ["a", "b"] }),
      ended({ ended: "limit", why: "reached its limit" }), ended({ ended: "limit", sent: ["a"] }),
      ended({ ended: "stopped" }), ended({ ended: "stopped", sent: ["a", "b"] }),
      ended({ ended: "interrupted", sent: ["a"] }), ended({ ended: "failed", why: "Overloaded", sent: ["a"] }), ended({ ended: "failed" }), ended({ ended: "budget", why: 'the budget "daily" is used up' }),
    ]).toEqual([
      { text: "Nothing sent", tone: "none" }, { text: "Sent 1 message", tone: "" }, { text: "Sent 2 messages", tone: "" },
      { text: "Stopped at its limit", tone: "" }, { text: "Stopped at its limit. Sent 1 message", tone: "" },
      { text: "Stopped by you", tone: "" }, { text: "Stopped by you. Sent 2 messages", tone: "" },
      { text: "Stopped for your message, to be picked up again", tone: "" }, { text: "Failed: Overloaded", tone: "bad" }, { text: "Failed: ", tone: "bad" }, { text: 'Held back: the budget "daily" is used up', tone: "wait" },
    ]);
    expect([toolsUsed({ tool_calls: 1, tools: ["read"] }), toolsUsed({ tool_calls: 3, tools: ["bash", "read", "bash"] }), toolsUsed({ tool_calls: 12, tools: ["a", "b"] })])
      .toEqual(["1 tool call: read", "3 tool calls: bash, read, bash", "12 tool calls, beginning with a, b"]);
  });

  test("past wakes are grouped by the day each started, newest day first as they are given", async () => {
    setSystemTime(NOON);
    const { byDay } = await import("../../src/browser/wakes/Wakes.tsx");
    const at = (day: number, hour: number): PastWakeShown => ({ ...PAST, at: local(day, hour), started_at: local(day, hour), ended_at: local(day, hour, 5) });
    const grouped = byDay([at(18, 11), at(18, 0), at(17, 23), at(14, 8), at(1, 8)], NOON.getTime());
    expect(grouped.map((each) => [each.day, each.wakes.map((wake) => wake.at)])).toEqual([
      ["Today", [local(18, 11), local(18, 0)]], ["Yesterday", [local(17, 23)]], [weekday(Date.parse(local(14, 8))), [local(14, 8)]],
      [new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(Date.parse(local(1, 8))), [local(1, 8)]],
    ]);
    const apart = byDay([at(18, 11), at(17, 23), at(18, 0)], NOON.getTime());
    expect(apart.map((each) => [each.day, each.wakes.map((wake) => wake.at)]), "a day is one group even when its wakes are not next to each other in the list").toEqual([["Today", [local(18, 11), local(18, 0)]], ["Yesterday", [local(17, 23)]]]);
    expect(byDay([], NOON.getTime())).toEqual([]);
  });

  test("the running wake is named by its schedule or its number, where it runs is said, and a sealed thread's is named by nothing", async () => {
    const { runningWords } = await import("../../src/browser/wakes/Wakes.tsx");
    const words = async (running: NonNullable<WakesView["running"]>) => {
      const { who, rest } = runningWords(running, "ada");
      const view = await mount(<p>{who}|{rest}</p>);
      const said = [view.host.textContent, view.host.querySelector("b")?.textContent ?? null];
      await view.unmount();
      return said;
    };
    const nowhere = { since: local(18, 11, 50), stopping: false, sealed: false };
    const base = { ...nowhere, thread: "garden" };
    expect([
      await words({ ...base, set_off: { schedules: ["lamp"], by_hand: false } }),
      await words({ ...base, set_off: { schedules: ["lamp", "mail"], by_hand: true } }),
      await words({ ...base, set_off: { schedules: ["lamp"], asked: 3, by_hand: false } }),
      await words({ ...base, set_off: { schedules: [], by_hand: true } }),
      await words({ ...nowhere, set_off: { schedules: [], by_hand: false } }),
      await words({ ...nowhere, sealed: true, set_off: { schedules: ["lamp"], asked: 3, by_hand: false } }),
    ]).toEqual([
      ["lamp| It runs in “garden”.", "lamp"], ["lamp, mail| It runs in “garden”.", "lamp, mail"], ["Wake 3, which ada asked for,| It runs in “garden”.", null],
      ["A wake started by hand| It runs in “garden”.", null], ["A wake|", null], ["A wake in a sealed thread|", null],
    ]);
  });

  test("the head says the one thing that decides whether anything wakes: stopped, switched off, dormant, or awake with the wakes left", async () => {
    const { standingWords } = await import("../../src/browser/wakes/Wakes.tsx");
    expect([
      standingWords({ ...VIEW, stopped: true, wakes_on: false, dormant: true }), standingWords({ ...VIEW, wakes_on: false, dormant: true }), standingWords({ ...VIEW, dormant: true }),
      standingWords(VIEW), standingWords({ ...VIEW, wakes_left: 1 }), standingWords({ ...VIEW, wakes_left: 0 }),
    ]).toEqual([
      { text: "Shore is stopped", tone: "off" }, { text: "Wakes are switched off", tone: "off" }, { text: "Dormant until you write", tone: "off" },
      { text: "Awake · goes dormant after 3 more wakes without you", tone: "" }, { text: "Awake · goes dormant after 1 more wake without you", tone: "" }, { text: "Awake", tone: "" },
    ]);
  });

  test("a wake of a schedule is also shown what set it off, what its check printed when it has one, its files, the user's answers, how the last one ended and when the user last wrote", async () => {
    const { alsoShown } = await import("../../src/browser/wakes/Wakes.tsx");
    const rest = ["What you answered from its conversation since its last wake, and what ada replied", "How its last wake ended, if it was stopped or failed", "When and where you last wrote to ada, and your statuses"];
    expect(alsoShown(LAMP, "ada")).toEqual(["The schedule that set it off, and when", "What its check printed", ...rest]);
    expect(alsoShown({ ...LAMP, does: "every 1h", prompt_files: ["lamp.md", "notes/wick.md", "!git log -1"] }, "ada")).toEqual(["The schedule that set it off, and when", "Its files, read again for each wake: notes/wick.md, !git log -1", ...rest]);
    const { thread: _sendsTo, ...quiet } = LAMP;
    expect(alsoShown({ ...quiet, wakes: false }, "ada")).toEqual([]);
  });

  test("code in a sentence from the daemon is set as code, and a sentence with a stray mark is left as it is", async () => {
    const { Ticks } = await import("../../src/browser/wakes/Wakes.tsx");
    const set = async (text: string) => {
      const view = await mount(<p><Ticks text={text} /></p>);
      const made = [view.host.textContent, [...view.host.querySelectorAll("code")].map((each) => each.textContent)];
      await view.unmount();
      return made;
    };
    expect(await set("`every: soon` isn't a length of time. Write one like `30m`, `2h` or `1d`.")).toEqual(["every: soon isn't a length of time. Write one like 30m, 2h or 1d.", ["every: soon", "30m", "2h", "1d"]]);
    expect(await set("Every 1h")).toEqual(["Every 1h", []]);
    expect(await set("a ` stray")).toEqual(["a ` stray", []]);
  });
});

describe("how often the Wakes page looks again", () => {
  test("it looks every so often, sooner while a wake runs, and soonest for half a minute after something was pressed", async () => {
    const { lookEvery, WAKES_EVERY_MS, WAKES_PRESSED_EVERY_MS, WAKES_PRESSED_FOR_MS, WAKES_RUNNING_EVERY_MS } = await import("../../src/browser/wakes/store.ts");
    expect([WAKES_EVERY_MS, WAKES_RUNNING_EVERY_MS, WAKES_PRESSED_EVERY_MS, WAKES_PRESSED_FOR_MS]).toEqual([20_000, 5_000, 2_000, 30_000]);
    expect([
      lookEvery(20_000, 5_000, false, undefined), lookEvery(20_000, 5_000, true, undefined), lookEvery(60_000, 60_000, true, undefined), lookEvery(3_000, 5_000, true, undefined),
      lookEvery(20_000, 5_000, false, 0), lookEvery(20_000, 5_000, true, 29_999), lookEvery(20_000, 5_000, true, 30_000), lookEvery(20_000, 5_000, false, 30_000), lookEvery(1_000, 5_000, false, 0),
    ]).toEqual([20_000, 5_000, 60_000, 3_000, 2_000, 2_000, 5_000, 20_000, 1_000]);
  });

  test("the view is asked for once it can be, kept for its character, asked for again only when it is time, and an answer that fails leaves the last one showing", async () => {
    setSystemTime(NOON);
    const { lookAgain, refreshWakes, useWakes } = await import("../../src/browser/wakes/store.ts");
    const { renderHook } = await import("./dom.ts");
    let answer: () => unknown = () => VIEW;
    let asked = 0;
    app.answer((request) => { if (request["name"] !== "wakes") return undefined; asked += 1; return answer(); });
    const waiting = await renderHook((state: Watched) => useWakes(state, 20_000, 5_000), watched("ada", "connecting"));
    await settle();
    expect([asked, waiting.current().view]).toEqual([0, undefined]);
    await waiting.rerender({ character: null, status: "ready" });
    await settle();
    expect(asked, "no character, nothing to ask about").toBe(0);
    await waiting.rerender({ character: "ada", status: "ready" });
    await settle();
    expect([asked, waiting.current().view, waiting.current().error]).toEqual([1, VIEW, ""]);

    const now = NOON.getTime();
    expect([lookAgain("ada", 20_000, 5_000, now + 19_999), asked]).toEqual([false, 1]);
    expect(lookAgain("ada", 20_000, 5_000, now + 20_000)).toBe(true);
    await settle();
    expect(asked).toBe(2);
    answer = () => ({ ...VIEW, running: { since: local(18, 12), stopping: false, sealed: false, thread: "story", set_off: { schedules: ["lamp"], by_hand: false } } });
    expect(lookAgain("ada", 20_000, 5_000, now + 40_000)).toBe(true);
    await settle();
    expect([lookAgain("ada", 20_000, 5_000, now + 44_999), lookAgain("ada", 60_000, 60_000, now + 45_000), lookAgain("ada", 20_000, 5_000, now + 45_000)], "a wake is running, so the page looks sooner and the sidebar does not").toEqual([false, false, true]);
    await settle();
    expect(asked).toBe(4);

    answer = () => { throw new Error("the daemon is away"); };
    await acting(async () => { await refreshWakes("ada", now + 50_000); });
    expect([waiting.current().error, waiting.current().view?.running?.thread], "the last view stays while the error is kept").toEqual(["the daemon is away", "story"]);
    answer = () => ({ ...VIEW, character: "bo" });
    await acting(async () => { await refreshWakes("ada", now + 60_000); });
    expect(waiting.current().view?.character, "an answer about another character is not taken").toBe("ada");
    answer = () => HOLD;
    await waiting.rerender({ character: "bo", status: "ready" });
    expect([waiting.current().view, waiting.current().error, asked], "what is kept for one character is not shown for another, whose own is asked for at once").toEqual([undefined, "", 7]);
  });

  test("pressing something on the page makes it look again every two seconds for a while, starting with a fresh look once the one in flight has answered", async () => {
    setSystemTime(NOON);
    const { lookAgain, useWakes } = await import("../../src/browser/wakes/store.ts");
    const { renderHook } = await import("./dom.ts");
    let asked = 0;
    let held = false;
    app.answer((request) => { if (request["name"] !== "wakes") return undefined; asked += 1; return held ? HOLD : VIEW; });
    const hook = await renderHook((state: Watched) => useWakes(state, 20_000, 5_000), watched("ada"));
    await settle();
    expect(asked).toBe(1);
    await acting(async () => { await hook.current().refresh(); });
    expect(asked).toBe(2);
    const now = NOON.getTime();
    expect([lookAgain("ada", 20_000, 5_000, now + 1_999), lookAgain("ada", 20_000, 5_000, now + 2_000)]).toEqual([false, true]);
    await settle();
    expect([lookAgain("ada", 60_000, 60_000, now + 4_000), asked], "the sidebar's look is hurried too").toEqual([true, 4]);
    await settle();
    expect(lookAgain("ada", 20_000, 5_000, now + 29_999), "still hurried a moment before the half minute is up").toBe(true);
    await settle();
    expect([lookAgain("ada", 20_000, 5_000, now + 31_999), lookAgain("ada", 20_000, 5_000, now + 49_998), lookAgain("ada", 20_000, 5_000, now + 49_999)], "after it, back to its own pace, counted from the last look").toEqual([false, false, true]);
    await settle();
    const none = await renderHook((state: Watched) => useWakes(state), watched(null));
    const before = asked;
    await acting(async () => { await none.current().refresh(); });
    expect(asked, "no character, nothing to refresh").toBe(before);
  });

  test("one look is out at a time: a look that is due while another is unanswered sends nothing, and a press waits for that answer and then asks afresh", async () => {
    setSystemTime(NOON);
    const { lookAgain, useWakes } = await import("../../src/browser/wakes/store.ts");
    const { renderHook } = await import("./dom.ts");
    let asked = 0;
    let held = false;
    app.answer((request) => { if (request["name"] !== "wakes") return undefined; asked += 1; return held ? HOLD : VIEW; });
    const hook = await renderHook((state: Watched) => useWakes(state, 20_000, 5_000), watched("ada"));
    await settle();
    held = true;
    const now = NOON.getTime();
    expect([lookAgain("ada", 20_000, 5_000, now + 20_000), lookAgain("ada", 20_000, 5_000, now + 40_000), asked]).toEqual([true, true, 2]);
    let refreshed = false;
    const pressed = hook.current().refresh().then(() => { refreshed = true; });
    await settle();
    expect([refreshed, asked], "the press waits for the look that is out").toEqual([false, 2]);
    held = false;
    const socket = app.socket();
    const out = socket.sent.findLast((request) => request["name"] === "wakes");
    await acting(async () => {
      socket.receive({ type: "command_output", rid: out?.["rid"], name: "wakes", data: { ...VIEW, wakes_left: 1 } });
      socket.receive({ type: "request_finished", rid: out?.["rid"], outcome: "completed" });
      await pressed;
    });
    expect([refreshed, asked, hook.current().view?.wakes_left], "and then asks once more, so what it shows is newer than the press").toEqual([true, 3, 3]);
  });
});

describe("the Wakes page", () => {
  test("it asks for the view once, and until it has it shows a spinner, an error if that is what came, or a line asking for a character", async () => {
    const waiting = await wakes(undefined);
    expect([waiting.asked, waiting.host.querySelector(".wk-page .spinner") !== null, waiting.host.querySelector(".topbar-title")?.textContent]).toEqual([[["wakes", {}]], true, "ada/Wakes"]);
    await waiting.unmount();
    const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
    forgetWakes();
    const failed = await wakes(undefined, { answer: (name) => { if (name === "wakes") throw new Error("wakes need a character with autonomy"); return undefined; } });
    expect([failed.text(".form-error"), gone(failed.host.querySelector(".wk-page .spinner"))]).toEqual([["wakes need a character with autonomy"], true]);
    await failed.unmount();
    forgetWakes();
    const nobody = await wakes(VIEW, { state: { character: null } });
    expect([nobody.asked, nobody.text(".wk-none"), nobody.host.querySelector(".topbar-title")?.textContent]).toEqual([[], ["Choose a character in the sidebar first: wakes belong to a character."], "Shore"]);
  });

  test("each schedule is a row with a mark for how it stands, its file, what it does with its code set as code, and its status with each time written for this browser", async () => {
    const quiet: ScheduleShown = { name: "sweep", file: "notes/sweep.md", does: "every 1h, runs `echo swept`, never wakes ada", wakes: false, status: [{ text: "next run " }, { at: local(19, 8, 0) }], state: "next", paused: false, text: "", prompt_files: [], cant_run: "It never wakes ada, so there is no wake of it to run." };
    const failing: ScheduleShown = { ...LAMP, name: "tide", file: "tide.md", thread: "garden", state: "failing", status: [{ text: "next wake " }, { at: local(18, 16, 0) }, { text: "; its last wake failed " }, { at: local(18, 10, 0) }, { text: ": Overloaded" }] };
    const paused: ScheduleShown = { ...LAMP, name: "water", file: "water.md", state: "paused", paused: true, paused_until: local(19, 12, 0), status: [{ text: "paused by you until " }, { at: local(19, 12, 0) }] };
    const others: ScheduleShown[] = (["running", "waiting", "off"] as const).map((state) => ({ ...LAMP, name: state, file: `${state}.md`, state, status: [{ text: `it is ${state}` }] }));
    const view = await wakes({ ...VIEW, schedules: [LAMP, quiet, failing, paused, ...others] });
    expect(view.rows().map((row) => [row.querySelector(".wk-name")?.textContent, row.dataset["state"], row.querySelector(".wk-mark")?.className, row.querySelector(".wk-mark")?.getAttribute("title"), row.querySelector(".wk-mark .sr-only")?.textContent, row.querySelector(".wk-status")?.className])).toEqual([
      ["lamp", "next", "wk-mark ok", "Running on time", "(running on time)", "wk-status "],
      ["sweep", "next", "wk-mark ok", "Running on time", "(running on time)", "wk-status "],
      ["tide", "failing", "wk-mark bad", "Failing", "(failing)", "wk-status bad"],
      ["water", "paused", "wk-mark ", "Paused", "(paused)", "wk-status "],
      ["running", "running", "wk-mark ok", "In a wake now", "(in a wake now)", "wk-status wait"],
      ["waiting", "waiting", "wk-mark ", "Waiting", "(waiting)", "wk-status wait"],
      ["off", "off", "wk-mark ", "Switched off", "(switched off)", "wk-status "],
    ]);
    const lamp = view.row("lamp");
    expect([lamp.querySelector(".wk-file")?.textContent, lamp.querySelector(".wk-file")?.getAttribute("title"), lamp.querySelector(".wk-what")?.textContent, [...lamp.querySelectorAll(".wk-what code")].map((each) => each.textContent)])
      .toEqual(["lamp.md", "lamp.md", 'Every 10m, if echo low prints, posts in "story"', ["echo low"]]);
    expect(lamp.querySelector(".wk-status")?.textContent).toBe(`Next check today at ${clock(local(18, 12, 10))}, hasn't woken ada yet`);
    const { fullTime } = await import("../../src/browser/wakes/time.ts");
    expect([...lamp.querySelectorAll(".wk-status time")].map((each) => [each.getAttribute("datetime"), each.getAttribute("title")])).toEqual([[local(18, 12, 10), fullTime(Date.parse(local(18, 12, 10)))]]);
    expect(view.row("tide").querySelector(".wk-status")?.textContent).toBe(`Next wake today at ${clock(local(18, 16, 0))}; its last wake failed today at ${clock(local(18, 10, 0))}: Overloaded`);
    expect(view.row("water").querySelector(".wk-status")?.textContent).toBe(`Paused by you until tomorrow at ${clock(local(19, 12, 0))}`);
    expect(view.row("sweep").querySelector(".wk-status")?.textContent).toBe(`Next run tomorrow at ${clock(local(19, 8, 0))}`);
    const { Icon } = await import("../../src/browser/ui/icons.tsx");
    const drawn = view.rows().map((row) => row.querySelector(".wk-mark svg")?.innerHTML);
    const icons: string[] = [];
    for (const name of ["clock", "clock", "alert", "pause", "play", "clock", "ban"] as const) {
      const icon = await mount(<Icon name={name} />);
      icons.push(icon.host.querySelector("svg")?.innerHTML ?? "");
      await icon.unmount();
    }
    expect(drawn.map((each, index) => each === icons[index]), "each mark is drawn with its own icon").toEqual([true, true, true, true, true, true, true]);
    expect(view.rows().map((row) => [row.querySelector(".wk-thread")?.textContent ?? null, row.querySelector(".wk-thread svg") !== null]).slice(0, 3), "home has its mark, and a schedule that sends nowhere has no thread").toEqual([["story", true], [null, false], ["garden", false]]);
    expect([view.text(".wk-head h1"), view.text(".wk-lede"), view.text(".wk-awake"), view.host.querySelector(".wk-awake")?.className, view.text(".settings-section h2"), view.text(".settings-section .settings-description")]).toEqual([
      ["Wakes"], ["What ada does without you: the schedules, the wakes asked for once, and what each wake did."], ["Awake · goes dormant after 3 more wakes without you"], "wk-awake ",
      ["Schedules", "Recent wakes"], ["Markdown files with a scheduled section, in ada's workspace. ada writes them. You can pause one, or run it once."],
    ]);
  });

  test("with no schedules, problems, asked wakes or past wakes the page says so and leaves those parts out, and a dormant character's head is greyed", async () => {
    const view = await wakes({ ...VIEW, schedules: [], dormant: true });
    expect([view.text(".wk-none"), gone(view.host.querySelector(".wk-list")), gone(view.host.querySelector(".wk-problems")), view.text(".settings-section h2"), gone(view.host.querySelector(".wk-now")), view.host.querySelector(".wk-awake")?.className, view.text(".wk-awake")])
      .toEqual([["No schedules yet.", "No wake has run yet."], true, true, ["Schedules", "Recent wakes"], true, "wk-awake off", ["Dormant until you write"]]);
  });

  test("files and folders that can't run are listed under the schedules, a file by its name and a folder by its sentence alone", async () => {
    const view = await wakes({ ...VIEW, attention: true, problems: [
      { file: "broken.md", problem: "`every: soon` isn't a length of time. Write one like `30m`, `2h` or `1d`.", folder: false },
      { file: "/mnt/share", problem: "Shore can't look in /mnt/share (it timed out).", folder: true },
    ] });
    const list = view.host.querySelector(".wk-problems");
    expect([list?.getAttribute("role"), list?.getAttribute("aria-label"), list?.querySelector("h3")?.textContent]).toEqual(["group", "Not running", "Not running"]);
    expect([...(list?.querySelectorAll("li") ?? [])].map((each) => [each.textContent, [...each.querySelectorAll("code")].map((code) => code.textContent)])).toEqual([
      ["broken.md: every: soon isn't a length of time. Write one like 30m, 2h or 1d.", ["broken.md", "every: soon", "30m", "2h", "1d"]],
      ["Shore can't look in /mnt/share (it timed out).", []],
    ]);
  });

  test("a schedule's name opens what each of its wakes is told and shown, its last wakes, and Run once now; one that never wakes says that and what its last check printed", async () => {
    const earlier = { ...PAST, at: local(17, 9, 0), started_at: local(17, 9, 0), ended_at: local(17, 10, 5), ended: "failed" as const, why: "Overloaded", sent: [] };
    const other = { ...PAST, at: local(18, 8, 0), started_at: local(18, 8, 0), set_off: { schedules: ["mail"], by_hand: false } };
    const older = [16, 15, 14].map((day) => ({ ...PAST, at: local(day, 9, 0), started_at: local(day, 9, 0), ended_at: local(day, 9, 1) }));
    const sweep: ScheduleShown = { name: "sweep", file: "sweep.md", does: "every 1h, runs `echo swept`, never wakes ada", wakes: false, status: [{ text: "next run " }, { at: local(19, 8, 0) }], state: "next", paused: false, text: "", prompt_files: [], cant_run: "It never wakes ada, so there is no wake of it to run." };
    const bare: ScheduleShown = { ...LAMP, name: "bare", file: "bare.md", text: "", does: 'every 1h, posts in "garden"', thread: "garden", cant_run: 'Its thread "garden" is on hold.' };
    const view = await wakes({ ...VIEW, schedules: [LAMP, sweep, { ...sweep, name: "swept", file: "swept.md", last_printed: "swept\nall clear" }, { name: "hush", file: "hush.md", does: sweep.does, wakes: false, status: sweep.status, state: "next", paused: false, text: "", prompt_files: [], last_printed: "" }, bare], recent: [PAST, other, earlier, ...older, { ...SEALED, at: local(13, 9), started_at: local(13, 9), ended_at: local(13, 9, 1) }] });
    const name = (row: HTMLElement) => row.querySelector(".wk-name");
    expect([name(view.row("lamp"))?.getAttribute("aria-expanded"), view.row("lamp").className, gone(view.row("lamp").querySelector(".wk-detail"))]).toEqual(["false", "wk-row ", true]);
    await view.open("lamp");
    const lamp = view.row("lamp");
    expect([name(lamp)?.getAttribute("aria-expanded"), lamp.className]).toEqual(["true", "wk-row open"]);
    expect([...lamp.querySelectorAll(".wk-detail h3")].map((each) => each.textContent)).toEqual(["What each wake is told", "It is also shown", "Last wakes"]);
    expect(lamp.querySelector(".wk-detail .prose")?.textContent).toBe("Trim the lamp.");
    const lists = [...lamp.querySelectorAll(".wk-detail ul")].map((list) => [...list.querySelectorAll("li")].map((each) => each.textContent));
    expect(lists).toEqual([
      ["The schedule that set it off, and when", "What its check printed", "What you answered from its conversation since its last wake, and what ada replied", "How its last wake ended, if it was stopped or failed", "When and where you last wrote to ada, and your statuses"],
      [`today at ${clock(local(18, 9, 0))} · Sent 1 message · 4 min`, `yesterday at ${clock(local(17, 9, 0))} · Failed: Overloaded · 1 h 5 min`, `${weekday(Date.parse(local(16, 9, 0)))} at ${clock(local(16, 9, 0))} · Sent 1 message · 1 min`],
    ]);
    expect([button(lamp, "Run once now").disabled, gone(lamp.querySelector(".wk-why"))]).toEqual([false, true]);
    await view.open("lamp");
    expect(gone(view.row("lamp").querySelector(".wk-detail")), "its name shuts it again").toBe(true);

    await view.open("sweep");
    expect([view.row("sweep").querySelector(".wk-detail")?.textContent, view.row("sweep").querySelectorAll(".wk-detail button").length]).toEqual(["It never wakes ada, so there is no wake of it to run.", 0]);
    await view.open("swept");
    const swept = view.row("swept");
    expect([swept.querySelector(".wk-detail h3")?.textContent, swept.querySelector(".wk-detail pre")?.textContent]).toEqual(["Its last check printed", "swept\nall clear"]);
    await view.open("hush");
    expect([view.row("hush").querySelector(".wk-detail h3")?.textContent, view.row("hush").querySelector(".wk-detail p.muted")?.textContent, gone(view.row("hush").querySelector(".wk-detail pre"))]).toEqual(["Its last check printed", "Nothing, so it stayed quiet.", true]);
    await view.open("bare");
    const bareRow = view.row("bare");
    expect([bareRow.querySelector(".wk-detail p.muted")?.textContent, gone(bareRow.querySelector(".wk-detail .prose")), [...bareRow.querySelectorAll(".wk-detail p.muted")].at(-1)?.textContent, button(bareRow, "Run once now").disabled, bareRow.querySelector(".wk-why")?.textContent])
      .toEqual(["Nothing but its name: the file has no text under its settings.", true, "None among the wakes listed below.", true, 'Its thread "garden" is on hold.']);
  });

  test("Run once now starts a wake, or says it waits for the one running, and the page looks again; a refusal is shown as the daemon worded it", async () => {
    let refusal: string | undefined;
    const view = await wakes(VIEW, { answer: (name) => { if (name !== "schedule_run") return undefined; if (refusal !== undefined) throw new Error(refusal); return { started: "queued" }; } });
    await view.open("lamp");
    let since = view.asked.length;
    view.show({ ...VIEW, running: { since: local(18, 11, 50), stopping: false, sealed: false, thread: "garden", set_off: { schedules: ["oil"], by_hand: false } } });
    await click(button(view.row("lamp"), "Run once now"));
    await settle();
    expect([view.since(since), view.toasts()]).toEqual([[["schedule_run", { name: "lamp" }], ["wakes", {}]], [["toast info", "Started"]]]);
    since = view.asked.length;
    await click(button(view.row("lamp"), "Run once now"));
    await settle();
    expect([view.since(since), view.toasts().at(-1)]).toEqual([[["schedule_run", { name: "lamp" }], ["wakes", {}]], ["toast info", "It runs once the wake running now ends"]]);
    view.show(VIEW);
    refusal = 'The budget "daily" is used up.';
    since = view.asked.length;
    await click(button(view.row("lamp"), "Run once now"));
    await settle();
    expect([view.since(since), view.toasts().at(-1)], "nothing changed, so it does not look again").toEqual([[["schedule_run", { name: "lamp" }]], ["toast error", 'The budget "daily" is used up.']]);
  });

  test("Pause offers until resumed, an hour, a day or a time of the user's own, each sent as the instant it ends; a paused schedule offers Resume instead", async () => {
    const view = await wakes(VIEW);
    const pauseWith = async (label: string) => {
      await click(button(view.row("lamp"), "Pause lamp"));
      const items = [...view.row("lamp").querySelectorAll<HTMLButtonElement>("[role=menu] [role=menuitem]")];
      if (label === "") return items.map((each) => each.textContent);
      await click(items.find((each) => each.textContent === label));
      await settle();
      return [];
    };
    expect(await pauseWith("")).toEqual(["Until you resume it", "For 1 hour", "For 1 day", "Until a time…"]);
    await click(button(view.row("lamp"), "Pause lamp"));
    let since = view.asked.length;
    await pauseWith("Until you resume it");
    expect(view.since(since)).toEqual([["schedule_pause", { name: "lamp" }], ["wakes", {}]]);
    since = view.asked.length;
    await pauseWith("For 1 hour");
    await pauseWith("For 1 day");
    expect(view.since(since).filter(([name]) => name === "schedule_pause")).toEqual([["schedule_pause", { name: "lamp", until: local(18, 13, 0) }], ["schedule_pause", { name: "lamp", until: local(19, 12, 0) }]]);

    since = view.asked.length;
    await pauseWith("Until a time…");
    const dialog = document.body.querySelector("dialog");
    expect([dialog?.querySelector("h2")?.textContent, dialog?.querySelector(".form-hint")?.textContent, button(dialog as HTMLElement, "Pause").disabled]).toEqual(["Pause lamp", "Its checks and wakes stop until then, and ada is told once.", true]);
    await type(dialog?.querySelector("input"), "2026-11-20T08:30");
    expect(button(dialog as HTMLElement, "Pause").disabled).toBe(false);
    await acting(() => { dialog?.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await settle();
    expect([view.since(since), gone(document.body.querySelector("dialog"))]).toEqual([[["schedule_pause", { name: "lamp", until: local(20, 8, 30) }], ["wakes", {}]], true]);

    view.show({ ...VIEW, schedules: [{ ...LAMP, state: "paused", paused: true, status: [{ text: "paused by you" }] }] });
    await view.rerender({});
    await acting(async () => { const { refreshWakes } = await import("../../src/browser/wakes/store.ts"); await refreshWakes("ada"); });
    const lamp = view.row("lamp");
    expect([gone(lamp.querySelector("[aria-haspopup=menu]")), button(lamp, "Resume").className]).toEqual([true, "wk-btn on"]);
    since = view.asked.length;
    await click(button(lamp, "Resume"));
    await settle();
    expect(view.since(since)).toEqual([["schedule_resume", { name: "lamp" }], ["wakes", {}]]);
  });

  test("a pause to a time the daemon refuses keeps the dialog open with the daemon's sentence", async () => {
    const view = await wakes(VIEW, { answer: (name) => { if (name === "schedule_pause") throw new Error("A pause ends at a time still to come"); return undefined; } });
    await click(button(view.row("lamp"), "Pause lamp"));
    await click([...view.row("lamp").querySelectorAll<HTMLButtonElement>("[role=menuitem]")].find((each) => each.textContent === "Until a time…"));
    const dialog = document.body.querySelector("dialog");
    await type(dialog?.querySelector("input"), "2026-11-01T08:30");
    await acting(() => { dialog?.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await settle();
    expect([document.body.querySelector("dialog .form-error")?.textContent, view.asked.filter(([name]) => name === "wakes").length]).toEqual(["A pause ends at a time still to come", 1]);
  });

  test("a wake that was asked for is listed with when it starts, what it is for, who asked and where, and Call off; a sealed thread's shows none of what it is for", async () => {
    const timed: AskedWakeShown = { number: 1, asked_at: local(18, 10, 4), at: local(19, 14, 0), sealed: false, thread: "story", from: "story", text: "Ask how the interview went." };
    const next: AskedWakeShown = { number: 2, asked_at: local(18, 11, 0), sealed: false, thread: "garden", from: "story", schedule: "lamp" };
    const sealed: AskedWakeShown = { number: 3, asked_at: local(17, 11, 0), at: local(18, 12, 30), sealed: true };
    const view = await wakes({ ...VIEW, asked: [timed, next, sealed] });
    const rows = [...view.host.querySelectorAll<HTMLElement>(".wk-row[data-wake]")];
    expect(view.text(".settings-section h2")).toEqual(["Schedules", "Asked for", "Recent wakes"]);
    expect(rows.map((row) => [row.dataset["wake"], row.querySelector(".wk-name")?.textContent, row.querySelector(".wk-file")?.textContent, row.querySelector(".wk-what")?.textContent, row.querySelector(".wk-status")?.textContent, row.querySelector(".wk-thread")?.textContent ?? null])).toEqual([
      ["1", `Tomorrow at ${clock(local(19, 14, 0))}`, "in 1 day", "Ask how the interview went.", `Wake 1 · ada asked today at ${clock(local(18, 10, 4))}, in story`, "story"],
      ["2", "Next", "once the turn that asked is over", "One wake of lamp, whether or not its check prints", `Wake 2 · ada asked today at ${clock(local(18, 11, 0))}, in story`, "garden"],
      ["3", `Today at ${clock(local(18, 12, 30))}`, "in 30 min", "For a sealed thread. What it is for stays there until the thread opens.", `Wake 3 · ada asked yesterday at ${clock(local(17, 11, 0))}`, null],
    ]);
    const since = view.asked.length;
    await click(button(rows[1] as HTMLElement, "Call off"));
    await settle();
    expect(view.since(since)).toEqual([["wake_call_off", { number: 2 }], ["wakes", {}]]);
  });

  test("the running wake is shown above everything with how long it has run and Stop, which is sent once and then waits", async () => {
    const running = { since: local(18, 11, 20), stopping: false, sealed: false, thread: "garden", set_off: { schedules: ["lamp"], by_hand: false } };
    const view = await wakes({ ...VIEW, running });
    const banner = () => view.host.querySelector(".wk-now");
    expect([banner()?.getAttribute("role"), banner()?.querySelector(".grow")?.textContent, banner()?.querySelector("b")?.textContent, button(banner() as HTMLElement, "Stop").disabled, button(banner() as HTMLElement, "Stop").className])
      .toEqual(["status", "lamp has been running for 40 min. It runs in “garden”.", "lamp", false, "wk-btn danger"]);
    const since = view.asked.length;
    view.show({ ...VIEW, running: { ...running, stopping: true } });
    await click(button(banner() as HTMLElement, "Stop"));
    await settle();
    expect(view.since(since)).toEqual([["wake_stop", {}], ["wakes", {}]]);
    const stopping = [...(banner()?.querySelectorAll("button") ?? [])].at(-1);
    expect([stopping?.textContent, stopping?.disabled]).toEqual(["Stopping…", true]);
    await view.unmount();
    const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
    forgetWakes();
    const early = await wakes({ ...VIEW, running: { ...running, since: local(18, 12, 5) } });
    expect(early.host.querySelector(".wk-now .grow")?.textContent, "a clock a little behind the daemon's never shows a wake as running for less than no time").toBe("lamp has been running for under a minute. It runs in “garden”.");
  });

  test("nothing on the page can be pressed while the daemon can't be reached", async () => {
    const view = await wakes({ ...VIEW, running: { since: local(18, 11, 20), stopping: false, sealed: false, thread: "garden", set_off: { schedules: ["lamp"], by_hand: false } }, asked: [{ number: 1, asked_at: local(18, 10, 4), sealed: false, thread: "story", text: "Ask." }] });
    await view.open("lamp");
    await view.rerender({ status: "connecting" });
    expect([button(view.host, "Stop").disabled, button(view.host, "Call off").disabled, button(view.host, "Run once now").disabled]).toEqual([true, true, true]);
    await click(button(view.row("lamp"), "Pause lamp"));
    expect([...view.row("lamp").querySelectorAll<HTMLButtonElement>("[role=menuitem]")].map((each) => each.disabled)).toEqual([true, true, true, true]);
    expect(view.host.querySelector(".banner")?.textContent).toContain("Reconnecting…");
  });

  test("past wakes are listed by day with what set each off, how it ended and what it cost, and a row opens what it sent, its tools and where to read it", async () => {
    const stopped = { ...PAST, at: local(18, 10, 0), started_at: local(18, 10, 0), ended_at: local(18, 10, 0), thread: "garden", set_off: { schedules: ["lamp"], asked: 2, asked_from: "story", by_hand: false }, ended: "stopped" as const, tool_calls: 0, tools: [], sent: [] };
    const limit = { ...PAST, at: local(17, 22, 0), started_at: local(17, 22, 0), ended_at: local(17, 22, 30), ended: "limit" as const, why: 'Wake in "story" reached its limit of 30 minutes and was stopped', tool_calls: 12, tools: ["a", "b", "c", "d", "e", "f", "g", "h"], sent: ["First.", "", "Second…"] };
    const sealed = { ...SEALED, at: local(17, 8, 0), started_at: local(17, 8, 0), ended_at: local(17, 8, 2) };
    const view = await wakes({ ...VIEW, recent: [stopped, PAST, limit, sealed] }, { state: { threads: [HOME, GARDEN, WORKING] } });
    expect(view.text(".wk-day")).toEqual(["Today", "Yesterday"]);
    const rows = () => [...view.host.querySelectorAll<HTMLElement>(".wk-wake")];
    expect(rows().map((row) => [row.querySelector("time")?.textContent, row.querySelector(".by")?.textContent, row.querySelector(".out")?.textContent, row.querySelector(".out")?.className, row.querySelector(".cost")?.textContent, row.getAttribute("aria-expanded")])).toEqual([
      [clock(local(18, 10, 0)), "lamp wake 2, asked in story", "Stopped by you", "out ", "under a minute · 0 tool calls", "false"],
      [clock(local(18, 9, 0)), "lamp", "Sent 1 message", "out ", "4 min · 2 tool calls", "false"],
      [clock(local(17, 22, 0)), "lamp", "Stopped at its limit. Sent 3 messages", "out ", "30 min · 12 tool calls", "false"],
      [clock(local(17, 8, 0)), "In a sealed thread", "Sent 1 message", "out ", "2 min", "false"],
    ]);
    const opened = () => [...view.host.querySelectorAll<HTMLElement>(".wk-opened")];
    await click(rows()[1]);
    expect([rows()[1]?.getAttribute("aria-expanded"), rows()[1]?.className, opened().length]).toEqual(["true", "wk-wake open", 1]);
    expect([[...(opened()[0]?.querySelectorAll("h3") ?? [])].map((each) => each.textContent), [...(opened()[0]?.querySelectorAll("p") ?? [])].map((each) => [each.className, each.textContent]), [...(opened()[0]?.querySelectorAll("button") ?? [])].map((each) => each.textContent)]).toEqual([
      ["Ran in", "It sent", "Working"], [["plain", "story"], ["quote", "The lamp is trimmed."], ["plain", "2 tool calls: read, bash"]], ["Open story", "See its working in the wakes thread"],
    ]);
    await click(rows()[1]);
    expect(opened().length, "a second press shuts it").toBe(0);

    await acting(() => { rows()[2]?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    expect([[...(opened()[0]?.querySelectorAll("h3") ?? [])].map((each) => each.textContent), [...(opened()[0]?.querySelectorAll("p") ?? [])].map((each) => each.textContent)]).toEqual([
      ["Ran in", "How it ended", "It sent", "Working"], ["story", 'Wake in "story" reached its limit of 30 minutes and was stopped', "First.", "Second…", "12 tool calls, beginning with a, b, c, d, e, f, g, h"],
    ]);
    await acting(() => { rows()[2]?.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })); });
    await acting(() => { rows()[2]?.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true })); });
    expect(opened().length, "the space bar shuts it, and another key does nothing").toBe(0);

    await click(rows()[0]);
    expect([[...(opened()[0]?.querySelectorAll("h3") ?? [])].map((each) => each.textContent), [...(opened()[0]?.querySelectorAll("button") ?? [])].map((each) => each.textContent)], "nothing sent and no tools: only where it ran").toEqual([["Ran in"], ["Open garden", "See its working in the wakes thread"]]);
    await click(rows()[0]);
    await click(rows()[3]);
    expect([opened()[0]?.textContent, opened()[0]?.querySelectorAll("button").length]).toEqual(["It ran in a sealed thread. What it did stays there until the thread opens.", 0]);
  });

  test("a status is capitalised at its start only, and why a wake ended is told under how it ended only for a wake stopped at its limit", async () => {
    const later: ScheduleShown = { ...LAMP, status: [{ text: "next wake " }, { at: local(18, 16, 0) }, { text: " unless the budget runs out" }] };
    const failed: PastWakeShown = { ...PAST, ended: "failed", why: "Overloaded" };
    const view = await wakes({ ...VIEW, schedules: [later], recent: [failed] }, { state: { threads: [HOME, GARDEN, WORKING] } });
    expect(view.row("lamp").querySelector(".wk-status")?.textContent).toBe(`Next wake today at ${clock(local(18, 16, 0))} unless the budget runs out`);
    const row = view.host.querySelector<HTMLElement>(".wk-wake");
    expect(row?.querySelector(".out")?.textContent).toBe("Failed: Overloaded");
    await click(row);
    expect([...view.host.querySelectorAll(".wk-opened h3")].map((each) => each.textContent)).toEqual(["Ran in", "It sent", "Working"]);
  });

  test("a thread on the page opens that thread in chat, and a wake's working opens the wakes thread when there is one", async () => {
    const view = await wakes({ ...VIEW, recent: [PAST], asked: [{ number: 1, asked_at: local(18, 10, 4), sealed: false, thread: "garden", text: "Ask." }] }, { state: { threads: [HOME, GARDEN, WORKING] } });
    const { navigate } = await import("../../src/browser/app/route.ts");
    const opens = async (press: () => HTMLElement | undefined | null) => {
      navigate({ view: "wakes" });
      const since = view.asked.length;
      await click(press());
      await settle();
      return [location.hash, view.since(since).filter(([name]) => name === "switch_thread").map(([, args]) => (args as { name: string }).name)];
    };
    expect(await opens(() => view.row("lamp").querySelector<HTMLElement>(".wk-thread"))).toEqual(["", ["story"]]);
    expect(await opens(() => view.host.querySelector<HTMLElement>(".wk-row[data-wake] .wk-thread"))).toEqual(["", ["garden"]]);
    await click(view.host.querySelector(".wk-wake"));
    expect(await opens(() => button(view.host, "Open story"))).toEqual(["", ["story"]]);
    expect(await opens(() => button(view.host, "See its working in the wakes thread"))).toEqual(["", ["wakes"]]);
    expect(view.row("lamp").querySelector(".wk-thread")?.getAttribute("title")).toBe("Open story");
    await view.rerender({ threads: [HOME, GARDEN, { ...WORKING, archived: "2026-11-10T00:00:00Z" }] });
    expect([...view.host.querySelectorAll(".wk-opened button")].map((each) => each.textContent), "no wakes thread to read, no link to it").toEqual(["Open story"]);
  });

  test("a scheduled conversation is shown by its name with a calendar, its wakes open it, and their working is read there, not in the wakes thread", async () => {
    const FEED: ThreadView = { id: "lamp-feed", label: "lamp", created_at: "2026-11-04T00:00:00Z", compaction: false, home: false, current: false, feed: true, schedule: "lamp" };
    const UNNAMED: ThreadView = { id: "plain", label: "", created_at: "2026-11-05T00:00:00Z", compaction: false, home: false, current: false };
    const running = { since: local(18, 11, 50), stopping: false, sealed: false, thread: "lamp-feed", set_off: { schedules: ["lamp"], by_hand: false } };
    const view = await wakes({ ...VIEW, running, schedules: [{ ...LAMP, thread: "lamp-feed" }, { ...LAMP, name: "mail", thread: "plain" }], recent: [{ ...PAST, thread: "lamp-feed" }] }, { state: { threads: [HOME, GARDEN, WORKING, FEED, UNNAMED] } });
    const { Icon } = await import("../../src/browser/ui/icons.tsx");
    const drawn = await mount(<Icon name="calendar" size={12} />);
    const calendar = drawn.host.innerHTML;
    await drawn.unmount();
    const pill = view.row("lamp").querySelector<HTMLElement>(".wk-thread");
    expect([pill?.textContent, pill?.title, pill?.querySelector("svg")?.outerHTML === calendar]).toEqual(["lamp", "Open lamp", true]);
    expect([view.row("mail").querySelector(".wk-thread")?.textContent, view.row("mail").querySelector(".wk-thread svg")], "a thread with no label goes by its id, and a chat thread has no calendar").toEqual(["plain", null]);
    expect(view.host.querySelector(".wk-now .grow")?.textContent).toBe("lamp has been running for 10 min. It runs in “lamp”.");
    await click(view.host.querySelector(".wk-wake"));
    expect([[...view.host.querySelectorAll(".wk-opened p")][0]?.textContent, [...view.host.querySelectorAll(".wk-opened button")].map((each) => each.textContent)]).toEqual(["lamp", ["Open lamp"]]);
    const since = view.asked.length;
    await click(button(view.host, "Open lamp"));
    await settle();
    expect(view.since(since).filter(([name]) => name === "switch_thread").map(([, args]) => (args as { name: string }).name)).toEqual(["lamp-feed"]);
  });
});

describe("Wakes in the rest of the app", () => {
  async function sidebar(view: WakesView | undefined, over: Partial<ChromeSnapshot> = {}, mobile = false) {
    setSystemTime(NOON);
    const asked: string[] = [];
    app.answer((request) => {
      const name = String(request["name"]);
      if (name === "presence") return { statuses: [], history: [] };
      if (name !== "wakes") return undefined;
      asked.push(name);
      return view ?? HOLD;
    });
    const { Sidebar, WAKES_DOT_EVERY_MS } = await import("../../src/browser/sidebar/Sidebar.tsx");
    const closed: string[] = [];
    const element = async (next: Partial<ChromeSnapshot>) => <Sidebar state={await chrome({ ...over, ...next })} mobile={mobile} close={() => { closed.push("closed"); }} collapse={() => {}} newCharacter={() => {}} newThread={() => {}} openSwitcher={() => {}} openCharacters={() => {}} />;
    const shown = await mount(await element({}));
    await settle();
    const row = () => [...shown.host.querySelectorAll<HTMLElement>(".thread-row .sidebar-item")].find((each) => each.querySelector(".sidebar-name")?.textContent === "Wakes");
    return { ...shown, asked, closed, row, every: WAKES_DOT_EVERY_MS, rerender: async (next: Partial<ChromeSnapshot>) => { await shown.update(await element(next)); await settle(); } };
  }

  test("the sidebar's Wakes row opens the page, is the current row there and while a wake's working is open, and closes the drawer on a phone", async () => {
    const { navigate } = await import("../../src/browser/app/route.ts");
    const view = await sidebar(VIEW, { threads: [HOME, GARDEN, WORKING] });
    const row = view.row();
    expect([view.every, view.asked, row?.getAttribute("role"), row?.tabIndex, row?.className, row?.getAttribute("aria-current"), row?.getAttribute("title"), row?.querySelector("svg")?.getAttribute("width"), gone(row?.querySelector(".wk-side-dot, .spinner, .sr-only"))])
      .toEqual([60_000, ["wakes"], "button", 0, "sidebar-item thread system ", null, "Schedules, and what each wake did", "14", true]);
    const shownThreads = () => [...view.host.querySelectorAll(".sidebar-item.thread.on:not(.system) .sidebar-name")].map((each) => each.textContent);
    expect(shownThreads()).toEqual(["story"]);
    await click(row);
    expect([location.hash, view.row()?.className, view.row()?.getAttribute("aria-current"), view.closed]).toEqual(["#wakes", "sidebar-item thread system on", "page", []]);
    expect(shownThreads(), "no thread is on screen there, so none is marked as shown").toEqual([]);
    await acting(() => { navigate({ view: "settings", page: "usage" }); });
    expect([view.row()?.className, shownThreads()], "not while a settings page is open, which leaves the thread marked as it always has").toEqual(["sidebar-item thread system ", ["story"]]);
    await acting(() => { navigate({ view: "chat" }); });
    expect(shownThreads()).toEqual(["story"]);
    await view.rerender({ thread: "wakes" });
    expect([view.row()?.className, view.row()?.getAttribute("aria-current")], "the wakes thread is where a wake's working is read").toEqual(["sidebar-item thread system on", "page"]);
    await view.rerender({ thread: "garden" });
    expect(view.row()?.className).toBe("sidebar-item thread system ");
    for (const key of ["Enter", " "]) {
      await acting(() => { navigate({ view: "chat" }); });
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      await acting(() => { view.row()?.dispatchEvent(event); });
      expect([location.hash, event.defaultPrevented]).toEqual(["#wakes", true]);
    }
    await acting(() => { navigate({ view: "chat" }); });
    const other = new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true });
    await acting(() => { view.row()?.dispatchEvent(other); });
    expect([location.hash, other.defaultPrevented]).toEqual(["", false]);
    await view.unmount();

    const phone = await sidebar(VIEW, {}, true);
    await click(phone.row());
    expect([location.hash, phone.closed]).toEqual(["#wakes", ["closed"]]);
  });

  test("the sidebar's All scheduled row opens its page by click, Enter or space, takes no other key, and closes the drawer on a phone", async () => {
    const { navigate } = await import("../../src/browser/app/route.ts");
    const FEED: ThreadView = { id: "lamp", created_at: "2026-11-04T00:00:00Z", compaction: false, home: false, current: false, feed: true, schedule: "lamp" };
    const view = await sidebar(VIEW, { threads: [HOME, FEED] });
    const all = () => [...view.host.querySelectorAll<HTMLElement>(".thread-row .sidebar-item")].find((each) => each.querySelector(".sidebar-name")?.textContent === "All scheduled");
    expect([all()?.getAttribute("role"), all()?.tabIndex, all()?.getAttribute("title")]).toEqual(["button", 0, "Every run of every scheduled conversation, newest first"]);
    await click(all());
    expect([location.hash, view.closed]).toEqual(["#scheduled", []]);
    for (const key of ["Enter", " "]) {
      await acting(() => { navigate({ view: "chat" }); });
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      await acting(() => { all()?.dispatchEvent(event); });
      expect([location.hash, event.defaultPrevented]).toEqual(["#scheduled", true]);
    }
    await acting(() => { navigate({ view: "chat" }); });
    const other = new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true });
    await acting(() => { all()?.dispatchEvent(other); });
    expect([location.hash, other.defaultPrevented]).toEqual(["", false]);
    await view.unmount();

    const phone = await sidebar(VIEW, { threads: [HOME, FEED] }, true);
    await click([...phone.host.querySelectorAll<HTMLElement>(".thread-row .sidebar-item")].find((each) => each.querySelector(".sidebar-name")?.textContent === "All scheduled"));
    expect([location.hash, phone.closed]).toEqual(["#scheduled", ["closed"]]);
  });

  test("the row carries a dot when something there needs a look, a spinner while a wake runs, and says each to a screen reader", async () => {
    const marks = async (view: WakesView | undefined) => {
      const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
      forgetWakes();
      const shown = await sidebar(view);
      const row = shown.row();
      const made = [row?.querySelector(".wk-side-dot") !== null, row?.querySelector(".spinner.wk-side-spinner") !== null, row?.querySelector(".sr-only")?.textContent ?? null];
      await shown.unmount();
      return made;
    };
    const running = { since: local(18, 11, 20), stopping: false, sealed: false, thread: "garden", set_off: { schedules: ["lamp"], by_hand: false } };
    expect([await marks(VIEW), await marks({ ...VIEW, attention: true }), await marks({ ...VIEW, running }), await marks({ ...VIEW, attention: true, running }), await marks(undefined)]).toEqual([
      [false, false, null], [true, false, "(something there needs a look)"], [false, true, "(a wake is running)"], [true, false, "(something there needs a look)"], [false, false, null],
    ]);
  });

  test("with no character there is no Wakes row and nothing is asked", async () => {
    const view = await sidebar(VIEW, { character: null });
    expect([gone(view.row()), view.asked]).toEqual([true, []]);
  });

  test("#wakes is the page's address: the shell shows it there with its own title, and the address of anything else is as before", async () => {
    const { parseRoute } = await import("../../src/browser/app/routing.ts");
    expect([parseRoute("#wakes"), parseRoute("#wakes/x"), parseRoute("#wake"), parseRoute(""), parseRoute("#settings/usage")]).toEqual([{ view: "wakes" }, { view: "chat" }, { view: "chat" }, { view: "chat" }, { view: "settings", page: "usage" }]);
    setSystemTime(NOON);
    app.answer((request) => request["name"] === "wakes" ? VIEW : request["name"] === "presence" ? { statuses: [], history: [] } : undefined);
    const { Shell } = await import("../../src/browser/app/Shell.tsx");
    const { navigate } = await import("../../src/browser/app/route.ts");
    const view = await mount(<Shell state={await chrome()} />);
    await settle();
    expect([document.title, gone(view.host.querySelector(".wakes"))]).toEqual(["story · ada", true]);
    await acting(() => { navigate({ view: "wakes" }); });
    await settle();
    expect([location.hash, document.title, view.host.querySelector(".wakes .wk-page h1")?.textContent, gone(view.host.querySelector(".chat, .settings"))]).toEqual(["#wakes", "Wakes · ada", "Wakes", true]);
    await acting(() => { navigate({ view: "wakes" }); });
    expect(location.hash, "going where it already is changes nothing").toBe("#wakes");
    await view.update(<Shell state={await chrome({ character: null, thread: null, threads: [] })} />);
    expect(document.title).toBe("Shore");
    await acting(() => { navigate({ view: "chat" }); });
    expect([location.hash, gone(view.host.querySelector(".wakes"))]).toEqual(["", true]);
  });

  test("the page's top bar opens the sidebar when it is shut, with the phone's own button, and Diagnostics points to the page", async () => {
    setSystemTime(NOON);
    app.answer((request) => request["name"] === "wakes" ? VIEW : undefined);
    const { Wakes } = await import("../../src/browser/wakes/Wakes.tsx");
    const toggled: string[] = [];
    const { Icon } = await import("../../src/browser/ui/icons.tsx");
    const drawn = async (name: "menu" | "panel"): Promise<string | undefined> => {
      const icon = await mount(<Icon name={name} />);
      const inner = icon.host.querySelector("svg")?.innerHTML;
      await icon.unmount();
      return inner;
    };
    const icons = { [String(await drawn("menu"))]: "menu", [String(await drawn("panel"))]: "panel" };
    const bar = async (sidebarOpen: boolean, mobile: boolean) => {
      const view = await mount(<Wakes state={await chrome()} sidebarOpen={sidebarOpen} mobile={mobile} toggleSidebar={() => { toggled.push(mobile ? "phone" : "desk"); }} />);
      const found = view.host.querySelector<HTMLButtonElement>(".topbar > .icon-button");
      const shown = found === null ? null : [found.getAttribute("aria-label"), icons[String(found.querySelector("svg")?.innerHTML)]];
      if (found !== null) await click(found);
      await view.unmount();
      return shown;
    };
    expect([await bar(true, false), await bar(false, false), await bar(false, true), toggled]).toEqual([null, ["Expand sidebar", "panel"], ["Open sidebar", "menu"], ["desk", "phone"]]);

    app.answer((request) => request["name"] === "status" ? { character: "ada", keepalive_halts: [], turn_count: 0, active_model: "m", config_dir: "/c", data_dir: "/d", cache_dir: "/k", pending_deferred_edit_count: 0, pending_deferred_edits: [], tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 }, autonomy: null, activity: null, history_index: null } : undefined);
    const { DiagnosticsPage } = await import("../../src/browser/settings/Diagnostics.tsx");
    const page = await mount(<DiagnosticsPage state={await chrome()} />);
    const pointer = page.host.querySelector(".wakes-pointer");
    expect(pointer?.textContent).toBe("Its schedules, and what each wake did, are on the Wakes page.");
    await click(pointer?.querySelector("button"));
    expect(location.hash).toBe("#wakes");
  });
});

describe("the page's own pace and keys", () => {
  test("forgetting the page starts it fresh: its next look is at once, and at its own pace, not a pressed one", async () => {
    setSystemTime(NOON);
    const { forgetWakes, lookAgain, useWakes } = await import("../../src/browser/wakes/store.ts");
    const { renderHook } = await import("./dom.ts");
    app.answer((request) => request["name"] === "wakes" ? VIEW : undefined);
    const hook = await renderHook((state: Watched) => useWakes(state, 20_000, 5_000), watched("ada"));
    await settle();
    await acting(async () => { await hook.current().refresh(); });
    const now = NOON.getTime();
    forgetWakes();
    expect(lookAgain("ada", 20_000, 5_000, now + 1)).toBe(true);
    await settle();
    expect(lookAgain("ada", 20_000, 5_000, now + 3_000)).toBe(false);
  });

  test("a refresh is over only once its answer is shown", async () => {
    setSystemTime(NOON);
    const { useWakes } = await import("../../src/browser/wakes/store.ts");
    const { renderHook } = await import("./dom.ts");
    let answer: WakesView = VIEW;
    app.answer((request) => request["name"] === "wakes" ? answer : undefined);
    const hook = await renderHook((state: Watched) => useWakes(state, 20_000, 5_000), watched("ada"));
    await settle();
    answer = { ...VIEW, wakes_left: 1 };
    await acting(async () => { await hook.current().refresh(); });
    expect(hook.current().view?.wakes_left).toBe(1);

    app.answer((request) => request["name"] === "wakes" ? HOLD : undefined);
    let over = false;
    const refreshing = hook.current().refresh().then(() => { over = true; });
    await settle();
    expect(over).toBe(false);
    const held = app.socket().sent.findLast((request) => request["name"] === "wakes");
    await acting(async () => {
      app.socket().receive({ type: "command_output", rid: held?.["rid"], name: "wakes", data: { ...VIEW, wakes_left: 0 } });
      app.socket().receive({ type: "request_finished", rid: held?.["rid"], outcome: "completed" });
      await refreshing;
    });
    expect([over, hook.current().view?.wakes_left]).toEqual([true, 0]);
  });

  test("while it is shown the page looks again on its own, and once it is gone it stops", async () => {
    setSystemTime(NOON);
    const { useWakes } = await import("../../src/browser/wakes/store.ts");
    const { renderHook } = await import("./dom.ts");
    let asked = 0;
    app.answer((request) => { if (request["name"] !== "wakes") return undefined; asked += 1; return VIEW; });
    const hook = await renderHook((state: Watched) => useWakes(state, 0, 0), watched("ada"));
    await settle(1_100);
    const seen = asked;
    expect(seen).toBeGreaterThanOrEqual(2);
    await hook.unmount();
    await settle(1_100);
    expect(asked).toBe(seen);
  });

  test("a past wake opens from the keyboard with Enter or space, which does nothing else, and other keys leave it", async () => {
    const page = await wakes({ ...VIEW, recent: [PAST] });
    const wake = page.host.querySelector<HTMLElement>(".wk-wake");
    expect(wake?.tabIndex).toBe(0);
    const press = async (key: string): Promise<boolean> => {
      let kept = true;
      await acting(() => { kept = wake?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })) ?? true; });
      return kept;
    };
    expect([await press("x"), wake?.getAttribute("aria-expanded")]).toEqual([true, "false"]);
    expect([await press(" "), wake?.getAttribute("aria-expanded")]).toEqual([false, "true"]);
    expect([await press("Enter"), wake?.getAttribute("aria-expanded")]).toEqual([false, "false"]);
  });

  test("its marks and buttons are drawn at their sizes, under the picture of the character being looked at", async () => {
    const running = { since: local(18, 11, 50), stopping: false, sealed: false, thread: "story", set_off: { schedules: ["lamp"], by_hand: false } };
    const page = await wakes({ ...VIEW, schedules: [LAMP, { ...LAMP, name: "mail", file: "mail.md", paused: true, state: "paused" }], running, recent: [PAST], asked: [{ number: 1, asked_at: local(18, 10, 4), sealed: false, thread: "story", text: "Ask." }] }, {
      state: { characters: [{ name: "bo", avatar: { mime_type: "image/png", data: "Ym8=" } }, { name: "ada", avatar: { mime_type: "image/png", data: "YWRh" } }] },
    });
    await page.open("lamp");
    const width = (selector: string): (string | null)[] => [...page.host.querySelectorAll(selector)].map((each) => each.getAttribute("width"));
    expect([width(".wk-mark svg"), width(".wk-wake .more svg"), width(".wk-now button svg"), width(".wk-thread svg"), width(".wk-btn.on svg"), width(".wk-btn:not(.on):not(.danger) svg")]).toEqual([["15", "15", "15"], ["14"], ["12"], ["12", "12", "12"], ["13"], ["13"]]);
    const avatar = page.host.querySelector<HTMLImageElement>(".topbar .avatar");
    expect([avatar?.getAttribute("src"), avatar?.style.width]).toEqual(["data:image/png;base64,YWRh", "30px"]);
  });
});
