import { expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";

import type { ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { acting, button, click, mount } from "./dom.ts";
import { replace } from "./daemon.ts";

const app = useApp();
const present = (found: Element | null | undefined): boolean => found !== null && found !== undefined;

const settle = async () => { await acting(() => Bun.sleep(5)); };
const thread = (id: string, extra: Partial<ThreadView> = {}): ThreadView => ({ id, created_at: "2026-11-01T00:00:00Z", compaction: false, home: false, current: false, ...extra });
const HOME = thread("story", { home: true, current: true, unread: 5 });
const FOLDERS = ["A", "B", "C", "D"].map((name) => ({ name }));
let threadsStarted = 0;

function serve(): void {
  app.answer((request) => {
    switch (request["name"]) {
      case "presence": return { statuses: [], history: [] };
      case "thread_move": case "thread_folder_move": return { character: "ada", threads: [HOME], home: "story", current: "story" };
      default: return undefined;
    }
  });
}

async function sidebar(over: Partial<ChromeSnapshot> = {}) {
  const { Sidebar } = await import("../../src/browser/sidebar/Sidebar.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const { collapsedFolders } = app.state();
  app.restores.push(() => { for (const name of collapsedFolders.of("ada")) collapsedFolders.toggle("ada", name); });
  serve();
  const make = async (next: Partial<ChromeSnapshot>): Promise<ChromeSnapshot> => ({ ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME], ...over, ...next });
  const element = async (next: Partial<ChromeSnapshot>) => <Sidebar state={await make(next)} mobile={false} close={() => {}} collapse={() => {}} newCharacter={() => {}} newThread={() => { threadsStarted += 1; }} openSwitcher={() => {}} openCharacters={() => {}} />;
  const view = await mount(await element({}));
  await settle();
  const rows = () => [...view.host.querySelectorAll(".sidebar-threads > .thread-row, .sidebar-threads .thread-folder > .thread-row")];
  const named = (name: string) => rows().find((row) => row.querySelector(".sidebar-name")?.textContent === name);
  return {
    ...view,
    rerender: async (next: Partial<ChromeSnapshot>) => { await view.update(await element(next)); await settle(); },
    names: () => rows().map((row) => row.querySelector(".sidebar-name")?.textContent),
    named,
    badge: (name: string) => named(name)?.querySelector(".sidebar-unread [aria-hidden]")?.textContent ?? null,
    unread: (name: string) => /^\((\d+) unread/.exec(named(name)?.querySelector(".sidebar-item.unread > .sr-only")?.textContent ?? "")?.[1] ?? null,
    menu: async (label: string) => {
      await click(view.host.querySelector(`[aria-label='${label}']`));
      return [...document.body.querySelectorAll<HTMLButtonElement>(`[role=menu][aria-label='${label}'] [role=menuitem]`)];
    },
  };
}

const sent = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);

async function dragOnto(target: Element | null | undefined, dragged: string) {
  const { THREAD_DRAG_TYPE } = await import("../../src/browser/sidebar/ThreadRow.tsx");
  const over = (type: string) => {
    const transfer = new DataTransfer();
    if (dragged !== "") transfer.setData(THREAD_DRAG_TYPE, dragged);
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { dataTransfer: { value: transfer }, clientY: { value: 0 } });
    target?.dispatchEvent(event);
    return event.defaultPrevented;
  };
  let prevented: boolean[] = [];
  await acting(() => { prevented = [over("dragover"), over("drop")]; });
  await acting(() => Bun.sleep(5));
  return prevented;
}

test("home comes first, then the loose threads, then each folder's; the open thread counts no unread messages", async () => {
  const view = await sidebar({
    threads: [HOME, thread("side", { unread: 2, last_active: "2026-11-03T00:00:00Z" }), thread("quiet"), thread("draft", { folder: "A", unread: 3 }), thread("old", { folder: "A" })],
    folders: [{ name: "A" }],
  });
  expect(view.names()).toEqual(["story", "side", "quiet", "A", "draft", "old"]);
  expect([view.unread("story"), view.unread("side"), view.unread("quiet"), view.unread("draft"), view.unread("old")]).toEqual([null, "2", null, "3", null]);
  expect(view.host.querySelector(".thread-row:not(.folder-row) .sidebar-unread"), "a thread's own row shows no count: its icon turns orange instead").toBeNull();
  expect(present(view.named("story")?.querySelector(".sidebar-item.on"))).toBe(true);
  await view.rerender({ thread: "side" });
  expect([view.unread("story"), view.unread("side")], "once another thread is open, home's own count shows").toEqual(["5", null]);
});

test("the open thread shows its unread count while the window is in the background", async () => {
  let focused = true;
  replace(app.restores, document, "hasFocus", () => focused);
  const view = await sidebar({ threads: [HOME, thread("side", { unread: 1 })] });
  expect([view.unread("story"), view.unread("side")]).toEqual([null, "1"]);
  focused = false;
  await acting(() => { dispatchEvent(new Event("blur")); });
  expect([view.unread("story"), view.unread("side")]).toEqual(["5", "1"]);
  focused = true;
  await acting(() => { dispatchEvent(new Event("focus")); });
  expect([view.unread("story"), view.unread("side")]).toEqual([null, "1"]);
});

test("a shut folder keeps its threads with unread messages and the open thread in view, and counts nothing itself", async () => {
  const threads = [HOME, thread("draft", { folder: "A", unread: 3 }), thread("old", { folder: "A", unread: 1 }), thread("read", { folder: "A", unread: 0 }), thread("blank", { folder: "A" })];
  const view = await sidebar({ threads, folders: [{ name: "A" }] });
  await click(view.named("A")?.querySelector("button.folder"));
  expect([view.names(), view.unread("draft"), view.unread("old")]).toEqual([["story", "A", "draft", "old"], "3", "1"]);
  expect([view.named("A")?.querySelector("button.folder")?.textContent, view.badge("A")], "the rows show their counts, so the folder shows none").toEqual(["A", null]);
  await view.rerender({ thread: "blank" });
  expect(view.names()).toEqual(["story", "A", "draft", "old", "blank"]);
  await view.rerender({ thread: "blank", threads: threads.map(({ unread: _unread, ...each }) => each) });
  expect(view.names(), "once read, they go back in").toEqual(["story", "A", "blank"]);
});

test("threads on hold wait in an On hold group at the end of their folder, or of the loose threads, that starts shut, counts them, and still shows the open one", async () => {
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const drawn = await mount(<><Icon name="pause" size={14} /><Icon name="dot" size={14} /></>);
  const [pause, dot] = [...drawn.host.querySelectorAll("svg")].map((svg) => svg.outerHTML);
  await drawn.unmount();
  const threads = [HOME, thread("side", { last_active: "2026-11-04T00:00:00Z" }), thread("stalled", { on_hold: true, last_active: "2026-11-05T00:00:00Z" }), thread("paused", { on_hold: true, folder: "A" }), thread("resting", { on_hold: true, folder: "A" }), thread("draft", { folder: "A" })];
  const view = await sidebar({ threads, folders: [{ name: "A" }], manualOrder: true });
  const item = (name: string) => view.named(name)?.querySelector(".sidebar-item");
  const holds = () => [...view.host.querySelectorAll<HTMLButtonElement>("[role=group][aria-label='On hold'] > .folder-row button.folder")];
  const holdIn = (folder: string) => view.host.querySelector<HTMLButtonElement>(`[role=group][aria-label='${folder}'] > [role=group][aria-label='On hold'] > .folder-row button.folder`);
  const loose = () => view.host.querySelector<HTMLButtonElement>(".sidebar-threads > [role=group][aria-label='On hold'] > .folder-row button.folder");
  expect(view.names()).toEqual(["story", "side", "On hold", "A", "draft", "On hold"]);
  expect(view.host.querySelector("hr"), "threads on hold need no line").toBeNull();
  expect([holds().length, loose()?.textContent, holdIn("Folder A")?.textContent]).toEqual([2, "On hold1(1 thread)", "On hold2(2 threads)"]);
  expect([holdIn("Folder A")?.getAttribute("aria-expanded"), holdIn("Folder A")?.querySelector("svg")?.outerHTML]).toEqual(["false", pause]);

  await click(holdIn("Folder A"));
  expect(view.names(), "opening one group leaves the other shut").toEqual(["story", "side", "On hold", "A", "draft", "On hold", "paused", "resting"]);
  expect([holdIn("Folder A")?.getAttribute("aria-expanded"), holdIn("Folder A")?.querySelector(".sidebar-time")]).toEqual(["true", null]);
  expect(["paused", "resting", "draft"].map((name) => item(name)?.classList.contains("held"))).toEqual([true, true, false]);
  expect([item("paused")?.querySelector(".sidebar-icon")?.innerHTML, item("paused")?.getAttribute("aria-description"), item("draft")?.querySelector(".sidebar-icon")?.innerHTML]).toEqual([pause, "on hold", dot]);
  const moves = async (name: string) => (await view.menu(`Options for ${name}`)).filter((each) => ["Resume", "Move up", "Move down", "Move to folder…"].includes(each.textContent)).map((each) => [each.textContent, each.disabled]);
  expect(await moves("paused"), "a thread on hold moves among the others on hold").toEqual([["Resume", false], ["Move up", true], ["Move down", false], ["Move to folder…", false]]);
  await acting(() => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(await moves("draft"), "and the others ignore it").toEqual([["Move up", true], ["Move down", true], ["Move to folder…", false]]);
  await acting(() => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });

  const since = app.socket().sent.length;
  expect(view.named("paused")?.getAttribute("draggable")).toBe("true");
  expect(await dragOnto(view.named("paused"), "resting"), "dropped on another on hold, it goes just before it").toEqual([true, true]);
  expect(await dragOnto(view.named("paused"), "side"), "a thread not on hold just goes into the folder").toEqual([true, true]);
  expect(await dragOnto(holdIn("Folder A")?.closest(".thread-row"), "stalled"), "so does one dropped on the group").toEqual([true, true]);
  expect(await dragOnto(holdIn("Folder A")?.closest(".thread-row"), ""), "and nothing else").toEqual([false, false]);
  expect(sent(since, "thread_move")).toEqual([{ name: "resting", folder: "A", before: "paused" }, { name: "side", folder: "A" }, { name: "stalled", folder: "A" }]);

  await click(view.named("A")?.querySelector("button.folder"));
  expect(view.names(), "a shut folder hides its group").toEqual(["story", "side", "On hold", "A"]);
  await view.rerender({ thread: "paused" });
  expect(view.names(), "the open thread on hold shows under its shut folder").toEqual(["story", "side", "On hold", "A", "paused"]);
  await click(view.named("A")?.querySelector("button.folder"));
  await click(holdIn("Folder A"));
  expect(view.names(), "and under its shut group").toEqual(["story", "side", "On hold", "A", "draft", "On hold", "paused"]);
  await click(loose());
  expect(view.names()).toEqual(["story", "side", "On hold", "stalled", "A", "draft", "On hold", "paused"]);
  expect([view.named("stalled")?.closest("[role=group]")?.getAttribute("aria-label")]).toEqual(["On hold"]);
});

test("a thread dragged over an On hold group marks it until it leaves or drops, and the group takes nothing else", async () => {
  const { THREAD_DRAG_TYPE } = await import("../../src/browser/sidebar/ThreadRow.tsx");
  const view = await sidebar({ threads: [HOME, thread("side"), thread("paused", { on_hold: true, folder: "A" })], folders: [{ name: "A" }] });
  const group = () => view.host.querySelector("[role=group][aria-label='Folder A'] > [role=group][aria-label='On hold'] > .folder-row");
  const marks = () => group()?.className.split(" ").filter((name) => name.startsWith("drop-"));
  const fire = async (type: string, data: Record<string, string>) => {
    const transfer = new DataTransfer();
    for (const [kind, value] of Object.entries(data)) transfer.setData(kind, value);
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    await acting(() => { group()?.dispatchEvent(event); });
    return { prevented: event.defaultPrevented, effect: transfer.dropEffect, shown: marks() };
  };
  const side = { [THREAD_DRAG_TYPE]: "side" };
  expect(marks()).toEqual([]);
  const before = (await fire("dragover", { "text/plain": "side" })).effect;
  expect(await fire("dragover", side)).toEqual({ prevented: true, effect: "move", shown: ["drop-into"] });
  expect(before, "only a thread is taken").not.toBe("move");
  expect((await fire("dragleave", {})).shown).toEqual([]);
  await fire("dragover", side);
  expect(await fire("drop", side)).toMatchObject({ prevented: true, shown: [] });
});

test("the wakes thread sits below the line, ahead of the archived group, wherever it was filed and however lately it was active, and stays put", async () => {
  const threads = [HOME, thread("side"), thread("wakes", { wakes: true, folder: "A", last_active: "2026-11-09T00:00:00Z" }), thread("draft", { folder: "A" })];
  const view = await sidebar({ threads, folders: [{ name: "A" }] });
  const tail = (count: number) => [...view.host.querySelectorAll(".sidebar-threads > *")].slice(-count).map((each) => each.tagName === "HR" ? "line" : each.getAttribute("aria-label") ?? each.querySelector(".sidebar-name")?.textContent);
  expect(view.names()).toEqual(["story", "side", "A", "draft", "wakes"]);
  expect(tail(3)).toEqual(["Folder A", "line", "wakes"]);
  await click(view.named("A")?.querySelector("button.folder"));
  expect(view.names(), "shutting the folder it was filed in doesn't hide it").toEqual(["story", "side", "A", "wakes"]);
  await view.rerender({ threads: [...threads, thread("gone", { archived: "2026-11-02T00:00:00Z" })] });
  expect(tail(3)).toEqual(["line", "wakes", "Archived"]);
  expect(view.named("wakes")?.getAttribute("draggable")).toBe("false");
  const offered = (await view.menu("Options for wakes")).map((each) => each.textContent);
  expect(offered).toEqual(["Thread settings…", "Fork…", "Mark as read", "Mark for later", "Archive…"]);
});

test("archived threads sit last in a group with the archive icon that starts shut and counts them, shut still shows the open one, and opened lists them latest first", async () => {
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const drawn = async (name: "archive") => {
    const icon = await mount(<Icon name={name} size={14} />);
    const html = icon.host.innerHTML;
    await icon.unmount();
    return html;
  };
  const threads = [HOME, thread("side"), thread("paused", { on_hold: true }), thread("gone", { archived: "2026-11-02T00:00:00Z" }), thread("long-gone", { archived: "2026-11-01T00:00:00Z" })];
  const view = await sidebar({ threads });
  const group = () => view.named("Archived")?.querySelector<HTMLButtonElement>("button.folder");
  const shown = () => [group()?.getAttribute("aria-expanded"), group()?.querySelector("svg")?.outerHTML, view.named("Archived")?.querySelector(".sidebar-time")?.textContent ?? null];
  expect(view.names()).toEqual(["story", "side", "On hold", "Archived"]);
  expect([...view.host.querySelectorAll(".sidebar-threads > *")].at(-1)?.getAttribute("aria-label")).toBe("Archived");
  expect(shown()).toEqual(["false", await drawn("archive"), "2"]);
  expect(group()?.textContent).toBe("Archived2(2 threads)");
  await click(group());
  expect([view.names(), ...shown()]).toEqual([["story", "side", "On hold", "Archived", "gone", "long-gone"], "true", await drawn("archive"), null]);
  await click(group());
  await view.rerender({ thread: "long-gone" });
  expect(view.names()).toEqual(["story", "side", "On hold", "Archived", "long-gone"]);
  await view.rerender({ thread: "long-gone", threads: threads.filter((each) => each.id !== "gone") });
  expect(group()?.textContent).toBe("Archived1(1 thread)");
  await view.rerender({ thread: "long-gone" });
  expect([view.named("long-gone")?.getAttribute("draggable"), view.named("side")?.getAttribute("draggable")], "an archived thread can't be dragged").toEqual(["false", "true"]);
  const offered = (await view.menu("Options for long-gone")).map((item) => item.textContent);
  expect(offered).toEqual(["Unarchive"]);
  const since = app.socket().sent.length;
  await click([...document.body.querySelectorAll<HTMLButtonElement>("[role=menu] [role=menuitem]")].find((item) => item.textContent === "Unarchive"));
  await settle();
  expect(sent(since, "unarchive_thread")).toEqual([{ name: "long-gone" }]);
  await view.rerender({ threads: [HOME, thread("side"), thread("gone", { archived: "2026-11-02T00:00:00Z" })] });
  expect([...view.host.querySelectorAll(".sidebar-threads > *")].slice(-2).map((each) => each.tagName === "HR" ? "line" : each.getAttribute("aria-label")), "archived threads alone get the line too").toEqual(["line", "Archived"]);
  await view.rerender({ threads: [HOME, thread("side")] });
  expect([view.named("Archived"), view.host.querySelector("hr")], "no archived threads and no wakes thread, no group and no line").toEqual([undefined, null]);
});

test("threads marked for later or with unread messages stay in view under a shut folder or a shut On hold group, which counts neither", async () => {
  const marked = "2026-11-27T10:00:00Z";
  const threads = [HOME, thread("side", { folder: "A", later: marked }), thread("near", { folder: "A", unread: 1 }), thread("far", { folder: "A" }),
    thread("paused", { folder: "A", on_hold: true, later: marked }), thread("resting", { folder: "A", on_hold: true, unread: 4 }), thread("asleep", { folder: "A", on_hold: true })];
  const view = await sidebar({ threads, folders: [{ name: "A" }] });
  const hold = () => view.host.querySelector("[role=group][aria-label='Folder A'] > [role=group][aria-label='On hold'] > .folder-row button.folder");
  expect([view.names(), hold()?.textContent], "a shut On hold group keeps them in view").toEqual([["story", "A", "side", "near", "far", "On hold", "paused", "resting"], "On hold3(3 threads)"]);
  await click(view.named("A")?.querySelector("button.folder"));
  expect([view.names(), view.named("A")?.querySelector("button.folder")?.textContent], "so does a shut folder, on hold or not").toEqual([["story", "A", "side", "near", "paused", "resting"], "A"]);
  expect([view.named("paused")?.querySelector(".sidebar-later .sr-only")?.textContent, view.unread("near"), view.unread("resting")], "the rows show their own marks and counts").toEqual(["(marked for later)", "1", "4"]);
  await view.rerender({ threads: threads.map(({ later: _later, unread: _unread, ...each }) => each) });
  expect(view.names(), "cleared, they go back in").toEqual(["story", "A"]);
});

test("the thread opening is marked busy, unless it is already the one shown", async () => {
  const view = await sidebar({ threads: [HOME, thread("side")], opening: { character: "ada", thread: "side" } });
  expect([view.named("side")?.querySelector(".sidebar-item")?.getAttribute("aria-busy"), view.named("story")?.querySelector(".sidebar-item")?.getAttribute("aria-busy")]).toEqual(["true", "false"]);
  expect(present(view.named("side")?.querySelector(".sidebar-item.on")), "the thread opening is shown as the open one").toBe(true);
  await view.rerender({ threads: [HOME, thread("side")], thread: "side", opening: { character: "ada", thread: "side" } });
  expect(view.named("side")?.querySelector(".sidebar-item")?.getAttribute("aria-busy")).toBe("false");
});

test("threads sorted by activity don't offer to move up or down by hand, while a manual order does", async () => {
  const threads = [HOME, thread("side", { position: 1 }), thread("quiet", { position: 2 })];
  const sorted = await sidebar({ threads });
  const move = async (view: Awaited<ReturnType<typeof sidebar>>) => (await view.menu("Options for side")).filter((item) => item.textContent.startsWith("Move ") && !item.textContent.includes("folder")).map((item) => [item.textContent, item.disabled]);
  expect(await move(sorted)).toEqual([]);
  await sorted.unmount();
  const manual = await sidebar({ threads, manualOrder: true });
  expect(await move(manual)).toEqual([["Move up", true], ["Move down", false]]);
});

test("each folder can move above the one before it or below the one after it", async () => {
  const view = await sidebar({ folders: FOLDERS });
  const items = async (name: string) => {
    const shown = (await view.menu(`Options for folder ${name}`)).filter((item) => item.textContent.startsWith("Move folder"));
    return { disabled: shown.map((item) => item.disabled), pick: async (label: string) => { await click(shown.find((item) => item.textContent === label)); await acting(() => Bun.sleep(5)); } };
  };
  const since = app.socket().sent.length;
  const first = await items("A");
  expect(first.disabled).toEqual([true, false]);
  await first.pick("Move folder down");
  const second = await items("B");
  expect(second.disabled).toEqual([false, false]);
  await second.pick("Move folder up");
  expect((await items("C")).disabled, "the next-to-last can still move down").toEqual([false, false]);
  expect((await items("D")).disabled).toEqual([false, true]);
  expect(sent(since, "thread_folder_move")).toEqual([{ name: "A", before: "C" }, { name: "B", before: "A" }]);
});

test("a thread dropped on the list leaves its folder, dropped on a row lands beside it, and dropped on a folder goes into it", async () => {
  const threads = [HOME, thread("side", { position: 1 }), thread("quiet", { position: 2 }), thread("draft", { folder: "A" })];
  const view = await sidebar({ threads, folders: [{ name: "A" }], manualOrder: true });
  const since = app.socket().sent.length;
  expect(await dragOnto(view.host.querySelector(".sidebar-threads"), "draft")).toEqual([true, true]);
  expect(await dragOnto(view.host.querySelector(".sidebar-threads"), ""), "nothing was dragged").toEqual([false, false]);
  await dragOnto(view.named("side"), "draft");
  await dragOnto(view.named("A"), "quiet");
  await dragOnto(view.named("draft"), "side");
  expect(sent(since, "thread_move")).toEqual([{ name: "draft", folder: "" }, { name: "draft", folder: "", before: "side" }, { name: "quiet", folder: "A" }, { name: "side", folder: "A", before: "draft" }]);
});

test("a folder dragged onto another lands before or after it by where it is dropped, a thread still goes into it, and nothing moves when dropped on itself or a thread", async () => {
  const { FOLDER_DRAG_TYPE, THREAD_DRAG_TYPE } = await import("../../src/browser/sidebar/ThreadRow.tsx");
  const view = await sidebar({ folders: FOLDERS, threads: [HOME, thread("side")] });
  const fire = async (target: Element | null | undefined, type: string, data: Record<string, string>, clientY = 0) => {
    const transfer = new DataTransfer();
    for (const [kind, value] of Object.entries(data)) transfer.setData(kind, value);
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { dataTransfer: { value: transfer }, clientY: { value: clientY } });
    await acting(() => { target?.dispatchEvent(event); });
    await acting(() => Bun.sleep(5));
    return { prevented: event.defaultPrevented, dragged: transfer.getData(FOLDER_DRAG_TYPE), shown: view.named("C")?.className.split(" ").filter((name) => name.startsWith("drop-")) };
  };
  const folder = (name: string) => ({ [FOLDER_DRAG_TYPE]: name });
  expect([view.named("A")?.getAttribute("draggable"), (await fire(view.named("A"), "dragstart", {})).dragged]).toEqual(["true", "A"]);
  expect(await fire(view.named("C"), "dragover", folder("A"), 0)).toMatchObject({ prevented: true, shown: ["drop-before"] });
  expect(await fire(view.named("C"), "dragover", folder("A"), 10)).toMatchObject({ prevented: true, shown: ["drop-after"] });
  expect((await fire(view.named("C"), "dragleave", {})).shown).toEqual([]);
  expect(await fire(view.named("C"), "dragover", { [THREAD_DRAG_TYPE]: "side" })).toMatchObject({ prevented: true, shown: ["drop-into"] });
  expect(await fire(view.named("C"), "dragover", { "text/plain": "C" })).toMatchObject({ prevented: false, shown: ["drop-into"] });
  expect((await fire(view.named("side"), "dragover", folder("A"))).prevented, "a thread row takes no folder").toBe(false);
  const since = app.socket().sent.length;
  expect(await fire(view.named("C"), "drop", folder("A"), 0)).toMatchObject({ prevented: true, shown: [] });
  await fire(view.named("C"), "drop", folder("A"), 10);
  await fire(view.named("C"), "drop", folder("D"), 10);
  expect((await fire(view.named("C"), "drop", folder("C"), 10)).prevented, "a folder dropped on itself is taken but stays").toBe(true);
  expect((await fire(view.named("C"), "drop", {})).prevented).toBe(false);
  await fire(view.named("C"), "drop", { [THREAD_DRAG_TYPE]: "side" });
  expect(sent(since, "thread_folder_move")).toEqual([{ name: "A", before: "C" }, { name: "A", before: "D" }, { name: "D" }]);
  expect(sent(since, "thread_move")).toEqual([{ name: "side", folder: "C" }]);
  await view.rerender({ status: "connecting" });
  expect(view.named("A")?.getAttribute("draggable"), "nothing can be dragged until the daemon is ready").toBe("false");
});

