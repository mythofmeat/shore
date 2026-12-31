import { expect, test } from "bun:test";
import type { ComponentProps } from "react";

import type { ProjectView, ThreadView } from "../../src/protocol/operations.ts";
import type { Palette as PaletteType } from "../../src/browser/app/Palette.tsx";
import type { MenuItem } from "../../src/browser/ui/controls.tsx";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, click, mount, type } from "./dom.ts";
import { iconsIn } from "./icons.tsx";

const app = useApp();

const settle = async () => { await acting(() => Bun.sleep(5)); };
const frame = async () => { await acting(async () => { await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve(); }); }); }); };

const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", current: true };
const lamp = (name: string): ThreadView => ({ id: `lamp-${name}`, created_at: "2026-11-02T00:00:00Z", current: false });
const LAMPS = [lamp("a"), lamp("b"), lamp("c")];

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME, ...LAMPS], characters: [{ name: "ada" }, { name: "bo" }], ...over };
}

async function palette(state: ChromeSnapshot, closed: () => void = () => {}, act: (action: string) => void = () => {}, on: Partial<Pick<ComponentProps<typeof PaletteType>, "view" | "page" | "newReminder">> = {}) {
  const { Palette } = await import("../../src/browser/app/Palette.tsx");
  const element = (next: ChromeSnapshot) => <Palette state={next} newReminder={() => {}} {...on} close={closed} act={act} newProject={() => {}} newCharacter={() => {}} openCharacters={() => {}} />;
  const view = await mount(element(state));
  const options = () => [...view.host.querySelectorAll<HTMLButtonElement>("[role=option]")];
  const label = (item: Element) => item.querySelector(".palette-label")?.textContent ?? "";
  const search = () => view.host.querySelector("input[type=search]");
  return {
    ...view,
    labels: () => options().map(label),
    picked: () => options().filter((item) => item.getAttribute("aria-selected") === "true").map(label),
    lit: () => options().filter((item) => item.classList.contains("on")).map(label),
    sections: () => [...view.host.querySelectorAll("[role=listbox] > [role=group]")].map((group) => [group.getAttribute("aria-label"), group.querySelector(".palette-heading")?.textContent ?? null, group.querySelectorAll("[role=option]").length] as const),
    row: (text: string) => options().filter((item) => label(item) === text).map((item) => ({ detail: item.querySelector(".palette-detail")?.textContent, keys: item.querySelector("kbd")?.textContent ?? null })),
    empty: () => view.host.querySelector(".picker-empty")?.textContent,
    search: async (query: string) => { await type(search(), query); },
    press: async (key: string) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      await acting(() => { search()?.dispatchEvent(event); });
      return event.defaultPrevented;
    },
    point: async (index: number) => { await acting(() => { options()[index]?.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })); }); },
    choose: async (text: string) => { await click(options().find((item) => label(item) === text)); },
    rerender: async (next: ChromeSnapshot) => { await view.update(element(next)); },
  };
}

const asked = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);

function watchScrolling(): unknown[][] {
  const scrolled: unknown[][] = [];
  const had = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value(this: HTMLElement, options?: ScrollIntoViewOptions) { scrolled.push([this.querySelector(".palette-label")?.textContent, options]); },
  });
  app.restores.push(() => { if (had === undefined) Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView"); else Object.defineProperty(HTMLElement.prototype, "scrollIntoView", had); });
  return scrolled;
}

test("the palette opens on everything with its first entry picked and small icons, and asks for no settings keys", async () => {
  const since = app.socket().sent.length;
  const view = await palette(await chrome());
  await settle();
  expect(view.labels().slice(0, 6), "the threads come before the commands").toEqual(["lamp-a", "lamp-b", "lamp-c", "New thread", "Regenerate response", "Another take"]);
  expect([view.picked(), view.lit()]).toEqual([["lamp-a"], ["lamp-a"]]);
  expect([...view.host.querySelectorAll(".picker-search svg, [role=option] svg")].map((icon) => icon.getAttribute("width")).filter((width) => width !== "16")).toEqual([]);
  expect(asked(since, "config_schema")).toEqual([]);
});

test("Projects, Activity and Archived say what is there and open their pages, a project opens its own, and with no character none is offered", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { navigate({ view: "chat" }); });
  let closed = 0;
  const projects = [{ id: "stories", name: "Stories", files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user" as const, history: [] }, { id: "old", name: "Old", files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user" as const, history: [], archived: "2026-11-02T00:00:00Z" }];
  const view = await palette(await chrome({ projects }), () => { closed += 1; });
  const detail = (label: string) => [...view.host.querySelectorAll("[role=option]")].find((item) => item.querySelector(".palette-label")?.textContent === label)?.querySelector(".palette-detail")?.textContent;
  expect([detail("Projects"), detail("Activity"), detail("Archived"), detail("Stories"), detail("Old")]).toEqual(["ada · every project", "ada · reminders and wakes", "ada · archived threads and projects", "Project", undefined]);
  await view.choose("Activity");
  expect([location.hash, closed]).toEqual(["#activity", 1]);
  await view.choose("Archived");
  expect([location.hash, closed]).toEqual(["#archived", 2]);
  await view.choose("Stories");
  expect([location.hash, closed]).toEqual(["#project/stories", 3]);
  await view.choose("Projects");
  expect([location.hash, closed]).toEqual(["#projects", 4]);
  await view.rerender(await chrome({ character: null, thread: null, threads: [] }));
  expect(view.labels().filter((label) => ["Projects", "Activity", "Archived", "Stories"].includes(label))).toEqual([]);
});

