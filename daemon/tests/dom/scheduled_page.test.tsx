import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";

import type { AskedWakeShown, FeedRunShown, PastWakeShown, ScheduledFeed, ScheduleShown, ThreadView, WakesView } from "../../src/protocol/operations.ts";
import type { Message } from "../../src/protocol/types.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount } from "./dom.ts";

const app = useApp();
const settle = async (ms = 5) => { await acting(() => Bun.sleep(ms)); };
const gone = (found: unknown): boolean => found === null || found === undefined;

const NOON = new Date(2026, 10, 18, 12, 0, 0);
const local = (day: number, hour: number, minute = 0): string => new Date(2026, 10, day, hour, minute).toISOString();
const clock = (iso: string): string => new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(iso));

const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", compaction: true, home: true, current: true };
const GARDEN: ThreadView = { id: "garden", label: "Garden", created_at: "2026-11-02T00:00:00Z", compaction: false, home: false, current: false };
const LAMP_FEED: ThreadView = { id: "lamp", label: "lamp", created_at: "2026-11-03T00:00:00Z", compaction: false, home: false, current: false, feed: true, schedule: "lamp", last_active: local(18, 9) };
const ONE_OFFS: ThreadView = { id: "one-offs", label: "One-offs", created_at: "2026-11-04T00:00:00Z", compaction: false, home: false, current: false, feed: true, last_active: local(17, 9) };

const LAMP: ScheduleShown = {
  name: "lamp", file: "lamp.md", when: "every 10m, if `echo low` prints", does: 'every 10m, if `echo low` prints, posts in its own scheduled conversation, "lamp"', wakes: true, thread: "lamp",
  status: [{ text: "next check " }, { at: local(18, 12, 10) }, { text: ", hasn't woken ada yet" }], state: "next", paused: false, text: "Trim the **lamp**.", prompt_files: ["lamp.md", "notes/wick.md"],
};
const SWEEP: ScheduleShown = {
  name: "sweep", file: "notes/sweep.md", when: "every 1h, runs `echo swept`", does: "every 1h, runs `echo swept`, never wakes ada", wakes: false,
  status: [{ text: "next run " }, { at: local(19, 8, 0) }], state: "next", paused: false, text: "", prompt_files: [], cant_run: "It never wakes ada, so there is no wake of it to run.",
};
const VIEW: WakesView = {
  character: "ada", home: "story", wakes_on: true, stopped: false, dormant: false, wakes_left: 3, folders: "ada's workspace", attention: false, running: null,
  schedules: [LAMP], problems: [], asked: [], recent: [],
};
const RUNNING = { since: local(18, 11, 20), stopping: false, sealed: false, thread: "lamp", set_off: { schedules: ["lamp"], by_hand: false } };

function said(id: string, role: Message["role"], text: string, at: string, extra: Partial<Message> = {}): Message {
  return { msg_id: id, role, content: text, content_blocks: [{ type: "text", text }], images: [], timestamp: at, ...extra };
}

function run(thread: string, n: number, at: string): FeedRunShown {
  return {
    thread, at, unread: false, working: [],
    opener: said(`${thread}-${String(n)}-open`, "user", `[wake in "${thread}"]\n\nTrim the ${thread}.`, at, { origin: "autonomous" }),
    sent: [said(`${thread}-${String(n)}-sent`, "assistant", `The ${thread} is done (${String(n)}).`, at, { origin: "autonomous" })],
  };
}

const past = (at: string, extra: Partial<PastWakeShown> = {}): PastWakeShown => ({ at, started_at: at, ended_at: at, sealed: false, thread: "lamp", set_off: { schedules: ["lamp"], by_hand: false }, tool_calls: 0, tools: [], sent: [], ended: "finished", ...extra });

beforeEach(async () => {
  const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
  forgetWakes();
});

afterEach(async () => {
  setSystemTime();
  const { navigate } = await import("../../src/browser/app/route.ts");
  await acting(() => { navigate({ view: "chat" }); });
  localStorage.clear();
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  await acting(() => { for (const shown of toasts.getSnapshot()) toasts.dismiss(shown.id); });
  const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
  forgetWakes();
  const { focusDone } = await import("../../src/browser/chat/focus.ts");
  focusDone();
});

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME, GARDEN, LAMP_FEED], ...over };
}

type Asked = [string, unknown];
type Over = { state?: Partial<ChromeSnapshot>; answer?: (name: string, args: Record<string, unknown>) => unknown; tab?: "schedules" | "runs"; name?: string; feed?: ScheduledFeed };

