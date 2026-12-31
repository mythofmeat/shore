import { describe, expect, spyOn, test } from "bun:test";

import type { ProjectView, ReminderView, ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";
import { iconsIn } from "./icons.tsx";

const app = useApp();
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR - 30_000).toISOString();
const MADE = "2026-11-01T00:00:00Z";
const ARCHIVED = "2026-11-03T00:00:00Z";
const thread = (id: string, more: Partial<ThreadView> = {}): ThreadView => ({ id, created_at: MADE, current: false, ...more });
const project = (id: string, more: Partial<ProjectView> = {}): ProjectView => ({ id, name: id, files: [], created_at: MADE, created_by: "user", history: [], ...more });
const reminder = (id: number, more: Partial<ReminderView> = {}): ReminderView => ({ id, at: `${String(new Date().getFullYear())}-03-04T15:30:00.000Z`, note: `Note ${String(id)}`, created_at: MADE, created_by: "character", ...more });
const asked = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);
const settle = async () => { await acting(() => Bun.sleep(5)); };
const press = async (element: HTMLElement | undefined) => { await acting(async () => { element?.click(); await Bun.sleep(5); }); };
const dialog = () => document.querySelector("dialog");
const words = (selector: string) => [...(dialog()?.querySelectorAll(selector) ?? [])].map((each) => each.textContent);

async function until(holds: () => boolean, what: string): Promise<void> {
  const deadline = performance.now() + 5_000;
  while (!holds()) {
    if (performance.now() > deadline) throw new Error(`${what} never happened`);
    await settle();
  }
}

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "main", threads: [], projects: [], reminders: [], requests: [], opening: null, ...over };
}

async function toasted() {
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); });
  return () => shown.mock.calls.map(([message, tone]) => tone === undefined ? message : [message, tone]);
}

async function page(over: Partial<ChromeSnapshot> = {}) {
  const { ProjectsPage } = await import("../../src/browser/pages/ProjectsPage.tsx");
  const { navigate, replaceRoute, useRoute } = await import("../../src/browser/app/route.ts");
  replaceRoute({ view: "projects" });
  app.restores.push(() => { navigate({ view: "chat" }); });
  const toasts = await toasted();
  function Routed({ state }: { state: ChromeSnapshot }) {
    const route = useRoute();
    return <ProjectsPage frame={{ state, sidebarOpen: true, mobile: false, toggleSidebar: () => {} }} folder={route.view === "projects" ? route.folder : undefined} />;
  }
  const view = await mount(<Routed state={await chrome(over)} />);
  await settle();
  const text = (selector: string, root: ParentNode = view.host) => [...root.querySelectorAll(selector)].map((each) => each.textContent);
  const rows = () => [...view.host.querySelectorAll(".pj-row")];
  return {
    ...view, text, rows, toasts,
    rerender: async (more: Partial<ChromeSnapshot>) => { await view.update(<Routed state={await chrome({ ...over, ...more })} />); },
    names: () => text(".pj-name"),
    cells: () => rows().map((row) => [text(".pj-name", row)[0], ...text(".pj-cell", row), ...text(".pj-when", row)]),
    chips: () => [...view.host.querySelectorAll(".pj-chip")].map((chip) => [chip.textContent, chip.getAttribute("aria-pressed")]),
    menu: async (label: string) => {
      await click(view.host.querySelector(`[aria-label='${label}']`));
      return [...document.body.querySelectorAll<HTMLButtonElement>(`[role=menu][aria-label='${label}'] [role=menuitem]`)];
    },
  };
}