test("with nothing typed the threads come first: the one visited before this one, then the rest newest first, each with its unread count, and neither the open one nor the archived", async () => {
  const { noteVisit } = await import("../../src/browser/app/recent.ts");
  noteVisit("ada", "lamp-c");
  noteVisit("ada", "story");
  const threads = [HOME, { ...lamp("a"), last_active: "2026-11-05T00:00:00Z", unread: 3 }, { ...lamp("b"), last_active: "2026-11-09T00:00:00Z" }, lamp("c"), { ...lamp("d"), archived: "2026-11-10T00:00:00Z", last_active: "2026-11-11T00:00:00Z" }];
  const view = await palette(await chrome({ threads }));
  expect(view.labels().slice(0, 4)).toEqual(["lamp-c", "lamp-b", "lamp-a", "New thread"]);
  const shown = [...view.host.querySelectorAll("[role=option]")].slice(0, 3).map((item) => [item.querySelector(".sidebar-unread [aria-hidden]")?.textContent ?? null, item.querySelector(".palette-detail")?.textContent]);
  expect(shown).toEqual([[null, "ada"], [null, "ada"], ["3", "ada"]]);
  expect(view.host.querySelectorAll("[role=option] .sidebar-unread"), "only threads with unread replies count them").toHaveLength(1);
  await view.rerender(await chrome({ threads: [HOME, { ...lamp("a"), unread: 1 }] }));
  expect([...view.host.querySelectorAll("[role=option] .sidebar-unread [aria-hidden]")].map((badge) => badge.textContent)).toEqual(["1"]);
});

test("a quiet wake is found by searching and says what it is, but is not listed before that unless it was just visited", async () => {
  const { noteVisit } = await import("../../src/browser/app/recent.ts");
  noteVisit("ada", "lamp-a");
  noteVisit("ada", "story");
  const wake = (id: string, note: string): ThreadView => ({ ...lamp(id), auto_label: true, quiet: true, hidden: "2026-11-08T00:00:00Z", last_active: "2026-11-09T00:00:00Z", wake: { reminder: 1, note, at: "2026-11-09T00:00:00Z" } });
  const threads = [HOME, lamp("a"), wake("b", "Trim the wick."), wake("c", "Fill the oil.")];
  const view = await palette(await chrome({ threads }));
  expect(view.labels().slice(0, 2)).toEqual(["lamp-a", "New thread"]);
  await view.search("wick");
  expect([view.labels(), view.row("Trim the wick.")]).toEqual([["Trim the wick."], [{ detail: "ada · quiet wake", keys: null }]]);
  await view.search("quiet");
  expect(view.labels(), "and the page that lists them all").toContain("Activity");
  await view.search("");
  noteVisit("ada", "lamp-c");
  noteVisit("ada", "story");
  await view.rerender(await chrome({ threads: [...threads] }));
  expect(view.labels().slice(0, 3)).toEqual(["Fill the oil.", "lamp-a", "New thread"]);
});

