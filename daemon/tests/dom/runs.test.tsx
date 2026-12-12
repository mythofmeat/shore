import { afterEach, beforeEach, expect, test } from "bun:test";

import type { FeedRunShown, PastWakeShown, ScheduledFeed, ThreadView, WakesView } from "../../src/protocol/operations.ts";
import type { Message } from "../../src/protocol/types.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount } from "./dom.ts";

const app = useApp();
const settle = async (ms = 5) => { await acting(() => Bun.sleep(ms)); };

const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", compaction: true, home: true, current: true };
const LAMP: ThreadView = { id: "lamp", label: "Lamp", created_at: "2026-11-03T00:00:00Z", compaction: false, home: false, current: false, feed: true, schedule: "lamp", last_active: "2026-11-30T10:00:00.000Z" };
const OIL: ThreadView = { id: "oil", created_at: "2026-11-03T00:00:00Z", compaction: false, home: false, current: false, feed: true, schedule: "oil", last_active: "2026-11-30T09:00:00.000Z" };
const VIEW: WakesView = { character: "ada", home: "story", wakes_on: true, stopped: false, dormant: false, wakes_left: 3, folders: "ada's workspace", attention: false, running: null, schedules: [], problems: [], asked: [], recent: [] };

function said(id: string, role: Message["role"], text: string, at: string, extra: Partial<Message> = {}): Message {
  return { msg_id: id, role, content: text, content_blocks: [{ type: "text", text }], images: [], timestamp: at, ...extra };
}

function run(thread: string, n: number, at: string, extra: Partial<FeedRunShown> = {}): FeedRunShown {
  return {
    thread, at,
    opener: said(`${thread}-${String(n)}-open`, "user", `[wake in "${thread}"]\n\nTrim the ${thread}.`, at, { origin: "autonomous" }),
    working: [{ ...said(`${thread}-${String(n)}-work`, "assistant", "Looking.", at), content_blocks: [{ type: "text", text: "Looking." }, { type: "tool_use", id: "t1", name: "read", input: {} }] }],
    sent: [said(`${thread}-${String(n)}-sent`, "assistant", `The ${thread} is done (${String(n)}).`, at, { origin: "autonomous" })],
    unread: false,
    ...extra,
  };
}

const PAGE: ScheduledFeed = { runs: [run("lamp", 2, "2026-11-30T10:00:00.000Z", { unread: true }), run("oil", 1, "2026-11-30T09:00:00.000Z", { sent: [] }), run("lamp", 1, "2026-11-30T08:00:00.000Z")], more: false };

let feed: ScheduledFeed | typeof HOLD | Error = PAGE;
let earlier: ScheduledFeed | Error | typeof HOLD = { runs: [], more: false };
let wakes: WakesView = VIEW;

beforeEach(async () => {
  const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
  forgetWakes();
});

afterEach(async () => {
  const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
  forgetWakes();
  feed = PAGE;
  earlier = { runs: [], more: false };
  wakes = VIEW;
  const { navigate } = await import("../../src/browser/app/route.ts");
  await acting(() => { navigate({ view: "chat" }); });
  const { focusDone } = await import("../../src/browser/chat/focus.ts");
  focusDone();
});

const asked = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);
const clock = (iso: string): string => new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(iso));
const dayOf = async (iso: string): Promise<string> => { const { dayHeading } = await import("../../src/browser/wakes/time.ts"); return dayHeading(Date.parse(iso), Date.now()); };