test("a new thread is started from the + on the open character's row once the daemon is ready, and nowhere in the list of threads", async () => {
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const plus = await mount(<Icon name="plus" size={16} />);
  const drawn = plus.host.innerHTML;
  await plus.unmount();
  const ready = await sidebar({ characters: [{ name: "ada" }, { name: "bea" }] });
  const rows = [...ready.host.querySelectorAll(".character-row")];
  const offered = rows.map((row) => [row.querySelector(".sidebar-name")?.textContent, [...row.querySelectorAll("button")].some((each) => each.getAttribute("aria-label") === "New thread")]);
  expect(offered, "only the open character has one").toEqual([["ada", true], ["bea", false]]);
  expect(() => button(ready.host.querySelector(".sidebar-threads") ?? ready.host, "New thread")).toThrow("no button named New thread");
  const start = button(ready.host, "New thread");
  expect([start.disabled, start.querySelector("svg")?.outerHTML]).toEqual([false, drawn]);
  const before = threadsStarted;
  await click(start);
  expect(threadsStarted - before).toBe(1);
  await ready.unmount();
  const waiting = await sidebar({ status: "reconnecting" });
  expect(button(waiting.host, "New thread").disabled).toBe(true);
});

test("a thread with a reply on the way shows it, unless it is the open thread, and a shut folder shows one only for a thread it hides", async () => {
  const { conversation } = app.state();
  const quiet = await sidebar({ threads: [HOME, thread("side")] });
  expect(quiet.host.querySelectorAll(".sidebar-replying")).toHaveLength(0);
  await quiet.unmount();
  await acting(() => { void conversation.submit("message", { text: "hello" }).catch(() => undefined); });
  const view = await sidebar({ threads: [HOME, thread("side")] });
  expect(present(view.named("story")?.querySelector(".sidebar-replying")), "the reply is in the open thread").toBe(false);
  await view.rerender({ thread: "side" });
  expect([view.named("story")?.querySelector(".sidebar-replying .sr-only")?.textContent, present(view.named("side")?.querySelector(".sidebar-replying"))]).toEqual(["(replying)", false]);
  const spinning = () => view.names().filter((name) => present(view.named(name ?? "")?.querySelector(".sidebar-replying")));
  await view.rerender({ thread: "side", threads: [thread("story", { folder: "A", later: "2026-11-27T10:00:00Z" }), thread("side")], folders: [{ name: "A" }] });
  await click(view.named("A")?.querySelector("button.folder"));
  expect([view.names(), spinning()], "the marked thread in view shows its own").toEqual([["side", "A", "story"], ["story"]]);
  await view.rerender({ thread: "side", threads: [thread("story", { folder: "A" }), thread("side")], folders: [{ name: "A" }] });
  expect([view.names(), spinning()]).toEqual([["side", "A"], ["A"]]);
});

