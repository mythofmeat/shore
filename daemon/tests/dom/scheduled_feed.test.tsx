import { afterEach, expect, test } from "bun:test";

import type { FeedRunShown, ScheduledFeed, ThreadView, WakesView } from "../../src/protocol/operations.ts";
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

const OPEN_ON_DESK = { sidebarOpen: true, mobile: false };

async function page(over: Partial<ChromeSnapshot> = {}, chrome: { sidebarOpen: boolean; mobile: boolean; toggled?: string[] } = OPEN_ON_DESK) {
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
  const { ScheduledFeed: Page } = await import("../../src/browser/chat/ScheduledFeed.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const state = async (next: Partial<ChromeSnapshot>): Promise<ChromeSnapshot> => ({ ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME, LAMP, OIL], ...over, ...next });
  const since = app.socket().sent.length;
  const toggle = () => { chrome.toggled?.push(chrome.mobile ? "phone" : "desk"); };
  const view = await mount(<Page state={await state({})} sidebarOpen={chrome.sidebarOpen} toggleSidebar={toggle} mobile={chrome.mobile} />);
  await settle(20);
  const runs = () => [...view.host.querySelectorAll(".feed-run")];
  return {
    ...view,
    since,
    runs,
    run: (index: number) => runs()[index],
    rerender: async (next: Partial<ChromeSnapshot>) => { await view.update(<Page state={await state(next)} sidebarOpen={chrome.sidebarOpen} toggleSidebar={toggle} mobile={chrome.mobile} />); await settle(20); },
  };
}

test("All scheduled lists each run newest first with its conversation and time, what set it off and its working folded, what it sent, and says when a run sent nothing", async () => {
  const view = await page();
  expect(asked(view.since, "scheduled_feed")).toEqual([{ count: 20 }]);
  expect(view.host.querySelector("h1")?.textContent).toBe("All scheduled");
  expect(view.runs().map((each) => each.querySelector(".feed-run-name")?.textContent)).toEqual(["Lamp", "oil", "Lamp"]);
  const first = view.run(0);
  expect([...first?.querySelectorAll(".feed-fold > summary") ?? []].map((each) => each.textContent)).toEqual(["What set it off", "Working · 1 tool call"]);
  expect([first?.querySelector(".feed-fold .prose")?.textContent?.trim(), first?.querySelector(".feed-sent")?.textContent]).toEqual(["Trim the lamp.", "The lamp is done (2).Respond in…"]);
  expect([view.run(1)?.querySelector(".feed-quiet")?.textContent, view.run(1)?.querySelector(".feed-sent")]).toEqual(["It sent nothing.", null]);
  expect(view.run(0)?.querySelector("time")?.getAttribute("dateTime")).toBe("2026-11-30T10:00:00.000Z");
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
  expect([asked(idle.since, "scheduled_feed"), asked(none.since, "scheduled_feed")]).toEqual([[], []]);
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

test("a run's conversation name opens that conversation at the run, and the page looks again when a scheduled conversation has something new", async () => {
  const view = await page();
  await view.rerender({ threads: [HOME, { ...LAMP, last_active: "2026-11-30T11:00:00.000Z" }, OIL] });
  expect(asked(view.since, "scheduled_feed")).toEqual([{ count: 20 }, { count: 20 }]);
  location.hash = "#scheduled";
  const since = app.socket().sent.length;
  await click(view.run(1)?.querySelector(".feed-run-name"));
  expect([asked(since, "switch_thread"), location.hash]).toEqual([[{ name: "oil", resync: true }], ""]);
});

test("with no run yet the page says so, and with no character it says to choose one", async () => {
  feed = { runs: [], more: false };
  const view = await page();
  expect(view.host.querySelector(".wk-none")?.textContent).toBe("No schedule has run yet.");
  await view.rerender({ character: null });
  expect(view.host.querySelector(".wk-none")?.textContent).toBe("Choose a character in the sidebar first: scheduled conversations belong to a character.");
});

test("the page's top bar shows the character at its size and opens the sidebar when it is shut, with the phone's own button", async () => {
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const drawn = async (name: "menu" | "panel"): Promise<string | undefined> => {
    const icon = await mount(<Icon name={name} />);
    const inner = icon.host.querySelector("svg")?.innerHTML;
    await icon.unmount();
    return inner;
  };
  const icons = { [String(await drawn("menu"))]: "menu", [String(await drawn("panel"))]: "panel" };
  const toggled: string[] = [];
  const bar = async (sidebarOpen: boolean, mobile: boolean) => {
    const view = await page({}, { sidebarOpen, mobile, toggled });
    const found = view.host.querySelector<HTMLButtonElement>(".topbar > .icon-button");
    const avatar = view.host.querySelector<HTMLElement>(".topbar .avatar");
    const shown = [avatar?.style.width ?? null, found === null ? null : [found.getAttribute("aria-label"), icons[String(found.querySelector("svg")?.innerHTML)]]];
    if (found !== null) await click(found);
    await view.unmount();
    return shown;
  };
  expect([await bar(true, false), await bar(false, false), await bar(false, true), toggled]).toEqual([["30px", null], ["30px", ["Expand sidebar", "panel"]], ["30px", ["Open sidebar", "menu"]], ["desk", "phone"]]);
});

test("the top bar shows the open character's own avatar, not another's", async () => {
  const view = await page({ characters: [{ name: "bea", avatar: { mime_type: "image/png", data: "iVBORw0KGgo=" } }, { name: "ada", avatar: null }] as ChromeSnapshot["characters"] });
  expect([view.host.querySelector(".topbar .avatar")?.tagName, view.host.querySelector(".topbar .avatar")?.textContent]).toEqual(["SPAN", "A"]);
});

test("the feed is asked again when a scheduled conversation moves on, not when a chat thread or an archived one does", async () => {
  const GONE: ThreadView = { ...OIL, id: "gone", schedule: "gone", archived: "2026-11-29T00:00:00.000Z", last_active: "2026-11-29T00:00:00.000Z" };
  const view = await page({ threads: [HOME, LAMP, OIL, GONE] });
  const asks = () => asked(view.since, "scheduled_feed").length;
  await view.rerender({ threads: [{ ...HOME, last_active: "2026-11-30T12:00:00.000Z" }, LAMP, OIL, { ...GONE, last_active: "2026-11-30T12:00:00.000Z" }] });
  expect(asks()).toBe(1);
  await view.rerender({ threads: [HOME, LAMP, { ...OIL, last_active: "2026-11-30T12:00:00.000Z" }, GONE] });
  expect(asks()).toBe(2);
});