async function page(first: WakesView | undefined, over: Over = {}) {
  setSystemTime(NOON);
  const asked: Asked[] = [];
  let shown = first;
  app.answer((request) => {
    const name = String(request["name"]);
    const known = ["wakes", "switch_thread", "scheduled_feed", "mark_thread_read"];
    if (!known.includes(name) && !name.startsWith("schedule_") && !name.startsWith("wake_")) return undefined;
    asked.push([name, request["args"]]);
    const args = request["args"] as Record<string, unknown>;
    const own = over.answer?.(name, args);
    if (own !== undefined) return own;
    if (name === "wakes") return shown ?? HOLD;
    if (name === "switch_thread") return HOLD;
    if (name === "scheduled_feed") return over.feed ?? { runs: [], more: false };
    if (name === "mark_thread_read") return { character: "ada", thread: args["name"], unread: 0 };
    if (name === "schedule_pause") return { name: args["name"], ...(typeof args["until"] === "string" ? { until: args["until"] } : {}) };
    if (name === "schedule_run") return { started: "queued" };
    return { done: true };
  });
  const { ScheduledPage, SchedulePage } = await import("../../src/browser/wakes/scheduled_page.tsx");
  const { Toasts } = await import("../../src/browser/ui/toast.tsx");
  const { navigate } = await import("../../src/browser/app/route.ts");
  const state = await chrome(over.state);
  const name = over.name;
  await acting(() => { navigate(name === undefined ? { view: "scheduled", tab: over.tab ?? "schedules" } : { view: "schedule", name }); });
  const element = (next: ChromeSnapshot) => <>
    {name === undefined ? <ScheduledPage tab={over.tab ?? "schedules"} state={next} sidebarOpen mobile={false} toggleSidebar={() => {}} /> : <SchedulePage name={name} state={next} sidebarOpen mobile={false} toggleSidebar={() => {}} />}
    <Toasts />
  </>;
  const view = await mount(element(state));
  await settle();
  const items = () => [...view.host.querySelectorAll<HTMLElement>(".sc-item[data-state]")];
  const nameOf = (item: Element) => item.querySelector(".sc-name")?.firstChild?.textContent;
  const item = (called: string): HTMLElement => {
    const found = items().find((each) => nameOf(each) === called);
    if (found === undefined) throw new Error(`no schedule ${called} on the page`);
    return found;
  };
  return {
    ...view, asked,
    show: (next: WakesView) => { shown = next; },
    rerender: async (next: Partial<ChromeSnapshot>) => { await view.update(element({ ...state, ...next })); await settle(); },
    items, item, nameOf,
    text: (selector: string) => [...view.host.querySelectorAll(selector)].map((each) => each.textContent),
    toasts: () => [...view.host.querySelectorAll(".toast")].map((each) => [each.className, each.querySelector("span")?.textContent]),
    since: (index: number) => asked.slice(index),
    switched: (index: number) => asked.slice(index).filter(([called]) => called === "switch_thread").map(([, args]) => (args as { name: string }).name),
  };
}

async function drawnIcon(name: Parameters<typeof import("../../src/browser/ui/icons.tsx").Icon>[0]["name"]): Promise<string> {
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const icon = await mount(<Icon name={name} />);
  const inner = icon.host.querySelector("svg")?.innerHTML ?? "";
  await icon.unmount();
  return inner;
}