test("a thread being replied in or compacted says so beside its name, listed or searched for, whichever character it is of", async () => {
  const work = (kind: "message" | "wake" | "compaction", character: string, thread: string) => ({ kind, character, thread, started_at: "2026-11-09T00:00:00Z", running_secs: 0 });
  const allThreads = [{ character: "ada", threads: [HOME, lamp("a"), lamp("b")] }, { character: "bo", threads: [{ ...lamp("x"), id: "shelf" }, { ...lamp("a"), last_active: "2026-11-20T00:00:00Z" }] }];
  const state = await chrome({ threads: [HOME, lamp("a"), lamp("b")], allThreads });
  const view = await palette(state);
  const says = () => [...view.host.querySelectorAll("[role=option]:has(.spinner)")].map((item) => [item.querySelector(".palette-label")?.textContent, item.querySelector(".palette-detail")?.textContent, item.querySelector(".sidebar-replying .sr-only")?.textContent]);
  expect(says()).toEqual([]);
  await view.rerender({ ...state, running: [work("message", "ada", "lamp-a"), work("compaction", "bo", "shelf"), work("message", "ada", "story")] });
  expect(says().toSorted((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([["lamp-a", "ada", "(replying)"], ["shelf", "bo", "(compacting)"]]);
  await view.search("story");
  expect(says(), "the open thread, which is only found by searching").toEqual([["story", "ada · current", "(replying)"]]);
  await view.rerender({ ...state, running: [] });
  expect(says()).toEqual([]);
});

test("Enter on the switcher as it opens goes back to the thread visited before this one", async () => {
  app.answer((request) => request["name"] === "switch_thread" ? { character: "ada", thread: "lamp-b", changed: true } : undefined);
  const { noteVisit } = await import("../../src/browser/app/recent.ts");
  noteVisit("ada", "lamp-b");
  noteVisit("ada", "story");
  const view = await palette(await chrome());
  const since = app.socket().sent.length;
  await view.press("Enter");
  await settle();
  expect(asked(since, "switch_thread")).toEqual([{ name: "lamp-b", resync: true }]);
});

test("other characters' threads are listed under their names, the visit before first wherever it was, and choosing one opens that character on that thread", async () => {
  app.answer((request) => request["name"] === "switch_character" ? { character: "bo", changed: true } : undefined);
  const { noteVisit } = await import("../../src/browser/app/recent.ts");
  noteVisit("bo", "shelf");
  noteVisit("ada", "story");
  const bo = [{ ...HOME, id: "main", current: false }, { ...lamp("x"), id: "rowing", last_active: "2026-11-20T00:00:00Z", unread: 2 }, { ...lamp("y"), id: "shelf" }];
  const view = await palette(await chrome({ allThreads: [{ character: "ada", threads: [HOME] }, { character: "bo", threads: bo }] }));
  const rows = () => [...view.host.querySelectorAll("[role=option]")].slice(0, 3).map((item) => [item.querySelector(".palette-label")?.textContent, item.querySelector(".palette-detail")?.textContent, item.querySelector(".sidebar-unread [aria-hidden]")?.textContent ?? null]);
  expect(rows()).toEqual([["shelf", "bo", null], ["rowing", "bo", "2"], ["lamp-a", "ada", null]]);
  const since = app.socket().sent.length;
  await view.choose("rowing");
  await settle();
  expect(app.sent(since).filter((request) => String(request["name"]).startsWith("switch_")).map((request) => [request["name"], request["args"]])).toEqual([
    ["switch_character", { name: "bo", thread: "rowing" }],
  ]);
});

test("Another take from the palette opens its dialog, and isn't offered for a thread kept to read", async () => {
  const { CONVERSATION_DIALOG_EVENT } = await import("../../src/browser/app/intents.ts");
  const heard: unknown[] = [];
  const hear = (event: Event) => { heard.push((event as CustomEvent).detail); };
  addEventListener(CONVERSATION_DIALOG_EVENT, hear);
  app.restores.push(() => { removeEventListener(CONVERSATION_DIALOG_EVENT, hear); });
  const view = await palette(await chrome());
  const since = app.socket().sent.length;
  await view.choose("Another take");
  await frame();
  expect([heard, app.sent(since).filter((request) => request["type"] === "regen")]).toEqual([["take"], []]);
  await view.unmount();
  const kept = await palette(await chrome({ threads: [{ ...HOME, archived: "2026-11-27T10:00:00Z" }, ...LAMPS] }));
  expect(kept.labels().filter((label) => label.includes("take"))).toEqual([]);
});

test("on a page that shows no thread the palette offers nothing for the one left behind, and what a project's page is about can be done from there", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { navigate({ view: "chat" }); });
  const { noteVisit } = await import("../../src/browser/app/recent.ts");
  noteVisit("ada", "story");
  navigate({ view: "project", id: "garden" });
  const did: string[] = [];
  const item = (label: string, disabled = false): MenuItem => ({ label, icon: "edit", disabled, onSelect: () => { did.push(label); } });
  const page = { kind: "Project", name: "Garden", items: [item("New thread"), item("Edit project…"), item("Unpin", true), "separator" as const, item("Archive…")] };
  const view = await palette(await chrome(), () => { did.push("closed"); }, undefined, { view: "project", page, newReminder: () => { did.push("reminder"); } });
  expect(view.sections().slice(1, 3).map(([name, , count]) => [name, count]), "only a new thread, and the project's own menu without what can't be done").toEqual([["Thread", 1], ["Project", 2]]);
  expect([view.labels()[0], view.row("Archive…"), view.labels().filter((label) => /Regenerate|Archive thread|Pin thread|Compact|Fork|Edit thread|Images|system/u.test(label))]).toEqual(["story", [{ detail: "Garden", keys: null }], []]);
  await view.choose("Edit project…");
  await view.choose("New reminder");
  expect([did, location.hash]).toEqual([["closed", "Edit project…", "closed", "reminder"], "#project/garden"]);
});

test("the palette opens each folder that has a live project, and on a folder's page has the folder's menu", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { navigate({ view: "chat" }); });
  const project = (id: string, folder: string, archived?: string): ProjectView => ({ id, name: id, folder, files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user", history: [], ...(archived === undefined ? {} : { archived }) });
  const projects = [project("boat", "making"), project("comic", "Making"), project("attic", "old", "2026-11-02T00:00:00Z")];
  const did: string[] = [];
  const page = { kind: "Folder", name: "making", items: [{ label: "Rename folder…", icon: "edit" as const, onSelect: () => { did.push("rename"); } }] };
  const view = await palette(await chrome({ projects }), () => {}, undefined, { view: "projects", page });
  expect([view.row("making"), view.row("old"), view.row("Rename folder…")]).toEqual([[{ detail: "Folder", keys: null }], [], [{ detail: "making", keys: null }]]);
  expect(view.sections().map(([name]) => name)).toContain("Folder");
  await view.search("omi");
  expect([view.row("comic"), view.row("boat")], "a project is found by part of its name").toEqual([[{ detail: "Project in Making", keys: null }], []]);
  await view.search("aki");
  expect([view.row("making"), view.row("old")], "and so is a folder").toEqual([[{ detail: "Folder", keys: null }], []]);
  await view.search("");
  await view.choose("Rename folder…");
  await view.choose("making");
  expect([did, location.hash]).toEqual([["rename"], "#projects/making"]);
});

test("on the new thread page the palette is about the new thread: only its model is offered, without leaving the page, and the thread opened before it is one to go back to", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  const { noteVisit } = await import("../../src/browser/app/recent.ts");
  const { CONVERSATION_DIALOG_EVENT } = await import("../../src/browser/app/intents.ts");
  let heard: unknown[] = [];
  const hear = (event: Event) => { heard.push((event as CustomEvent).detail); };
  addEventListener(CONVERSATION_DIALOG_EVENT, hear);
  app.restores.push(() => { removeEventListener(CONVERSATION_DIALOG_EVENT, hear); navigate({ view: "chat" }); });
  noteVisit("ada", "lamp-b");
  noteVisit("ada", "story");
  const about = ["New thread", "Choose a model"];
  for (const archived of [{}, { archived: "2026-11-27T10:00:00Z" }]) {
    navigate({ view: "new", project: "garden" });
    const view = await palette(await chrome({ threads: [{ ...HOME, ...archived }, ...LAMPS] }), undefined, undefined, { view: "new" });
    const threads = "archived" in archived ? ["lamp-a", "lamp-b", "lamp-c"] : ["story", "lamp-a", "lamp-b", "lamp-c"];
    expect(view.labels().slice(0, threads.length + about.length + 1)).toEqual([...threads, ...about, "Projects"]);
    const since = app.socket().sent.length;
    heard = [];
    await view.choose("Choose a model");
    expect([location.hash, heard]).toEqual(["#new/garden", ["model"]]);
    expect(app.sent(since)).toEqual([]);
    await view.unmount();
  }
  const view = await palette(await chrome(), undefined, undefined, { view: "new" });
  await view.search("story");
  expect(view.row("story"), "it is not the open thread").toEqual([{ detail: "ada", keys: null }]);
  await view.press("Enter");
  expect(location.hash).toBe("");
});