async function page(over: Partial<ChromeSnapshot> = {}, list: { thread?: string; named?: boolean; empty?: string } = {}) {
  app.answer((request) => {
    const args = request["args"] as Record<string, unknown>;
    switch (request["name"]) {
      case "scheduled_feed": if (feed instanceof Error) throw feed; if (args["before"] === undefined) return feed; if (earlier instanceof Error) throw earlier; return earlier;
      case "wakes": return wakes;
      case "wake_stop": return { done: true };
      case "mark_thread_read": return { character: "ada", thread: args["name"], unread: 0 };
      case "switch_thread": return { character: "ada", thread: "x", changed: true };
      default: return undefined;
    }
  });
  const { RunList } = await import("../../src/browser/wakes/runs.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const state = async (next: Partial<ChromeSnapshot>): Promise<ChromeSnapshot> => ({ ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME, LAMP, OIL], ...over, ...next });
  const since = app.socket().sent.length;
  const element = (shown: ChromeSnapshot) => <RunList state={shown} named={list.named ?? true} empty={list.empty ?? "No schedule has run yet."} {...(list.thread === undefined ? {} : { thread: list.thread })} />;
  const view = await mount(element(await state({})));
  await settle(20);
  const runs = () => [...view.host.querySelectorAll(".feed-run")];
  return {
    ...view,
    since,
    runs,
    run: (index: number) => runs()[index],
    rerender: async (next: Partial<ChromeSnapshot>) => { await view.update(element(await state(next))); await settle(20); },
  };
}

test("every run is listed newest first under its day with its conversation and time, what set it off and its working folded, what it sent, and says when a run sent nothing", async () => {
  const view = await page();
  expect(asked(view.since, "scheduled_feed")).toEqual([{ count: 20 }]);
  expect(view.runs().map((each) => [each.querySelector(".feed-run-name")?.textContent, each.querySelector(".feed-run-head > time")?.textContent, each.getAttribute("aria-label"), (each as HTMLElement).dataset["thread"]])).toEqual([
    ["Lamp", clock("2026-11-30T10:00:00.000Z"), `Lamp, ${clock("2026-11-30T10:00:00.000Z")}`, "lamp"], ["oil", clock("2026-11-30T09:00:00.000Z"), `oil, ${clock("2026-11-30T09:00:00.000Z")}`, "oil"], ["Lamp", clock("2026-11-30T08:00:00.000Z"), `Lamp, ${clock("2026-11-30T08:00:00.000Z")}`, "lamp"],
  ]);
  expect([...view.host.querySelectorAll(".run-day")].map((day) => [day.getAttribute("aria-label"), day.querySelector("h3.wk-day")?.textContent, day.querySelectorAll(".feed-run").length])).toEqual([[await dayOf("2026-11-30T10:00:00.000Z"), await dayOf("2026-11-30T10:00:00.000Z"), 3]]);
  const first = view.run(0);
  expect([...first?.querySelectorAll(".feed-fold > summary") ?? []].map((each) => each.textContent)).toEqual(["What set it off", "Working · 1 tool call"]);
  expect([first?.querySelector(".feed-fold .prose")?.textContent?.trim(), first?.querySelector(".feed-sent")?.textContent]).toEqual(["Trim the lamp.", "The lamp is done (2).Respond in…"]);
  expect([view.run(1)?.querySelector(".feed-quiet")?.textContent, view.run(1)?.querySelector(".feed-sent")]).toEqual(["It sent nothing.", null]);
  expect(view.run(0)?.querySelector("time")?.getAttribute("dateTime")).toBe("2026-11-30T10:00:00.000Z");
});

test("one conversation's runs are asked for by it, and its time opens each run; how a run ended shows when it didn't just finish, and a run started by hand says so", async () => {
  const past = (at: string, extra: Partial<PastWakeShown>): PastWakeShown => ({ at, started_at: at, ended_at: at, sealed: false, thread: "lamp", set_off: { schedules: ["lamp"], by_hand: false }, tool_calls: 0, tools: [], sent: [], ended: "finished", ...extra });
  wakes = { ...VIEW, recent: [past("2026-11-30T10:00:00.000Z", { set_off: { schedules: ["lamp"], by_hand: true }, sent: ["x"] }), past("2026-11-30T08:00:00.000Z", { ended: "failed", why: "Overloaded" }), past("2026-11-30T09:00:00.000Z", { thread: "elsewhere", ended: "stopped" })] };
  feed = { runs: [PAGE.runs[0] as FeedRunShown, PAGE.runs[2] as FeedRunShown], more: false };
  const view = await page({}, { thread: "lamp", named: false });
  await settle(20);
  expect(asked(view.since, "scheduled_feed")).toEqual([{ count: 20, thread: "lamp" }]);
  expect(view.runs().map((each) => [each.querySelector(".feed-run-name")?.textContent, each.querySelector(".feed-run-name")?.getAttribute("title"), each.querySelector(".feed-run-note")?.textContent ?? null, each.querySelector(".feed-run-ended")?.className ?? null, each.querySelector(".feed-run-ended")?.textContent ?? null])).toEqual([
    [clock("2026-11-30T10:00:00.000Z"), "Open this run in its conversation", "run by hand", null, null],
    [clock("2026-11-30T08:00:00.000Z"), "Open this run in its conversation", null, "feed-run-ended bad", "Failed: Overloaded"],
  ]);
  expect(view.run(0)?.querySelector(".feed-run-name time")?.getAttribute("dateTime"), "the time is the button").toBe("2026-11-30T10:00:00.000Z");
  location.hash = "#schedule/lamp";
  const since = app.socket().sent.length;
  await click(view.run(1)?.querySelector(".feed-run-name"));
  expect([asked(since, "switch_thread"), location.hash]).toEqual([[{ name: "lamp", resync: true }], ""]);
  const { pendingFocus } = await import("../../src/browser/chat/focus.ts");
  expect(pendingFocus("lamp")).toEqual({ thread: "lamp", wakeAt: "2026-11-30T08:00:00.000Z" });
  feed = { ...feed, more: true };
  earlier = { runs: [], more: false };
  await view.rerender({ threads: [HOME, { ...LAMP, last_active: "2026-11-30T11:00:00.000Z" }, OIL] });
  await click(button(view.host, "Earlier runs"));
  await settle();
  expect(asked(view.since, "scheduled_feed").slice(1), "paging back stays in the conversation").toEqual([{ count: 20, thread: "lamp" }, { before: "lamp-1-open", count: 20, thread: "lamp" }]);
});

test("runs are grouped by the day each started, newest day first as they are given, a day being one group even when its runs are apart", async () => {
  const { runDays } = await import("../../src/browser/wakes/runs.tsx");
  const now = new Date(2026, 10, 18, 12).getTime();
  const at = (day: number, hour: number) => run("lamp", day * 100 + hour, new Date(2026, 10, day, hour).toISOString());
  const days = (runs: FeedRunShown[]) => runDays(runs, now).map((each) => [each.day, each.runs.map((one) => one.at)]);
  const iso = (day: number, hour: number) => new Date(2026, 10, day, hour).toISOString();
  expect(days([at(18, 11), at(18, 0), at(17, 23), at(14, 8), at(1, 8)])).toEqual([
    ["Today", [iso(18, 11), iso(18, 0)]], ["Yesterday", [iso(17, 23)]], [new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(new Date(2026, 10, 14, 8)), [iso(14, 8)]],
    [new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(2026, 10, 1, 8)), [iso(1, 8)]],
  ]);
  expect(days([at(18, 11), at(17, 23), at(18, 0)])).toEqual([["Today", [iso(18, 11), iso(18, 0)]], ["Yesterday", [iso(17, 23)]]]);
  expect(runDays([], now)).toEqual([]);
});

