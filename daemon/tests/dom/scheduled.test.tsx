import { afterEach, expect, test } from "bun:test";

import type { ScheduleShown, ThreadView, WakesView } from "../../src/protocol/operations.ts";
import type { Message } from "../../src/protocol/types.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();
const settle = async (ms = 5) => { await acting(() => Bun.sleep(ms)); };
const AT = "2026-11-30T10:00:00.000Z";
let revision = Date.now();

const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", compaction: true, home: true, current: false };
const SIDE: ThreadView = { id: "side", label: "By the lamp", created_at: "2026-11-02T00:00:00Z", compaction: true, home: false, current: false };
const WORKING: ThreadView = { id: "wakes", created_at: "2026-11-02T00:00:00Z", compaction: false, home: false, current: false, wakes: true };
const LAMP: ThreadView = { id: "lamp", label: "lamp", created_at: "2026-11-03T00:00:00Z", compaction: false, home: false, current: true, feed: true, schedule: "lamp" };
const ONE_OFFS: ThreadView = { id: "one-offs", label: "One-offs", created_at: "2026-11-04T00:00:00Z", compaction: false, home: false, current: false, feed: true };
const SHOWN: ScheduleShown = { name: "lamp", file: "notes/lamp.md", when: "every 6h", does: "every 6h", wakes: true, thread: "lamp", status: [{ text: "next wake soon" }], state: "next", paused: false, text: "Trim it.", prompt_files: ["notes/lamp.md", "notes/wick.md"] };
const VIEW: WakesView = { character: "ada", home: "story", wakes_on: true, stopped: false, dormant: false, wakes_left: 3, folders: "ada's workspace", attention: false, running: null, schedules: [SHOWN], problems: [], asked: [], recent: [] };
const THREADS = [HOME, SIDE, WORKING, LAMP, ONE_OFFS];

let wakes: WakesView | typeof HOLD = VIEW;
let threads: ThreadView[] = THREADS;
let refused: string | undefined;

afterEach(async () => {
  const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
  forgetWakes();
  wakes = VIEW;
  threads = THREADS;
  refused = undefined;
  if (location.hash !== "") history.replaceState(null, "", location.pathname);
});

function said(id: string, extra: Partial<Message> = {}): Message {
  const text = extra.content ?? `said ${id}`;
  return { msg_id: id, role: "assistant", content: text, content_blocks: [{ type: "text", text }], images: [], timestamp: AT, ...extra };
}

async function open(thread: string, messages: Message[] = []): Promise<void> {
  app.answer((request) => {
    if (request["name"] === "wakes") return wakes;
    if (request["name"] === "list_threads") return { character: "ada", threads: threads.map((each) => ({ ...each, current: each.id === thread })), home: "story", current: thread };
    if (request["name"] === "create_thread" && refused !== undefined) throw new Error(refused);
    if (request["name"] === "wake_stop") return { done: true };
    if (request["name"] === "create_thread") return { character: "ada", threads, home: "story", current: thread };
    if (request["name"] === "switch_thread") return { character: "ada", thread: "x", changed: true };
    return undefined;
  });
  revision += 1;
  await acting(async () => { app.socket().receive({ type: "history", messages, config: {}, revision, selected_character: "ada", selected_thread: thread }); await Bun.sleep(5); });
  await acting(async () => { await app.state().workspace.refreshThreads(); });
}

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", opening: null, ...over };
}

async function chat(over: Partial<ChromeSnapshot> = {}) {
  const { Chat } = await import("../../src/browser/chat/Chat.tsx");
  const view = await mount(<Chat state={await chrome(over)} sidebarOpen toggleSidebar={() => {}} mobile={false} />);
  await settle(20);
  return {
    ...view,
    head: () => view.host.querySelector(".feed-head"),
    note: () => view.host.querySelector(".composer-note")?.textContent,
    rerender: async (next: Partial<ChromeSnapshot> = {}) => { await view.update(<Chat state={await chrome(next)} sidebarOpen toggleSidebar={() => {}} mobile={false} />); await settle(20); },
  };
}

const asked = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);