test("a thread is found by its name or its label", async () => {
  const view = await palette(await chrome({ threads: [HOME, { ...lamp("a"), label: "Harbour lights" }, lamp("b")] }));
  await view.search("lamp-a");
  expect(view.labels()).toEqual(["Harbour lights"]);
  await view.search("harbour");
  expect(view.labels()).toEqual(["Harbour lights"]);
});

test("a character is found by part of its name, and one whose name doesn't hold it isn't", async () => {
  const view = await palette(await chrome({ characters: [{ name: "ada" }, { name: "bo" }, { name: "Marguerite" }] }));
  await view.search("guer");
  expect(view.labels()).toEqual(["Go to Marguerite"]);
  await view.search("bo");
  expect(view.labels()).toContain("Go to bo");
  expect(view.labels()).not.toContain("Go to Marguerite");
});

test("an archived thread is never listed or found, be it another character's, the one visited before this one or the open one", async () => {
  const { noteVisit } = await import("../../src/browser/app/recent.ts");
  noteVisit("ada", "lamp-a");
  noteVisit("ada", "story");
  const archived = "2026-11-10T00:00:00Z";
  const threads = [{ ...HOME, archived }, { ...lamp("a"), archived }, lamp("b")];
  const view = await palette(await chrome({ threads, allThreads: [{ character: "ada", threads }, { character: "bo", threads: [{ ...lamp("c"), archived }, lamp("d")] }] }));
  expect(view.labels().slice(0, 3)).toEqual(["lamp-b", "lamp-d", "New thread"]);
  await view.search("lamp");
  expect(view.labels()).toEqual(["lamp-b", "lamp-d"]);
  await view.search("story");
  expect(view.labels()).toEqual([]);
});

test("typing archive puts archiving the open thread first, over a thread named for it and the page of archived threads", async () => {
  const { THREAD_DIALOG_EVENT } = await import("../../src/browser/app/intents.ts");
  const heard: unknown[] = [];
  const hear = (event: Event) => { heard.push((event as CustomEvent).detail); };
  addEventListener(THREAD_DIALOG_EVENT, hear);
  app.restores.push(() => { removeEventListener(THREAD_DIALOG_EVENT, hear); });
  const view = await palette(await chrome({ threads: [HOME, { ...lamp("a"), archived: "2026-11-10T00:00:00Z" }, { ...lamp("b"), label: "The archive" }] }));
  for (const query of ["arch", "archive", "Archive t", "delete"]) {
    await view.search(query);
    expect(view.picked(), query).toEqual(["Archive thread"]);
  }
  await view.search("archive");
  expect(view.labels()).toEqual(["Archive thread", "The archive", "Archived"]);
  expect(view.row("Archive thread")).toEqual([{ detail: "Thread", keys: "Alt A" }]);
  await view.press("Enter");
  expect(heard).toEqual([{ kind: "archive", threads: ["story"] }]);
});