describe("the Projects page", () => {
  test("lists every live project, last active first, with its folder, threads and reminders, then those never active with the ones that have reminders before the idle", async () => {
    const view = await page({
      projects: [project("idle"), project("attic", { archived: ARCHIVED }), project("boat", { folder: "making" }), project("asleep"), project("chores"), project("Garden")],
      threads: [
        thread("hull", { project: "boat", last_active: ago(5) }), thread("sail", { project: "boat", last_active: ago(7) }), thread("oars", { project: "boat", unread: 1, last_active: ago(6) }),
        thread("gone", { project: "boat", archived: ARCHIVED, last_active: ago(1) }),
        thread("swept", { project: "chores", quiet: true, last_active: ago(2) }),
        thread("roses", { project: "Garden", last_active: ago(48) }), thread("weeds", { project: "Garden", quiet: true, last_active: ago(26) }), thread("moss", { project: "Garden", quiet: true }),
      ],
      reminders: [reminder(1, { project: "chores", every: "10m" }), reminder(2, { project: "asleep", every: "1d" }), reminder(3)],
    });
    expect(view.cells()).toEqual([
      ["chores", "None", "Every 10 minutes", "2h"],
      ["boat", "3 threads", "Nothing set", "5h"],
      ["Garden", "1 thread", "Nothing set", "1d"],
      ["asleep", "None", "Daily", "Never"],
      ["idle", "None", "Nothing set", "Never"],
    ]);
    expect([view.text(".topbar-title > *"), view.text(".pg-title"), view.text(".pg-sub"), view.text(".pj-folder"), view.text(".pg-aside")]).toEqual([["ada", "/", "Projects"], ["Projects"], ["2 projects have threads to open, 2 run only in the background and 1 is idle."], ["making"], ["1 archived project"]]);
    expect(view.text(".pj-meta"), "what a phone shows in one line under the name").toEqual(["Every 10 minutes", "3 threads", "1 thread", "Daily", "Idle"]);
    expect([view.host.querySelector("[role=table]")?.getAttribute("aria-label"), view.text("[role=columnheader]"), view.rows()[1]?.querySelector(".pj-open")?.getAttribute("title")?.startsWith("Last message "), view.rows()[4]?.querySelector(".pj-open")?.getAttribute("title")]).toEqual(["Projects", ["Project", "Threads", "In the background", "Last active", "Options"], true, "No messages yet"]);
  });

  test("a click on a column's heading sorts by it and another turns it round, in a folder too, and the order is kept", async () => {
    app.restores.push(() => { localStorage.removeItem("shore.projects.sort"); });
    const over = {
      projects: [project("Boat", { folder: "making" }), project("apse"), project("Comic", { folder: "making" }), project("dene")],
      threads: [thread("hull", { project: "Boat", last_active: ago(1) }), thread("ink", { project: "Comic", last_active: ago(5) }), thread("pens", { project: "Comic", last_active: ago(6) }), thread("arch", { project: "apse", last_active: ago(3) })],
      reminders: [reminder(1, { project: "apse", every: "1w" }), reminder(2, { project: "Comic", every: "10m" }), reminder(3, { project: "dene" })],
    };
    const view = await page(over);
    const heads = () => [...view.host.querySelectorAll("[role=columnheader][aria-sort]")].map((head) => head.getAttribute("aria-sort"));
    const sort = async (label: string) => { await click([...view.host.querySelectorAll<HTMLElement>("[role=columnheader] button")].find((each) => each.textContent === label)); return view.names(); };
    expect([view.names(), heads()], "last active first until one is chosen").toEqual([["Boat", "apse", "Comic", "dene"], ["none", "none", "none", "descending"]]);
    expect([await sort("Last active"), heads()], "one never active stays last").toEqual([["Comic", "apse", "Boat", "dene"], ["none", "none", "none", "ascending"]]);
    expect([await sort("Project"), heads(), await sort("Project")]).toEqual([["apse", "Boat", "Comic", "dene"], ["ascending", "none", "none", "none"], ["dene", "Comic", "Boat", "apse"]]);
    expect([await sort("Threads"), heads(), await sort("Threads")], "as many threads leaves them last active first").toEqual([["Comic", "Boat", "apse", "dene"], ["none", "descending", "none", "none"], ["dene", "Boat", "apse", "Comic"]]);
    expect([await sort("In the background"), heads(), await sort("In the background")], "by how often, and one with nothing set stays last").toEqual([["Comic", "apse", "dene", "Boat"], ["none", "none", "descending", "none"], ["dene", "apse", "Comic", "Boat"]]);
    await sort("Project");
    await click(button(view.host, "making 2"));
    expect([view.names(), await sort("Project")]).toEqual([["Boat", "Comic"], ["Comic", "Boat"]]);
    await view.unmount();
    expect((await page(over)).names(), "it is kept").toEqual(["dene", "Comic", "Boat", "apse"]);
  });

  test("where there is no room for headings a menu sorts by the same columns, marks the one chosen and its way, and isn't there for one project", async () => {
    app.restores.push(() => { localStorage.removeItem("shore.projects.sort"); });
    const over = { projects: [project("boat"), project("apse")], threads: [thread("hull", { project: "boat", last_active: ago(1) })] };
    const view = await page(over);
    const chosen = () => view.host.querySelector<HTMLElement>(".pj-sort > .menu > button");
    const items = async () => { await click(chosen()); return [...view.host.querySelectorAll<HTMLElement>("[role=menu][aria-label='Sort by'] [role=menuitem]")]; };
    const says = async () => await Promise.all((await items()).map(async (item) => [item.textContent, item.getAttribute("aria-current"), await iconsIn(item)]));
    const choose = async (at: number) => { await click(chosen()); await click((await items())[at]); };
    expect([chosen()?.textContent, chosen()?.getAttribute("aria-label"), await says()]).toEqual(["Last active", "Sorted by Last active, descending", [["Project", null, []], ["Threads", null, []], ["In the background", null, []], ["Last active", "true", ["chevronDown 12"]]]]);
    await choose(0);
    expect([chosen()?.textContent, view.names(), await says()]).toEqual(["Project", ["apse", "boat"], [["Project", "true", ["chevronUp 12"]], ["Threads", null, []], ["In the background", null, []], ["Last active", null, []]]]);
    await choose(0);
    expect([chosen()?.getAttribute("aria-label"), view.names()]).toEqual(["Sorted by Project, descending", ["boat", "apse"]]);
    await view.rerender({ projects: [project("boat")] });
    expect(chosen() === null).toBe(true);
  });

  test("opens a project from its row, and the archived ones from their count", async () => {
    const { parseRoute } = await import("../../src/browser/app/routing.ts");
    const view = await page({ projects: [project("boat"), project("attic", { archived: ARCHIVED }), project("cellar", { archived: ARCHIVED })] });
    await click(view.rows()[0]?.querySelector(".pj-open"));
    expect(parseRoute(location.hash)).toEqual({ view: "project", id: "boat" });
    await click(button(view.host, "2 archived projects"));
    expect(parseRoute(location.hash)).toEqual({ view: "archived" });
  });

  test("says when something is being written in a project, in a quiet wake too", async () => {
    const work = { kind: "compaction" as const, character: "ada", thread: "weeds", started_at: ago(0), running_secs: 1 };
    const view = await page({ running: [work], projects: [project("boat"), project("garden")], threads: [thread("hull", { project: "boat", last_active: ago(1) }), thread("weeds", { project: "garden", quiet: true })] });
    expect(view.rows().map((row) => view.text(".sidebar-replying .sr-only", row))).toEqual([[], ["(compacting)"]]);
  });

  test("a folder's chip shows only its projects and keeps that in the address, and any name there that isn't a folder shows them all", async () => {
    const { navigate } = await import("../../src/browser/app/route.ts");
    const view = await page({ projects: [project("boat", { folder: "making" }), project("comic", { folder: "Making" }), project("chess", { folder: "games" }), project("loose"), project("attic", { folder: "old", archived: ARCHIVED })] });
    const all = ["boat", "chess", "comic", "loose"];
    const pushed = spyOn(history, "pushState");
    app.restores.push(() => { pushed.mockRestore(); });
    expect([view.chips(), view.names(), view.host.querySelector("[aria-label^='Options for folder']") === null]).toEqual([[["All 4", "true"], ["games 1", "false"], ["making 2", "false"]], all, true]);
    await click(button(view.host, "making 2"));
    expect([location.hash, view.chips().map(([, on]) => on), view.names(), view.text(".pg-sub")]).toEqual(["#projects/making", ["false", "false", "true"], ["boat", "comic"], ["2 projects are idle."]]);
    await click(button(view.host, "All 4"));
    expect([location.hash, view.names()]).toEqual(["#projects", all]);
    expect(pushed.mock.calls.length, "Back leads to where the page was opened from, not through the folders").toBe(0);
    await acting(() => { navigate({ view: "projects", folder: "MAKING" }); });
    expect(view.names()).toEqual(["boat", "comic"]);
    await acting(() => { navigate({ view: "projects", folder: "old" }); });
    expect([view.names(), view.chips()[0]]).toEqual([all, ["All 4", "true"]]);
    await view.rerender({ projects: [project("loose")] });
    expect(view.chips(), "with no folders there is nothing to choose between").toEqual([]);
  });

  test("the chosen folder's chip is brought into view, as the chips can be more than fit", async () => {
    const seen: unknown[] = [];
    const scrolling = spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function scrolled(this: HTMLElement, how) { seen.push([this.textContent, how]); });
    app.restores.push(() => { scrolling.mockRestore(); });
    const { navigate } = await import("../../src/browser/app/route.ts");
    await page({ projects: [project("boat", { folder: "making" }), project("chess", { folder: "games" })] });
    seen.length = 0;
    await acting(() => { navigate({ view: "projects", folder: "making" }); });
    expect(seen).toEqual([["making 1", { block: "nearest", inline: "nearest" }]]);
  });

  test("a folder's menu makes a project in it, renames it, or removes it and keeps its projects", async () => {
    const { workspace } = app.state();
    const boat = project("boat", { folder: "making" });
    const comic = project("comic", { folder: "making" });
    const chess = project("chess", { folder: "games" });
    const answers: Record<string, ProjectView[]> = {
      "making>Crafts": [{ ...boat, folder: "Crafts" }, { ...comic, folder: "Crafts" }, chess],
      "Crafts>GAMES": [{ ...boat, folder: "games" }, { ...comic, folder: "games" }, chess],
      "games>": [project("boat"), project("comic"), project("chess")],
    };
    const view = await page({ projects: [boat, comic, chess] });
    app.answer((request) => {
      const args = request["args"] as Record<string, string | null> | undefined;
      return request["name"] === "rename_project_folder" ? { character: "ada", projects: answers[`${args?.["from"] ?? ""}>${args?.["to"] ?? ""}`] ?? [] } : undefined;
    });
    const choose = async (label: string, item: string) => { await press((await view.menu(label)).find((each) => each.textContent === item)); };
    const follow = async () => { await view.rerender({ projects: workspace.getSnapshot().projects }); };
    await click(button(view.host, "making 2"));
    expect((await view.menu("Options for folder making")).map((item) => item.textContent)).toEqual(["New project here…", "Rename folder…", "Pin to sidebar", "Remove folder"]);
    await click(view.host.querySelector("[aria-label='Options for folder making']"));
    await choose("Options for folder making", "New project here…");
    const fields = () => [...(dialog()?.querySelectorAll("input") ?? [])];
    expect([words("h2"), fields()[1]?.value, [...(dialog()?.querySelectorAll("datalist option") ?? [])].map((option) => option.getAttribute("value"))]).toEqual([["New project"], "making", ["games", "making"]]);
    await click(button(dialog() ?? document, "Cancel"));
    const since = app.socket().sent.length;
    await choose("Options for folder making", "Rename folder…");
    expect([words("h2"), fields()[0]?.value, button(dialog() ?? document, "Rename").disabled]).toEqual([["Rename making"], "making", true]);
    await type(fields()[0], "   ");
    expect(button(dialog() ?? document, "Rename").disabled, "nor to no name").toBe(true);
    await type(fields()[0], "  Crafts ");
    await press(button(dialog() ?? document, "Rename"));
    await follow();
    expect([dialog() === null, view.toasts(), location.hash, view.names()], "the page follows the folder to its new name").toEqual([true, ["Renamed making to Crafts"], "#projects/Crafts", ["boat", "comic"]]);
    await choose("Options for folder Crafts", "Rename folder…");
    await type(fields()[0], "GAMES");
    await press(button(dialog() ?? document, "Rename"));
    await follow();
    expect([view.toasts().at(-1), location.hash, view.names()], "renamed to another folder it joins it, by the name the daemon kept").toEqual(["Renamed Crafts to games", "#projects/games", ["boat", "chess", "comic"]]);
    await choose("Options for folder games", "Remove folder");
    await follow();
    expect([asked(since, "rename_project_folder"), view.toasts().at(-1), location.hash, view.chips(), view.names()]).toEqual([
      [{ from: "making", to: "Crafts" }, { from: "Crafts", to: "GAMES" }, { from: "games", to: null }], "Removed folder games and kept its 3 projects", "#projects", [], ["boat", "chess", "comic"],
    ]);
  });

  test("a folder with one project says so when it is removed", async () => {
    const view = await page({ projects: [project("boat", { folder: "making" })] });
    app.answer((request) => request["name"] === "rename_project_folder" ? { character: "ada", projects: [project("boat")] } : undefined);
    await click(button(view.host, "making 1"));
    await press((await view.menu("Options for folder making"))[3]);
    expect(view.toasts()).toEqual(["Removed folder making and kept its project"]);
  });

  test("a folder that can't be renamed or removed says why and stays", async () => {
    const view = await page({ projects: [project("boat", { folder: "making" })] });
    app.answer((request) => { if (request["name"] === "rename_project_folder") throw new Error("not now"); return undefined; });
    await click(button(view.host, "making 1"));
    await click((await view.menu("Options for folder making"))[1]);
    await type(dialog()?.querySelector("input"), "Crafts");
    await click(button(dialog() ?? document, "Rename"));
    await until(() => words("[role=alert]").length > 0, "the refusal");
    expect([words("[role=alert]"), location.hash]).toEqual([["not now"], "#projects/making"]);
    await click(button(dialog() ?? document, "Cancel"));
    await click((await view.menu("Options for folder making"))[3]);
    await until(() => view.toasts().length > 0, "the second refusal");
    expect([view.toasts(), location.hash]).toEqual([[["not now", "error"]], "#projects/making"]);
  });

  test("a folder is pinned to the sidebar from beside its chip or from its menu, whatever its letters, and removing it takes its pin", async () => {
    const { pinnedFolders } = app.state();
    app.restores.push(() => { pinnedFolders.set("ada", "making", false); });
    const view = await page({ projects: [project("boat", { folder: "Making" })] });
    expect(view.host.querySelector(".pj-chip-actions") === null, "there is no folder to pin while all are shown").toBe(true);
    await click(button(view.host, "Making 1"));
    const pin = () => view.host.querySelector(".pj-folders .pj-pin");
    const says = () => [pin()?.getAttribute("aria-label"), pin()?.getAttribute("aria-pressed"), pinnedFolders.of("ada")];
    expect(says()).toEqual(["Pin folder Making to the sidebar", "false", []]);
    await click(pin());
    expect(says()).toEqual(["Unpin folder Making", "true", ["making"]]);
    await click(pin());
    expect(says()[1]).toBe("false");
    await click((await view.menu("Options for folder Making"))[2]);
    expect([says(), (await view.menu("Options for folder Making"))[2]?.textContent]).toEqual([["Unpin folder Making", "true", ["making"]], "Unpin"]);
    app.answer((request) => request["name"] === "rename_project_folder" ? { character: "ada", projects: [project("boat")] } : undefined);
    await press([...document.body.querySelectorAll<HTMLButtonElement>("[role=menu] [role=menuitem]")][3]);
    expect([pinnedFolders.of("ada"), location.hash]).toEqual([[], "#projects"]);
  });

  test("a project is pinned to the sidebar from its row, and its menu, from its button or a right click, has what the sidebar's has", async () => {
    const { parseRoute } = await import("../../src/browser/app/routing.ts");
    const { pinnedProjects } = app.state();
    app.restores.push(() => { pinnedProjects.set("ada", "boat", false); });
    const view = await page({ projects: [project("boat", { folder: "making" }), project("loose")] });
    const pins = () => [...view.host.querySelectorAll(".pj-pin")].map((pin) => [pin.getAttribute("aria-label"), pin.getAttribute("aria-pressed")]);
    expect(pins()).toEqual([["Pin boat to the sidebar", "false"], ["Pin loose to the sidebar", "false"]]);
    await click(button(view.host, "Pin boat to the sidebar"));
    expect([pins()[0], pinnedProjects.of("ada")]).toEqual([["Unpin boat", "true"], ["boat"]]);
    const listed = async (label: string) => (await view.menu(label)).map((item) => item.textContent);
    expect(await listed("Options for boat")).toEqual(["New thread", "Open folder", "Edit project…", "Unpin", "Move to another folder…", "Archive…"]);
    await click((await view.menu("Options for boat")).find((item) => item.textContent === "Open folder"));
    expect([location.hash, await listed("Options for boat")], "in the folder there is nowhere to open").toEqual(["#projects/making", ["New thread", "Edit project…", "Unpin", "Move to another folder…", "Archive…"]]);
    await click(button(view.host, "All 2"));
    await click((await view.menu("Options for boat")).find((item) => item.textContent === "Unpin"));
    expect(pinnedProjects.of("ada")).toEqual([]);
    const row = view.rows()[1];
    await acting(() => { row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    const items = [...document.body.querySelectorAll("[role=menu][aria-label='Options for loose'] [role=menuitem]")];
    expect([items.map((item) => item.textContent), row?.classList.contains("menu-open"), row?.querySelector("[aria-haspopup]")?.getAttribute("aria-expanded")]).toEqual([["New thread", "Edit project…", "Pin to sidebar", "Move to folder…", "Archive…"], true, "true"]);
    await click(items[0]);
    expect([parseRoute(location.hash), row?.classList.contains("menu-open")]).toEqual([{ view: "new", project: "loose" }, false]);
  });

  test("a project's menu edits it in the dialog its own page has, filled in with what it has now and the folders there are", async () => {
    const view = await page({ projects: [project("boat", { name: "The boat", folder: "making", instructions: "Plane with the grain.", files: ["plans.md"] }), project("chess", { folder: "games" })] });
    await click((await view.menu("Options for The boat")).find((item) => item.textContent === "Edit project…"));
    const values = [...(dialog()?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea") ?? [])].map((field) => field.value);
    expect([words("h2"), values, [...(dialog()?.querySelectorAll("datalist option") ?? [])].map((option) => option.getAttribute("value"))]).toEqual([["Edit The boat"], ["The boat", "making", "Plane with the grain.", "plans.md"], ["games", "making"]]);
    await acting(() => { dialog()?.dispatchEvent(new Event("cancel", { cancelable: true })); });
    expect(dialog() === null).toBe(true);
  });

  test("a project's menu moves it to a folder, saying the folder as the daemon spells it, or out of the one it is in", async () => {
    const boat = project("boat", { folder: "making" });
    const chess = project("chess", { folder: "games" });
    const view = await page({ projects: [boat, project("loose")] });
    app.answer((request) => {
      const args = request["args"] as { id?: string; folder?: string | null } | undefined;
      return request["name"] === "edit_project" ? { character: "ada", projects: args?.folder === null ? [chess, project("boat"), project("loose")] : [chess, boat, project("loose", { folder: "making" })] } : undefined;
    });
    const folders = () => app.state().workspace.getSnapshot().projects.map((each) => each.folder);
    const since = app.socket().sent.length;
    const ask = async (id: string, label: string) => { await click((await view.menu(`Options for ${id}`)).find((item) => item.textContent === label)); };
    const field = () => dialog()?.querySelector("input");
    await ask("loose", "Move to folder…");
    expect([words("h2"), field()?.value, field()?.getAttribute("data-autofocus"), button(dialog() ?? document, "Move").disabled, words(".form-hint")], "moving nowhere new can't be sent").toEqual([["Move loose"], "", "true", true, ["Select an existing folder or enter a new name. Leave empty to take the project out of its folder."]]);
    await type(field(), "  MAKING ");
    await click(button(dialog() ?? document, "Move"));
    await until(() => dialog() === null, "the move");
    expect(folders(), "the projects are as the daemon says from then on").toEqual(["games", "making", "making"]);
    await ask("boat", "Move to another folder…");
    await type(field(), " Making");
    expect(button(dialog() ?? document, "Move").disabled, "the same folder in other letters is where it is").toBe(true);
    await type(field(), "  ");
    await click(button(dialog() ?? document, "Move"));
    await until(() => dialog() === null, "the second move");
    expect([asked(since, "edit_project"), view.toasts(), folders()]).toEqual([[{ id: "loose", folder: "MAKING" }, { id: "boat", folder: null }], ["Moved loose to making", "Removed boat from its folder"], ["games", undefined, undefined]]);
  });

  test("makes a project in no folder from its New project button", async () => {
    const view = await page({ projects: [project("boat", { folder: "making" })] });
    await click(button(view.host, "New project"));
    expect([words("h2"), [...(dialog()?.querySelectorAll("input") ?? [])].map((input) => input.value)]).toEqual([["New project"], ["", ""]]);
    await click(button(dialog() ?? document, "Cancel"));
    expect(dialog() === null).toBe(true);
  });

  test("with no projects says so, or that they are loading, and while Shore is away nothing but pins can be changed", async () => {
    const view = await page({ status: "connecting" });
    expect([view.text(".pg-empty"), view.text(".pg-sub"), view.host.querySelector("[role=table]") === null]).toEqual([["Loading…"], ["Threads in a project share its instructions, files and model."], true]);
    await view.rerender({ status: "ready" });
    expect(view.text(".pg-empty")).toEqual(["No projects yet."]);
    await view.rerender({ status: "connecting", projects: [project("boat", { folder: "making" })] });
    await click(button(view.host, "making 1"));
    const dead = async (label: string) => (await view.menu(label)).map((item) => [item.textContent, item.disabled]);
    expect([button(view.host, "New project").disabled, button(view.host, "Pin boat to the sidebar").disabled, await dead("Options for folder making"), await dead("Options for boat")]).toEqual([
      true, false, [["New project here…", true], ["Rename folder…", true], ["Pin to sidebar", false], ["Remove folder", true]], [["New thread", true], ["Edit project…", true], ["Pin to sidebar", false], ["Move to another folder…", true], ["Archive…", true]],
    ]);
  });

  test("its icons are a folder for each project, its pin and its options, and the folder's options beside the chips", async () => {
    const view = await page({ projects: [project("boat", { folder: "making" })] });
    await click(button(view.host, "making 1"));
    expect(await iconsIn(view.host)).toEqual(["folder 22", "pin 16", "more 18", "chevronUp 12", "chevronDown 12", "chevronDown 12", "chevronDown 12", "folder 16", "pin 16", "more 16"]);
  });
});

describe("the words about projects", () => {
  test("of the projects never active, those with reminders come first, and either kind goes by name", async () => {
    const { projectLines } = await import("../../src/browser/pages/ProjectsPage.tsx");
    const lines = projectLines(["apse", "barn", "cove", "dene", "eaves", "ford"].map((id) => project(id)), [thread("wade", { project: "ford", last_active: ago(1) })], [reminder(1, { project: "barn" }), reminder(2, { project: "eaves" }), reminder(3, { project: "eaves" })]);
    expect(lines.map((line) => line.project.id)).toEqual(["ford", "barn", "eaves", "apse", "cove", "dene"]);
  });

  test("the summary counts those with threads to open, those that only run in the background and the idle, and leaves out what there is none of", async () => {
    const { projectLines, projectsSummary } = await import("../../src/browser/pages/ProjectsPage.tsx");
    const says = (kinds: string) => {
      const projects = kinds.split("").map((kind, at) => project(`${kind}${String(at)}`));
      const lines = projectLines(projects, projects.filter(({ id }) => id.startsWith("t")).map(({ id }) => thread(`in-${id}`, { project: id })), projects.filter(({ id }) => !id.startsWith("i")).map(({ id }, at) => reminder(at, { project: id })));
      return projectsSummary(lines);
    };
    expect([says("t"), says("tt"), says("b"), says("bb"), says("i"), says("ii"), says("tbi"), says("ttbbii"), says("bi"), says("tii")]).toEqual([
      "1 project has threads to open.", "2 projects have threads to open.", "1 project runs only in the background.", "2 projects run only in the background.", "1 project is idle.", "2 projects are idle.",
      "1 project has threads to open, 1 runs only in the background and 1 is idle.", "2 projects have threads to open, 2 run only in the background and 2 are idle.", "1 project runs only in the background and 1 is idle.", "1 project has threads to open and 2 are idle.",
    ]);
  });

  test("what runs in the background is said once for each rhythm, two at most and then how many more", async () => {
    const { backgroundWords } = await import("../../src/browser/pages/ProjectsPage.tsx");
    const { shortDay } = await import("../../src/browser/pages/Page.tsx");
    const now = Date.now();
    const once = reminder(1);
    const each = (...rhythms: string[]) => rhythms.map((every, at) => reminder(at, { every }));
    const day = shortDay(once.at, now);
    expect([backgroundWords([], [], now), backgroundWords([once], [], now), backgroundWords(each("10m", "10m"), [], now), backgroundWords([...each("1d"), once], [], now), backgroundWords(each("1d", "1w", "2h"), [], now), backgroundWords([...each("1d", "1w", "2h"), once], [], now)]).toEqual([
      undefined, `Once on ${day}`, "Every 10 minutes", `Daily and once on ${day}`, "Daily, weekly and 1 more", "Daily, weekly and 2 more",
    ]);
  });

  test("reminders on a trigger are said by how often they have woken the character, together, after the rhythms of the others", async () => {
    const { backgroundWords } = await import("../../src/browser/pages/ProjectsPage.tsx");
    const now = Date.now();
    const at = (days: number) => new Date(now - days * 24 * 60 * 60_000).toISOString();
    const wakes = (id: number, ...days: number[]) => days.map((each) => ({ thread: thread(`w${String(each)}`), wake: { reminder: id, note: "n", at: at(each) }, ended: "quiet" as const }));
    const mail = (days = 30) => reminder(1, { every: "10m", check: "./mail", created_at: at(days) });
    const often = Array.from({ length: 42 }, (_, index) => index / 7);
    const build = reminder(2, { every: "15m", check: "./build", created_at: at(3) });
    expect([
      backgroundWords([mail()], wakes(1, ...often), now), backgroundWords([mail()], wakes(1, 0, 1, 2, 3, 4, 5, 6), now), backgroundWords([mail()], wakes(1, 0.5, 3, 6, 8, 9), now), backgroundWords([mail()], wakes(1, 5, 20), now),
      backgroundWords([mail()], wakes(1, 8), now), backgroundWords([mail()], wakes(2, 0.5), now),
    ]).toEqual(["About 6 wakes a day", "About 1 wake a day", "About 3 wakes a week", "About 1 wake a week", "No wakes in the last week", "Checked every 10 minutes · no wakes yet"]);
    expect(backgroundWords([mail(), build], [], now), "checked at different times").toBe("No wakes yet");
    expect([backgroundWords([mail(2)], wakes(1, 0.1, 0.2, 1, 1.5), now), backgroundWords([mail(0.1)], wakes(1, 0.05), now)], "a new one by the days it has had, at least one").toEqual(["About 2 wakes a day", "About 1 wake a day"]);
    expect(backgroundWords([mail(), build, reminder(3, { every: "1d" })], [...wakes(1, 1, 2), ...wakes(2, 1)], now)).toBe("Daily · about 3 wakes a week");
  });

  test("how often a project wakes the character is what its schedules come to and what its triggers really did, not how often those are checked", async () => {
    const { wakesADay } = await import("../../src/browser/pages/wakes.ts");
    const now = Date.now();
    const at = (days: number) => new Date(now - days * 24 * 60 * 60_000).toISOString();
    const every = (interval: string, id = 1) => reminder(id, { every: interval });
    const mail = reminder(9, { every: "1m", check: "./mail", created_at: at(30) });
    const wakes = [1, 2, 8].map((days) => ({ thread: thread(`w${String(days)}`), wake: { reminder: 9, note: "n", at: at(days) }, ended: "quiet" as const }));
    expect([wakesADay([], [], now), wakesADay([reminder(1)], [], now), ...["1m", "10m", "1h", "12h", "1d", "2w", "now and then"].map((interval) => wakesADay([every(interval)], [], now))]).toEqual([0, 0, 1440, 144, 24, 2, 1, 1 / 14, 0]);
    expect([wakesADay([mail], [], now), wakesADay([mail], wakes, now), wakesADay([mail, every("1d"), every("12h", 2)], wakes, now)]).toEqual([0, 2 / 7, 3 + 2 / 7]);
  });

  test("an order kept that can't be read is last active first", async () => {
    const { parseSort, sortText } = await import("../../src/browser/pages/project_sort.ts");
    const newest = { by: "last", order: "descending" } as const;
    expect(["", "name", "name sideways", "size ascending", "last descending"].map(parseSort)).toEqual([newest, newest, newest, newest, newest]);
    expect(parseSort(sortText({ by: "threads", order: "ascending" }))).toEqual({ by: "threads", order: "ascending" });
  });

  test("numbers, lists and sentences are written as people write them", async () => {
    const { counted, firstLine, listed, sentenceCase } = await import("../../src/browser/ui/words.ts");
    expect([counted(0, "thread"), counted(1, "thread"), counted(2, "thread")]).toEqual(["0 threads", "1 thread", "2 threads"]);
    expect([listed([]), listed(["a"]), listed(["a", "b"]), listed(["a", "b", "c"])]).toEqual(["", "a", "a and b", "a, b and c"]);
    expect([sentenceCase("every day"), sentenceCase("")]).toEqual(["Every day", ""]);
    expect([firstLine("", 5), firstLine("  one\ntwo ", 5), firstLine("seven", 5), firstLine("eleven", 5), firstLine("🌱🌱🌱🌱🌱", 5), firstLine("🌱🌱🌱🌱🌱🌱", 5)]).toEqual(["", "one", "seven", "elev…", "🌱🌱🌱🌱🌱", "🌱🌱🌱🌱…"]);
  });
});

describe("archiving a project", () => {
  const boat = project("boat", { name: "Boat" });
  const ask = async (over: Partial<ChromeSnapshot>) => {
    const { ArchiveProjectDialog } = await import("../../src/browser/pages/project_dialogs.tsx");
    const closed: string[] = [];
    const view = await mount(<ArchiveProjectDialog state={await chrome({ projects: [boat], ...over })} project={boat} close={() => closed.push("closed")} />);
    const said = words(".form-text").map((each) => each?.trim());
    return { ...view, said, closed };
  };
  const hull = thread("hull", { project: "boat" });
  const swept = thread("swept", { project: "boat", quiet: true });

  test("says which threads go with it, that they come back with it, and what the character loses sight of, with no word of its quiet wakes", async () => {
    const said = async (over: Partial<ChromeSnapshot>) => { const opened = await ask(over); await opened.unmount(); return opened.said; };
    expect(await said({ threads: [hull, thread("gone", { project: "boat", archived: ARCHIVED }), thread("elsewhere")] })).toEqual([
      "This project and its thread will move to Archived. Unarchiving the project brings them back.", "All messages remain searchable.",
    ]);
    expect((await said({ threads: [swept] }))[0]).toBe("This project will move to Archived.");
    expect((await said({ threads: [hull, { ...hull, id: "sail" }, swept] }))[0]).toBe("This project and its 2 threads will move to Archived. Unarchiving the project brings them back.");
    expect(await said({})).toEqual(["This project will move to Archived.", "All messages remain searchable."]);
    expect((await said({ thread: "hull", threads: [hull] }))[0], "the open thread goes too").toBe("This project and its thread will move to Archived. Unarchiving the project brings them back. Shore will switch to your most recently active thread.");
    expect((await said({ thread: "swept", threads: [swept] }))[0], "even when it is a quiet wake").toBe("This project will move to Archived. Shore will switch to your most recently active thread.");
  });

  test("says that its reminders keep going off", async () => {
    const said = async (count: number) => { const opened = await ask({ reminders: Array.from({ length: count }, (_, at) => reminder(at, { project: "boat" })).concat(reminder(9)) }); await opened.unmount(); return opened.said.slice(2); };
    expect([await said(0), await said(1), await said(2)]).toEqual([
      [], ["Its reminder still goes off, in a thread outside the project. Delete it on the project’s page first if you don’t want that."], ["Its 2 reminders still go off, in threads outside the project. Delete them on the project’s page first if you don’t want that."],
    ]);
  });

  test("archives it and lists the threads again, and says what went", async () => {
    const toasts = await toasted();
    app.answer((request) => request["name"] === "edit_project" ? { character: "ada", projects: [{ ...boat, archived: ARCHIVED }], threads: ["hull", "swept"] } : undefined);
    const archive = async (threads: ThreadView[]) => {
      const since = app.socket().sent.length;
      const asking = await ask({ threads });
      expect(words("h2")).toEqual(["Archive Boat?"]);
      await click(button(dialog() ?? document, "Archive"));
      await until(() => asking.closed.length === 1, "the archive");
      await asking.unmount();
      return [asked(since, "edit_project"), asked(since, "list_threads").length];
    };
    const sent = [[{ id: "boat", archived: true }], 1];
    expect([await archive([hull, swept]), await archive([swept]), await archive([])]).toEqual([sent, sent, sent]);
    expect([toasts(), app.state().workspace.getSnapshot().projects.map((each) => each.archived)]).toEqual([["Archived Boat and its thread", "Archived Boat", "Archived Boat"], [ARCHIVED]]);
  });

  test("that is refused says why and stays open, and leaves ticked what was ticked to archive in it", async () => {
    const { selectedIn, selectIn, stopSelecting } = await import("../../src/browser/app/selection.ts");
    app.restores.push(stopSelecting);
    selectIn("ada", "boat", ["hull"]);
    app.answer((request) => { if (request["name"] === "edit_project") throw new Error("Every thread ada has is in it"); return undefined; });
    const asking = await ask({ threads: [hull] });
    await click(button(dialog() ?? document, "Archive"));
    await until(() => words("[role=alert]").length > 0, "the refusal");
    expect([words("[role=alert]"), asking.closed, selectedIn("ada", "boat")]).toEqual([["Every thread ada has is in it"], [], ["hull"]]);
  });

  test("ends the choosing of threads to archive in it, whether any was ticked, but not in another project", async () => {
    const { selectedIn, selectIn, stopSelecting } = await import("../../src/browser/app/selection.ts");
    app.restores.push(stopSelecting);
    app.answer((request) => request["name"] === "edit_project" ? { character: "ada", projects: [{ ...boat, archived: ARCHIVED }], threads: ["hull"] } : undefined);
    const left = async (inside: string, ticked: string[]) => {
      selectIn("ada", inside, ticked);
      const asking = await ask({ threads: [hull] });
      await click(button(dialog() ?? document, "Archive"));
      await until(() => asking.closed.length === 1, "the archive");
      await asking.unmount();
      return selectedIn("ada", inside);
    };
    expect([await left("boat", ["hull"]), await left("boat", []), await left("garden", ["beans"])]).toEqual([undefined, undefined, ["beans"]]);
  });

  test("is undone by unarchiving it, which says what came back with it", async () => {
    const { unarchiveProject } = await import("../../src/browser/pages/project_dialogs.tsx");
    const unarchive = async (back: string[] | undefined, threads: ThreadView[]) => {
      app.answer((request) => request["name"] === "edit_project" ? { character: "ada", projects: [boat], ...(back === undefined ? {} : { threads: back }) } : request["name"] === "list_threads" ? { character: "ada", threads, current: "hull" } : undefined);
      const since = app.socket().sent.length;
      let said = "";
      const { workspace } = app.state();
      const archived = () => workspace.getSnapshot().projects.map((each) => each.archived);
      await acting(() => { workspace.noteProjects([{ ...boat, archived: ARCHIVED }]); });
      expect(archived()).toEqual([ARCHIVED]);
      await acting(async () => { said = await unarchiveProject(boat); });
      expect([asked(since, "edit_project"), archived()]).toEqual([[{ id: "boat", archived: false }], [undefined]]);
      return said;
    };
    expect([await unarchive(["hull", "swept"], [hull, swept, thread("sail", { project: "boat" })]), await unarchive(["swept"], [swept]), await unarchive(undefined, [hull]), await unarchive([], [])]).toEqual([
      "Unarchived Boat with 1 thread", "Unarchived Boat", "Unarchived Boat", "Unarchived Boat",
    ]);
  });
});