describe("the Scheduled page", () => {
  test("it asks for the view once, and until it has it shows a spinner, an error if that is what came, or a line asking for a character", async () => {
    const waiting = await page(undefined);
    expect([waiting.asked, gone(waiting.host.querySelector(".wk-page .spinner")), waiting.host.querySelector(".topbar-title")?.textContent, waiting.text("h1")]).toEqual([[["wakes", {}]], false, "ada/Scheduled", ["Scheduled"]]);
    await waiting.unmount();
    const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
    forgetWakes();
    const failed = await page(undefined, { answer: (name) => { if (name === "wakes") throw new Error("wakes need a character with autonomy"); return undefined; } });
    expect([failed.text(".form-error"), gone(failed.host.querySelector(".wk-page .spinner"))]).toEqual([["wakes need a character with autonomy"], true]);
    await failed.unmount();
    forgetWakes();
    const nobody = await page(VIEW, { state: { character: null } });
    expect([nobody.asked, nobody.text(".wk-none"), nobody.host.querySelector(".topbar-title")?.textContent]).toEqual([[], ["Choose a character in the sidebar first: schedules belong to a character."], "Shore"]);
  });

  test("each schedule is an item with a mark for how it stands, its name, when it runs with its code set as code, and its status with each time written for this browser", async () => {
    const failing: ScheduleShown = { ...LAMP, name: "tide", file: "tide.md", thread: "tide", when: "every 6h", state: "failing", status: [{ text: "next wake " }, { at: local(18, 16, 0) }, { text: "; its last wake failed " }, { at: local(18, 10, 0) }, { text: ": Overloaded" }] };
    const paused: ScheduleShown = { ...LAMP, name: "water", file: "water.md", when: "Mon, Wed and Fri at 09:00", state: "paused", paused: true, paused_until: local(19, 12, 0), status: [{ text: "paused by you until " }, { at: local(19, 12, 0) }] };
    const others: ScheduleShown[] = (["running", "waiting", "off"] as const).map((state) => ({ ...LAMP, name: state, file: `${state}.md`, state, status: [{ text: `it is ${state}` }] }));
    const view = await page({ ...VIEW, schedules: [LAMP, SWEEP, failing, paused, ...others] });
    expect(view.host.querySelector(".sc-list")?.getAttribute("aria-label")).toBe("Schedules");
    expect(view.items().map((each) => [view.nameOf(each), each.dataset["state"], each.querySelector(".sc-mark")?.className, each.querySelector(".sc-mark")?.getAttribute("title"), each.querySelector(".sc-mark .sr-only")?.textContent, each.querySelector(".sc-status")?.className])).toEqual([
      ["lamp", "next", "sc-mark ok", "Running on time", "(running on time)", "sc-status "],
      ["sweep", "next", "sc-mark ok", "Running on time", "(running on time)", "sc-status "],
      ["tide", "failing", "sc-mark bad", "Failing", "(failing)", "sc-status bad"],
      ["water", "paused", "sc-mark ", "Paused", "(paused)", "sc-status "],
      ["running", "running", "sc-mark ok", "In a wake now", "(in a wake now)", "sc-status wait"],
      ["waiting", "waiting", "sc-mark ", "Waiting", "(waiting)", "sc-status wait"],
      ["off", "off", "sc-mark ", "Switched off", "(switched off)", "sc-status "],
    ]);
    const lamp = view.item("lamp");
    expect([lamp.querySelector(".sc-when")?.textContent, [...lamp.querySelectorAll(".sc-when code")].map((each) => each.textContent), view.item("sweep").querySelector(".sc-when")?.textContent, view.item("water").querySelector(".sc-when")?.textContent])
      .toEqual(["Every 10m, if echo low prints", ["echo low"], "Every 1h, runs echo swept · never wakes ada", "Mon, Wed and Fri at 09:00"]);
    expect(lamp.querySelector(".sc-status")?.textContent).toBe(`Next check today at ${clock(local(18, 12, 10))}, hasn't woken ada yet`);
    const { fullTime } = await import("../../src/browser/wakes/time.ts");
    expect([...lamp.querySelectorAll(".sc-status time")].map((each) => [each.getAttribute("datetime"), each.getAttribute("title")])).toEqual([[local(18, 12, 10), fullTime(Date.parse(local(18, 12, 10)))]]);
    expect(view.item("tide").querySelector(".sc-status")?.textContent).toBe(`Next wake today at ${clock(local(18, 16, 0))}; its last wake failed today at ${clock(local(18, 10, 0))}: Overloaded`);
    expect(view.item("water").querySelector(".sc-status")?.textContent).toBe(`Paused by you until tomorrow at ${clock(local(19, 12, 0))}`);
    expect(view.item("sweep").querySelector(".sc-status")?.textContent).toBe(`Next run tomorrow at ${clock(local(19, 8, 0))}`);
    const icons: string[] = [];
    for (const name of ["clock", "clock", "alert", "pause", "play", "clock", "ban"] as const) icons.push(await drawnIcon(name));
    expect(view.items().map((each, index) => each.querySelector(".sc-mark svg")?.innerHTML === icons[index]), "each mark is drawn with its own icon").toEqual([true, true, true, true, true, true, true]);
    expect([view.items().map((each) => each.querySelector(".sc-mark svg")?.getAttribute("width")), lamp.querySelector(".sc-chevron svg")?.getAttribute("width"), lamp.querySelector(".sc-chevron")?.getAttribute("aria-hidden")]).toEqual([["16", "16", "16", "16", "16", "16", "16"], "16", "true"]);
    expect([view.text(".wk-head h1"), view.text(".wk-lede"), view.text(".wk-awake"), view.host.querySelector(".wk-awake")?.className]).toEqual([
      ["Scheduled"], ["What ada does without you. Each schedule is a markdown file that ada keeps. You can pause one or run it now."], ["Awake · goes dormant after 3 more wakes without you"], "wk-awake ",
    ]);
    const tabs = [...view.host.querySelectorAll("[role=tablist] [role=tab]")].map((each) => [each.textContent, each.getAttribute("aria-selected")]);
    expect([view.host.querySelector("[role=tablist]")?.getAttribute("aria-label"), tabs, view.host.querySelector("[role=tabpanel]")?.getAttribute("aria-label")]).toEqual(["Scheduled", [["Schedules", "true"], ["All runs", "false"]], "Schedules"]);
  });

  test("a schedule's item opens its page, and its switch pauses it until resumed or resumes it, saying which it does", async () => {
    const view = await page({ ...VIEW, schedules: [LAMP, { ...LAMP, name: "water", thread: "water", state: "paused", paused: true, status: [{ text: "paused by you" }] }] });
    const switchOf = (name: string) => view.item(name).querySelector<HTMLButtonElement>("[role=switch]");
    expect([["lamp", "water"].map((name) => [switchOf(name)?.getAttribute("aria-checked"), switchOf(name)?.getAttribute("aria-label"), view.item(name).querySelector(".sc-switch")?.getAttribute("title")])]).toEqual([[
      ["true", "lamp on", "On: turn off to pause until you resume it"], ["false", "water on", "Paused: turn on to resume"],
    ]]);
    let since = view.asked.length;
    await click(switchOf("lamp"));
    await settle();
    expect(view.since(since)).toEqual([["schedule_pause", { name: "lamp" }], ["wakes", {}]]);
    since = view.asked.length;
    await click(switchOf("water"));
    await settle();
    expect([view.since(since), location.hash], "the switch doesn't open the page").toEqual([[["schedule_resume", { name: "water" }], ["wakes", {}]], "#scheduled"]);
    await click(view.item("lamp").querySelector(".sc-open"));
    expect(location.hash).toBe("#schedule/lamp");
  });

  test("a schedule's item counts the unread runs of its conversation, and nothing is counted for one that has none", async () => {
    const view = await page({ ...VIEW, schedules: [LAMP, { ...LAMP, name: "tide", thread: "tide" }, { ...SWEEP }] }, { state: { threads: [HOME, { ...LAMP_FEED, unread: 2 }, { ...LAMP_FEED, id: "tide", label: "tide", schedule: "tide" }] } });
    expect([view.item("lamp").querySelector(".sidebar-unread")?.textContent, view.item("tide").querySelector(".sidebar-unread"), view.item("sweep").querySelector(".sidebar-unread")]).toEqual(["2(2 unread messages)", null, null]);
  });

  test("with no schedules the page shows how to write one and leaves out the parts with nothing in them, and a dormant character's head is greyed", async () => {
    const view = await page({ ...VIEW, schedules: [], dormant: true }, { state: { threads: [HOME, GARDEN] } });
    expect([view.host.querySelector(".sc-empty")?.textContent, view.host.querySelector(".sc-empty pre")?.textContent]).toEqual([
      "No schedules yet.A schedule is a markdown file with a scheduled section at the top, in ada's workspace. ada writes them, and each one shows up here.---\nscheduled:\n  every: 6h\n---\nWhat each run is told.",
      "---\nscheduled:\n  every: 6h\n---\nWhat each run is told.",
    ]);
    expect([gone(view.host.querySelector(".sc-list")), gone(view.host.querySelector(".wk-problems")), gone(view.host.querySelector(".sc-section")), gone(view.host.querySelector(".wk-now")), view.host.querySelector(".wk-awake")?.className, view.text(".wk-awake")])
      .toEqual([true, true, true, true, "wk-awake off", ["Dormant until you write"]]);
  });

  test("files and folders that can't run are listed under the schedules, a file by its name and a folder by its sentence alone", async () => {
    const view = await page({ ...VIEW, attention: true, problems: [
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

  test("a wake that was asked for once is listed with when it starts, what it is for, who asked and where, and Call off; a sealed thread's shows none of what it is for", async () => {
    const timed: AskedWakeShown = { number: 1, asked_at: local(18, 10, 4), at: local(19, 14, 0), sealed: false, thread: "one-offs", from: "garden", text: "Ask how the interview went." };
    const next: AskedWakeShown = { number: 2, asked_at: local(18, 11, 0), sealed: false, thread: "one-offs", from: "unknown", schedule: "lamp" };
    const sealed: AskedWakeShown = { number: 3, asked_at: local(17, 11, 0), at: local(18, 12, 30), sealed: true };
    const view = await page({ ...VIEW, asked: [timed, next, sealed] });
    const section = view.host.querySelector("section[aria-label='One-time']");
    expect([section?.querySelector("h2")?.textContent, section?.querySelector(".sc-section-lede")?.textContent, section?.querySelector(".sc-section-lede code")?.textContent]).toEqual(["One-time", "Wakes ada asked for once, with shore self wake.", "shore self wake"]);
    const rows = [...view.host.querySelectorAll<HTMLElement>(".sc-once[data-wake]")];
    expect(rows.map((row) => [row.dataset["wake"], row.querySelector(".sc-name")?.textContent, row.querySelector(".sc-what")?.textContent, row.querySelector(".sc-status")?.textContent])).toEqual([
      ["1", `Tomorrow at ${clock(local(19, 14, 0))}in 1 day`, "Ask how the interview went.", `Wake 1 · ada asked today at ${clock(local(18, 10, 4))}, in Garden`],
      ["2", "Once the turn that asked is over", "One run of lamp, whether or not its check prints", `Wake 2 · ada asked today at ${clock(local(18, 11, 0))}, in unknown`],
      ["3", `Today at ${clock(local(18, 12, 30))}in 30 min`, "For a sealed thread. What it is for stays there until the thread opens.", `Wake 3 · ada asked yesterday at ${clock(local(17, 11, 0))}`],
    ]);
    expect(rows.map((row) => row.querySelector(".sc-mark svg")?.getAttribute("width"))).toEqual(["16", "16", "16"]);
    const since = view.asked.length;
    await click(button(rows[1] as HTMLElement, "Call off"));
    await settle();
    expect(view.since(since)).toEqual([["wake_call_off", { number: 2 }], ["wakes", {}]]);
  });

  test("conversations no schedule file names any more, and the one where one-time wakes ran, are listed under Earlier and open as conversations", async () => {
    const OLD: ThreadView = { ...LAMP_FEED, id: "bell", label: "Bell", schedule: "bell", unread: 1 };
    const view = await page(VIEW, { state: { threads: [HOME, LAMP_FEED, OLD, ONE_OFFS, { ...LAMP_FEED, id: "gong", schedule: "gong", archived: "2026-11-10T00:00:00Z" }] } });
    const section = view.host.querySelector("section[aria-label='Earlier']");
    const rows = [...(section?.querySelectorAll<HTMLElement>(".sc-item") ?? [])];
    expect([section?.querySelector("h2")?.textContent, rows.map((row) => [row.dataset["state"], row.querySelector(".sc-name")?.textContent, row.querySelector(".sc-status")?.textContent])]).toEqual(["Earlier", [
      ["gone", "Bell1(1 unread message)", "No schedule file has this name any more. Its runs are kept here."],
      ["gone", "One-time wakes", "Every wake asked for once ran here."],
    ]]);
    expect(rows.map((row) => [row.querySelector(".sc-mark svg")?.innerHTML === "" ? null : row.querySelector(".sc-mark")?.getAttribute("aria-hidden"), row.querySelector(".sc-mark svg")?.getAttribute("width"), row.querySelector(".sc-chevron svg")?.getAttribute("width")])).toEqual([["true", "16", "16"], ["true", "16", "16"]]);
    const since = view.asked.length;
    await click(rows[1]?.querySelector(".sc-open"));
    await settle();
    expect(view.switched(since)).toEqual(["one-offs"]);
    await view.rerender({ threads: [HOME, LAMP_FEED] });
    expect(gone(view.host.querySelector("section[aria-label='Earlier']"))).toBe(true);
  });

  test("the running wake is shown above the tabs with how long it has run, Open and Stop, which is sent once and then waits", async () => {
    const view = await page({ ...VIEW, running: { ...RUNNING, set_off: { schedules: [], asked: 3, by_hand: false } } });
    const banner = () => view.host.querySelector(".wk-now");
    expect([banner()?.getAttribute("role"), banner()?.querySelector(".grow")?.textContent, button(banner() as HTMLElement, "Stop").disabled, button(banner() as HTMLElement, "Stop").className, button(banner() as HTMLElement, "Stop").querySelector("svg")?.getAttribute("width")])
      .toEqual(["status", "Wake 3 that ada asked for has been running for 40 min.", false, "wk-btn danger", "12"]);
    let since = view.asked.length;
    await click(button(banner() as HTMLElement, "Open"));
    await settle();
    expect([view.switched(since), location.hash]).toEqual([["lamp"], ""]);
    since = view.asked.length;
    view.show({ ...VIEW, running: { ...RUNNING, stopping: true } });
    await click(button(banner() as HTMLElement, "Stop"));
    await settle();
    expect(view.since(since)).toEqual([["wake_stop", {}], ["wakes", {}]]);
    const stopping = [...(banner()?.querySelectorAll("button") ?? [])].at(-1);
    expect([stopping?.textContent, stopping?.disabled, banner()?.querySelector(".grow b")?.textContent]).toEqual(["Stopping…", true, "lamp"]);
    await view.unmount();
    const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
    forgetWakes();
    const { thread: _nowhere, ...elsewhere } = RUNNING;
    const early = await page({ ...VIEW, running: { ...elsewhere, since: local(18, 12, 5), sealed: true } });
    expect([early.host.querySelector(".wk-now .grow")?.textContent, early.host.querySelectorAll(".wk-now button").length], "a clock a little behind the daemon's never shows less than no time, and a wake with no thread has nothing to open")
      .toEqual(["A wake in a sealed thread has been running for under a minute.", 1]);
  });

  test("nothing on the page can be pressed while the daemon can't be reached", async () => {
    const view = await page({ ...VIEW, running: RUNNING, asked: [{ number: 1, asked_at: local(18, 10, 4), sealed: false, thread: "one-offs", text: "Ask." }] });
    await view.rerender({ status: "connecting" });
    expect([button(view.host, "Stop").disabled, button(view.host, "Call off").disabled, view.item("lamp").querySelector<HTMLButtonElement>("[role=switch]")?.disabled]).toEqual([true, true, true]);
    expect(view.host.querySelector(".banner")?.textContent).toContain("Reconnecting…");
  });

  test("All runs lists every run named by its conversation, and under it the wakes that left no run: held back, sealed or in a chat thread, each opening where it ran", async () => {
    const feed: ScheduledFeed = { runs: [run("lamp", 1, local(18, 9))], more: false };
    const held = past(local(18, 10), { ended: "budget", why: 'the budget "daily" is used up' });
    const chatWake = past(local(18, 8), { thread: "garden", set_off: { schedules: [], by_hand: true }, sent: ["Hi."], tool_calls: 2 });
    const sealed = past(local(17, 8), { sealed: true, thread: "secret", sent: [""], tool_calls: 3 });
    const { thread: _thread, set_off: _setOff, ...nowhere } = past(local(17, 7), { woken: 'Woken in "story" by trigger "mail"', ended: "failed", why: "Overloaded" });
    const away: PastWakeShown = nowhere;
    const WORKING: ThreadView = { id: "wakes", created_at: "2026-11-03T00:00:00Z", compaction: false, home: false, current: false, wakes: true };
    const view = await page({ ...VIEW, recent: [held, past(local(18, 9)), chatWake, sealed, away] }, { tab: "runs", feed, state: { threads: [HOME, GARDEN, LAMP_FEED, WORKING] } });
    expect([view.asked.filter(([name]) => name === "scheduled_feed"), view.host.querySelector("[role=tabpanel]")?.getAttribute("aria-label"), [...view.host.querySelectorAll("[role=tab]")].map((each) => each.getAttribute("aria-selected"))]).toEqual([[["scheduled_feed", { count: 20 }]], "All runs", ["false", "true"]]);
    expect(view.text(".feed-run .feed-run-name")).toEqual(["lamp"]);
    const section = view.host.querySelector("section[aria-label='Other wakes']");
    expect([section?.querySelector("h2")?.textContent, section?.querySelector(".sc-section-lede")?.textContent]).toEqual(["Other wakes", "Lately, wakes that left no run above: held back by the budget, or run in a sealed or chat thread."]);
    const rows = [...(section?.querySelectorAll<HTMLElement>(".sc-other") ?? [])];
    expect(rows.map((row) => [row.querySelector(".sc-other-at")?.textContent, row.querySelector(".sc-other-who")?.textContent, row.querySelector(".sc-status")?.className, row.querySelector(".sc-status")?.textContent, [...row.querySelectorAll("button")].map((each) => each.textContent)])).toEqual([
      [`today at ${clock(local(18, 10))}`, "lamp", "sc-status wait", 'Held back: the budget "daily" is used up', ["Open lamp"]],
      [`today at ${clock(local(18, 8))}`, "A wake started by hand", "sc-status ", "Sent 1 message", ["Open Garden", "See its working"]],
      [`yesterday at ${clock(local(17, 8))}`, "A wake in a sealed thread", "sc-status ", "What it did stays in its thread until the thread opens.", []],
      [`yesterday at ${clock(local(17, 7))}`, 'Trigger "mail"', "sc-status bad", "Failed: Overloaded", []],
    ]);
    const since = view.asked.length;
    await click(button(rows[1] as HTMLElement, "Open Garden"));
    await settle();
    expect([view.switched(since), location.hash]).toEqual([["garden"], ""]);
    await click(button(rows[1] as HTMLElement, "See its working"));
    await settle();
    expect([view.switched(since), button(rows[1] as HTMLElement, "See its working").title]).toEqual([["garden", "wakes"], "In the thread where Shore keeps the working of wakes"]);
    await view.rerender({ threads: [HOME, GARDEN, LAMP_FEED, { ...WORKING, archived: "2026-11-10T00:00:00Z" }] });
    expect([...view.host.querySelectorAll(".sc-other button")].map((each) => each.textContent), "no wakes thread to read, no link to it").toEqual(["Open lamp", "Open Garden"]);
    await view.unmount();
    const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
    forgetWakes();
    const quiet = await page({ ...VIEW, recent: [past(local(18, 9))] }, { tab: "runs", feed });
    expect(gone(quiet.host.querySelector("section[aria-label='Other wakes']")), "every recent wake has its run").toBe(true);
    await click([...quiet.host.querySelectorAll<HTMLElement>("[role=tab]")].find((each) => each.textContent === "Schedules"));
    expect(location.hash).toBe("#scheduled");
    await click([...quiet.host.querySelectorAll<HTMLElement>("[role=tab]")].find((each) => each.textContent === "All runs"));
    expect(location.hash).toBe("#scheduled/runs");
  });

  test("the top bar shows the character at its size and opens the sidebar when it is shut, with the phone's own button", async () => {
    setSystemTime(NOON);
    app.answer((request) => request["name"] === "wakes" ? VIEW : undefined);
    const { ScheduledPage } = await import("../../src/browser/wakes/scheduled_page.tsx");
    const icons = { [await drawnIcon("menu")]: "menu", [await drawnIcon("panel")]: "panel" };
    const toggled: string[] = [];
    const bar = async (sidebarOpen: boolean, mobile: boolean) => {
      const view = await mount(<ScheduledPage tab="schedules" state={await chrome({ characters: [{ name: "bo", avatar: { mime_type: "image/png", data: "Ym8=" } }, { name: "ada", avatar: { mime_type: "image/png", data: "YWRh" } }] })} sidebarOpen={sidebarOpen} mobile={mobile} toggleSidebar={() => { toggled.push(mobile ? "phone" : "desk"); }} />);
      const found = view.host.querySelector<HTMLButtonElement>(".topbar > .icon-button");
      const avatar = view.host.querySelector<HTMLImageElement>(".topbar .avatar");
      const shown = [avatar?.getAttribute("src"), avatar?.style.width, found === null ? null : [found.getAttribute("aria-label"), icons[String(found.querySelector("svg")?.innerHTML)]]];
      if (found !== null) await click(found);
      await view.unmount();
      return shown;
    };
    expect([await bar(true, false), await bar(false, false), await bar(false, true), toggled]).toEqual([
      ["data:image/png;base64,YWRh", "30px", null], ["data:image/png;base64,YWRh", "30px", ["Expand sidebar", "panel"]], ["data:image/png;base64,YWRh", "30px", ["Open sidebar", "menu"]], ["desk", "phone"],
    ]);
  });
});

describe("a schedule's own page", () => {
  const RUNS: ScheduledFeed = { runs: [run("lamp", 2, local(18, 9)), run("lamp", 1, local(17, 9))], more: false };

  test("it has the schedule's name, Run now and Pause, when it runs, how it stands, its file, its instructions and what else each run is shown, and its history", async () => {
    const view = await page({ ...VIEW, schedules: [{ ...LAMP, state: "failing", status: [{ text: "its last wake failed: Overloaded" }] }] }, { name: "lamp", feed: RUNS });
    expect([view.host.querySelector(".topbar-title")?.textContent, view.text(".sc-title h1"), view.host.querySelector(".sc-title .sc-mark")?.className, view.host.querySelector(".sc-title .sc-mark svg")?.getAttribute("width"), view.text(".sc-actions button")]).toEqual([
      "ada/Scheduled/lamp", ["lamp"], "sc-mark bad", "18", ["Run now", "Pause"],
    ]);
    expect([button(view.host, "Run now").querySelector("svg")?.getAttribute("width"), button(view.host, "Run now").disabled, view.host.querySelector(".sc-back svg")?.getAttribute("width")]).toEqual(["13", false, "14"]);
    const facts = [...view.host.querySelectorAll(".sc-facts > div")].map((each) => [each.querySelector("dt")?.textContent, each.querySelector("dd")?.className, each.querySelector("dd")?.textContent]);
    expect(facts).toEqual([
      ["When", "", 'Every 10m, if echo low prints, posts in its own scheduled conversation, "lamp"'],
      ["Status", "bad", "Its last wake failed: Overloaded"],
      ["File", "", "lamp.md"],
    ]);
    const card = view.host.querySelector("section.sc-card[aria-label='Instructions']");
    expect([card?.querySelector("h2")?.textContent, card?.querySelector(".prose")?.textContent?.trim(), card?.querySelector(".prose strong")?.textContent, card?.querySelector(".sc-also summary")?.textContent, [...(card?.querySelectorAll(".sc-also li") ?? [])].map((each) => each.textContent)]).toEqual([
      "Instructions", "Trim the lamp.", "lamp", "What else each run is shown",
      ["The schedule that set it off, and when", "What its check printed", "Its files, read again for each wake: notes/wick.md", "What you answered from its conversation since its last wake, and what ada replied", "How its last wake ended, if it was stopped or failed", "When and where you last wrote to ada, and your statuses"],
    ]);
    const history = view.host.querySelector("section.sc-history[aria-label='History']");
    expect([history?.querySelector("h2")?.textContent, view.asked.filter(([name]) => name === "scheduled_feed"), [...(history?.querySelectorAll(".feed-run-name") ?? [])].map((each) => each.textContent)]).toEqual([
      "History", [["scheduled_feed", { count: 20, thread: "lamp" }]], [clock(local(18, 9)), clock(local(17, 9))],
    ]);
    const since = view.asked.length;
    await click(button(history as HTMLElement, "Open as a conversation"));
    await settle();
    expect([view.switched(since), location.hash]).toEqual([["lamp"], ""]);
  });

  test("Run now starts a wake, or says it waits for the one running, and the page looks again; a refusal is shown as the daemon worded it", async () => {
    let refusal: string | undefined;
    const view = await page(VIEW, { name: "lamp", answer: (name) => { if (name !== "schedule_run") return undefined; if (refusal !== undefined) throw new Error(refusal); return { started: "queued" }; } });
    let since = view.asked.length;
    view.show({ ...VIEW, running: { ...RUNNING, thread: "garden", set_off: { schedules: ["oil"], by_hand: false } } });
    await click(button(view.host, "Run now"));
    await settle();
    expect([view.since(since).filter(([name]) => name !== "scheduled_feed"), view.toasts()]).toEqual([[["schedule_run", { name: "lamp" }], ["wakes", {}]], [["toast info", "Started"]]]);
    since = view.asked.length;
    await click(button(view.host, "Run now"));
    await settle();
    expect([view.since(since).filter(([name]) => name !== "scheduled_feed"), view.toasts().at(-1)]).toEqual([[["schedule_run", { name: "lamp" }], ["wakes", {}]], ["toast info", "It runs once the wake running now ends"]]);
    view.show(VIEW);
    refusal = 'The budget "daily" is used up.';
    since = view.asked.length;
    await click(button(view.host, "Run now"));
    await settle();
    expect([view.since(since).filter(([name]) => name !== "scheduled_feed"), view.toasts().at(-1)], "nothing changed, so it does not look again").toEqual([[["schedule_run", { name: "lamp" }]], ["toast error", 'The budget "daily" is used up.']]);
    await view.rerender({ status: "connecting" });
    expect(button(view.host, "Run now").disabled).toBe(true);
  });

  test("a schedule that can't run now says why and offers no Run now to press; one with no text says so; one that never wakes says that and what its last check printed, with no history", async () => {
    const bare: ScheduleShown = { ...LAMP, text: "", cant_run: 'Its conversation "lamp" is on hold.' };
    const view = await page({ ...VIEW, schedules: [bare, SWEEP, { ...SWEEP, name: "swept", last_printed: "swept\nall clear" }, { ...SWEEP, name: "hush", last_printed: "" }] }, { name: "LAMP" });
    expect([button(view.host, "Run now").disabled, [...view.host.querySelectorAll(".sc-facts > div")].at(-1)?.textContent, view.host.querySelector(".sc-card .sc-plain.muted")?.textContent, gone(view.host.querySelector(".sc-card .prose"))]).toEqual([
      true, 'Run nowIts conversation "lamp" is on hold.', "Nothing but its name: the file has no text under its settings.", true,
    ]);
    expect(view.text(".sc-title h1"), "found whatever the case of the address").toEqual(["lamp"]);
    await view.unmount();
    const chores = async (name: string) => {
      const shown = await page({ ...VIEW, schedules: [SWEEP, { ...SWEEP, name: "swept", last_printed: "swept\nall clear" }, { ...SWEEP, name: "hush", last_printed: "" }] }, { name });
      const card = shown.host.querySelector("section.sc-card[aria-label='What it does']");
      const told = [card?.querySelector("h2")?.textContent, [...(card?.querySelectorAll(".sc-plain, h3, pre") ?? [])].map((each) => each.textContent), shown.text(".sc-actions button"), gone(shown.host.querySelector(".sc-history")), [...shown.host.querySelectorAll(".sc-facts dt")].map((each) => each.textContent)];
      await shown.unmount();
      return told;
    };
    expect(await chores("sweep")).toEqual(["What it does", ["It runs its check and never wakes ada."], ["Pause"], true, ["When", "Status", "File"]]);
    expect(await chores("swept")).toEqual(["What it does", ["It runs its check and never wakes ada.", "Its last check printed", "swept\nall clear"], ["Pause"], true, ["When", "Status", "File"]]);
    expect(await chores("hush")).toEqual(["What it does", ["It runs its check and never wakes ada.", "Its last check printed", "Nothing, so it stayed quiet."], ["Pause"], true, ["When", "Status", "File"]]);
  });

  test("a schedule that hasn't run has no conversation yet and says so; a paused one offers Resume", async () => {
    const { thread: _thread, ...unsent } = LAMP;
    const view = await page({ ...VIEW, schedules: [{ ...unsent, paused: true, state: "paused", status: [{ text: "paused by you" }] }] }, { name: "lamp", state: { threads: [HOME] } });
    expect([view.text(".sc-history .wk-none"), gone(view.host.querySelector(".sc-history button")), view.asked.filter(([name]) => name === "scheduled_feed"), view.text(".sc-actions button")]).toEqual([["It hasn't run yet."], true, [], ["Run now", "Resume"]]);
  });

  test("a name no schedule file has any more says nothing new runs, and still shows the history of the conversation it left; with none, just that", async () => {
    const view = await page({ ...VIEW, schedules: [] }, { name: "Lamp", feed: RUNS });
    expect([view.text(".sc-title h1"), view.text(".wk-page > .sc-plain"), view.host.querySelector(".topbar-title")?.textContent, view.asked.filter(([name]) => name === "scheduled_feed")]).toEqual([
      ["Lamp"], ["No schedule file is named “Lamp” any more, so nothing new runs."], "ada/Scheduled/Lamp", [["scheduled_feed", { count: 20, thread: "lamp" }]],
    ]);
    expect([view.text(".sc-history h2"), view.text(".sc-history .feed-run-name")]).toEqual([["History"], [clock(local(18, 9)), clock(local(17, 9))]]);
    const since = view.asked.length;
    await click(button(view.host, "Open as a conversation"));
    await settle();
    expect(view.switched(since)).toEqual(["lamp"]);
    await view.unmount();
    const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
    forgetWakes();
    const none = await page({ ...VIEW, schedules: [] }, { name: "bell" });
    expect([none.text(".wk-page > .sc-plain"), gone(none.host.querySelector(".sc-history"))]).toEqual([["No schedule file is named “bell” any more, so nothing new runs."], true]);
    await none.unmount();
    forgetWakes();
    const loading = await page(undefined, { name: "lamp" });
    expect([gone(loading.host.querySelector(".wk-page .spinner")), gone(loading.host.querySelector(".sc-title"))]).toEqual([false, true]);
  });

  test("All schedules and the Scheduled crumb go back to the list", async () => {
    const view = await page(VIEW, { name: "lamp" });
    await click(view.host.querySelector(".sc-back"));
    expect([location.hash, view.host.querySelector(".sc-back")?.textContent]).toEqual(["#scheduled", "All schedules"]);
    const { navigate } = await import("../../src/browser/app/route.ts");
    await acting(() => { navigate({ view: "chat" }); });
    await click(view.host.querySelector(".topbar-crumb"));
    expect(location.hash).toBe("#scheduled");
  });
});

describe("the Scheduled pages in the shell", () => {
  test("#scheduled, #scheduled/runs and #schedule/ a name are the pages' addresses, each with its own title, and the address of anything else is as before", async () => {
    setSystemTime(NOON);
    app.answer((request) => request["name"] === "wakes" ? VIEW : request["name"] === "presence" ? { statuses: [], history: [] } : request["name"] === "scheduled_feed" ? { runs: [], more: false } : undefined);
    const { Shell } = await import("../../src/browser/app/Shell.tsx");
    const { navigate } = await import("../../src/browser/app/route.ts");
    const view = await mount(<Shell state={await chrome()} />);
    await settle();
    expect([document.title, gone(view.host.querySelector(".wakes"))]).toEqual(["story · ada", true]);
    await acting(() => { navigate({ view: "scheduled", tab: "schedules" }); });
    await settle();
    expect([location.hash, document.title, view.host.querySelector(".wakes .wk-page h1")?.textContent, gone(view.host.querySelector(".chat, .settings"))]).toEqual(["#scheduled", "Scheduled · ada", "Scheduled", true]);
    await acting(() => { navigate({ view: "scheduled", tab: "runs" }); });
    await settle();
    expect([location.hash, document.title, view.host.querySelector("[role=tabpanel]")?.getAttribute("aria-label")]).toEqual(["#scheduled/runs", "Scheduled · ada", "All runs"]);
    await acting(() => { navigate({ view: "schedule", name: "lamp" }); });
    await settle();
    expect([location.hash, document.title, view.host.querySelector(".wakes .sc-title h1")?.textContent]).toEqual(["#schedule/lamp", "lamp · ada", "lamp"]);
    await acting(() => { navigate({ view: "schedule", name: "lamp" }); });
    expect(location.hash, "going where it already is changes nothing").toBe("#schedule/lamp");
    await view.update(<Shell state={await chrome({ character: null, thread: null, threads: [] })} />);
    expect(document.title).toBe("Shore");
    await acting(() => { navigate({ view: "chat" }); });
    expect([location.hash, gone(view.host.querySelector(".wakes"))]).toEqual(["", true]);
  });

  test("Diagnostics points to the Scheduled page", async () => {
    app.answer((request) => request["name"] === "status" ? { character: "ada", keepalive_halts: [], turn_count: 0, active_model: "m", config_dir: "/c", data_dir: "/d", cache_dir: "/k", pending_deferred_edit_count: 0, pending_deferred_edits: [], tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 }, autonomy: null, activity: null, history_index: null } : undefined);
    const { DiagnosticsPage } = await import("../../src/browser/settings/Diagnostics.tsx");
    const diagnostics = await mount(<DiagnosticsPage state={await chrome()} />);
    const pointer = diagnostics.host.querySelector(".wakes-pointer");
    expect(pointer?.textContent).toBe("Its schedules, and what each run did, are on the Scheduled page.");
    await click(pointer?.querySelector("button"));
    expect(location.hash).toBe("#scheduled");
  });
});