test("a schedule's conversation has a bar with its file and how it stands, a note instead of a message box, and no fork", async () => {
  await open("lamp");
  const view = await chat();
  expect([view.head()?.querySelector("code")?.textContent, view.head()?.textContent]).toEqual(["notes/lamp.md", "notes/lamp.md · Next wake soonSchedule"]);
  expect([view.note(), view.host.querySelector("textarea")]).toEqual(["A scheduled conversation. ada writes here when this schedule wakes them. To answer something here, choose Respond in… on that message and write in a chat thread.", null]);
  await click(button(view.host, "Thread options"));
  const items = [...view.host.querySelectorAll(".topbar [role=menuitem]")].map((item) => item.textContent ?? "");
  expect(items.filter((label) => label.startsWith("Fork") || label === "Make home")).toEqual([]);
  await click(button(view.host, "Thread options"));
  await click(button(view.host, "Schedule"));
  expect(location.hash).toBe("#schedule/lamp");
  const crumb = view.host.querySelector<HTMLButtonElement>(".topbar-title .topbar-crumb");
  expect([view.host.querySelector(".topbar-title")?.textContent, crumb?.textContent]).toEqual(["ada/Scheduled/lamp", "Scheduled"]);
  await click(crumb);
  expect(location.hash, "the top bar's Scheduled goes to the list").toBe("#scheduled");
  await view.unmount();
  await open("story");
  const chatThread = await chat();
  expect([chatThread.head(), chatThread.note(), chatThread.host.querySelector("textarea") !== null, chatThread.host.querySelector(".topbar-crumb")]).toEqual([null, undefined, true, null]);
});

test("the one-offs conversation says what runs there, a schedule no file names any more says nothing new runs, and nothing is said before the page has looked", async () => {
  await open("one-offs");
  const oneOffs = await chat();
  expect([oneOffs.head()?.textContent, oneOffs.note()]).toEqual([
    "The wakes ada asks for once, with shore self wake, run here.All schedules",
    "A scheduled conversation. ada writes here in the wakes they ask for. To answer something here, choose Respond in… on that message and write in a chat thread.",
  ]);
  await click(button(oneOffs.host, "All schedules"));
  expect(location.hash).toBe("#scheduled");
  await oneOffs.unmount();

  const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
  forgetWakes();
  wakes = HOLD;
  await open("lamp");
  const waiting = await chat();
  expect(waiting.head()).toBeNull();
  await waiting.unmount();

  forgetWakes();
  wakes = { ...VIEW, schedules: [] };
  await open("lamp");
  const gone = await chat();
  expect(gone.head()?.textContent).toBe("No schedule file is named “lamp” any more, so nothing new runs here.Schedule");
});

test("a scheduled conversation on hold says its schedule waits, and an archived one says so, neither with a bar", async () => {
  threads = [HOME, { ...LAMP, on_hold: true }];
  await open("lamp");
  const held = await chat();
  expect([held.head(), held.host.querySelector(".banner[role=status]")?.textContent?.startsWith("On hold. ada doesn't see this scheduled conversation, and its schedule doesn't wake them until it is resumed.")]).toEqual([null, true]);
  await held.unmount();
  threads = [HOME, { ...LAMP, archived: "2026-11-29T00:00:00Z" }];
  await open("lamp");
  const archived = await chat();
  expect([archived.head(), archived.note()]).toEqual([null, "This thread is archived, to read. Unarchive it to write to ada here."]);
});

