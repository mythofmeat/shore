import { expect, spyOn, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";

import type { ProjectView, ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";
import { replace } from "./daemon.ts";

const app = useApp();
const present = (found: Element | null | undefined): boolean => found !== null && found !== undefined;

const settle = async () => { await acting(() => Bun.sleep(5)); };
const daysAgo = (days: number) => { const at = new Date(); at.setHours(12, 0, 0, 0); at.setDate(at.getDate() - days); return at.toISOString(); };
const thread = (id: string, extra: Partial<ThreadView> = {}): ThreadView => ({ id, created_at: daysAgo(0), current: false, ...extra });
const project = (id: string, name: string, extra: Partial<ProjectView> = {}): ProjectView => ({ id, name, files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user", history: [], ...extra });
const HOME = thread("story", { current: true, unread: 5, last_active: daysAgo(0) });

async function sidebar(over: Partial<ChromeSnapshot> = {}, mobile = false) {
  const { Sidebar } = await import("../../src/browser/sidebar/Sidebar.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const { navigate, replaceRoute } = await import("../../src/browser/app/route.ts");
  replaceRoute({ view: "chat" });
  app.restores.push(() => { navigate({ view: "chat" }); });
  app.answer((request) => request["name"] === "thread_pin" ? { character: "ada", threads: [HOME], current: "story" } : undefined);
  const steps: string[] = [];
  const make = (next: Partial<ChromeSnapshot>): ChromeSnapshot => ({ ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME], projects: [], ...over, ...next });
  const element = (next: Partial<ChromeSnapshot>) => <Sidebar state={make(next)} mobile={mobile} close={() => steps.push("close")} collapse={() => {}} newCharacter={() => {}} newThread={() => {}} newProject={(folder) => steps.push(folder === undefined ? "new project" : `new project in ${folder}`)} openSwitcher={() => {}} openCharacters={() => {}} />;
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
    layout: () => [...(list()?.querySelectorAll(".thread-group-name, .thread-row, .project-item, .folder-item, button.system, .sidebar-empty") ?? [])].map((part) =>
      part.matches(".thread-group-name") ? `# ${part.textContent ?? ""}` : part.matches(".sidebar-empty") ? `(${part.textContent ?? ""})`
        : part.matches(".folder-item") ? `${part.getAttribute("aria-expanded") === "true" ? "v" : ">"} ${part.querySelector(".sidebar-name")?.textContent ?? ""}`
        : part.matches(".project-item") ? `${part.closest(".folder-projects") === null ? "" : "  "}▸ ${part.querySelector(".sidebar-name")?.textContent ?? ""}` : part.querySelector(".sidebar-name")?.textContent),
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

test("the projects lead, then the pinned threads, then the rest by last message under Today, Previous 7 days, Previous 30 days and Older; the open thread counts no unread messages", async () => {
  app.restores.push(() => { app.state().collapsedProjects.set("ada", "stories", false); });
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
  expect(view.layout()).toEqual(["# Waiting for you", "# Projects", "▸ Stories", "first", "lighthouse", "▸ Tales", "read", "# Pinned", "first", "later", "# Today", "story", "side", "# Previous 7 days", "week", "# Previous 30 days", "month", "# Older", "old", "Archived"]);
  const labelled = [...view.host.querySelectorAll(".sidebar-list [role=group][aria-labelledby]")].map((group) => document.getElementById(group.getAttribute("aria-labelledby") ?? "")?.textContent);
  expect(labelled, "each group is named by its heading").toEqual(["Projects", "Pinned", "Today", "Previous 7 days", "Previous 30 days", "Older"]);
  expect([view.unread("story"), view.unread("side"), view.unread("later"), view.unread("old")]).toEqual([null, "2", "3", null]);
  expect([view.projectRow("Stories")?.classList.contains("unread"), view.projectRow("Tales")?.classList.contains("unread")]).toEqual([true, false]);
  await click(view.host.querySelector("[aria-label='Collapse Stories threads']"));
  expect([view.projectRow("Stories")?.querySelector(".sr-only")?.textContent, view.layout().includes("lighthouse")]).toEqual(["(unread messages)", false]);
  expect(present(view.named("story")?.querySelector(".sidebar-item.on"))).toBe(true);
  await view.rerender({ thread: "side" });
  expect([view.unread("story"), view.unread("side")], "once another thread is open, home's own count shows").toEqual(["5", null]);
});

test("Group by project in the sidebar's view menu can be unticked, which lists every thread by its last message and names its project in its tooltip, until it is ticked again", async () => {
  app.restores.push(() => { localStorage.removeItem("shore.projects.group"); });
  const over = {
    threads: [HOME, thread("lighthouse", { project: "stories", last_active: daysAgo(3) }), thread("kept", { project: "stories", pinned: "2026-11-02T00:00:00Z" }), thread("put-away", { project: "shelved" })],
    projects: [project("stories", "Stories"), project("shelved", "Shelved", { archived: "2026-11-03T00:00:00Z" })],
  };
  const view = await sidebar(over);
  const grouped = ["# Projects", "▸ Stories", "kept", "lighthouse", "# Pinned", "kept", "# Today", "story", "Archived"];
  const tooltip = () => view.named("lighthouse")?.querySelector(".sidebar-item")?.getAttribute("title")?.split("\n").slice(0, -1);
  const tick = async () => {
    await click(view.host.querySelector("[aria-label='Sidebar view']"));
    const item = view.host.querySelector<HTMLButtonElement>("[role=menu][aria-label='Sidebar view'] [role=menuitemcheckbox]");
    const was = [item?.textContent, item?.getAttribute("aria-checked")];
    await click(item);
    return was;
  };
  expect([view.layout(), tooltip()]).toEqual([grouped, ["lighthouse"]]);
  expect(await tick()).toEqual(["Group by project", "true"]);
  expect([view.layout(), tooltip()]).toEqual([["# Pinned", "kept", "# Today", "story", "# Previous 7 days", "lighthouse", "Archived"], ["lighthouse", "In Stories"]]);
  expect(app.state().groupsByProject()).toBe(false);
  await view.unmount();
  const again = await sidebar({ ...over, threads: [] });
  expect(again.layout(), "it is remembered, and says when there is nothing to list").toEqual(["(No threads yet.)", "Archived"]);
  await again.unmount();
  const back = await sidebar(over);
  await click(back.host.querySelector("[aria-label='Sidebar view']"));
  const item = back.host.querySelector("[role=menuitemcheckbox]");
  expect(item?.getAttribute("aria-checked")).toBe("false");
  await click(item);
  expect([back.layout(), app.state().groupsByProject()]).toEqual([grouped, true]);
  await back.rerender({ character: null, thread: null, threads: [], projects: [] });
  expect(back.host.querySelector("[aria-label='Sidebar view']"), "with no character there is nothing to view").toBeNull();
});

test("a project's arrow folds its threads away even while one of them is open, marking the project in its place, and the fold is kept for that character", async () => {
  const { collapsedProjects, kept } = app.state();
  app.restores.push(() => { collapsedProjects.set("ada", "stories", false); });
  const over = { thread: "lighthouse", threads: [HOME, thread("lighthouse", { project: "stories" })], projects: [project("stories", "Stories")] };
  const view = await sidebar(over);
  const arrow = () => view.host.querySelector(".project-toggle");
  expect([arrow()?.getAttribute("aria-expanded"), present(view.named("lighthouse"))]).toEqual(["true", true]);
  await click(arrow());
  expect([arrow()?.getAttribute("aria-expanded"), arrow()?.getAttribute("aria-label"), present(view.named("lighthouse")), current(view.projectRow("Stories"))]).toEqual(["false", "Expand Stories threads", false, [true, "page"]]);
  expect(JSON.parse(kept.getItem("shore.projects.collapsed") ?? "null")).toEqual({ ada: ["stories"] });
  await view.unmount();
  const again = await sidebar(over);
  expect(present(again.named("lighthouse")), "it is still folded when the page is opened again").toBe(false);
  await click(again.host.querySelector(".project-toggle"));
  expect([present(again.named("lighthouse")), JSON.parse(kept.getItem("shore.projects.collapsed") ?? "null")]).toEqual([true, {}]);
});

test("a reply being written anywhere spins on its thread, or on the nearest row that can be seen: its project when that is folded or the thread is hidden, its folder when that is shut, and Activity for any wake", async () => {
  const { collapsedProjects, openFolders } = app.state();
  app.restores.push(() => { collapsedProjects.set("ada", "cyrodiil", false); openFolders.set("ada", "rp", false); });
  const work = (id: string | null, kind: "message" | "wake" | "compaction" = "message", character = "ada") => ({ kind, character, thread: id, started_at: daysAgo(0), running_secs: 0 });
  const threads = [HOME, thread("road", { project: "cyrodiil" }), thread("lamp", { project: "cyrodiil", quiet: true }), thread("loose")];
  const view = await sidebar({ threads, projects: [project("cyrodiil", "Cyrodiil", { folder: "rp" }), project("homepage", "Homepage")] });
  const spinning = () => [...view.host.querySelectorAll(".sidebar-item:has(.spinner) .sidebar-name")].map((name) => name.textContent);
  expect(spinning()).toEqual([]);
  await view.rerender({ running: [work("story"), work("loose"), work("road"), work("loose", "message", "bo")] });
  expect(spinning(), "the open thread too, and a shut folder for what is inside it").toEqual(["rp", "story", "loose"]);
  expect(view.named("loose")?.querySelector(".sidebar-replying .sr-only")?.textContent).toBe("(replying)");
  await acting(() => { openFolders.set("ada", "rp", true); });
  expect(spinning()).toEqual(["road", "story", "loose"]);
  await acting(() => { collapsedProjects.set("ada", "cyrodiil", true); });
  expect(spinning()).toEqual(["Cyrodiil", "story", "loose"]);
  await acting(() => { collapsedProjects.set("ada", "cyrodiil", false); });
  await view.rerender({ running: [work("lamp", "wake")] });
  expect(spinning(), "a wake that has written nothing has no row of its own").toEqual(["Activity", "Cyrodiil"]);
  await view.rerender({ threads: [thread("main")], thread: "main", running: [work(null)] });
  expect(spinning(), "a reply in no named thread is in main").toEqual(["main"]);
  await view.rerender({ running: [work("main", "wake", "bo")] });
  expect(spinning(), "another character's thread of the same name is not this one").toEqual([]);
});

test("a thread being compacted spins as one being replied in does, and says which, with a reply named first where both are under one row", async () => {
  const { collapsedProjects } = app.state();
  app.restores.push(() => { collapsedProjects.set("ada", "cyrodiil", false); });
  const work = (id: string, kind: "message" | "compaction") => ({ kind, character: "ada", thread: id, started_at: daysAgo(0), running_secs: 0 });
  const view = await sidebar({ threads: [HOME, thread("road", { project: "cyrodiil" }), thread("lamp", { project: "cyrodiil" })], projects: [project("cyrodiil", "Cyrodiil")], running: [work("road", "compaction")] });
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
  const work = (character: string, kind: "message" | "compaction", id = "main") => ({ kind, character, thread: id, started_at: daysAgo(0), running_secs: 0 });
  const running = [work("ada", "compaction"), work("bo", "compaction", "side"), work("bo", "message")];
  const view = await sidebar({ characters, running, allThreads: [{ character: "bo", threads: [thread("main", { unread: 2 })] }, { character: "cy", threads: [thread("main", { unread: 1 })] }] });
  await click(view.host.querySelector(".sidebar-character"));
  const details = [...view.host.querySelectorAll("[role=menu][aria-label='Characters'] [role=menuitem]")].map((item) => [item.querySelector(".menu-label")?.textContent, item.querySelector(".menu-detail")?.textContent ?? null]);
  expect(Object.fromEntries(details.slice(0, 3))).toEqual({ ada: "compacting", bo: "2 unread · replying", cy: "1 unread" });
});

test("with nothing but home the list says there are no projects, and with nothing at all no other threads", async () => {
  const view = await sidebar({ threads: [] });
  expect(view.layout()).toEqual(["# Projects", "(No projects yet.)", "(No other threads yet.)"]);
  await view.rerender({ threads: [HOME] });
  expect(view.layout()).toEqual(["# Projects", "(No projects yet.)", "# Today", "story"]);
});

test("what waits for the user leads the list from every project and folder, five at first, each with its project and age, and opens, has the thread's menu, or is done with a click", async () => {
  const { openFolders } = app.state();
  openFolders.set("ada", "rp", false);
  const ago = (hours: number) => new Date(Date.now() - hours * 60 * 60_000).toISOString();
  const threads = [HOME, thread("road", { label: "The road", project: "cyrodiil", waiting: true, last_active: ago(2) }), thread("asked", { unread: 2, last_active: ago(1) }), thread("read", { last_active: ago(0) }),
    ...[3, 4, 5, 6].map((hours) => thread(`old${String(hours)}`, { waiting: true, last_active: ago(hours) }))];
  const view = await sidebar({ threads, projects: [project("cyrodiil", "Cyrodiil", { folder: "rp" })] });
  const rows = () => [...view.host.querySelectorAll(".waiting-row")];
  const shown = () => rows().map((row) => [row.querySelector(".sidebar-name")?.textContent, row.querySelector(".waiting-detail")?.textContent, row.querySelector(".unread-dot") !== null]);
  const more = () => view.host.querySelector<HTMLButtonElement>(".waiting-more");
  const first = [["asked", "1h", true], ["The road", "Cyrodiil · 2h", false], ["old3", "3h", false], ["old4", "4h", false], ["old5", "5h", false]];
  expect(shown()).toEqual(first);
  expect([view.host.querySelector(".waiting-count")?.textContent, more()?.textContent, view.host.querySelector(".sidebar-list")?.firstElementChild?.classList.contains("waiting")]).toEqual(["6", "Show 1 more", true]);
  await click(more());
  expect([shown().length, more()?.textContent, more()?.getAttribute("aria-expanded")]).toEqual([6, "Show fewer", "true"]);
  await click(more());
  expect(shown()).toEqual(first);

  app.answer((request) => request["name"] === "mark_thread_read" ? { character: "ada", thread: "road", unread: 0 } : request["name"] === "switch_thread" ? { character: "ada", thread: "asked", changed: true } : undefined);
  const before = app.socket().sent.length;
  await click(view.host.querySelector("[aria-label='Done with The road']"));
  expect(sent(before, "mark_thread_read")).toEqual([{ name: "road", done: true }]);
  await click(rows()[0]?.querySelector(".sidebar-item"));
  expect(sent(before, "switch_thread")).toEqual([{ name: "asked", resync: true }]);
  await acting(() => { rows()[1]?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  expect([...document.body.querySelectorAll("[role=menu][aria-label='Options for The road'] [role=menuitem]")].map((item) => item.textContent)).toEqual(["Pin", "Rename", "Move to project…", "Archive"]);

  await view.rerender({ threads: threads.slice(0, 2), thread: "road" });
  expect([rows().length, current(rows()[1]?.querySelector(".sidebar-item")), more()], "opening a thread the character started leaves it waiting").toEqual([2, [true, "page"], null]);
  await view.rerender({ threads: [HOME], thread: "story" });
  expect(view.host.querySelector(".waiting"), "nothing waits, so there is no section").toBeNull();
});

test("a quiet wake has a row only while it is open", async () => {
  const woke = { reminder: 1, note: "Trim the lamp.", at: daysAgo(0) };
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

test("projects in a folder sit under it, folders first by name and shut until opened, and a shut folder shows the unread and open project inside it", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  const { kept, openFolders } = app.state();
  app.restores.push(() => { for (const name of ["rp", "games"]) openFolders.set("ada", name, false); });
  const projects = [project("saltmarsh", "Saltmarsh", { folder: "rp" }), project("homepage", "Homepage"), project("magic", "Magic", { folder: "games" }), project("cyrodiil", "Cyrodiil", { folder: "rp" })];
  const view = await sidebar({ threads: [HOME, thread("road", { project: "cyrodiil", unread: 2 })], projects });
  const folder = (name: string) => [...view.host.querySelectorAll(".folder-item")].find((row) => row.querySelector(".sidebar-name")?.textContent === name);
  expect(view.layout()).toEqual(["# Waiting for you", "# Projects", "> games", "> rp", "▸ Homepage", "# Today", "story"]);
  expect([folder("rp")?.classList.contains("unread"), folder("rp")?.querySelector(".sidebar-count")?.textContent, folder("games")?.classList.contains("unread")], "a shut folder counts its projects and carries the dot of one inside").toEqual([true, "2", false]);
  await acting(() => { navigate({ view: "project", id: "saltmarsh" }); });
  expect([folder("rp")?.classList.contains("on"), folder("games")?.classList.contains("on")], "and is marked while one of its projects is open").toEqual([true, false]);
  await click(folder("rp"));
  expect(view.layout()).toEqual(["# Waiting for you", "# Projects", "> games", "v rp", "  ▸ Saltmarsh", "  ▸ Cyrodiil", "road", "▸ Homepage", "# Today", "story"]);
  expect([folder("rp")?.classList.contains("on"), folder("rp")?.classList.contains("unread"), view.projectRow("Saltmarsh")?.classList.contains("on"), view.projectRow("Cyrodiil")?.classList.contains("unread")], "an open folder leaves both to its projects").toEqual([false, false, true, true]);
  expect(JSON.parse(kept.getItem("shore.projects.open-folders") ?? "null"), "which folders are open is kept").toEqual({ ada: ["rp"] });
  await click(folder("rp"));
  expect(view.layout().slice(1, 4)).toEqual(["# Projects", "> games", "> rp"]);
  await view.rerender({ projects: [project("saltmarsh", "Saltmarsh", { folder: "RP" })] });
  await acting(() => { openFolders.set("ada", "rp", true); });
  expect(view.layout().slice(1, 4), "open is kept by the folder's name in any case").toEqual(["# Projects", "v RP", "  ▸ Saltmarsh"]);
});

test("a folder's menu starts a project in it, renames it or takes its projects out, and a project's menu moves it to a folder, each saying what it did", async () => {
  const { openFolders, workspace } = app.state();
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); for (const name of ["rp", "roleplay", "games"]) openFolders.set("ada", name, false); });
  const said = () => shown.mock.calls.map(([message, tone]) => tone === undefined ? message : [message, tone]);
  const saltmarsh = project("saltmarsh", "Saltmarsh", { folder: "rp" });
  const homepage = project("homepage", "Homepage");
  const magic = project("magic", "Magic", { folder: "games" });
  const view = await sidebar({ threads: [HOME], projects: [saltmarsh, homepage, magic] });
  const answers: Record<string, ProjectView[]> = {
    "rp>Roleplay": [{ ...saltmarsh, folder: "Roleplay" }, homepage, magic],
    "rp>GAMES": [{ ...saltmarsh, folder: "games" }, homepage, magic],
    "games>": [saltmarsh, homepage, project("magic", "Magic")],
    "homepage>GAMES": [saltmarsh, { ...homepage, folder: "games" }, magic],
    "saltmarsh>": [project("saltmarsh", "Saltmarsh"), homepage, magic],
  };
  app.answer((request) => {
    const args = request["args"] as Record<string, string | null | undefined> | undefined;
    const key = request["name"] === "rename_project_folder" ? `${args?.["from"] ?? ""}>${args?.["to"] ?? ""}` : request["name"] === "edit_project" ? `${args?.["id"] ?? ""}>${args?.["folder"] ?? ""}` : undefined;
    return key === undefined ? undefined : { character: "ada", projects: answers[key] ?? [] };
  });
  const noted = () => workspace.getSnapshot().projects.map((each) => [each.id, each.folder ?? null]);
  const choose = async (label: string, item: string) => { await click((await view.menu(label)).find((each) => each.textContent === item)); await settle(); };
  const dialog = () => document.querySelector("dialog");
  expect((await view.menu("Options for folder rp")).map((item) => item.textContent)).toEqual(["New project here…", "Rename folder…", "Remove folder"]);
  await choose("Options for folder rp", "New project here…");
  expect(view.steps).toEqual(["new project in rp"]);
  await acting(() => { openFolders.set("ada", "rp", true); });
  const since = app.socket().sent.length;
  await choose("Options for folder rp", "Rename folder…");
  expect([dialog()?.querySelector("h2")?.textContent, dialog()?.querySelector("input")?.value, button(dialog() ?? document, "Rename").disabled]).toEqual(["Rename rp", "rp", true]);
  await type(dialog()?.querySelector("input"), "   ");
  expect(button(dialog() ?? document, "Rename").disabled, "nor to no name").toBe(true);
  await type(dialog()?.querySelector("input"), " Roleplay ");
  await click(button(dialog() ?? document, "Rename"));
  await settle();
  expect([sent(since, "rename_project_folder"), openFolders.isOpen("ada", "roleplay"), openFolders.isOpen("ada", "rp")], "an open folder stays open under its new name").toEqual([[{ from: "rp", to: "Roleplay" }], true, false]);
  expect([said(), noted()]).toEqual([["Renamed rp to Roleplay"], [["saltmarsh", "Roleplay"], ["homepage", null], ["magic", "games"]]]);
  await choose("Options for folder rp", "Rename folder…");
  await type(dialog()?.querySelector("input"), "GAMES");
  await click(button(dialog() ?? document, "Rename"));
  await settle();
  expect(said().at(-1), "putting it with another folder says that folder's name as the daemon spells it").toBe("Renamed rp to games");
  await acting(() => { openFolders.set("ada", "games", true); });
  await choose("Options for folder games", "Remove folder");
  expect([sent(since, "rename_project_folder").at(-1), openFolders.isOpen("ada", "games"), said().at(-1), noted()]).toEqual([{ from: "games", to: null }, false, "Removed folder games (1 project moved to top level)", [["saltmarsh", "rp"], ["homepage", null], ["magic", null]]]);
  expect((await view.menu("Options for Homepage")).map((item) => item.textContent)).toEqual(["Move to folder…"]);
  await choose("Options for Homepage", "Move to folder…");
  const folderBox = () => dialog()?.querySelector("input");
  expect([dialog()?.querySelector("h2")?.textContent, folderBox()?.getAttribute("data-autofocus"), [...(dialog()?.querySelectorAll("datalist option") ?? [])].map((option) => option.getAttribute("value"))]).toEqual(["Move Homepage", "true", ["games", "rp"]]);
  expect(button(dialog() ?? document, "Move").disabled, "moving nowhere new can't be sent").toBe(true);
  await type(folderBox(), "GAMES");
  await click(button(dialog() ?? document, "Move"));
  await settle();
  expect([said().at(-1), noted()], "it says the folder as the daemon spells it").toEqual(["Moved Homepage to games", [["saltmarsh", "rp"], ["homepage", "games"], ["magic", "games"]]]);
  await acting(() => { openFolders.set("ada", "rp", true); });
  await choose("Options for Saltmarsh", "Move to another folder…");
  await type(folderBox(), "   ");
  await click(button(dialog() ?? document, "Move"));
  await settle();
  expect(sent(since, "edit_project")).toEqual([{ id: "homepage", folder: "GAMES" }, { id: "saltmarsh", folder: null }]);
  expect([said().at(-1), noted()[0]]).toEqual(["Removed Saltmarsh from its folder", ["saltmarsh", null]]);
  await view.rerender({ status: "connecting" });
  const items = await view.menu("Options for folder rp");
  expect(items.map((item) => [item.textContent, item.disabled || item.getAttribute("aria-disabled") === "true"]), "nothing in a folder's menu works until the page is connected").toEqual([["New project here…", true], ["Rename folder…", true], ["Remove folder", true]]);
});

test("a folder's row counts its projects in words and points its arrow by whether it is open, and a folder's and a project's options button marks its row while the menu is open", async () => {
  const { openFolders } = app.state();
  const { iconsIn } = await import("./icons.tsx");
  app.restores.push(() => { for (const name of ["rp", "games"]) openFolders.set("ada", name, false); });
  const view = await sidebar({ threads: [HOME, thread("road", { project: "saltmarsh", unread: 1 })], projects: [project("saltmarsh", "Saltmarsh", { folder: "rp" }), project("cyrodiil", "Cyrodiil", { folder: "rp" }), project("magic", "Magic", { folder: "games" })] });
  const row = (name: string) => [...view.host.querySelectorAll(".folder-row")].find((each) => each.querySelector(".sidebar-name")?.textContent === name);
  const item = (name: string) => row(name)?.querySelector(".folder-item") ?? undefined;
  expect([item("rp")?.getAttribute("title"), item("rp")?.querySelector(".sr-only")?.textContent, item("games")?.getAttribute("title"), item("games")?.querySelector(".sr-only")?.textContent]).toEqual(["rp: 2 projects", "(2 projects)", "games: 1 project", "(1 project)"]);
  expect([await iconsIn(item("rp") ?? document.createElement("div")), present(item("rp")?.querySelector(".unread-dot")), present(item("games")?.querySelector(".unread-dot"))]).toEqual([["chevronRight 14"], true, false]);
  await click(item("rp"));
  expect([await iconsIn(item("rp") ?? document.createElement("div")), present(item("rp")?.querySelector(".unread-dot"))], "an open folder leaves the dot to its project").toEqual([["chevronDown 14"], false]);
  for (const [box, label] of [[() => row("rp"), "Options for folder rp"], [() => view.host.querySelector(".project-row"), "Options for Saltmarsh"]] as const) {
    const more = box()?.querySelector<HTMLElement>(".thread-more");
    expect([await iconsIn(more ?? document.createElement("div")), more?.getAttribute("aria-label"), more?.getAttribute("aria-expanded"), box()?.classList.contains("menu-open")]).toEqual([["more 16"], label, "false", false]);
    await click(more);
    expect([more?.getAttribute("aria-expanded"), box()?.classList.contains("menu-open"), document.body.querySelector("[role=menu]")?.getAttribute("aria-label")]).toEqual(["true", true, label]);
    await acting(() => { document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect([more?.getAttribute("aria-expanded"), box()?.classList.contains("menu-open"), present(document.body.querySelector("[role=menu]"))], "and lets go of it once the menu shuts").toEqual(["false", false, false]);
  }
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
    "Sections", "sidebar-list", "Activity", "Autonomous wakes and scheduled reminders", [false, null],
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