test("a new run is marked new and its conversation is marked read once the page is seen, once for each newest run, and one already read is left alone", async () => {
  const view = await page();
  expect(view.runs().map((each) => [each.classList.contains("unread"), each.querySelector(".feed-new")?.textContent ?? null])).toEqual([[true, "new"], [false, null], [false, null]]);
  expect(asked(view.since, "mark_thread_read")).toEqual([{ name: "lamp" }]);
  await view.rerender({ threads: [HOME, { ...LAMP, last_active: "2026-11-30T10:30:00.000Z" }, OIL] });
  expect([asked(view.since, "scheduled_feed").length, asked(view.since, "mark_thread_read")], "looked again, the same newest run isn't marked twice").toEqual([2, [{ name: "lamp" }]]);
  feed = { runs: [run("lamp", 3, "2026-11-30T11:00:00.000Z", { unread: true }), ...PAGE.runs], more: false };
  await view.rerender({ threads: [HOME, { ...LAMP, last_active: "2026-11-30T11:00:00.000Z" }, OIL] });
  expect(asked(view.since, "mark_thread_read")).toEqual([{ name: "lamp" }, { name: "lamp" }]);
});

test("nothing is asked for before Shore is ready or with no character, the runs show loading until they come, and a picture in one opens full size", async () => {
  const idle = await page({ status: "connecting" });
  const none = await page({ character: null });
  expect([asked(idle.since, "scheduled_feed"), asked(none.since, "scheduled_feed"), none.host.innerHTML]).toEqual([[], [], ""]);
  await idle.unmount();
  await none.unmount();
  feed = HOLD;
  const waiting = await page();
  expect(waiting.host.querySelector(".wk-none .spinner")?.getAttribute("aria-label")).toBe("Loading the runs");
  await waiting.unmount();
  feed = { runs: [run("lamp", 1, "2026-11-30T08:00:00.000Z", { sent: [said("pic", "assistant", "The flame.", "2026-11-30T08:00:00.000Z", { origin: "autonomous", images: [{ path: "flame.png", data: "iVBORw0KGgo=" }] })] })], more: false };
  const view = await page();
  expect(document.body.querySelector("dialog")).toBeNull();
  await click(view.host.querySelector(".feed-sent .image-thumb"));
  expect(document.body.querySelector("dialog h2")?.textContent).toBe("flame.png");
});