test("a search finds the open thread too and says it is open, finds settings pages by what is on them, and shows its results as one list", async () => {
  const view = await palette(await chrome());
  expect(view.labels()).not.toContain("story");
  await view.search("story");
  expect([view.labels(), view.row("story")]).toEqual([["story"], [{ detail: "ada · current", keys: null }]]);
  await view.search("dark");
  expect(view.labels()).toEqual(["Appearance"]);
  await view.search("pause wakes");
  expect(view.labels()).toEqual(["Usage & limits"]);
  await view.search("wakes");
  expect(view.labels(), "the wakes themselves come first").toEqual(["Activity", "Usage & limits"]);
  await view.search("lamp");
  expect(view.sections()).toEqual([["Results", null, 3]]);
});

test("with nothing typed the commands are under headings, after no more than six threads, and the ones with a shortcut show its first key", async () => {
  localStorage.setItem("shore.key-bindings", JSON.stringify({ "new-thread": ["Alt+N", "Alt+Y"], settings: [] }));
  app.restores.push(() => { localStorage.clear(); });
  const view = await palette(await chrome({ threads: [HOME, ...["a", "b", "c", "d", "e", "f", "g"].map(lamp)] }));
  expect(view.sections().map(([name, heading]) => [name, heading])).toEqual(["Recent threads", "Thread", "Pages and projects", "Navigation", "Characters", "Settings"].map((name) => [name, name]));
  expect(view.sections()[0]?.[2]).toBe(6);
  expect([view.row("New thread"), view.row("Settings"), view.row("Keyboard shortcuts"), view.row("Fork thread"), view.row("Show or hide the sidebar"), ...["Show keyboard shortcuts", "Go to the sidebar, or back", "Edit thread", "Another take", "Choose a model", "Compact thread", "Regenerate response", "Pin thread", "Archive thread", "All characters"].map(view.row)]).toEqual([
    [{ detail: "", keys: "Alt N" }], [{ detail: "Last visited page", keys: null }], [{ detail: "Settings · Chat", keys: null }], [{ detail: "", keys: null }], [{ detail: "", keys: "Ctrl \\" }],
    ...["F1", "Alt T", "F2", "Alt Shift R", "Alt M", null, "Alt R", "Alt P", "Alt A"].map((keys) => [{ detail: "", keys }]), [{ detail: "Characters · pin and search", keys: "Ctrl Shift K" }],
  ]);
});

test("Settings opens the page last looked at", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { navigate({ view: "chat" }); localStorage.clear(); });
  navigate({ view: "settings", page: "usage" });
  navigate({ view: "chat" });
  const view = await palette(await chrome());
  await view.search("settings");
  expect(view.picked()).toEqual(["Settings"]);
  await view.press("Enter");
  expect(location.hash).toBe("#settings/usage");
  await view.unmount();
  localStorage.clear();
  for (const [character, page] of [["ada", "models"], [null, "providers"]] as const) {
    navigate({ view: "chat" });
    localStorage.clear();
    const fresh = await palette(await chrome({ character }));
    await fresh.choose("Settings");
    expect(location.hash, "or one to begin with").toBe(`#settings/${page}`);
    await fresh.unmount();
  }
});

test("the open thread can be pinned, unpinned and unarchived, and an archived one offers nothing that writes to it or files it", async () => {
  const writes = ["Another take", "Compact thread", "Choose a model", "Move thread to project", "Pin thread", "Unpin thread", "Hide thread", "Unhide thread", "Archive thread", "Add system message", "Unarchive thread"];
  const view = await palette(await chrome());
  const offered = () => view.labels().filter((label) => writes.includes(label));
  expect(offered()).toEqual(["Another take", "Choose a model", "Move thread to project", "Pin thread", "Hide thread", "Archive thread", "Compact thread", "Add system message"]);
  const since = app.socket().sent.length;
  await view.choose("Pin thread");
  await view.rerender(await chrome({ threads: [{ ...HOME, pinned: "2026-11-03T00:00:00Z" }, ...LAMPS] }));
  expect(offered()).toContain("Unpin thread");
  await view.choose("Unpin thread");
  expect(asked(since, "thread_pin")).toEqual([{ name: "story", pinned: true }, { name: "story", pinned: false }]);
  const iconOf = async (label: string) => await iconsIn([...document.body.querySelectorAll("[role=option]")].find((item) => item.textContent.startsWith(label)) ?? document.createElement("i"));
  expect(await iconOf("Hide thread")).toEqual(["hide 16"]);
  await view.choose("Hide thread");
  await view.rerender(await chrome({ threads: [{ ...HOME, hidden: "2026-11-03T00:00:00Z" }, ...LAMPS] }));
  expect(await iconOf("Unhide thread")).toEqual(["show 16"]);
  await view.choose("Unhide thread");
  expect(asked(since, "thread_hide")).toEqual([{ name: "story", hidden: true }, { name: "story", hidden: false }]);
  await view.rerender(await chrome({ threads: [{ ...HOME, archived: "2026-11-03T00:00:00Z" }, ...LAMPS] }));
  expect(offered()).toEqual(["Unarchive thread"]);
  expect(view.labels().slice(3, 8)).toEqual(["New thread", "Unarchive thread", "Fork thread", "Edit thread", "Images"]);
  await view.choose("Unarchive thread");
  expect(asked(since, "unarchive_thread")).toEqual([{ name: "story" }]);
  await view.rerender(await chrome({ thread: null }));
  expect(offered(), "with no thread open there is none to file").toEqual(["Another take", "Choose a model", "Compact thread", "Add system message"]);
});

