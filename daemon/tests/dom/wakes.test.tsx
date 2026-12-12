import { afterEach, describe, expect, setSystemTime, test } from "bun:test";

import type { PastWakeShown, ScheduleShown, WakesView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();
const settle = async (ms = 5) => { await acting(() => Bun.sleep(ms)); };

const NOON = new Date(2026, 10, 18, 12, 0, 0);
const local = (day: number, hour: number, minute = 0): string => new Date(2026, 10, day, hour, minute).toISOString();
const clock = (iso: string): string => new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(iso));
const weekday = (at: number): string => new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(at);

const LAMP: ScheduleShown = {
  name: "lamp", file: "lamp.md", when: "every 10m, if `echo low` prints", does: 'every 10m, if `echo low` prints, posts in its own scheduled conversation, "lamp"', wakes: true, thread: "lamp",
  status: [{ text: "next check " }, { at: local(18, 12, 10) }, { text: ", hasn't woken ada yet" }], state: "next", paused: false, text: "Trim the lamp.", prompt_files: ["lamp.md"],
};
const VIEW: WakesView = {
  character: "ada", home: "story", wakes_on: true, stopped: false, dormant: false, wakes_left: 3, folders: "ada's workspace", attention: false, running: null,
  schedules: [LAMP], problems: [], asked: [], recent: [],
};
const PAST: PastWakeShown = { at: local(18, 9, 0), started_at: local(18, 9, 0), ended_at: local(18, 9, 4), sealed: false, thread: "lamp", set_off: { schedules: ["lamp"], by_hand: false }, tool_calls: 2, tools: ["read", "bash"], sent: ["The lamp is trimmed."], ended: "finished" };
type Watched = Pick<ChromeSnapshot, "character" | "status">;
const watched = (character: string | null, status: Watched["status"] = "ready"): Watched => ({ character, status });

afterEach(async () => {
  setSystemTime();
  localStorage.clear();
  const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
  forgetWakes();
});