test("Respond in… on a run's message opens the dialog for its conversation, and a message with no words has none", async () => {
  feed = { runs: [run("lamp", 2, "2026-11-30T10:00:00.000Z", { sent: [said("blank", "assistant", " ", "2026-11-30T10:00:00.000Z", { origin: "autonomous" }), said("words", "assistant", "Trimmed.", "2026-11-30T10:00:00.000Z", { origin: "autonomous" })] })], more: false };
  const view = await page();
  expect([...view.host.querySelectorAll(".feed-sent")].map((each) => each.querySelector(".feed-sent-actions") !== null)).toEqual([false, true]);
  await click(button(view.host, "Respond in…"));
  expect([document.body.querySelector("dialog h2")?.textContent, document.body.querySelector(".respond-quote")?.textContent]).toEqual(["Respond in…", "Trimmed."]);
  expect(button(view.host, "Respond in…").querySelector("svg")?.getAttribute("width")).toBe("12");
  await click(button(document.body, "Cancel"));
  expect(document.body.querySelector("dialog") === null).toBe(true);
});

test("Earlier runs asks for the runs before the last one shown and adds them, looks again for as many, and an error is shown as the daemon worded it", async () => {
  feed = { ...PAGE, more: true };
  earlier = { runs: [run("oil", 0, "2026-11-29T09:00:00.000Z")], more: true };
  const view = await page();
  await click(button(view.host, "Earlier runs"));
  await settle();
  expect(asked(view.since, "scheduled_feed")).toEqual([{ count: 20 }, { before: "lamp-1-open", count: 20 }]);
  expect([view.runs().length, view.host.querySelector(".load-earlier .spinner") === null]).toEqual([4, true]);
  earlier = { runs: [run("oil", -1, "2026-11-28T09:00:00.000Z")], more: false };
  await click(button(view.host, "Earlier runs"));
  await settle();
  expect([asked(view.since, "scheduled_feed").at(-1), view.runs().length, view.host.querySelector(".load-earlier") === null]).toEqual([{ before: "oil-0-open", count: 20 }, 5, true]);
  await view.rerender({ threads: [HOME, { ...LAMP, last_active: "2026-11-30T12:00:00.000Z" }, OIL] });
  expect(asked(view.since, "scheduled_feed").at(-1), "looking again keeps as many runs as were shown").toEqual({ count: 22 });
  await view.unmount();
  feed = { ...PAGE, more: true };
  earlier = new Error("Shore could not read the earlier runs");
  const stuck = await page();
  await click(button(stuck.host, "Earlier runs"));
  await settle();
  expect(stuck.host.querySelector("[role=alert]")?.textContent).toBe("Shore could not read the earlier runs");
  await stuck.unmount();
  earlier = HOLD;
  const slow = await page();
  await click(button(slow.host, "Earlier runs"));
  expect([slow.host.querySelector(".load-earlier .spinner")?.getAttribute("aria-label"), slow.host.querySelector(".load-earlier button") === null]).toEqual(["Loading earlier runs", true]);
  await slow.unmount();
  await view.unmount();
  feed = new Error("Shore could not read the scheduled conversations");
  const failed = await page();
  expect(failed.host.querySelector("[role=alert]")?.textContent).toBe("Shore could not read the scheduled conversations");
  feed = PAGE;
  await failed.rerender({ threads: [HOME, { ...LAMP, last_active: "2026-11-30T12:00:00.000Z" }, OIL] });
  expect([failed.host.querySelector("[role=alert]") === null, failed.runs().length], "looking again after a failure clears it").toEqual([true, 3]);
});