test("what a shortcut does can be chosen from the palette, which leaves the doing to the shell, and with no character only the sidebar and the list of shortcuts are left", async () => {
  const steps: string[] = [];
  const view = await palette(await chrome(), () => { steps.push("closed"); }, (action) => { steps.push(action); });
  for (const label of ["New thread", "Previous thread", "Next thread", "Next thread with unread messages", "Focus the message box", "Go to the sidebar, or back", "Show or hide the sidebar", "Show keyboard shortcuts"]) await view.choose(label);
  expect(steps).toEqual(["new-thread", "previous-thread", "next-thread", "next-unread-thread", "focus", "threads", "sidebar", "help"].flatMap((action) => ["closed", action]));
  for (const [query, label] of [["unread", "Next thread with unread messages"], ["compose", "Focus the message box"], ["toggle", "Show or hide the sidebar"], ["thread list", "Go to the sidebar, or back"], ["hotkeys cheat", "Show keyboard shortcuts"]] as const) {
    await view.search(query);
    expect(view.picked(), query).toEqual([label]);
  }
  await view.search("");
  await view.rerender(await chrome({ character: null, thread: null, threads: [] }));
  expect(view.sections().find(([name]) => name === "Navigation")).toEqual(["Navigation", "Navigation", 3]);
  for (const label of ["Go to the sidebar, or back", "Show or hide the sidebar", "Show keyboard shortcuts"]) expect(view.labels()).toContain(label);
});

test("a new search scrolls back to its first result", async () => {
  const scrolled = watchScrolling();
  const view = await palette(await chrome());
  scrolled.length = 0;
  await view.search("lamp");
  expect(scrolled).toEqual([["lamp-a", { block: "nearest" }]]);
});

test("a search shows at most sixty results", async () => {
  const many = Array.from({ length: 61 }, (_, index) => lamp(String(index)));
  const view = await palette(await chrome({ threads: [HOME, ...many] }));
  await view.search("lamp");
  expect(view.labels()).toHaveLength(60);
});

test("typing, the pointer and the arrow keys pick a command, the pick stays put as the list changes, and Enter runs it from wherever the user is", async () => {
  app.answer((request) => request["name"] === "switch_thread" ? { character: "ada", thread: "lamp-a", changed: true } : undefined);
  const { navigate } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { navigate({ view: "chat" }); });
  const scrolled = watchScrolling();
  const { noteVisit } = await import("../../src/browser/app/recent.ts");
  noteVisit("ada", "lamp-a");
  let closed = 0;
  const state = await chrome();
  const view = await palette(state, () => { closed += 1; });

  await view.point(2);
  expect(view.picked()).toEqual(view.labels().slice(2, 3));
  await view.search("lamp");
  expect(view.labels()).toEqual(["lamp-a", "lamp-b", "lamp-c"]);
  expect(view.picked()).toEqual(["lamp-a"]);

  expect(await view.press("ArrowDown")).toBe(true);
  expect([view.picked(), view.lit()]).toEqual([["lamp-b"], ["lamp-b"]]);
  expect(scrolled.at(-1)).toEqual(["lamp-b", { block: "nearest" }]);
  await view.press("ArrowDown");
  await view.press("ArrowDown");
  expect(view.picked()).toEqual(["lamp-c"]);
  await view.rerender({ ...state, threads: [HOME, ...LAMPS, lamp("d")] });
  expect(view.picked()).toEqual(["lamp-c"]);

  expect(await view.press("ArrowUp")).toBe(true);
  expect(view.picked()).toEqual(["lamp-b"]);
  await view.press("ArrowUp");
  await view.press("ArrowUp");
  expect(view.picked()).toEqual(["lamp-a"]);

  await view.point(3);
  expect(view.picked()).toEqual(["lamp-d"]);
  await view.rerender({ ...state, threads: [HOME, lamp("a")] });
  expect([view.labels(), view.picked()]).toEqual([["lamp-a"], ["lamp-a"]]);
  expect(closed).toBe(0);

  navigate({ view: "settings", page: "models" });
  const since = app.socket().sent.length;
  expect(await view.press("Enter")).toBe(true);
  await settle();
  expect([closed, location.hash]).toEqual([1, ""]);
  expect(asked(since, "switch_thread")).toEqual([{ name: "lamp-a", resync: true }]);
});

