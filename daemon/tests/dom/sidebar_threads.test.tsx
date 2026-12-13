import { expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";

import type { ProjectView, ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { acting, click, mount } from "./dom.ts";
import { replace } from "./daemon.ts";

const app = useApp();
const present = (found: Element | null | undefined): boolean => found !== null && found !== undefined;

const settle = async () => { await acting(() => Bun.sleep(5)); };
const daysAgo = (days: number) => { const at = new Date(); at.setHours(12, 0, 0, 0); at.setDate(at.getDate() - days); return at.toISOString(); };
const thread = (id: string, extra: Partial<ThreadView> = {}): ThreadView => ({ id, created_at: daysAgo(0), compaction: false, home: false, current: false, ...extra });
const project = (id: string, name: string, extra: Partial<ProjectView> = {}): ProjectView => ({ id, name, files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user", history: [], ...extra });
const HOME = thread("story", { home: true, current: true, unread: 5, last_active: daysAgo(0) });

async function sidebar(over: Partial<ChromeSnapshot> = {}, mobile = false) {
  const { Sidebar } = await import("../../src/browser/sidebar/Sidebar.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const { navigate } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { navigate({ view: "chat" }); });
  app.answer((request) => request["name"] === "thread_pin" ? { character: "ada", threads: [HOME], home: "story", current: "story" } : undefined);
  const steps: string[] = [];
  const make = (next: Partial<ChromeSnapshot>): ChromeSnapshot => ({ ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME], projects: [], ...over, ...next });
  const element = (next: Partial<ChromeSnapshot>) => <Sidebar state={make(next)} mobile={mobile} close={() => steps.push("close")} collapse={() => {}} newCharacter={() => {}} newThread={() => {}} newProject={() => steps.push("new project")} openSwitcher={() => {}} openCharacters={() => {}} />;
  const view = await mount(element({}));
  await settle();
  const list = () => view.host.querySelector(".sidebar-list");
  const rows = () => [...(list()?.querySelectorAll(".thread-row") ?? [])];
  const named = (name: string) => rows().find((row) => row.querySelector(".sidebar-name")?.textContent === name);
  const projectRow = (name: string) => [...(list()?.querySelectorAll<HTMLButtonElement>(".project-item") ?? [])].find((row) => row.querySelector(".sidebar-name")?.textContent === name);
  return {
    ...view,
    steps,
    rerender: async (next: Partial<ChromeSnapshot>) => { await view.update(element(next)); await settle(); },
    names: () => rows().map((row) => row.querySelector(".sidebar-name")?.textContent),
    layout: () => [...(list()?.querySelectorAll(".thread-group-name, .thread-row, .project-item, button.system, .sidebar-empty") ?? [])].map((part) =>
      part.matches(".thread-group-name") ? `# ${part.textContent ?? ""}` : part.matches(".sidebar-empty") ? `(${part.textContent ?? ""})` : part.matches(".project-item") ? `▸ ${part.querySelector(".sidebar-name")?.textContent ?? ""}` : part.querySelector(".sidebar-name")?.textContent),
    named,
    projectRow,
    archived: () => list()?.querySelector<HTMLButtonElement>("button.system"),
    activity: () => view.host.querySelector<HTMLButtonElement>(".sidebar-nav .sidebar-nav-item"),
    unread: (name: string) => /^\((\d+) unread/.exec(named(name)?.querySelector(".sidebar-item.unread > .sr-only:last-child")?.textContent ?? "")?.[1] ?? null,
    menu: async (label: string) => {
      await click(view.host.querySelector(`[aria-label='${label}']`));
      return [...document.body.querySelectorAll<HTMLButtonElement>(`[role=menu][aria-label='${label}'] [role=menuitem]`)];
    },
  };
}

const sent = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);
const current = (item: Element | null | undefined) => [item?.classList.contains("on"), item?.getAttribute("aria-current") ?? null];

test("pinned threads lead, then the projects, then the rest by last message under Today, Previous 7 days, Previous 30 days and Older; the open thread counts no unread messages", async () => {
  const view = await sidebar({
    threads: [
      HOME,
      thread("old", { created_at: daysAgo(40) }),
      thread("month", { last_active: daysAgo(20) }),
      thread("side", { unread: 2, last_active: daysAgo(0) }),
      thread("later", { pinned: "2026-11-05T00:00:00Z", unread: 3 }),
      thread("first", { pinned: "2026-11-02T00:00:00Z", project: "stories" }),
      thread("week", { last_active: daysAgo(3) }),
      thread("lighthouse", { project: "stories", unread: 1 }),
      thread("read", { project: "tales", unread: 0 }),
      thread("gone", { archived: "2026-11-02T00:00:00Z" }),
    ],
    projects: [project("stories", "Stories"), project("tales", "Tales"), project("shelved", "Shelved", { archived: "2026-11-03T00:00:00Z" })],
  });
  expect(view.layout()).toEqual(["# Pinned", "first", "later", "# Projects", "▸ Stories", "▸ Tales", "# Today", "story", "side", "# Previous 7 days", "week", "# Previous 30 days", "month", "# Older", "old", "Archived"]);
  const labelled = [...view.host.querySelectorAll(".sidebar-list [role=group][aria-labelledby]")].map((group) => document.getElementById(group.getAttribute("aria-labelledby") ?? "")?.textContent);
  expect(labelled, "each group is named by its heading").toEqual(["Pinned", "Projects", "Today", "Previous 7 days", "Previous 30 days", "Older"]);
  expect([view.unread("story"), view.unread("side"), view.unread("later"), view.unread("old")]).toEqual([null, "2", "3", null]);
  expect([view.projectRow("Stories")?.classList.contains("unread"), view.projectRow("Stories")?.querySelector(".sr-only")?.textContent, view.projectRow("Tales")?.classList.contains("unread")], "a project carries a dot while one of its threads has unread messages").toEqual([true, "(unread messages)", false]);
  expect(present(view.named("story")?.querySelector(".sidebar-item.on"))).toBe(true);
  await view.rerender({ thread: "side" });
  expect([view.unread("story"), view.unread("side")], "once another thread is open, home's own count shows").toEqual(["5", null]);
});

test("with nothing but home the list says there are no projects, and with nothing at all no other threads", async () => {
  const view = await sidebar({ threads: [] });
  expect(view.layout()).toEqual(["# Projects", "(No projects yet.)", "(No other threads yet.)"]);
  await view.rerender({ threads: [HOME] });
  expect(view.layout()).toEqual(["# Projects", "(No projects yet.)", "# Today", "story"]);
});

test("a quiet wake has a row only while it is open", async () => {
  const woke = { alarm: 1, note: "Trim the lamp.", at: daysAgo(0) };
  const view = await sidebar({ threads: [HOME, thread("lamp", { quiet: true, wake: woke, last_active: daysAgo(0) })] });
  expect(view.names()).toEqual(["story"]);
  await view.rerender({ thread: "lamp" });
  expect(view.names()).toEqual(["story", "lamp"]);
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

test("a project's row opens its page, and is the place shown there, on the new-thread page for it and while one of its threads is open, and the plus asks for a new project", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  const view = await sidebar({ threads: [HOME, thread("lighthouse", { project: "stories" })], projects: [project("stories", "Stories"), project("tales", "Tales")] });
  expect([current(view.projectRow("Stories")), view.projectRow("Stories")?.querySelector("svg")?.getAttribute("width")]).toEqual([[false, null], "14"]);
  await click(view.projectRow("Stories"));
  expect([location.hash, current(view.projectRow("Stories")), current(view.projectRow("Tales")), current(view.named("story")?.querySelector(".sidebar-item"))], "no thread is marked as shown on a project's page").toEqual(["#project/stories", [true, "page"], [false, null], [false, null]]);
  await acting(() => { navigate({ view: "new", project: "tales" }); });
  expect([current(view.projectRow("Stories")), current(view.projectRow("Tales"))]).toEqual([[false, null], [true, "page"]]);
  await acting(() => { navigate({ view: "new" }); });
  expect(current(view.projectRow("Tales"))).toEqual([false, null]);
  await acting(() => { navigate({ view: "chat" }); });
  await view.rerender({ thread: "lighthouse" });
  expect(current(view.projectRow("Stories")), "a thread in the project is part of it").toEqual([true, "page"]);
  await acting(() => { navigate({ view: "settings", page: "usage" }); });
  expect(current(view.projectRow("Stories"))).toEqual([false, null]);
  await click(view.host.querySelector("[aria-label='New project']"));
  expect(view.steps).toEqual(["new project"]);
  await view.rerender({ status: "connecting" });
  expect([view.projectRow("Stories")?.disabled, view.host.querySelector<HTMLButtonElement>("[aria-label='New project']")?.disabled]).toEqual([true, true]);
  await view.unmount();

  const phone = await sidebar({ projects: [project("stories", "Stories")] }, true);
  await click(phone.projectRow("Stories"));
  await click(phone.host.querySelector("[aria-label='New project']"));
  expect([location.hash, phone.steps]).toEqual(["#project/stories", ["close", "close", "new project"]]);
});

test("Archived counts the archived threads and projects together, opens its page, and is left out when nothing is archived", async () => {
  const view = await sidebar({ threads: [HOME, thread("gone", { archived: "2026-11-02T00:00:00Z" })] });
  expect([view.archived()?.querySelector(".sidebar-count")?.textContent, view.archived()?.querySelector(".sr-only")?.textContent, current(view.archived())]).toEqual(["1", "(1 archived)", [false, null]]);
  await click(view.archived());
  expect([location.hash, current(view.archived())]).toEqual(["#archived", [true, "page"]]);
  await view.rerender({ projects: [project("old", "Old", { archived: "2026-11-03T00:00:00Z" }), project("older", "Older", { archived: "2026-11-01T00:00:00Z" })] });
  expect([view.archived()?.querySelector(".sidebar-count")?.textContent, view.archived()?.querySelector(".sr-only")?.textContent]).toEqual(["3", "(3 archived)"]);
  await view.rerender({ threads: [HOME], projects: [] });
  expect(view.archived()).toBeNull();
});

test("the sidebar's own icons: Activity, a new project's plus and Archived", async () => {
  const { iconsIn } = await import("./icons.tsx");
  const view = await sidebar({ threads: [HOME, thread("gone", { archived: "2026-11-02T00:00:00Z" })], projects: [project("stories", "Stories")] });
  expect([await iconsIn(view.activity() ?? document.createElement("i")), await iconsIn(view.host.querySelector("[aria-label='New project']") ?? document.createElement("i")), await iconsIn(view.archived() ?? document.createElement("i"))]).toEqual([["activity 16"], ["plus 14"], ["archive 14"]]);
});

test("the Activity entry sits above the threads, opens its page where it is the place shown, closes the drawer on a phone, and isn't there without a character", async () => {
  const view = await sidebar({ threads: [HOME, thread("side")] });
  const nav = view.host.querySelector(".sidebar-nav");
  expect([nav?.getAttribute("aria-label"), nav?.nextElementSibling?.className, view.activity()?.textContent, view.activity()?.getAttribute("title"), current(view.activity())]).toEqual([
    "Sections", "sidebar-list", "Activity", "Everything the character did on its own, and its alarms", [false, null],
  ]);
  await click(view.activity());
  expect([location.hash, current(view.activity()), view.steps, current(view.named("story")?.querySelector(".sidebar-item"))]).toEqual(["#activity", [true, "page"], [], [false, null]]);
  await view.unmount();
  const phone = await sidebar({}, true);
  await click(phone.activity());
  expect([location.hash, phone.steps]).toEqual(["#activity", ["close"]]);
  await phone.unmount();
  const nobody = await sidebar({ character: null, thread: null, threads: [] });
  expect([nobody.activity(), nobody.host.querySelector(".sidebar-nav")]).toEqual([null, null]);
});

test("a thread's menu pins it or unpins it, and asks for the rename, move and archive dialogs", async () => {
  const { THREAD_DIALOG_EVENT } = await import("../../src/browser/app/intents.ts");
  const asked: unknown[] = [];
  const listen = (event: Event) => { asked.push((event as CustomEvent).detail); };
  addEventListener(THREAD_DIALOG_EVENT, listen);
  app.restores.push(() => { removeEventListener(THREAD_DIALOG_EVENT, listen); });
  const view = await sidebar({ threads: [HOME, thread("side"), thread("kept", { pinned: "2026-11-02T00:00:00Z" })] });
  const choose = async (name: string, label: string) => { await click((await view.menu(`Options for ${name}`)).find((item) => item.textContent === label)); await settle(); };
  expect((await view.menu("Options for side")).map((item) => [item.textContent, item.classList.contains("danger")])).toEqual([["Pin", false], ["Rename", false], ["Move to project…", false], ["Archive", true]]);
  const since = app.socket().sent.length;
  await choose("side", "Pin");
  await choose("kept", "Unpin");
  expect(sent(since, "thread_pin")).toEqual([{ name: "side", pinned: true }, { name: "kept", pinned: false }]);
  await choose("side", "Rename");
  await choose("side", "Move to project…");
  await choose("side", "Archive");
  expect(asked).toEqual([{ kind: "rename", thread: "side" }, { kind: "move", thread: "side" }, { kind: "archive", thread: "side" }]);
});

test("the thread opening is marked busy, unless it is already the one shown", async () => {
  const view = await sidebar({ threads: [HOME, thread("side")], opening: { character: "ada", thread: "side" } });
  expect([view.named("side")?.querySelector(".sidebar-item")?.getAttribute("aria-busy"), view.named("story")?.querySelector(".sidebar-item")?.getAttribute("aria-busy")]).toEqual(["true", "false"]);
  expect(present(view.named("side")?.querySelector(".sidebar-item.on")), "the thread opening is shown as the open one").toBe(true);
  await view.rerender({ threads: [HOME, thread("side")], thread: "side", opening: { character: "ada", thread: "side" } });
  expect(view.named("side")?.querySelector(".sidebar-item")?.getAttribute("aria-busy")).toBe("false");
});

test("a thread with a reply on the way shows it, unless it is the open thread", async () => {
  const { conversation } = app.state();
  const quiet = await sidebar({ threads: [HOME, thread("side")] });
  expect(quiet.host.querySelectorAll(".sidebar-replying")).toHaveLength(0);
  await quiet.unmount();
  await acting(() => { void conversation.submit("message", { text: "hello" }).catch(() => undefined); });
  const view = await sidebar({ threads: [HOME, thread("side")] });
  expect(present(view.named("story")?.querySelector(".sidebar-replying")), "the reply is in the open thread").toBe(false);
  await view.rerender({ thread: "side" });
  expect([view.named("story")?.querySelector(".sidebar-replying .sr-only")?.textContent, present(view.named("side")?.querySelector(".sidebar-replying"))]).toEqual(["(replying)", false]);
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