test("the newest run of the conversation a wake is running in can be stopped from the feed, and an older one of it can't", async () => {
  wakes = { ...VIEW, running: { since: "2026-11-30T10:00:00.000Z", stopping: false, sealed: false, thread: "lamp", set_off: { schedules: ["lamp"], by_hand: false } } };
  const view = await page();
  await settle(20);
  expect(view.runs().map((each) => each.querySelector(".feed-running")?.textContent ?? null)).toEqual(["running", null, null]);
  expect(button(view.run(0) ?? view.host, "Stop this wake").querySelector("svg")?.getAttribute("width")).toBe("12");
  const since = app.socket().sent.length;
  await click(button(view.run(0) ?? view.host, "Stop this wake"));
  await settle();
  expect([asked(since, "wake_stop"), asked(since, "wakes").length > 0]).toEqual([[{}], true]);
  await view.unmount();
  const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
  forgetWakes();
  wakes = { ...VIEW, running: { since: "2026-11-30T10:00:00.000Z", stopping: true, sealed: false, thread: "lamp", set_off: { schedules: ["lamp"], by_hand: false } } };
  const stopping = await page();
  await settle(20);
  expect([button(stopping.run(0) ?? stopping.host, "Stopping…").disabled, button(stopping.run(0) ?? stopping.host, "Stopping…").textContent]).toEqual([true, "Stopping…"]);
  await stopping.unmount();
  forgetWakes();
  wakes = { ...VIEW, running: { since: "2026-11-30T10:00:00.000Z", stopping: false, sealed: false, thread: "lamp", set_off: { schedules: ["lamp"], by_hand: false } } };
  const offline = await page();
  await settle(20);
  await offline.rerender({ status: "connecting" });
  expect([offline.runs().length, button(offline.run(0) ?? offline.host, "Stop this wake").disabled]).toEqual([3, true]);
});

test("a run's conversation name opens that conversation at the run, and the list looks again when a scheduled conversation has something new", async () => {
  const view = await page();
  await view.rerender({ threads: [HOME, { ...LAMP, last_active: "2026-11-30T11:00:00.000Z" }, OIL] });
  expect(asked(view.since, "scheduled_feed")).toEqual([{ count: 20 }, { count: 20 }]);
  expect(view.run(1)?.querySelector(".feed-run-name")?.getAttribute("title")).toBe("Open this run in “oil”");
  location.hash = "#scheduled/runs";
  const since = app.socket().sent.length;
  await click(view.run(1)?.querySelector(".feed-run-name"));
  expect([asked(since, "switch_thread"), location.hash]).toEqual([[{ name: "oil", resync: true }], ""]);
});

test("with no run yet the list says what it is given to say", async () => {
  feed = { runs: [], more: false };
  const view = await page({}, { empty: "It hasn't run yet." });
  expect(view.host.querySelector(".wk-none")?.textContent).toBe("It hasn't run yet.");
});

test("the runs are asked again when a scheduled conversation moves on, not when a chat thread or an archived one does, and for one conversation only when it does", async () => {
  const GONE: ThreadView = { ...OIL, id: "gone", schedule: "gone", archived: "2026-11-29T00:00:00.000Z", last_active: "2026-11-29T00:00:00.000Z" };
  const view = await page({ threads: [HOME, LAMP, OIL, GONE] });
  const asks = () => asked(view.since, "scheduled_feed").length;
  await view.rerender({ threads: [{ ...HOME, last_active: "2026-11-30T12:00:00.000Z" }, LAMP, OIL, { ...GONE, last_active: "2026-11-30T12:00:00.000Z" }] });
  expect(asks()).toBe(1);
  await view.rerender({ threads: [HOME, LAMP, { ...OIL, last_active: "2026-11-30T12:00:00.000Z" }, GONE] });
  expect(asks()).toBe(2);
  await view.unmount();
  const one = await page({}, { thread: "lamp", named: false });
  const its = () => asked(one.since, "scheduled_feed").length;
  await one.rerender({ threads: [HOME, LAMP, { ...OIL, last_active: "2026-11-30T12:00:00.000Z" }] });
  expect(its(), "another conversation moving on changes nothing here").toBe(1);
  await one.rerender({ threads: [HOME, { ...LAMP, last_active: "2026-11-30T12:00:00.000Z" }, OIL] });
  expect(its()).toBe(2);
});