const entry = (key: string, settable = true) => ({ key, kind: "string", type: "String", settable, optional: true, restart_required: false, secret: false, values: [] });
const schemaOf = (...schema: ReturnType<typeof entry>[]) => ({ sources: { chat_models: [], tools: [], characters: [], providers: [] }, schema });

test("a shortcut that is no command is found by what it does, with the keys the user chose, and opens the page that changes them; one that is a command is listed once", async () => {
  localStorage.setItem("shore.key-bindings", JSON.stringify({ stop: ["Alt+S", "Escape"], "edit-last": [] }));
  app.answer((request) => request["name"] === "config_schema" ? schemaOf() : undefined);
  const { navigate } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { navigate({ view: "chat" }); localStorage.clear(); });
  const view = await palette(await chrome());
  expect(view.labels().filter((label) => /Previous response|Next response|Scroll|Send/.test(label)), "none is listed until it is looked for").toEqual([]);
  await view.search("shortcut");
  await settle();
  expect(view.labels(), "commands come before keys that are only listed").toEqual(["Show keyboard shortcuts", "Keyboard shortcuts", "Send (Shift+Enter for a newline)", "Edit last message (when input is empty)", "Previous response (when input is empty)", "Next response (when input is empty)", "Stop response, or select a message",
    "Select the message above", "Select the message below", "Copy message", "Quote message", "Edit message", "Delete message", "Like response", "Dislike response", "Show its previous response", "Show its next response", "Open or close its reasoning and tools", "Back to the message box", "Scroll the thread",
    "Move between rows", "Fold or unfold a group or project", "Open a row’s menu", "Back to the thread"]);
  expect([view.row("Stop response, or select a message"), view.row("Edit last message (when input is empty)"), view.row("Scroll the thread")]).toEqual([
    [{ detail: "Shortcut · Alt+S, Esc", keys: null }], [{ detail: "Shortcut · unassigned", keys: null }], [{ detail: "Shortcut · ↑, ↓, PgUp, PgDn, Home, End", keys: null }],
  ]);
  await view.search("command palette");
  expect(view.labels(), "it is open already").toEqual([]);
  await view.search("stop");
  await view.press("Enter");
  expect(location.hash).toBe("#settings/keyboard");
});

test("a search asks for the settings keys once, lists the ones that can be set after everything else it found, and opens the one chosen", async () => {
  app.answer((request) => request["name"] === "config_schema" ? HOLD : undefined);
  const { navigate } = await import("../../src/browser/app/route.ts");
  const { takeConfigSearch } = await import("../../src/browser/app/intents.ts");
  app.restores.push(() => { navigate({ view: "chat" }); takeConfigSearch(); });
  let closed = 0;
  const view = await palette(await chrome(), () => { closed += 1; });
  const since = app.socket().sent.length;
  await view.search("max_tok");
  await settle();
  expect([view.labels(), view.empty()]).toEqual([[], "Searching settings…"]);
  await view.search("model");
  const before = view.labels();
  expect(before).toContain("Choose a model");
  const [schema] = app.sent(since).filter((request) => request["name"] === "config_schema");
  await acting(async () => {
    app.socket().receive({ type: "command_output", rid: schema?.["rid"], name: "config_schema", data: schemaOf(entry("defaults.model"), entry("model"), entry("chat.max_tokens"), entry("dirs.model", false), entry("providers.<name>.model")) });
    app.socket().receive({ type: "request_finished", rid: schema?.["rid"], outcome: "completed" });
    await Bun.sleep(5);
  });
  expect(view.labels()).toEqual([...before, "model", "defaults.model"]);
  expect(view.row("defaults.model")).toEqual([{ detail: "Settings key", keys: null }]);
  await view.search("zzz");
  expect([view.labels(), view.empty()]).toEqual([[], "No matching commands."]);
  await view.search("");
  expect(view.labels(), "they are only for searches").not.toContain("defaults.model");
  await view.search("max_tok");
  expect(view.picked()).toEqual(["chat.max_tokens"]);
  await view.press("Enter");
  expect([closed, location.hash, takeConfigSearch()]).toEqual([1, "#settings/configuration", "chat.max_tokens"]);
  expect(asked(since, "config_schema")).toEqual([{}]);
});

test("a command is put before a thread whose name fits as well", async () => {
  const view = await palette(await chrome({ threads: [HOME, { ...lamp("a"), label: "Model railway" }, { ...lamp("b"), label: "Send flowers" }] }));
  await view.search("model");
  expect(view.labels().slice(0, 3)).toEqual(["Choose a model", "Model railway", "Models"]);
  await view.search("send");
  expect(view.labels()[0], "and a thread before a shortcut that is only to be read about").toBe("Send flowers");
});

