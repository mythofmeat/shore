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
let earlier: ScheduledFeed = { runs: [], more: false };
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

async function page(over: Partial<ChromeSnapshot> = {}) {
  app.answer((request) => {
    const args = request["args"] as Record<string, unknown>;
    switch (request["name"]) {
      case "scheduled_feed": if (feed instanceof Error) throw feed; return args["before"] === undefined ? feed : earlier;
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
  const view = await mount(<Page state={await state({})} sidebarOpen toggleSidebar={() => {}} mobile={false} />);
  await settle(20);
  const runs = () => [...view.host.querySelectorAll(".feed-run")];
  return {
    ...view,
    since,
    runs,
    run: (index: number) => runs()[index],
    rerender: async (next: Partial<ChromeSnapshot>) => { await view.update(<Page state={await state(next)} sidebarOpen toggleSidebar={() => {}} mobile={false} />); await settle(20); },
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

test("a new run is marked new and its conversation is marked read once the page is seen, and one already read is left alone", async () => {
  const view = await page();
  expect(view.runs().map((each) => [each.classList.contains("unread"), each.querySelector(".feed-new")?.textContent ?? null])).toEqual([[true, "new"], [false, null], [false, null]]);
  expect(asked(view.since, "mark_thread_read")).toEqual([{ name: "lamp" }]);
  await view.rerender({});
  expect(asked(view.since, "mark_thread_read")).toEqual([{ name: "lamp" }]);
});

test("Respond in… on a run's message opens the dialog for its conversation, and a message with no words has none", async () => {
  feed = { runs: [run("lamp", 2, "2026-11-30T10:00:00.000Z", { sent: [said("blank", "assistant", " ", "2026-11-30T10:00:00.000Z", { origin: "autonomous" }), said("words", "assistant", "Trimmed.", "2026-11-30T10:00:00.000Z", { origin: "autonomous" })] })], more: false };
  const view = await page();
  expect([...view.host.querySelectorAll(".feed-sent")].map((each) => each.querySelector(".feed-sent-actions") !== null)).toEqual([false, true]);
  await click(button(view.host, "Respond in…"));
  expect([document.body.querySelector("dialog h2")?.textContent, document.body.querySelector(".respond-quote")?.textContent]).toEqual(["Respond in…", "Trimmed."]);
});

test("Earlier runs asks for the runs before the last one shown and adds them, and an error is shown as the daemon worded it", async () => {
  feed = { ...PAGE, more: true };
  earlier = { runs: [run("oil", 0, "2026-11-29T09:00:00.000Z")], more: false };
  const view = await page();
  await click(button(view.host, "Earlier runs"));
  await settle();
  expect(asked(view.since, "scheduled_feed")).toEqual([{ count: 20 }, { before: "lamp-1-open", count: 20 }]);
  expect([view.runs().length, view.host.querySelector(".load-earlier")]).toEqual([4, null]);
  await view.unmount();
  feed = new Error("Shore could not read the scheduled conversations");
  const failed = await page();
  expect(failed.host.querySelector("[role=alert]")?.textContent).toBe("Shore could not read the scheduled conversations");
});

test("the newest run of the conversation a wake is running in can be stopped from the feed, and an older one of it can't", async () => {
  wakes = { ...VIEW, running: { since: "2026-11-30T10:00:00.000Z", stopping: false, sealed: false, thread: "lamp", set_off: { schedules: ["lamp"], by_hand: false } } };
  const view = await page();
  await settle(20);
  expect(view.runs().map((each) => each.querySelector(".feed-running")?.textContent ?? null)).toEqual(["running", null, null]);
  const since = app.socket().sent.length;
  await click(button(view.run(0) ?? view.host, "Stop this wake"));
  await settle();
  expect(asked(since, "wake_stop")).toEqual([{}]);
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