describe("how the Scheduled pages write a time", () => {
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

describe("how a wake is worded", () => {
  test("what set a wake off is its schedules, the number it was asked for under, or that it was run by hand; an old one says what woke it, and a sealed thread's says only that", async () => {
    const { wakeWho } = await import("../../src/browser/wakes/wakes.tsx");
    const words = async (wake: Parameters<typeof wakeWho>[0]) => {
      const view = await mount(<p>{wakeWho(wake, "ada")}</p>);
      const said = [view.host.textContent, view.host.querySelector("b")?.textContent ?? null];
      await view.unmount();
      return said;
    };
    expect([
      await words({ sealed: false, set_off: { schedules: ["lamp"], by_hand: false } }),
      await words({ sealed: false, set_off: { schedules: ["lamp", "mail"], by_hand: true } }),
      await words({ sealed: false, set_off: { schedules: ["lamp"], asked: 3, asked_from: "garden", by_hand: false } }),
      await words({ sealed: false, set_off: { schedules: [], by_hand: true } }),
      await words({ sealed: false, set_off: { schedules: [], by_hand: false } }),
      await words({ sealed: false, woken: 'Woken in "story" by trigger "mail"' }),
      await words({ sealed: false, woken: "" }),
      await words({ sealed: false }),
      await words({ sealed: true, set_off: { schedules: ["lamp"], asked: 3, by_hand: true }, woken: 'Woken in "gift" by its seal coming off' }),
    ]).toEqual([
      ["lamp", "lamp"], ["lamp, mail", "lamp, mail"], ["Wake 3 that ada asked for", null], ["A wake started by hand", null], ["A wake", null],
      ['Trigger "mail"', null], ["A wake", null], ["A wake", null], ["A wake in a sealed thread", null],
    ]);
  });

  test("how a wake ended is one phrase, with what it sent beside a limit or a stop, and only a failure is marked bad", async () => {
    const { outcome } = await import("../../src/browser/wakes/wakes.tsx");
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
  });

  test("the head says the one thing that decides whether anything wakes: stopped, switched off, dormant, or awake with the wakes left", async () => {
    const { standingWords } = await import("../../src/browser/wakes/wakes.tsx");
    expect([
      standingWords({ ...VIEW, stopped: true, wakes_on: false, dormant: true }), standingWords({ ...VIEW, wakes_on: false, dormant: true }), standingWords({ ...VIEW, dormant: true }),
      standingWords(VIEW), standingWords({ ...VIEW, wakes_left: 1 }), standingWords({ ...VIEW, wakes_left: 0 }),
    ]).toEqual([
      { text: "Shore is stopped", tone: "off" }, { text: "Wakes are switched off", tone: "off" }, { text: "Dormant until you write", tone: "off" },
      { text: "Awake · goes dormant after 3 more wakes without you", tone: "" }, { text: "Awake · goes dormant after 1 more wake without you", tone: "" }, { text: "Awake", tone: "" },
    ]);
  });

  test("a wake of a schedule is also shown what set it off, what its check printed when it has one, its files, the user's answers, how the last one ended and when the user last wrote", async () => {
    const { alsoShown } = await import("../../src/browser/wakes/wakes.tsx");
    const rest = ["What you answered from its conversation since its last wake, and what ada replied", "How its last wake ended, if it was stopped or failed", "When and where you last wrote to ada, and your statuses"];
    expect(alsoShown(LAMP, "ada")).toEqual(["The schedule that set it off, and when", "What its check printed", ...rest]);
    expect(alsoShown({ ...LAMP, does: "every 1h", prompt_files: ["lamp.md", "notes/wick.md", "!git log -1"] }, "ada")).toEqual(["The schedule that set it off, and when", "Its files, read again for each wake: notes/wick.md, !git log -1", ...rest]);
    const { thread: _sendsTo, ...quiet } = LAMP;
    expect(alsoShown({ ...quiet, wakes: false }, "ada")).toEqual([]);
  });

  test("code in a sentence from the daemon is set as code, and a sentence with a stray mark is left as it is", async () => {
    const { Ticks } = await import("../../src/browser/wakes/wakes.tsx");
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


describe("pausing a schedule", () => {
  type Asked = [string, unknown];
  async function control(schedule: ScheduleShown, over: { ready?: boolean; refuse?: string } = {}) {
    setSystemTime(NOON);
    const asked: Asked[] = [];
    app.answer((request) => {
      const name = String(request["name"]);
      if (!name.startsWith("schedule_")) return undefined;
      asked.push([name, request["args"]]);
      if (over.refuse !== undefined) throw new Error(over.refuse);
      const args = request["args"] as Record<string, unknown>;
      return name === "schedule_pause" ? { name: args["name"], ...(typeof args["until"] === "string" ? { until: args["until"] } : {}) } : { done: true };
    });
    const { PauseControl } = await import("../../src/browser/wakes/wakes.tsx");
    const acted: string[] = [];
    const act = async (work: () => Promise<unknown>) => { try { await work(); acted.push("done"); return true; } catch { acted.push("failed"); return false; } };
    const view = await mount(<PauseControl schedule={schedule} character="ada" ready={over.ready ?? true} act={act} now={NOON.getTime()} />);
    const items = () => [...view.host.querySelectorAll<HTMLButtonElement>("[role=menu] [role=menuitem]")];
    const choose = async (label: string) => {
      await click(button(view.host, `Pause ${schedule.name}`));
      await click(items().find((each) => each.textContent === label));
      await settle();
    };
    return { ...view, asked, acted, items, choose };
  }

  test("Pause offers until resumed, an hour, a day or a time of the user's own, each sent as the instant it ends", async () => {
    const view = await control(LAMP);
    const trigger = button(view.host, "Pause lamp");
    expect([trigger.className, trigger.textContent, trigger.querySelector("svg")?.getAttribute("width")]).toEqual(["wk-btn", "Pause", "13"]);
    await click(trigger);
    expect(view.items().map((each) => [each.textContent, each.disabled])).toEqual([["Until you resume it", false], ["For 1 hour", false], ["For 1 day", false], ["Until a time…", false]]);
    await click(trigger);
    await view.choose("Until you resume it");
    await view.choose("For 1 hour");
    await view.choose("For 1 day");
    expect([view.asked, view.acted]).toEqual([[["schedule_pause", { name: "lamp" }], ["schedule_pause", { name: "lamp", until: local(18, 13, 0) }], ["schedule_pause", { name: "lamp", until: local(19, 12, 0) }]], ["done", "done", "done"]]);

    await view.choose("Until a time…");
    const dialog = document.body.querySelector("dialog");
    expect([dialog?.querySelector("h2")?.textContent, dialog?.querySelector(".form-hint")?.textContent, button(dialog as HTMLElement, "Pause").disabled]).toEqual(["Pause lamp", "Its checks and wakes stop until then, and ada is told once.", true]);
    await type(dialog?.querySelector("input"), "2026-11-20T08:30");
    expect(button(dialog as HTMLElement, "Pause").disabled).toBe(false);
    await acting(() => { dialog?.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await settle();
    expect([view.asked.at(-1), view.acted, document.body.querySelector("dialog") === null], "the page looks again once the pause is in").toEqual([["schedule_pause", { name: "lamp", until: local(20, 8, 30) }], ["done", "done", "done", "done"], true]);
  });

  test("a pause to a time the daemon refuses keeps the dialog open with the daemon's sentence, and nothing is pressed while Shore can't be reached", async () => {
    const view = await control(LAMP, { refuse: "A pause ends at a time still to come" });
    await view.choose("Until a time…");
    const dialog = document.body.querySelector("dialog");
    await type(dialog?.querySelector("input"), "2026-11-01T08:30");
    await acting(() => { dialog?.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await settle();
    expect([document.body.querySelector("dialog .form-error")?.textContent, view.acted]).toEqual(["A pause ends at a time still to come", []]);
    await click(button(document.body, "Cancel"));
    await view.unmount();
    const away = await control(LAMP, { ready: false });
    await click(button(away.host, "Pause lamp"));
    expect(away.items().map((each) => each.disabled)).toEqual([true, true, true, true]);
  });

  test("a paused schedule offers Resume instead, which resumes it", async () => {
    const view = await control({ ...LAMP, state: "paused", paused: true, status: [{ text: "paused by you" }] });
    const resume = button(view.host, "Resume");
    expect([view.host.querySelector("[aria-haspopup=menu]"), resume.className, resume.querySelector("svg")?.getAttribute("width")]).toEqual([null, "wk-btn on", "13"]);
    await click(resume);
    await settle();
    expect([view.asked, view.acted]).toEqual([[["schedule_resume", { name: "lamp" }]], ["done"]]);
    await view.unmount();
    const away = await control({ ...LAMP, paused: true }, { ready: false });
    expect(button(away.host, "Resume").disabled).toBe(true);
  });
});

describe("how often the Scheduled pages look again", () => {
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

describe("the pages' own pace", () => {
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

});