test("a thread with an unsent message in this tab shows it, unless it is the open thread, and the mark follows the draft", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
  app.restores.push(() => { if (original === undefined) Reflect.deleteProperty(globalThis, "indexedDB"); else Object.defineProperty(globalThis, "indexedDB", original); });
  const { browserDraft } = await import("../../src/browser/drafts.ts");
  await browserDraft(JSON.stringify(["ada", "side"])).save({ text: "half a thought", images: [] });
  await browserDraft(JSON.stringify(["ada", "story"])).save({ text: "and one here", images: [] });
  await browserDraft(JSON.stringify(["ada", "settings"])).save({ text: "", images: [], options: { stream: false } });
  const view = await sidebar({ threads: [HOME, thread("side"), thread("quiet"), thread("settings")] });
  const marked = () => view.names().filter((name) => present(view.named(name ?? "")?.querySelector(".sidebar-draft")));
  expect(marked(), "the open thread's draft is in its message box").toEqual(["side"]);
  await acting(() => browserDraft(JSON.stringify(["ada", "quiet"])).save({ text: "", images: [{ filename: "a.png", mime_type: "image/png", data: "AAAA" }] }));
  await settle();
  expect(marked()).toEqual(["side", "quiet"]);
  await acting(() => browserDraft(JSON.stringify(["ada", "side"])).save({ text: "", images: [] }));
  await settle();
  expect(marked()).toEqual(["quiet"]);
  await view.rerender({ thread: "quiet" });
  expect(marked()).toEqual(["story"]);
  sessionStorage.clear();
  await acting(() => browserDraft(JSON.stringify(["ada", "other"])).save({ text: "x", images: [] }));
  await settle();
  expect(marked(), "another tab's drafts aren't shown").toEqual([]);
});

test("threads in a manual order move above the one before them or below the one after them, and the last can't move down", async () => {
  const view = await sidebar({ threads: [HOME, thread("first", { position: 1 }), thread("middle", { position: 2 }), thread("last", { position: 3 })], manualOrder: true });
  const since = app.socket().sent.length;
  const offered: unknown[] = [];
  for (const [name, label] of [["first", "Move down"], ["middle", "Move up"], ["middle", "Move down"], ["last", "Move up"]] as const) {
    const moves = (await view.menu(`Options for ${name}`)).filter((item) => item.textContent === "Move up" || item.textContent === "Move down");
    offered.push([name, moves.map((item) => item.disabled)]);
    await click(moves.find((item) => item.textContent === label));
    await settle();
  }
  const last = (await view.menu("Options for last")).filter((item) => item.textContent === "Move up" || item.textContent === "Move down");
  expect([...offered, ["last", last.map((item) => item.disabled)]]).toEqual([["first", [true, false]], ["middle", [false, false]], ["middle", [false, false]], ["last", [false, true]], ["last", [false, true]]]);
  expect(sent(since, "thread_move")).toEqual([{ name: "first", before: "last" }, { name: "middle", before: "first" }, { name: "middle" }, { name: "last", before: "middle" }]);
});
