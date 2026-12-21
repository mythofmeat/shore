import { expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";

import type { ProjectView, ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { acting, click, mount, useStorableFiles } from "./dom.ts";
import { keptSettings, replace } from "./daemon.ts";

const app = useApp();
useStorableFiles();
const present = (found: Element | null | undefined): boolean => found !== null && found !== undefined;

const settle = async () => { await acting(() => Bun.sleep(5)); };
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60_000 - 1000).toISOString();
const daysAgo = (days: number) => hoursAgo(days * 24);
const LONG_AGO = daysAgo(90);
const thread = (id: string, extra: Partial<ThreadView> = {}): ThreadView => ({ id, created_at: LONG_AGO, current: false, ...extra });
const project = (id: string, name: string, extra: Partial<ProjectView> = {}): ProjectView => ({ id, name, files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user", history: [], ...extra });
const HOME = thread("story", { current: true, unread: 5, last_active: hoursAgo(0) });
const BY_PROJECT = "shore.sidebar.by-project";
const COLLAPSED = ["shore.sidebar.waiting-collapsed", "shore.sidebar.recent-collapsed"];
const unfoldAfter = () => { app.restores.push(() => { for (const key of COLLAPSED) { localStorage.removeItem(key); Reflect.deleteProperty(keptSettings.values, key); } }); };

async function sidebar(over: Partial<ChromeSnapshot> = {}, mobile = false) {
  const { Sidebar } = await import("../../src/browser/sidebar/Sidebar.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const { navigate, replaceRoute } = await import("../../src/browser/app/route.ts");
  replaceRoute({ view: "chat" });
  app.restores.push(() => { navigate({ view: "chat" }); });
  app.answer((request) => request["name"] === "thread_pin" ? { character: "ada", threads: [HOME], current: "story" } : undefined);
  const steps: string[] = [];
  const make = (next: Partial<ChromeSnapshot>): ChromeSnapshot => ({ ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME], projects: [], ...over, ...next });
  const element = (next: Partial<ChromeSnapshot>) => <Sidebar state={make(next)} mobile={mobile} close={() => steps.push("close")} collapse={() => {}} newCharacter={() => {}} newThread={() => {}} newProject={() => steps.push("new project")} openSwitcher={() => {}} openCharacters={() => {}} />;
  const view = await mount(element({}));
  await settle();
  const list = () => view.host.querySelector(".sidebar-list");
  const nameOf = (part: Element | null | undefined) => part?.querySelector(".sidebar-name")?.textContent ?? "";
  const rows = () => [...(list()?.querySelectorAll(".thread-row") ?? [])];
  const named = (name: string) => rows().find((row) => nameOf(row) === name);
  const projectRow = (name: string) => [...(list()?.querySelectorAll<HTMLButtonElement>(".project-item") ?? [])].find((row) => nameOf(row) === name);
  return {
    ...view,
    steps,
    rerender: async (next: Partial<ChromeSnapshot>) => { await view.update(element(next)); await settle(); },
    names: () => rows().map(nameOf),
    layout: () => [...(list()?.querySelectorAll(".thread-group-name, .thread-row, .project-item, button.system, .sidebar-empty") ?? [])].map((part) =>
      part.matches(".thread-group-name") ? `# ${part.textContent ?? ""}` : part.matches(".sidebar-empty") ? `(${part.textContent ?? ""})`
        : part.matches(".project-item") ? `▸ ${nameOf(part)}` : `${part.closest(".project-threads") === null ? "" : "  "}${nameOf(part)}`),
    details: () => [...(list()?.querySelectorAll(".thread-row, .project-row") ?? [])].map((item) => [nameOf(item), item.querySelector(".row-detail")?.textContent ?? null, item.querySelector(".row-time")?.textContent ?? null]),
    heading: (name: string) => [...(list()?.querySelectorAll<HTMLButtonElement>(".thread-group-toggle") ?? [])].find((toggle) => toggle.textContent === name),
    named,
    projectRow,
    archived: () => [...(list()?.querySelectorAll<HTMLButtonElement>("button.system:has(.sidebar-count)") ?? [])].find((item) => nameOf(item) === "Archived"),
    hidden: () => [...(list()?.querySelectorAll<HTMLButtonElement>("button.system:has(.sidebar-count)") ?? [])].find((item) => nameOf(item) === "Hidden"),
    nav: (name: string) => [...view.host.querySelectorAll<HTMLButtonElement>(".sidebar-nav .sidebar-nav-item")].find((item) => nameOf(item) === name),
    unread: (name: string) => /\((\d+) unread/.exec(named(name)?.querySelector(".sidebar-item")?.textContent ?? "")?.[1] ?? null,
    spinning: () => [...view.host.querySelectorAll(".sidebar-item:has(.spinner)")].map(nameOf),
    menu: async (label: string) => {
      await click(view.host.querySelector(`[aria-label='${label}']`));
      return [...document.body.querySelectorAll<HTMLButtonElement>(`[role=menu][aria-label='${label}'] [role=menuitem]`)];
    },
  };
}

async function byProject(over: Partial<ChromeSnapshot> = {}, mobile = false) {
  localStorage.setItem(BY_PROJECT, "true");
  app.restores.push(() => { localStorage.removeItem(BY_PROJECT); });
  return await sidebar(over, mobile);
}

const sent = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);
const current = (item: Element | null | undefined) => [item?.classList.contains("on"), item?.getAttribute("aria-current") ?? null];
const work = (id: string | null, kind: "message" | "wake" | "compaction" = "message", character = "ada") => ({ kind, character, thread: id, started_at: hoursAgo(0), running_secs: 0 });
const pinProject = (id: string) => {
  const { pinnedProjects } = app.state();
  pinnedProjects.set("ada", id, true);
  app.restores.push(() => { pinnedProjects.set("ada", id, false); });
};

test("the pinned projects and threads lead the list, then what else waits for the user, then the rest by last message, each in it once with its age, and with its project under its name if it is in one", async () => {
  pinProject("tales");
  pinProject("shelved");
  const view = await sidebar({
    threads: [
      HOME,
      thread("old"),
      thread("month", { last_active: daysAgo(20) }),
      thread("side", { unread: 2, last_active: hoursAgo(2) }),
      thread("later", { pinned: "2026-11-05T00:00:00Z", last_active: daysAgo(2) }),
      thread("first", { pinned: "2026-11-02T00:00:00Z", project: "stories", last_active: daysAgo(3) }),
      thread("told", { label: "The lamp", project: "stories", waiting: true, pinned: "2026-11-01T00:00:00Z", last_active: hoursAgo(1) }),
      thread("asked", { project: "stories", waiting: true, last_active: hoursAgo(1) }),
      thread("lighthouse", { project: "stories", last_active: hoursAgo(5) }),
      thread("knots", { label: "Knots", project: "knots", last_active: hoursAgo(6) }),
      thread("read", { project: "tales", last_active: daysAgo(4) }),
      thread("lamp", { project: "tales", quiet: true }),
      thread("wick", { project: "tales", quiet: true }),
      thread("gone", { archived: "2026-11-02T00:00:00Z" }),
    ],
    projects: [project("stories", "Stories"), project("tales", "Tales"), project("knots", "knots"), project("shelved", "Shelved", { archived: "2026-11-03T00:00:00Z" })],
  });
  expect(view.layout()).toEqual(["# Pinned", "▸ Tales", "The lamp", "first", "later", "# Waiting for you", "asked", "side", "# Recent", "story", "lighthouse", "Knots", "read", "month", "old", "Archived"]);
  expect(view.details(), "an archived project that was pinned is left out").toEqual([
    ["Tales", "Project · 1 thread", null], ["The lamp", "In Stories", "1h"], ["first", "In Stories", "3d"], ["later", null, "2d"],
    ["asked", "In Stories", "1h"], ["side", null, "2h"],
    ["story", null, "now"], ["lighthouse", "In Stories", "5h"], ["Knots", "In knots", "6h"], ["read", "In Tales", "4d"], ["month", null, "2w"], ["old", null, "empty"],
  ]);
  expect([present(view.named("The lamp")?.querySelector(".waiting-ring")), present(view.named("asked")?.querySelector(".waiting-ring"))], "a pinned thread that waits stays with the pinned, with the ring that says so").toEqual([true, false]);
  const list = view.host.querySelector(".sidebar-list");
  const groups = [...(list?.querySelectorAll("[role=group][aria-labelledby]") ?? [])].map((group) => document.getElementById(group.getAttribute("aria-labelledby") ?? "")?.textContent);
  expect([list?.tagName, list?.getAttribute("aria-label"), groups, [...(list?.querySelectorAll(".group-count") ?? [])].map((count) => count.textContent)], "each group is named by its heading, and only what waits is counted").toEqual(["NAV", "ada threads", ["Pinned", "Waiting for you", "Recent"], ["2"]]);
  expect([view.unread("story"), view.unread("side"), view.unread("later")]).toEqual([null, "2", null]);
  expect([present(view.named("story")?.querySelector(".sidebar-item.on")), view.named("side")?.querySelector(".sidebar-item")?.getAttribute("title")?.split("\n")[0], view.named("lighthouse")?.querySelector(".sidebar-item")?.getAttribute("title")?.split("\n").slice(0, 2)]).toEqual([true, "side", ["lighthouse", "In Stories"]]);
  await view.rerender({ thread: "side" });
  expect([view.unread("story"), view.unread("side"), view.layout().slice(5, 8)], "once another thread is open, home's own count shows and it waits with the rest").toEqual(["5", null, ["# Waiting for you", "story", "asked"]]);
});

test("Waiting for you and Recent fold away under their headings, each on its own and kept, with how many are in it, what is unread and what is being written on the heading, and Pinned doesn't", async () => {
  unfoldAfter();
  const over = { threads: [HOME, thread("kept", { pinned: "2026-11-02T00:00:00Z" }), thread("asked", { unread: 2, last_active: hoursAgo(1) }), thread("told", { waiting: true, last_active: hoursAgo(2) }), thread("old")] };
  const view = await sidebar(over);
  const says = (name: string) => {
    const label = view.heading(name)?.closest(".side-label");
    return [view.heading(name)?.getAttribute("aria-expanded"), label?.querySelector(".group-count")?.textContent ?? null, [...(label?.querySelectorAll(".sr-only") ?? [])].map((each) => each.textContent)];
  };
  const kept = () => COLLAPSED.map((key) => localStorage.getItem(key));
  expect([view.layout(), says("Waiting for you"), says("Recent"), present(view.heading("Pinned"))]).toEqual([
    ["# Pinned", "kept", "# Waiting for you", "asked", "told", "# Recent", "story", "old"], ["true", "2", []], ["true", null, []], false,
  ]);
  await click(view.heading("Waiting for you"));
  expect([view.layout(), says("Waiting for you"), kept()[0]]).toEqual([["# Pinned", "kept", "# Waiting for you", "# Recent", "story", "old"], ["false", "2", ["(2 unread messages)"]], "true"]);
  await click(view.heading("Recent"));
  expect([view.layout(), says("Recent"), kept()]).toEqual([["# Pinned", "kept", "# Waiting for you", "# Recent"], ["false", "2", []], ["true", "true"]]);
  await view.rerender({ running: [work("old"), work("told", "compaction")] });
  expect([says("Waiting for you")[2], says("Recent")[2]]).toEqual([["(compacting)", "(2 unread messages)"], ["(replying)"]]);
  await view.unmount();
  const again = await sidebar(over);
  expect(again.layout(), "both are still folded when the page is opened again").toEqual(["# Pinned", "kept", "# Waiting for you", "# Recent"]);
  await click(again.heading("Recent"));
  expect([again.layout(), kept()]).toEqual([["# Pinned", "kept", "# Waiting for you", "# Recent", "story", "old"], ["true", "false"]]);
  await again.rerender({ threads: [HOME] });
  expect(again.layout(), "with nothing waiting its heading goes").toEqual(["# Recent", "story"]);
});

test("a thread that waits is done with a click on its tick, opens with a click on its row, and keeps waiting while it is open, until nothing waits and the section goes", async () => {
  const threads = [HOME, thread("road", { label: "The road", project: "cyrodiil", waiting: true, last_active: hoursAgo(2) }), thread("asked", { unread: 2, last_active: hoursAgo(1) })];
  const view = await sidebar({ threads, projects: [project("cyrodiil", "Cyrodiil")] });
  const marks = () => view.names().slice(0, 2).map((name) => [name, present(view.named(name)?.querySelector(".unread-dot")), present(view.named(name)?.querySelector(".waiting-ring")), present(view.named(name)?.querySelector(".thread-more"))]);
  expect(marks(), "the section says that they wait, so only the unread one is marked, and the tick takes the place of the options").toEqual([["asked", true, false, false], ["The road", false, false, false]]);
  app.answer((request) => request["name"] === "mark_thread_read" ? { character: "ada", thread: "road", unread: 0 } : request["name"] === "switch_thread" ? { character: "ada", thread: "asked", changed: true } : undefined);
  const before = app.socket().sent.length;
  await click(view.host.querySelector("[aria-label='Done with The road']"));
  expect(sent(before, "mark_thread_read")).toEqual([{ name: "road", done: true }]);
  await click(view.named("asked")?.querySelector(".sidebar-item"));
  expect(sent(before, "switch_thread")).toEqual([{ name: "asked", resync: true }]);
  await acting(() => { view.named("The road")?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  const items = [...document.body.querySelectorAll("[role=menu][aria-label='Options for The road'] [role=menuitem]")];
  expect(items.map((item) => item.textContent)).toEqual(["Done", "Edit thread…", "Pin", "Move to project…", "Hide from sidebar", "Archive…"]);
  await click(items[0]);
  expect(sent(before, "mark_thread_read")).toEqual([{ name: "road", done: true }, { name: "road", done: true }]);
  await view.rerender({ threads: threads.slice(0, 2), thread: "road" });
  expect([view.layout(), current(view.named("The road")?.querySelector(".sidebar-item"))], "opening a thread the character started leaves it waiting").toEqual([["# Waiting for you", "story", "The road"], [true, "page"]]);
  await view.rerender({ threads: [HOME], thread: "story" });
  expect(view.layout()).toEqual(["# Recent", "story"]);
  await view.rerender({ threads, status: "connecting" });
  expect(view.host.querySelector<HTMLButtonElement>("[aria-label='Done with The road']")?.disabled).toBe(true);
});

test("a pinned project's row opens its page, says when something in it is being written, and has a menu that starts a thread in it, edits it, unpins it, moves it to a folder or archives it", async () => {
  pinProject("stories");
  const stories = project("stories", "Stories");
  const view = await sidebar({ threads: [HOME, thread("lighthouse", { project: "stories" }), thread("lamp", { project: "stories", quiet: true })], projects: [stories, project("tales", "Tales", { folder: "rp" })], running: [work("lamp", "wake")] });
  const row = () => view.projectRow("Stories");
  const items = async () => (await view.menu("Options for Stories")).map((item) => [item.textContent, item.disabled, item.classList.contains("danger")]);
  const choose = async (label: string) => { await click((await view.menu("Options for Stories")).find((item) => item.textContent === label)); await settle(); };
  const dialog = () => document.querySelector("dialog h2")?.textContent;
  expect([view.spinning(), present(row()?.closest(".menu-row")?.querySelector(".project-toggle"))]).toEqual([["Activity", "Stories"], false]);
  await click(row());
  expect([location.hash, current(row()), current(view.nav("Projects")), current(view.named("story")?.querySelector(".sidebar-item"))], "the row is the place shown, so Projects isn't").toEqual(["#project/stories", [true, "page"], [false, null], [false, null]]);
  expect(await items()).toEqual([["New thread", false, false], ["Edit project…", false, false], ["Unpin", false, false], ["Move to folder…", false, false], ["Archive…", false, true]]);
  await choose("New thread");
  expect(location.hash).toBe("#new/stories");
  await choose("Edit project…");
  expect(dialog()).toBe("Edit Stories");
  await acting(() => { document.querySelector("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true })); });
  await choose("Move to folder…");
  expect([dialog(), [...document.querySelectorAll("dialog datalist option")].map((option) => option.getAttribute("value"))]).toEqual(["Move Stories", ["rp"]]);
  await acting(() => { document.querySelector("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true })); });
  await choose("Archive…");
  expect(dialog()).toBe("Archive Stories?");
  await acting(() => { document.querySelector("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true })); });
  expect(dialog()).toBeUndefined();
  await view.rerender({ status: "connecting" });
  expect([row()?.disabled, await items()], "only pinning works without the daemon").toEqual([true, [["New thread", true, false], ["Edit project…", true, false], ["Unpin", false, false], ["Move to folder…", true, false], ["Archive…", true, true]]]);
  await choose("Unpin");
  expect([view.layout().includes("▸ Stories"), app.state().pinnedProjects.of("ada")]).toEqual([false, []]);
});

test("of two pinned projects only the one whose page is open is the place shown", async () => {
  pinProject("stories");
  pinProject("tales");
  const { navigate } = await import("../../src/browser/app/route.ts");
  const view = await sidebar({ projects: [project("stories", "Stories"), project("tales", "Tales")] });
  await acting(() => { navigate({ view: "project", id: "tales" }); });
  expect(["Stories", "Tales"].map((name) => current(view.projectRow(name)))).toEqual([[false, null], [true, "page"]]);
});

test("by project, a right click on a project's row opens its menu, which marks the row while it is open, and the row of those in no project has none", async () => {
  const view = await byProject({ threads: [HOME, thread("lighthouse", { project: "stories" }), thread("keeper", { project: "stories" })], projects: [project("stories", "Stories")] });
  const row = (name: string) => view.projectRow(name)?.closest(".menu-row");
  const open = () => [row("Stories")?.classList.contains("menu-open"), view.host.querySelector("[aria-label='Options for Stories'][aria-haspopup]")?.getAttribute("aria-expanded"), document.body.querySelectorAll("[role=menu]").length];
  const pressed = async (name: string) => { await acting(() => { row(name)?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); }); };
  expect(open()).toEqual([false, "false", 0]);
  await pressed("No project");
  expect(open()).toEqual([false, "false", 0]);
  await pressed("Stories");
  expect([open(), document.body.querySelectorAll("[role=menu][aria-label='Options for Stories'] [role=menuitem]").length]).toEqual([[true, "true", 1], 5]);
});

test("by project, a pinned project's pin ends its row, unless the count of its threads does", async () => {
  const { collapsedProjects } = app.state();
  app.restores.push(() => { collapsedProjects.set("ada", "stories", false); });
  for (const id of ["stories", "shelf"]) pinProject(id);
  const view = await byProject({ threads: [HOME, thread("lighthouse", { project: "stories", waiting: true }), thread("keeper", { project: "stories" })], projects: [project("stories", "Stories"), project("shelf", "Shelf")] });
  const ends = (name: string) => [...(view.projectRow(name)?.querySelectorAll(".row-end") ?? [])].map((each) => each.textContent === "" ? "pin" : each.textContent);
  expect([ends("Stories"), ends("Shelf")]).toEqual([["pin"], ["0 threads"]]);
  await click(view.nav("Waiting for you"));
  expect([view.layout(), ends("Stories")], "with only one of its threads shown too").toEqual([["# Projects", "▸ Stories", "  lighthouse"], ["pin"]]);
  await click(view.nav("Waiting for you (show all)"));
  await acting(() => { collapsedProjects.set("ada", "stories", true); });
  expect(ends("Stories")).toEqual(["2 threads"]);
});

test("Projects and Activity sit above the threads; Projects is the place shown on its page and stands for a project's page, and Archived stands for an archived one's", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  const projects = [project("stories", "Stories"), project("old", "Old", { archived: "2026-11-03T00:00:00Z" })];
  const view = await sidebar({ projects });
  const nav = view.host.querySelector(".sidebar-nav");
  const shown = () => [view.nav("Projects"), view.nav("Activity"), view.archived()].map(current);
  expect([nav?.getAttribute("aria-label"), nav?.nextElementSibling?.className, [...(nav?.children ?? [])].map((item) => [item.textContent, item.getAttribute("title")]), shown()]).toEqual([
    "Sections", "sidebar-list", [["Projects", null], ["Activity", "Autonomous wakes and scheduled reminders"]], [[false, null], [false, null], [false, null]],
  ]);
  await click(view.nav("Projects"));
  expect([location.hash, shown(), view.steps]).toEqual(["#projects", [[true, "page"], [false, null], [false, null]], []]);
  await acting(() => { navigate({ view: "project", id: "stories" }); });
  expect(shown()).toEqual([[true, "true"], [false, null], [false, null]]);
  await acting(() => { navigate({ view: "project", id: "old" }); });
  expect(shown()).toEqual([[false, null], [false, null], [true, "true"]]);
  await click(view.nav("Activity"));
  expect([location.hash, shown(), current(view.named("story")?.querySelector(".sidebar-item"))]).toEqual(["#activity", [[false, null], [true, "page"], [false, null]], [false, null]]);
  await view.unmount();
  const phone = await sidebar({ projects }, true);
  await click(phone.nav("Activity"));
  await click(phone.nav("Projects"));
  await click(phone.archived());
  expect([location.hash, phone.steps], "each closes the drawer on a phone").toEqual(["#archived", ["close", "close", "close"]]);
  await phone.unmount();
  const nobody = await sidebar({ character: null, thread: null, threads: [] });
  expect(nobody.host.querySelector(".sidebar-nav") === null).toBe(true);
});

test("Group by project in the sidebar's view menu puts each thread under its project, which is kept until it is unticked", async () => {
  app.restores.push(() => { localStorage.removeItem(BY_PROJECT); });
  const over = {
    threads: [HOME, thread("lighthouse", { project: "stories", last_active: daysAgo(3) }), thread("kept", { project: "stories", pinned: "2026-11-02T00:00:00Z", last_active: daysAgo(4) }), thread("bean", { project: "recipes", last_active: daysAgo(1) })],
    projects: [project("stories", "Stories"), project("recipes", "Recipes"), project("empty", "Empty")],
  };
  const flat = ["# Pinned", "kept", "# Recent", "story", "bean", "lighthouse"];
  const grouped = ["# Projects", "▸ No project", "  story", "Recipes", "▸ Stories", "  lighthouse", "  kept", "1 more, nothing to open"];
  const tick = async (host: HTMLElement) => {
    await click(host.querySelector("[aria-label='Sidebar view']"));
    const item = host.querySelector<HTMLButtonElement>("[role=menu][aria-label='Sidebar view'] [role=menuitemcheckbox]");
    const was = [item?.textContent, item?.getAttribute("aria-checked")];
    await click(item);
    return was;
  };
  const view = await sidebar(over);
  expect([view.layout(), app.state().groupsByProject()]).toEqual([flat, false]);
  expect(await tick(view.host)).toEqual(["Group by project", "false"]);
  expect([view.layout(), app.state().groupsByProject()]).toEqual([grouped, true]);
  await view.unmount();
  const again = await sidebar(over);
  expect(again.layout(), "it is remembered").toEqual(grouped);
  expect(await tick(again.host)).toEqual(["Group by project", "true"]);
  expect([again.layout(), app.state().groupsByProject()]).toEqual([flat, false]);
  await again.rerender({ character: null, thread: null, threads: [], projects: [] });
  expect(again.host.querySelector("[aria-label='Sidebar view']") === null, "with no character there is nothing to view").toBe(true);
});

test("by project, the groups with something waiting lead, then the pinned projects, then the rest by last message; a project with one thread is one row, and the last row says how many have nothing to open", async () => {
  pinProject("shelf");
  const projects = [project("stories", "Stories"), project("tales", "Tales"), project("shelf", "Shelf"), project("recipes", "Recipes"), project("idle", "Idle")];
  const threads = [
    HOME, thread("side", { last_active: hoursAgo(3) }),
    thread("lighthouse", { project: "stories", last_active: hoursAgo(1) }), thread("keeper", { project: "stories", last_active: hoursAgo(2) }),
    thread("told", { project: "tales", waiting: true, last_active: daysAgo(2) }), thread("read", { project: "tales", unread: 3, last_active: daysAgo(1) }),
    thread("bean", { label: "A pot of beans", project: "recipes", last_active: daysAgo(3) }),
    thread("gone", { archived: "2026-11-02T00:00:00Z" }),
  ];
  const view = await byProject({ threads, projects });
  expect(view.layout()).toEqual(["# Projects", "▸ Tales", "  read", "  told", "▸ Shelf", "▸ No project", "  story", "  side", "▸ Stories", "  lighthouse", "  keeper", "Recipes", "1 more, nothing to open", "Archived"]);
  const end = (row: Element | null | undefined) => [row?.querySelector(".row-time")?.textContent ?? null, row?.querySelectorAll(".sidebar-icon").length];
  expect([end(view.projectRow("Tales")), end(view.projectRow("Shelf")), end(view.named("Recipes")), end(view.named("read"))], "a row's own icon and then its pin; an open project leaves its count out").toEqual([[null, 1], ["0 threads", 2], ["3d", 1], ["1d", 0]]);
  expect([present(view.named("read")?.querySelector(".unread-dot")), present(view.named("told")?.querySelector(".waiting-ring")), view.named("told")?.querySelector(".sidebar-item > .sr-only")?.textContent]).toEqual([true, true, "(waiting for you)"]);
  expect([...view.host.querySelectorAll(".project-threads")].map((each) => each.getAttribute("aria-label"))).toEqual(["Tales threads", "No project threads", "Stories threads"]);
  const last = () => [...view.host.querySelectorAll<HTMLButtonElement>("button.system")][0];
  await click(last());
  expect([location.hash, current(last())]).toEqual(["#projects", [true, "page"]]);
  await view.rerender({ projects: projects.slice(0, 4) });
  expect(last()?.textContent).toBe("All projects");
  await click(view.host.querySelector("[aria-label='New project']"));
  expect(view.steps).toEqual(["new project"]);
  await view.rerender({ threads: [] });
  expect(view.layout(), "projects without threads are still there to open").toEqual(["# Projects", "▸ Shelf", "4 more, nothing to open"]);
  await view.rerender({ threads: [], projects: [project("stories", "Stories")] });
  expect(view.layout()).toEqual(["# Projects", "1 more, nothing to open"]);
  await view.rerender({ threads: [], projects: [project("old", "Old", { archived: "2026-11-03T00:00:00Z" })], status: "connecting" });
  expect([view.layout(), view.host.querySelector<HTMLButtonElement>("[aria-label='New project']")?.disabled]).toEqual([["# Projects", "(No threads yet.)", "Archived"], true]);
  await view.unmount();
  const phone = await byProject({ threads, projects }, true);
  await click(phone.host.querySelector("[aria-label='New project']"));
  expect(phone.steps).toEqual(["close", "new project"]);
});

test("by project, the row of a project with one thread opens the thread, and its menu has the project's page, a new thread in it and its settings before the thread's own", async () => {
  pinProject("recipes");
  const view = await byProject({ threads: [HOME, thread("bean", { label: "A pot of beans", project: "recipes", waiting: true, last_active: hoursAgo(3) }), thread("soak", { project: "recipes", quiet: true })], projects: [project("recipes", "Recipes")], running: [work("soak", "wake")] });
  const item = () => view.named("Recipes")?.querySelector(".sidebar-item");
  expect([item()?.getAttribute("title")?.split("\n").slice(0, 2), item()?.querySelectorAll(".sidebar-icon").length, present(item()?.querySelector(".waiting-ring")), view.spinning()], "it is marked for what is in the project").toEqual([["A pot of beans", "In Recipes"], 2, true, ["Activity", "Recipes"]]);
  app.answer((request) => request["name"] === "switch_thread" ? { character: "ada", thread: "bean", changed: true } : undefined);
  const since = app.socket().sent.length;
  await click(item());
  expect(sent(since, "switch_thread")).toEqual([{ name: "bean", resync: true }]);
  const items = await view.menu("Options for Recipes");
  expect(items.map((each) => each.textContent)).toEqual(["Open project", "New thread in project", "Edit project…", "Done", "Edit thread…", "Pin", "Move to project…", "Hide from sidebar", "Archive…"]);
  await click(items[0]);
  expect([location.hash, current(item())]).toEqual(["#project/recipes", [false, null]]);
  await click((await view.menu("Options for Recipes"))[1]);
  expect(location.hash).toBe("#new/recipes");
  await click((await view.menu("Options for Recipes"))[2]);
  expect(document.querySelector("dialog h2")?.textContent).toBe("Edit Recipes");
});

test("a project's arrow folds its threads away even while one of them is open, with their marks and count on its row, and the fold is kept for that character", async () => {
  const { collapsedProjects, kept } = app.state();
  app.restores.push(() => { for (const id of ["stories", ""]) collapsedProjects.set("ada", id, false); });
  const over = { thread: "lighthouse", threads: [HOME, thread("side"), thread("lighthouse", { project: "stories" }), thread("keeper", { project: "stories", unread: 2 })], projects: [project("stories", "Stories")] };
  const view = await byProject(over);
  const arrow = (name = "Stories") => view.projectRow(name)?.closest(".menu-row")?.querySelector(".project-toggle");
  const marks = (name: string) => [view.projectRow(name)?.querySelector(".row-time")?.textContent ?? null, present(view.projectRow(name)?.querySelector(".unread-dot")), view.projectRow(name)?.querySelector(".sr-only")?.textContent ?? null];
  expect([arrow()?.getAttribute("aria-expanded"), arrow()?.getAttribute("aria-label"), present(view.named("lighthouse")), marks("Stories")]).toEqual(["true", "Collapse Stories threads", true, [null, false, null]]);
  await click(arrow());
  expect([arrow()?.getAttribute("aria-expanded"), arrow()?.getAttribute("aria-label"), present(view.named("lighthouse")), current(view.projectRow("Stories")), marks("Stories")]).toEqual(["false", "Expand Stories threads", false, [true, "page"], ["2 threads", true, "(2 unread messages)"]]);
  expect(JSON.parse(kept.getItem("shore.projects.collapsed") ?? "null")).toEqual({ ada: ["stories"] });
  await click(view.projectRow("No project"));
  expect([present(view.named("story")), marks("No project")], "those in no project have no page, so their row folds them").toEqual([false, ["2 threads", true, "(5 unread messages)"]]);
  expect([current(view.projectRow("Stories")), current(view.projectRow("No project"))], "only the row with the open thread in it stands for it").toEqual([[true, "page"], [false, null]]);
  expect([present(view.host.querySelector("[aria-label='Options for No project']")), location.hash]).toEqual([false, ""]);
  await view.unmount();
  const again = await byProject(over);
  expect(again.names(), "both are still folded when the page is opened again").toEqual([]);
  for (const each of again.host.querySelectorAll(".project-toggle")) await click(each);
  expect([again.names().length, JSON.parse(kept.getItem("shore.projects.collapsed") ?? "null")]).toEqual([4, {}]);
});

test("by project, Waiting for you shows only the threads that wait, out of folded projects too, until it is pressed again or nothing waits", async () => {
  const { collapsedProjects } = app.state();
  collapsedProjects.set("ada", "stories", true);
  app.restores.push(() => { collapsedProjects.set("ada", "stories", false); });
  const threads = [HOME, thread("side"), thread("told", { project: "stories", waiting: true }), thread("keeper", { project: "stories" }), thread("bean", { project: "recipes" })];
  const view = await byProject({ threads, projects: [project("stories", "Stories"), project("recipes", "Recipes")] });
  const filter = () => view.host.querySelector<HTMLButtonElement>(".sidebar-nav [aria-pressed]");
  const all = ["# Projects", "▸ Stories", "▸ No project", "  story", "  side", "Recipes", "All projects"];
  const says = () => [filter()?.querySelector(".sidebar-name")?.textContent, filter()?.getAttribute("aria-pressed"), filter()?.querySelector(".sidebar-count")?.textContent ?? null, filter()?.getAttribute("title"), filter()?.disabled];
  expect([view.layout(), says()]).toEqual([all, ["Waiting for you", "false", "1", "Show only the threads waiting for you", false]]);
  expect(current(filter()), "it is lit only while it is pressed, and is never a place").toEqual([false, null]);
  await click(filter());
  expect(current(filter())).toEqual([true, null]);
  expect([view.layout(), says(), view.host.querySelectorAll(".project-toggle").length], "there is nothing to fold away while it is pressed").toEqual([["# Projects", "▸ Stories", "  told"], ["Waiting for you (show all)", "true", "1", "Show every thread", false], 0]);
  await click(filter());
  expect(view.layout()).toEqual(all);
  await click(filter());
  await view.rerender({ threads: [HOME, thread("side")] });
  expect([view.layout(), says()]).toEqual([["# Projects", "▸ No project", "  story", "  side", "2 more, nothing to open"], ["Waiting for you", "false", null, "Nothing is waiting for you", true]]);
  await view.rerender({ threads });
  expect(view.layout(), "and it isn't pressed again by itself").toEqual(all);
});

test("by project, a project's row opens its page, and is the place shown there and on the new-thread page for it", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  const view = await byProject({ threads: [HOME, thread("lighthouse", { project: "stories" }), thread("keeper", { project: "stories" }), thread("a", { project: "tales" }), thread("b", { project: "tales" })], projects: [project("stories", "Stories"), project("tales", "Tales")] });
  const places = () => [view.projectRow("Stories"), view.projectRow("Tales"), view.projectRow("No project")].map(current);
  const nowhere = [false, null];
  expect(places()).toEqual([nowhere, nowhere, nowhere]);
  await click(view.projectRow("Stories"));
  expect([location.hash, places(), current(view.named("story")?.querySelector(".sidebar-item"))], "no thread is marked as shown on a project's page").toEqual(["#project/stories", [[true, "page"], nowhere, nowhere], nowhere]);
  await acting(() => { navigate({ view: "new", project: "tales" }); });
  expect(places()).toEqual([nowhere, [true, "page"], nowhere]);
  await acting(() => { navigate({ view: "new" }); });
  expect(places()).toEqual([nowhere, nowhere, nowhere]);
  await acting(() => { navigate({ view: "chat" }); });
  await view.rerender({ thread: "lighthouse" });
  expect([places(), current(view.named("lighthouse")?.querySelector(".sidebar-item"))], "the open thread marks itself").toEqual([[nowhere, nowhere, nowhere], [true, "page"]]);
  await view.rerender({ status: "connecting" });
  expect(view.projectRow("Stories")?.disabled).toBe(true);
  expect((await view.menu("Options for Stories")).map((item) => [item.textContent, item.disabled])).toEqual([["New thread", true], ["Edit project…", true], ["Pin to sidebar", false], ["Move to folder…", true], ["Archive…", true]]);
  await view.unmount();
  const phone = await byProject({ threads: [HOME, thread("a", { project: "tales" }), thread("b", { project: "tales" })], projects: [project("tales", "Tales")] }, true);
  await click(phone.projectRow("Tales"));
  expect([location.hash, phone.steps]).toEqual(["#project/tales", ["close"]]);
});

test("a reply being written anywhere spins on its thread, or on the nearest row that can be seen: its project when that is folded or the thread has no row, and Activity for any wake", async () => {
  const { collapsedProjects } = app.state();
  app.restores.push(() => { collapsedProjects.set("ada", "cyrodiil", false); });
  const threads = [HOME, thread("road", { project: "cyrodiil" }), thread("inn", { project: "cyrodiil" }), thread("lamp", { project: "cyrodiil", quiet: true }), thread("loose")];
  const over = { threads, projects: [project("cyrodiil", "Cyrodiil")] };
  const flat = await sidebar({ ...over, running: [work("story"), work("loose"), work("road"), work("inn", "message", "bo"), work("lamp", "wake")] });
  expect(flat.spinning(), "the open thread too, but not another character's thread of the same name").toEqual(["Activity", "story", "road", "loose"]);
  expect(flat.named("loose")?.querySelector(".sidebar-replying .sr-only")?.textContent).toBe("(replying)");
  await flat.unmount();
  const view = await byProject(over);
  expect(view.spinning()).toEqual([]);
  await view.rerender({ running: [work("story"), work("road")] });
  expect(view.spinning()).toEqual(["story", "road"]);
  await acting(() => { collapsedProjects.set("ada", "cyrodiil", true); });
  expect(view.spinning()).toEqual(["story", "Cyrodiil"]);
  await acting(() => { collapsedProjects.set("ada", "cyrodiil", false); });
  await view.rerender({ running: [work("lamp", "wake")] });
  expect(view.spinning(), "a wake that has written nothing has no row of its own").toEqual(["Activity", "Cyrodiil"]);
  await view.rerender({ threads: [thread("main")], thread: "main", running: [work(null)] });
  expect(view.spinning(), "a reply in no named thread is in main").toEqual(["main"]);
  await view.rerender({ running: [work("main", "wake", "bo")] });
  expect(view.spinning()).toEqual([]);
});

test("a thread being compacted spins as one being replied in does, and says which, with a reply named first where both are under one row", async () => {
  const { collapsedProjects } = app.state();
  app.restores.push(() => { collapsedProjects.set("ada", "cyrodiil", false); });
  const view = await byProject({ threads: [HOME, thread("road", { project: "cyrodiil" }), thread("lamp", { project: "cyrodiil" })], projects: [project("cyrodiil", "Cyrodiil")], running: [work("road", "compaction")] });
  const says = () => [...view.host.querySelectorAll(".sidebar-item:has(.spinner)")].map((item) => [item.querySelector(".sidebar-name")?.textContent, item.querySelector(".sidebar-replying .sr-only")?.textContent, item.querySelector(".sidebar-replying")?.getAttribute("title")]);
  expect(says()).toEqual([["road", "(compacting)", "Compacting"]]);
  await view.rerender({ running: [work("road", "message"), work("road", "compaction")] });
  expect(says()).toEqual([["road", "(replying)", "Replying"]]);
  await acting(() => { collapsedProjects.set("ada", "cyrodiil", true); });
  await view.rerender({ running: [work("road", "compaction")] });
  expect(says()).toEqual([["Cyrodiil", "(compacting)", "Compacting"]]);
  await view.rerender({ running: [work("road", "compaction"), work("lamp", "message")] });
  expect(says()).toEqual([["Cyrodiil", "(replying)", "Replying"]]);
});

test("the character menu says which characters are replying or compacting, beside their unread count", async () => {
  const characters = ["ada", "bo", "cy"].map((name) => ({ name })) as ChromeSnapshot["characters"];
  const running = [work("main", "compaction"), work("side", "compaction", "bo"), work("main", "message", "bo")];
  const view = await sidebar({ characters, running, allThreads: [{ character: "bo", threads: [thread("main", { unread: 2 })] }, { character: "cy", threads: [thread("main", { unread: 1 })] }] });
  await click(view.host.querySelector(".sidebar-character"));
  const details = [...view.host.querySelectorAll("[role=menu][aria-label='Characters'] [role=menuitem]")].map((item) => [item.querySelector(".menu-label")?.textContent, item.querySelector(".menu-detail")?.textContent ?? null]);
  expect(Object.fromEntries(details.slice(0, 3))).toEqual({ ada: "compacting", bo: "2 unread · replying", cy: "1 unread" });
});

test("with no threads the list says so", async () => {
  const view = await sidebar({ threads: [] });
  expect(view.layout()).toEqual(["(No threads yet.)"]);
  await view.rerender({ threads: [thread("gone", { archived: "2026-11-02T00:00:00Z" })] });
  expect(view.layout()).toEqual(["(No threads yet.)", "Archived"]);
  await view.rerender({ threads: [HOME] });
  expect(view.layout()).toEqual(["# Recent", "story"]);
});

test("a quiet wake has a row only while it is open", async () => {
  const woke = { reminder: 1, note: "Trim the lamp.", at: hoursAgo(1) };
  const view = await sidebar({ threads: [HOME, thread("lamp", { quiet: true, wake: woke, last_active: hoursAgo(1) })] });
  expect(view.names()).toEqual(["story"]);
  await view.rerender({ thread: "lamp" });
  expect(view.layout(), "home is unread once another thread is open").toEqual(["# Waiting for you", "story", "# Recent", "Trim the lamp."]);
});

test("the open thread shows its unread count, and waits, while the window is in the background", async () => {
  let focused = true;
  replace(app.restores, document, "hasFocus", () => focused);
  const view = await sidebar({ threads: [HOME, thread("side", { unread: 1, last_active: hoursAgo(1) })] });
  expect([view.unread("story"), view.unread("side"), view.layout()]).toEqual([null, "1", ["# Waiting for you", "side", "# Recent", "story"]]);
  focused = false;
  await acting(() => { dispatchEvent(new Event("blur")); });
  expect([view.unread("story"), view.unread("side"), view.layout()]).toEqual(["5", "1", ["# Waiting for you", "story", "side"]]);
  focused = true;
  await acting(() => { dispatchEvent(new Event("focus")); });
  expect([view.unread("story"), view.unread("side")]).toEqual([null, "1"]);
});

test("Archived counts the archived projects and the threads archived on their own, opens its page, and is left out when nothing is archived", async () => {
  const gone = thread("gone", { archived: "2026-11-02T00:00:00Z" });
  const view = await sidebar({ threads: [HOME, gone] });
  expect([view.archived()?.querySelector(".sidebar-count")?.textContent, view.archived()?.querySelector(".sr-only")?.textContent, current(view.archived())]).toEqual(["1", "(1 archived)", [false, null]]);
  await click(view.archived());
  expect([location.hash, current(view.archived())]).toEqual(["#archived", [true, "page"]]);
  await view.rerender({ threads: [HOME, gone, thread("within", { project: "old", archived: "2026-11-03T00:00:00Z" })], projects: [project("old", "Old", { archived: "2026-11-03T00:00:00Z" }), project("older", "Older", { archived: "2026-11-01T00:00:00Z" })] });
  expect([view.archived()?.querySelector(".sidebar-count")?.textContent, view.archived()?.querySelector(".sr-only")?.textContent], "a thread that went with its project counts with it").toEqual(["3", "(3 archived)"]);
  await view.rerender({ threads: [HOME], projects: [] });
  expect(present(view.archived())).toBe(false);
});

test("a hidden thread is in neither layout, waiting or pinned or open though it is, and Hidden counts those there are, marks what is new in them, is the place shown for an open one and opens their page", async () => {
  const at = "2026-11-02T00:00:00Z";
  const over = { threads: [HOME, thread("side", { project: "stories" }), thread("tucked", { project: "stories", hidden: at, unread: 2, pinned: at }), thread("gone", { hidden: at, archived: at })], projects: [project("stories", "Stories")] };
  const marks = (view: Awaited<ReturnType<typeof sidebar>>) => [...(view.hidden()?.querySelectorAll(".sr-only") ?? [])].map((each) => each.textContent);
  const view = await sidebar(over);
  expect([view.layout(), marks(view), current(view.hidden())], "one that is archived counts there alone").toEqual([["# Recent", "story", "side", "Hidden", "Archived"], ["(2 unread messages)", "(1 hidden)"], [false, null]]);
  await view.rerender({ thread: "tucked", running: [work("tucked")] });
  expect([view.layout(), marks(view), current(view.hidden())]).toEqual([["# Waiting for you", "story", "# Recent", "side", "Hidden", "Archived"], ["(replying)", "(1 hidden)"], [true, "true"]]);
  await view.rerender({ threads: [HOME, thread("tucked", { hidden: at, waiting: true })] });
  expect(marks(view)).toEqual(["(waiting for you)", "(1 hidden)"]);
  await click(view.hidden());
  expect([location.hash, current(view.hidden())]).toEqual(["#hidden", [true, "page"]]);
  await view.rerender({ threads: [thread("tucked", { hidden: at })], thread: null });
  expect(view.layout(), "there are threads, though none to list").toEqual(["Hidden"]);
  await view.unmount();
  const grouped = await byProject(over);
  expect([grouped.layout(), grouped.nav("Waiting for you")?.disabled]).toEqual([["# Projects", "▸ No project", "  story", "Stories", "All projects", "Hidden", "Archived"], true]);
  await grouped.rerender({ threads: [thread("tucked", { hidden: at })], projects: [], thread: null });
  expect(grouped.layout()).toEqual(["# Projects", "Hidden"]);
});

test("a project's row says which folder it is in, pinned in the one list and by project", async () => {
  pinProject("stories");
  const projects = [project("stories", "Stories", { folder: "rp" }), project("tales", "Tales", { folder: "rp" }), project("loose", "Loose")];
  const threads = [HOME, thread("lighthouse", { project: "stories" }), thread("keeper", { project: "stories" }), thread("bean", { project: "tales" }), thread("a", { project: "loose" }), thread("b", { project: "loose" })];
  const view = await sidebar({ threads, projects });
  expect(view.details().slice(0, 4)).toEqual([["Stories", "Project in rp · 2 threads", null], ["story", null, "now"], ["lighthouse", "In rp / Stories", "empty"], ["keeper", "In rp / Stories", "empty"]]);
  await view.unmount();
  const grouped = await byProject({ threads, projects });
  expect([...grouped.host.querySelectorAll(".sidebar-list .project-path")].map((path) => path.textContent).toSorted(), "one with a single thread too").toEqual(["Loose", "No project", "rp / Stories", "rp / Tales"]);
});

test("the sidebar's own icons, in both layouts", async () => {
  const { iconsIn } = await import("./icons.tsx");
  pinProject("stories");
  const over = { threads: [HOME, thread("kept", { pinned: "2026-11-02T00:00:00Z" }), thread("told", { waiting: true }), thread("keeper", { project: "stories" }), thread("lamp", { project: "stories" }), thread("gone", { archived: "2026-11-02T00:00:00Z" })], projects: [project("stories", "Stories"), project("empty", "Empty")] };
  const flat = await sidebar(over);
  const of = async (view: typeof flat, selector: string) => await iconsIn(view.host.querySelector(selector) ?? document.createElement("i"));
  expect([await of(flat, ".sidebar-nav"), await of(flat, ".sidebar-list")]).toEqual([["folder 16", "activity 16"], ["folder 14", "more 16", "pin 14", "more 16", "chevronDown 14", "check 16", "chevronDown 14", "more 16", "folder 12", "more 16", "folder 12", "more 16", "archive 14"]]);
  await click(flat.heading("Recent"));
  unfoldAfter();
  expect((await of(flat, ".sidebar-list")).slice(6), "a folded section's arrow points at its name").toEqual(["chevronRight 14", "archive 14"]);
  await flat.unmount();
  const view = await byProject({ ...over, threads: [HOME, thread("keeper", { project: "stories" }), thread("lamp", { project: "stories" }), thread("gone", { archived: "2026-11-02T00:00:00Z" })] });
  expect([await of(view, ".sidebar-nav"), await of(view, ".sidebar-list")]).toEqual([["flag 16", "activity 16"], ["plus 14", "chevronDown 14", "folder 14", "pin 14", "more 16", "more 16", "more 16", "chevronDown 14", "chat 14", "more 16", "more 14", "archive 14"]]);
  await click(view.host.querySelector("[aria-label='Collapse Stories threads']"));
  app.restores.push(() => { app.state().collapsedProjects.set("ada", "stories", false); });
  expect((await of(view, ".sidebar-list")).slice(1, 5)).toEqual(["chevronRight 14", "folder 14", "pin 14", "more 16"]);
});

test("a thread's menu marks it as waiting, pins it or unpins it, hides it or, once hidden, shows it again, and asks for the edit, move and archive dialogs", async () => {
  const { THREAD_DIALOG_EVENT } = await import("../../src/browser/app/intents.ts");
  const asked: unknown[] = [];
  const listen = (event: Event) => { asked.push((event as CustomEvent).detail); };
  addEventListener(THREAD_DIALOG_EVENT, listen);
  app.restores.push(() => { removeEventListener(THREAD_DIALOG_EVENT, listen); });
  const view = await sidebar({ threads: [HOME, thread("side"), thread("kept", { pinned: "2026-11-02T00:00:00Z" })] });
  const choose = async (name: string, label: string) => { await click((await view.menu(`Options for ${name}`)).find((item) => item.textContent === label)); await settle(); };
  expect((await view.menu("Options for side")).map((item) => [item.textContent, item.classList.contains("danger")])).toEqual([["Mark as waiting", false], ["Edit thread…", false], ["Pin", false], ["Move to project…", false], ["Hide from sidebar", false], ["Archive…", true]]);
  const since = app.socket().sent.length;
  await choose("side", "Mark as waiting");
  expect(sent(since, "mark_thread_later")).toEqual([{ name: "side" }]);
  await choose("side", "Pin");
  await choose("kept", "Unpin");
  expect(sent(since, "thread_pin")).toEqual([{ name: "side", pinned: true }, { name: "kept", pinned: false }]);
  const { threadMenuItems } = await import("../../src/browser/sidebar/ThreadRow.tsx");
  const hiding = (over: Partial<ThreadView>) => threadMenuItems(thread("side", over), true, false).flatMap((item) => item !== "separator" && item.label.endsWith(" sidebar") ? [item] : []);
  const [hide, show] = [hiding({}), hiding({ hidden: "2026-11-02T00:00:00Z" })];
  expect([hide, show].map((items) => items.map((item) => [item.label, item.icon]))).toEqual([[["Hide from sidebar", "hide"]], [["Show in sidebar", "show"]]]);
  await choose("side", "Hide from sidebar");
  await acting(() => { show[0]?.onSelect(); });
  await settle();
  expect(sent(since, "thread_hide")).toEqual([{ name: "side", hidden: true }, { name: "side", hidden: false }]);
  await choose("side", "Edit thread…");
  await choose("side", "Move to project…");
  await choose("side", "Archive…");
  expect(asked).toEqual(["edit", "move", "archive"].map((kind) => ({ kind, threads: ["side"] })));
});

test("the thread opening is marked busy, unless it is already the one shown", async () => {
  const view = await sidebar({ threads: [HOME, thread("side")], opening: { character: "ada", thread: "side" } });
  expect([view.named("side")?.querySelector(".sidebar-item")?.getAttribute("aria-busy"), view.named("story")?.querySelector(".sidebar-item")?.getAttribute("aria-busy")]).toEqual(["true", "false"]);
  expect(present(view.named("side")?.querySelector(".sidebar-item.on")), "the thread opening is shown as the open one").toBe(true);
  await view.rerender({ threads: [HOME, thread("side")], thread: "side", opening: { character: "ada", thread: "side" } });
  expect(view.named("side")?.querySelector(".sidebar-item")?.getAttribute("aria-busy")).toBe("false");
});

test("a thread this page has asked for a reply shows it at once, before the daemon says it is running, and the open thread is no exception", async () => {
  const { conversation } = app.state();
  const quiet = await sidebar({ threads: [HOME, thread("side")] });
  expect(quiet.host.querySelectorAll(".sidebar-replying")).toHaveLength(0);
  await quiet.unmount();
  await acting(() => { void conversation.submit("message", { text: "hello" }).catch(() => undefined); });
  const view = await sidebar({ threads: [HOME, thread("side")] });
  expect(present(view.named("story")?.querySelector(".sidebar-replying")), "the open thread shows it, for when another page covers the chat").toBe(true);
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
  await acting(() => browserDraft(JSON.stringify(["ada", "quiet"])).save({ text: "", images: [{ filename: "a.png", mime_type: "image/png", file: new Blob(["a"]) }] }));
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