test("while a wake runs in the conversation its bar says for how long and stops it, says when it is stopping, and a wake running elsewhere isn't shown", async () => {
  const since = new Date(Date.now() - 3 * 60_000).toISOString();
  const running = { since, stopping: false, sealed: false, thread: "lamp", set_off: { schedules: ["lamp"], by_hand: false } };
  wakes = { ...VIEW, running };
  await open("lamp");
  const view = await chat();
  expect([view.head()?.getAttribute("role"), view.head()?.querySelector(".grow")?.textContent, button(view.host, "Stop this wake").disabled]).toEqual(["status", "A wake is running here, for 3 min so far.", false]);
  expect(button(view.host, "Stop this wake").querySelector("svg")?.getAttribute("width")).toBe("12");
  await view.rerender({ status: "reconnecting" });
  expect(button(view.host, "Stop this wake").disabled).toBe(true);
  await view.rerender();
  const sent = app.socket().sent.length;
  wakes = VIEW;
  await click(button(view.host, "Stop this wake"));
  await settle(20);
  expect([asked(sent, "wake_stop"), asked(sent, "wakes").length > 0]).toEqual([[{}], true]);
  await view.unmount();

  const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
  forgetWakes();
  wakes = { ...VIEW, running: { ...running, stopping: true } };
  const stopping = await chat();
  expect([button(stopping.host, "Stopping…").disabled]).toEqual([true]);
  await stopping.rerender({ status: "reconnecting" });
  expect(button(stopping.host, "Stopping…").disabled).toBe(true);
  await stopping.unmount();

  forgetWakes();
  wakes = { ...VIEW, running: { ...running, thread: "one-offs" } };
  const elsewhere = await chat();
  expect(elsewhere.head()?.querySelector("code")?.textContent).toBe("notes/lamp.md");
});

async function row(message: Message, mobile = false) {
  const { MessageRow } = await import("../../src/browser/chat/Message.tsx");
  const { defaultViews } = await import("../../src/browser/preferences.ts");
  const view = await mount(<MessageRow message={message} character="ada" avatar={null} last={false} metadata={undefined} display={defaultViews()} busy={false} mobile={mobile} openImage={() => {}} readOnly />);
  await settle();
  return view;
}

test("a reply in a scheduled conversation can be responded to, one with no words or of the user's can't, and nothing in a chat thread can", async () => {
  await open("lamp");
  const sent = await row(said("s_1", { origin: "autonomous", wake: { at: AT, thread: "lamp" } }));
  expect(sent.host.querySelectorAll("button[aria-label='Respond in…']").length).toBe(1);
  expect((await row(said("s_2", { content: "  ", content_blocks: [] }))).host.querySelector("button[aria-label='Respond in…']")).toBeNull();
  expect((await row(said("u_1", { role: "user" }))).host.querySelector("button[aria-label='Respond in…']")).toBeNull();
  const phone = await row(said("s_3"), true);
  await click(phone.host.querySelector(".message-menu button"));
  expect([...phone.host.querySelectorAll("[role=menuitem]")].map((item) => item.textContent)).toEqual(["Copy", "Respond in…"]);
  await click([...phone.host.querySelectorAll<HTMLElement>("[role=menuitem]")].at(-1));
  expect(document.body.querySelector("dialog h2")?.textContent).toBe("Respond in…");
  await click(button(document.body.querySelector("dialog") ?? document.body, "Cancel"));
  await open("story");
  expect((await row(said("a_1"))).host.querySelector("button[aria-label='Respond in…']")).toBeNull();
  const chatPhone = await row(said("a_2"), true);
  await click(chatPhone.host.querySelector(".message-menu button"));
  expect([...chatPhone.host.querySelectorAll("[role=menuitem]")].map((item) => item.textContent)).toEqual(["Copy"]);
});

test("a note being written waits per character and thread, and tells whoever watches until they stop watching", async () => {
  const { responding } = await import("../../src/browser/chat/respond.tsx");
  const heard: string[] = [];
  const stop = responding.subscribe(() => { heard.push(responding.of("ada", "side")?.msg_id ?? "none"); });
  const note = { feed: "lamp", label: "lamp", msg_id: "s_1", excerpt: "Hi." };
  responding.set("ada", "side", note);
  expect([responding.of("bo", "side"), responding.of("ada", "story"), responding.of("ada", "side")?.msg_id]).toEqual([undefined, undefined, "s_1"]);
  responding.clear("ada", "story");
  responding.clear("ada", "side");
  stop();
  responding.set("ada", "side", note);
  responding.clear("ada", "side");
  expect(heard, "clearing nothing says nothing, and once stopped nothing is heard").toEqual(["s_1", "none"]);
});