test("Enter pressed before the settings keys have come does not blindly execute whatever loads later", async () => {
  app.answer((request) => request["name"] === "config_schema" ? HOLD : undefined);
  const { navigate } = await import("../../src/browser/app/route.ts");
  const { takeConfigSearch } = await import("../../src/browser/app/intents.ts");
  app.restores.push(() => { navigate({ view: "chat" }); takeConfigSearch(); });
  const early = async (steps: (view: Awaited<ReturnType<typeof palette>>) => Promise<void>) => {
    navigate({ view: "chat" });
    let closed = 0;
    const since = app.socket().sent.length;
    const view = await palette(await chrome(), () => { closed += 1; });
    await steps(view);
    await settle();
    const before = closed;
    const [schema] = app.sent(since).filter((request) => request["name"] === "config_schema");
    await acting(async () => {
      app.socket().receive({ type: "command_output", rid: schema?.["rid"], name: "config_schema", data: schemaOf(entry("chat.max_tokens"), entry("chat.max_turns")) });
      app.socket().receive({ type: "request_finished", rid: schema?.["rid"], outcome: "completed" });
      await Bun.sleep(5);
    });
    await view.unmount();
    return [before, closed, location.hash, takeConfigSearch()];
  };
  expect(await early(async (view) => { await view.search("max_t"); await view.press("Enter"); })).toEqual([0, 0, "", ""]);
  expect(await early(async (view) => { await view.search("appearance"); await view.press("Enter"); })).toEqual([1, 1, "#settings/appearance", ""]);
});

test("a search works while the settings keys can't be had: none are asked for until Shore is connected, and a failure to get them leaves the rest", async () => {
  app.answer((request) => request["name"] === "config_schema" ? HOLD : undefined);
  app.restores.push(() => { app.state().workspace.dismissError(); });
  const since = app.socket().sent.length;
  const view = await palette(await chrome({ status: "connecting" }));
  await view.search("zzz");
  expect([asked(since, "config_schema"), view.empty()]).toEqual([[], "No matching commands."]);
  await view.rerender(await chrome());
  await settle();
  expect([asked(since, "config_schema"), view.empty()]).toEqual([[{}], "Searching settings…"]);
  const [schema] = app.sent(since).filter((request) => request["name"] === "config_schema");
  await acting(async () => {
    app.socket().receive({ type: "error", rid: schema?.["rid"], code: "internal_error", message: "No." });
    app.socket().receive({ type: "request_finished", rid: schema?.["rid"], outcome: "failed" });
    await Bun.sleep(5);
  });
  expect(view.empty()).toBe("No matching commands.");
  await view.search("lamp");
  expect(view.labels()).toEqual(["lamp-a", "lamp-b", "lamp-c"]);
});

test("the palette opens thread and conversation dialogs for the open thread, and a character's chat from wherever the user is", async () => {
  app.answer((request) => request["name"] === "switch_character" ? { character: "bo", changed: true } : undefined);
  const { navigate } = await import("../../src/browser/app/route.ts");
  const { CONVERSATION_DIALOG_EVENT, THREAD_DIALOG_EVENT } = await import("../../src/browser/app/intents.ts");
  app.restores.push(() => { navigate({ view: "chat" }); });
  const heard: unknown[] = [];
  const listen = (name: string) => {
    const hear = (event: Event) => { heard.push([name, (event as CustomEvent).detail]); };
    addEventListener(name, hear);
    app.restores.push(() => { removeEventListener(name, hear); });
  };
  listen(THREAD_DIALOG_EVENT);
  listen(CONVERSATION_DIALOG_EVENT);
  const view = await palette(await chrome());
  await view.choose("Fork thread");
  await view.choose("Compact thread");
  expect(heard).toEqual([[THREAD_DIALOG_EVENT, { kind: "fork", threads: ["story"] }], [CONVERSATION_DIALOG_EVENT, "compact"]]);

  navigate({ view: "settings", page: "models" });
  const since = app.socket().sent.length;
  await view.choose("Go to bo");
  await settle();
  expect([location.hash, asked(since, "switch_character")]).toEqual(["", [{ name: "bo" }]]);
});

test("the search box says which command is picked for a screen reader, and none when nothing is found, and only it is a stop for Tab", async () => {
  const view = await palette(await chrome());
  const said = () => {
    const id = view.host.querySelector("input[type=search]")?.getAttribute("aria-activedescendant") ?? null;
    return id === null ? null : document.getElementById(id)?.querySelector(".palette-label")?.textContent;
  };
  expect([said(), new Set([...view.host.querySelectorAll("[role=option]")].map((item) => item.getAttribute("tabindex")))]).toEqual(["lamp-a", new Set(["-1"])]);
  await view.press("ArrowDown");
  expect(said()).toBe("lamp-b");
  await view.search("lamp-c");
  expect([view.labels(), said()]).toEqual([["lamp-c"], "lamp-c"]);
  await view.search("nothing is called this");
  await settle();
  expect([view.labels(), said()]).toEqual([[], null]);
});

test("regenerating from the palette asks for another reply", async () => {
  const view = await palette(await chrome());
  const since = app.socket().sent.length;
  await view.choose("Regenerate response");
  expect(app.sent(since).filter((request) => request["type"] === "regen").length).toBe(1);
});