test("a note being written waits over a reload: each change is kept in the browser and read back by the next page, and anything stored that isn't a note is left out", async () => {
  const { RespondingStore, RESPONDING_KEY, responding } = await import("../../src/browser/chat/respond.tsx");
  const note = { feed: "lamp", label: "lamp", msg_id: "s_1", excerpt: "Hi." };
  const where = (character: string, thread: string) => JSON.stringify([character, thread]);
  app.restores.push(() => { localStorage.removeItem(RESPONDING_KEY); });
  responding.set("ada", "side", note);
  responding.set("ada", "story", { ...note, msg_id: "s_2" });
  const reloaded = new RespondingStore();
  expect([reloaded.of("ada", "side")?.msg_id, reloaded.of("ada", "story")?.msg_id, reloaded.of("bo", "side")]).toEqual(["s_1", "s_2", undefined]);
  responding.clear("ada", "side");
  expect([new RespondingStore().of("ada", "side"), new RespondingStore().of("ada", "story")?.msg_id]).toEqual([undefined, "s_2"]);
  responding.clear("ada", "story");
  expect(localStorage.getItem(RESPONDING_KEY)).toBe("{}");
  localStorage.setItem(RESPONDING_KEY, JSON.stringify({ [where("ada", "side")]: note, [where("ada", "story")]: { ...note, excerpt: 3 }, [where("bo", "side")]: null, [where("cy", "side")]: "s_1" }));
  const mixed = new RespondingStore();
  expect([mixed.of("ada", "side")?.msg_id, mixed.of("ada", "story"), mixed.of("bo", "side"), mixed.of("cy", "side")]).toEqual(["s_1", undefined, undefined, undefined]);
  for (const broken of ["not json", "null", "3"]) {
    localStorage.setItem(RESPONDING_KEY, broken);
    expect(new RespondingStore().of("ada", "side"), broken).toBeUndefined();
  }
  localStorage.removeItem(RESPONDING_KEY);
  const fresh = new RespondingStore();
  fresh.set("ada", "side", note);
  expect([fresh.of("ada", "side")?.msg_id, new RespondingStore().of("ada", "side")?.msg_id]).toEqual(["s_1", "s_1"]);
});

test("Respond in… quotes the message, offers the chat threads with home marked and a new one, and opens the one chosen with the note waiting there", async () => {
  await open("lamp");
  const view = await row(said("s_1", { content: "The lamp is low.\nShall I buy oil?", origin: "autonomous", wake: { at: AT, thread: "lamp" } }));
  await click(view.host.querySelector("button[aria-label='Respond in…']"));
  const dialog = () => document.body.querySelector("dialog");
  expect([dialog()?.querySelector("h2")?.textContent, dialog()?.querySelector(".respond-quote")?.textContent]).toEqual(["Respond in…", "The lamp is low. Shall I buy oil?"]);
  expect([...(dialog()?.querySelectorAll("option") ?? [])].map((option) => [option.value, option.textContent])).toEqual([["story", "story (home)"], ["side", "By the lamp"], ["\u0000new", "A new thread…"]]);
  expect(dialog()?.querySelector("select")?.value, "home is chosen first").toBe("story");
  const since = app.socket().sent.length;
  await acting(() => {
    const select = dialog()?.querySelector("select");
    if (select !== null && select !== undefined) { select.value = "side"; select.dispatchEvent(new Event("change", { bubbles: true })); }
  });
  await click(button(dialog() ?? document.body, "Respond"));
  await settle(20);
  const { responding } = await import("../../src/browser/chat/respond.tsx");
  app.restores.push(() => { responding.clear("ada", "side"); });
  expect([asked(since, "switch_thread"), asked(since, "create_thread"), responding.of("ada", "side"), dialog()]).toEqual([
    [{ name: "side", resync: true }], [], { feed: "lamp", label: "lamp", msg_id: "s_1", excerpt: "The lamp is low. Shall I buy oil?" }, null,
  ]);
});

test("Respond in… a new thread names it, gives it the schedule's files and the link, says when that fails, and Cancel closes it", async () => {
  await open("lamp");
  const view = await row(said("s_1", { content: "The lamp is low.", origin: "autonomous", wake: { at: AT, thread: "lamp" } }));
  await click(view.host.querySelector("button[aria-label='Respond in…']"));
  const dialog = () => document.body.querySelector("dialog");
  await acting(() => {
    const select = dialog()?.querySelector("select");
    if (select !== null && select !== undefined) { select.value = "\u0000new"; select.dispatchEvent(new Event("change", { bubbles: true })); }
  });
  const make = () => button(dialog() ?? document.body, "Create and respond");
  expect([make().disabled, [...(dialog()?.querySelectorAll("p.muted") ?? [])].at(-1)?.textContent]).toEqual([true, "It keeps the schedule’s file and the files it names in its prompt: notes/lamp.md, notes/wick.md"]);
  await type(dialog()?.querySelector("input"), "About the oil");
  refused = "The disk is full";
  let since = app.socket().sent.length;
  await click(make());
  await settle(20);
  expect([asked(since, "create_thread"), dialog()?.querySelector("[role=alert]")?.textContent, asked(since, "switch_thread")]).toEqual([
    [{ name: "about-the-oil", label: "About the oil", pins: ["notes/lamp.md", "notes/wick.md"], from_schedule: "lamp" }], "The disk is full", [],
  ]);
  refused = undefined;
  since = app.socket().sent.length;
  await click(make());
  await settle(20);
  const { responding } = await import("../../src/browser/chat/respond.tsx");
  app.restores.push(() => { responding.clear("ada", "about-the-oil"); });
  expect([asked(since, "create_thread").length, asked(since, "switch_thread"), responding.of("ada", "about-the-oil")?.msg_id, dialog()]).toEqual([1, [{ name: "about-the-oil", resync: true }], "s_1", null]);

  await click(view.host.querySelector("button[aria-label='Respond in…']"));
  const submitted = new Event("submit", { bubbles: true, cancelable: true });
  await acting(() => { dialog()?.querySelector("form")?.dispatchEvent(submitted); });
  expect(submitted.defaultPrevented, "the form is answered here, not sent off the page").toBe(true);
  await settle(20);
  app.restores.push(() => { responding.clear("ada", "story"); });
  await click(view.host.querySelector("button[aria-label='Respond in…']"));
  await click(button(dialog() ?? document.body, "Cancel"));
  expect(dialog()).toBeNull();
});

test("a schedule with only its own file gives a new thread just that, and with no chat thread to answer in a new one is the choice", async () => {
  wakes = { ...VIEW, schedules: [{ ...SHOWN, prompt_files: ["notes/lamp.md"] }] };
  threads = [LAMP];
  await open("lamp");
  const view = await row(said("s_1", { origin: "autonomous", wake: { at: AT, thread: "lamp" } }));
  await click(view.host.querySelector("button[aria-label='Respond in…']"));
  const dialog = document.body.querySelector("dialog");
  expect([dialog?.querySelector("select")?.value, [...(dialog?.querySelectorAll("p.muted") ?? [])].at(-1)?.textContent]).toEqual(["\u0000new", "It keeps the schedule’s file in its prompt: notes/lamp.md"]);
});

test("in a chat thread, a message from a run links to its run, an answer shows what it answers and opens it, and a one-off's opening links to where it was asked", async () => {
  await open("story");
  const run = await row(said("p_1", { origin: "autonomous", wake: { at: AT, thread: "lamp" } }));
  const tag = run.host.querySelector<HTMLButtonElement>(".tag-link");
  expect([tag?.textContent, tag?.title]).toEqual(["from a run of “lamp”", "Open the run in “lamp”"]);
  let since = app.socket().sent.length;
  await click(tag);
  await settle(20);
  expect(asked(since, "switch_thread")).toEqual([{ name: "lamp", resync: true }]);

  await open("story");
  const plain = await row(said("p_2", { origin: "autonomous", wake: { at: AT, thread: "gone" } }));
  expect([plain.host.querySelector(".tag-link"), plain.host.querySelector(".tag")?.textContent]).toEqual([null, "wake"]);

  const answer = await row(said("u_1", { role: "user", content: "Buy oil.", responds_to: { thread: "lamp", msg_id: "s_1", feed: "lamp", at: AT, text: "The lamp is low.\nShall I buy oil?" } }));
  const quote = answer.host.querySelector<HTMLButtonElement>(".responded-quote");
  expect([quote?.title, quote?.querySelector(".responded-head")?.textContent?.startsWith("Responding to “lamp”"), quote?.querySelector("time")?.getAttribute("datetime"), quote?.querySelector(".responded-text")?.textContent])
    .toEqual(["Open “lamp”", true, AT, "The lamp is low. Shall I buy oil?"]);
  expect(quote?.querySelector(".responded-head svg")?.getAttribute("width")).toBe("12");
  const undated = await row(said("u_2", { role: "user", content: "Later.", responds_to: { thread: "lamp", msg_id: "s_1", feed: "lamp", at: "never", text: "Hi." } }));
  expect(undated.host.querySelector(".responded-quote time")).toBeNull();
  since = app.socket().sent.length;
  await click(quote);
  await settle(20);
  expect(asked(since, "switch_thread")).toEqual([{ name: "lamp", resync: true }]);

  await open("one-offs");
  const opening = await row(said("o_1", { role: "user", origin: "autonomous", content: "[wake]\n\n[You asked for this wake.]", wake: { at: AT, thread: "one-offs", asked: { thread: "story", at: AT } } }));
  const link = opening.host.querySelector<HTMLButtonElement>("details .tag-link");
  expect([opening.host.querySelector("details")?.getAttribute("data-msg-id"), link?.textContent, link?.title]).toEqual(["o_1", "asked for in “story”", "Open “story” where it was asked for"]);
  since = app.socket().sent.length;
  await click(link);
  await settle(20);
  expect(asked(since, "switch_thread")).toEqual([{ name: "story", resync: true }]);
  const scheduled = await row(said("o_2", { role: "user", origin: "autonomous", content: "[wake]\n\n[Your schedule came due.]", wake: { at: AT, thread: "one-offs" } }));
  expect(scheduled.host.querySelector("details .tag-link")).toBeNull();
});

test("a link waits for its thread for fifteen seconds, only in that thread, until it has been found, and takes the page back to chat", async () => {
  const { focusDone, openMessage, pendingFocus } = await import("../../src/browser/chat/focus.ts");
  app.restores.push(focusDone);
  await open("story");
  history.pushState(null, "", "#scheduled");
  const since = app.socket().sent.length;
  await acting(() => { openMessage({ thread: "lamp", msgId: "s_1" }, 1_000); });
  await settle(20);
  expect([location.hash, asked(since, "switch_thread")]).toEqual(["", [{ name: "lamp", resync: true }]]);
  expect([pendingFocus("story", 1_000), pendingFocus(null, 1_000), pendingFocus("lamp", 16_000)]).toEqual([undefined, undefined, { thread: "lamp", msgId: "s_1" }]);
  expect([pendingFocus("lamp", 16_001), pendingFocus("lamp", 1_000)], "once it has run out it is gone").toEqual([undefined, undefined]);
  await acting(() => { openMessage({ thread: "lamp", wakeAt: AT }, 1_000); });
  focusDone();
  expect(pendingFocus("lamp", 1_000)).toBeUndefined();
});

test("a quoted message is one line, cut with an ellipsis past 160 characters, and the dialog says why the answer goes elsewhere", async () => {
  const { excerptOf } = await import("../../src/browser/chat/respond.tsx");
  const long = `${"word ".repeat(40)}end`;
  expect([excerptOf("  The lamp\n\n is   low.  "), excerptOf("x".repeat(160)), excerptOf(long), excerptOf(long).length]).toEqual(["The lamp is low.", "x".repeat(160), `${"word ".repeat(31)}word…`, 160]);
  expect(excerptOf(`${"y".repeat(159)} more`)).toBe(`${"y".repeat(159)}…`);
  expect(excerptOf("x".repeat(161))).toBe(`${"x".repeat(159)}…`);

  await open("lamp");
  const view = await row(said("s_1", { origin: "autonomous", wake: { at: AT, thread: "lamp" } }));
  await click(view.host.querySelector("button[aria-label='Respond in…']"));
  const dialog = () => document.body.querySelector("dialog");
  expect(dialog()?.querySelector("p.muted")?.textContent).toBe("You can’t write in “lamp”. Answer in a chat thread instead: ada sees this message quoted with yours, and the next time “lamp” runs it is told what you said and how it was answered.");
  await click(button(dialog() ?? document.body, "Cancel"));
});

test("answering a one-off in a new thread gives it no files, and the button says it is opening until the thread is made", async () => {
  await open("one-offs");
  const view = await row(said("o_1", { origin: "autonomous", wake: { at: AT, thread: "one-offs" } }));
  await click(view.host.querySelector("button[aria-label='Respond in…']"));
  const dialog = () => document.body.querySelector("dialog");
  await acting(() => {
    const select = dialog()?.querySelector("select");
    if (select !== null && select !== undefined) { select.value = "\u0000new"; select.dispatchEvent(new Event("change", { bubbles: true })); }
  });
  expect(dialog()?.querySelectorAll("p.muted").length, "no files to keep, so nothing said about them").toBe(1);
  await type(dialog()?.querySelector("input"), "oil");
  refused = "The disk is full";
  await click(button(dialog() ?? document.body, "Create and respond"));
  await settle(20);
  expect(dialog()?.querySelector("[role=alert]")?.textContent).toBe("The disk is full");
  refused = undefined;
  app.answer((request) => {
    if (request["name"] === "create_thread") return HOLD;
    if (request["name"] === "switch_thread") return { character: "ada", thread: "oil", changed: true };
    return undefined;
  });
  const since = app.socket().sent.length;
  await click(button(dialog() ?? document.body, "Create and respond"));
  await settle(20);
  expect([button(dialog() ?? document.body, "Opening…").disabled, asked(since, "create_thread"), dialog()?.querySelector("[role=alert]") ?? null], "an earlier failure is cleared on trying again").toEqual([true, [{ name: "oil", from_schedule: "one-offs" }], null]);
  const rid = app.sent(since).find((request) => request["name"] === "create_thread")?.["rid"];
  await acting(async () => {
    app.socket().receive({ type: "command_output", rid, name: "create_thread", data: { character: "ada", threads, home: "story", current: "one-offs" } });
    app.socket().receive({ type: "request_finished", rid, outcome: "completed" });
    await Bun.sleep(20);
  });
  const { responding } = await import("../../src/browser/chat/respond.tsx");
  app.restores.push(() => { responding.clear("ada", "oil"); });
  expect([dialog(), responding.of("ada", "oil")?.feed, responding.of("ada", "oil")?.label]).toEqual([null, "one-offs", "One-offs"]);
});

test("in a scheduled conversation a wake's working is folded under how many tool calls it made, and in a chat thread it is not", async () => {
  const own = (each: Message): Message => ({ ...each, origin: "autonomous" });
  const messages = [
    own(said("o_1", { role: "user", content: "[wake]\n\nTrim it." })),
    said("a_1", { content: "", content_blocks: [{ type: "tool_use", id: "t_1", name: "bash", input: { command: "date" } }] }),
    said("r_1", { role: "user", content: "", content_blocks: [{ type: "tool_result", tool_use_id: "t_1", content: "Monday" }] }),
    said("a_2", { content: "Done." }),
    own(said("s_1", { content: "The lamp is low." })),
  ];
  const { Transcript } = await import("../../src/browser/chat/Transcript.tsx");
  await open("lamp", messages);
  const feed = await mount(<Transcript character="ada" mobile={false} readOnly />);
  await settle(20);
  const fold = feed.host.querySelector("details.working-fold");
  expect([fold?.querySelector("summary")?.textContent, [...(fold?.querySelectorAll("[data-msg-id]") ?? [])].map((each) => each.getAttribute("data-msg-id")), feed.host.querySelector("article[data-msg-id='s_1']")?.closest("details")])
    .toEqual(["Working · 1 tool call", ["a_1", "r_1", "a_2"], null]);
  expect(fold?.querySelectorAll(".last").length, "nothing folded away is the newest reply").toBe(0);
  await feed.unmount();
  await open("story", messages);
  const chatThread = await mount(<Transcript character="ada" mobile={false} readOnly={false} />);
  await settle(20);
  expect(chatThread.host.querySelector("details.working-fold")).toBeNull();
});
