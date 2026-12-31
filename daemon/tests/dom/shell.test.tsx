import { expect, spyOn, test } from "bun:test";

import type { ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { HOLD, useApp } from "./app.ts";
import { HISTORY, replace } from "./daemon.ts";
import { acting, click, mount, phoneBack, type } from "./dom.ts";

const app = useApp();
const present = (found: Element | null | undefined): boolean => found !== null && found !== undefined;

const settle = async () => { await acting(() => Bun.sleep(5)); };
const frame = async () => { await acting(async () => { await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve(); }); }); }); };

const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", current: true };
const SIDE: ThreadView = { id: "side", created_at: "2026-11-02T00:00:00Z", current: false };
const NOTES: ThreadView = { id: "notes", created_at: "2026-11-03T00:00:00Z", current: false };
const MOD = { ctrlKey: true };
const START = "/workspace/ada/story";

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME, SIDE], ...over };
}

async function shell(over: Partial<ChromeSnapshot> = {}) {
  const { Shell } = await import("../../src/browser/app/Shell.tsx");
  const { navigate } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { navigate({ view: "chat" }); history.replaceState(null, "", START); localStorage.clear(); });
  serve();
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  await acting(() => { for (const shown of toasts.getSnapshot()) toasts.dismiss(shown.id); });
  const view = await mount(<Shell state={await chrome(over)} />);
  await settle();
  const root = () => view.host.querySelector(".shell");
  return {
    ...view,
    rerender: async (next: Partial<ChromeSnapshot>) => { await view.update(<Shell state={await chrome(next)} />); await settle(); },
    layout: () => [root()?.getAttribute("data-layout"), root()?.getAttribute("data-sidebar"), view.host.querySelector("aside.sidebar") !== null, view.host.querySelector(".scrim") !== null],
    dialog: () => document.body.querySelector("dialog h2")?.textContent,
  };
}

async function press(key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body): Promise<KeyboardEvent> {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, composed: true, ...init });
  await acting(() => { target.dispatchEvent(event); });
  await settle();
  return event;
}

function screen(narrow: boolean) {
  const original = globalThis.matchMedia.bind(globalThis);
  const listeners = new Set<() => void>();
  let matches = narrow;
  replace(app.restores, globalThis, "matchMedia", (query: string) => query !== "(max-width: 860px)" ? original(query) : {
    matches, media: query,
    addEventListener: (_: string, listener: () => void) => { listeners.add(listener); },
    removeEventListener: (_: string, listener: () => void) => { listeners.delete(listener); },
  });
  return { set: async (next: boolean) => { matches = next; await acting(() => { for (const listener of listeners) listener(); }); } };
}

const MODELS = {
  models: { anthropic: [{ name: "opus", qualified_name: "anthropic:opus", sdk: "anthropic", model_id: "opus", source: "static", hidden: false, favorite: false }] }, active: "anthropic:opus",
  roles: [{ role: "chat", model: "anthropic:opus", source: "character" }], include_hidden: false, favorites_only: false, favorite_count: 0, hidden_count: 0,
};
const SETTINGS = { model: "anthropic:opus", provider: "anthropic", model_id: "opus", effective_sampler: {}, saved_global: {}, saved_character: {}, setting_schema: [], scopes: {} };

function serve(): void {
  app.answer((request) => {
    switch (request["name"]) {
      case "list_models": return MODELS;
      case "model_settings": return SETTINGS;
      case "switch_thread": return { character: "ada", thread: (request["args"] as { name: string }).name, changed: false };
      default: return undefined;
    }
  });
}

const made = (since: number) => app.sent(since).filter((request) => request["name"] === "create_thread");
const switched = (since: number) => app.sent(since).filter((request) => request["name"] === "switch_thread").map((request) => request["args"]);

test("on a wide screen the sidebar shows until it is collapsed or hidden, and the choice is kept", async () => {
  const view = await shell();
  expect(view.layout()).toEqual(["desktop", "open", true, false]);
  expect(view.dialog(), "no dialog is open to start with").toBeUndefined();
  await click(view.host.querySelector("[aria-label='Collapse sidebar']"));
  expect([view.layout(), localStorage.getItem("shore.sidebar")]).toEqual([["desktop", "closed", false, false], "false"]);
  const shown = await press("\\", MOD);
  expect([view.layout(), localStorage.getItem("shore.sidebar"), shown.defaultPrevented, location.hash]).toEqual([["desktop", "open", true, false], "true", true, ""]);
  await press("\\", MOD);
  expect(view.layout()).toEqual(["desktop", "closed", false, false]);
});

test("on a wide screen the sidebar is as wide as was chosen at its edge, kept for this browser, and the narrow screen's drawer has no edge to drag", async () => {
  localStorage.setItem("shore.sidebar-width", "400");
  const size = screen(false);
  const view = await shell();
  const root = () => view.host.querySelector<HTMLElement>(".shell");
  const edge = () => view.host.querySelector<HTMLElement>("aside.sidebar > .sidebar-resizer");
  expect([root()?.style.getPropertyValue("--sidebar-width"), edge()?.getAttribute("aria-valuenow")]).toEqual(["min(400px, max(240px, 100vw - 560px))", "400"]);
  await acting(() => { edge()?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true })); });
  expect([localStorage.getItem("shore.sidebar-width"), root()?.style.getPropertyValue("--sidebar-width")]).toEqual(["384", "min(384px, max(240px, 100vw - 560px))"]);
  await acting(() => { edge()?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
  expect([localStorage.getItem("shore.sidebar-width"), root()?.style.getPropertyValue("--sidebar-width")], "back to fitting the window").toEqual(["", ""]);
  localStorage.setItem("shore.sidebar-width", "300");
  await size.set(true);
  await press("\\", MOD);
  expect([view.layout(), root()?.style.getPropertyValue("--sidebar-width"), present(view.host.querySelector(".sidebar-resizer"))]).toEqual([["mobile", "open", true, true], "", false]);
});

test("on a narrow screen the sidebar is a drawer that the scrim, Escape, another thread or a wider screen closes", async () => {
  const size = screen(true);
  const back = phoneBack(app.restores);
  const view = await shell();
  expect(view.layout(), "the sidebar isn't drawn").toEqual(["mobile", "closed", false, false]);
  await press("\\", MOD);
  expect([view.layout(), view.host.querySelector(".scrim")?.getAttribute("tabindex"), localStorage.getItem("shore.sidebar")]).toEqual([["mobile", "open", true, true], "-1", null]);
  await press("\\", MOD);
  expect(view.layout(), "the shortcut closes it again").toEqual(["mobile", "closed", false, false]);
  await press("\\", MOD);
  await click(view.host.querySelector(".scrim"));
  expect(view.layout()).toEqual(["mobile", "closed", false, false]);
  await press("\\", MOD);
  await press("Escape");
  expect(view.layout()).toEqual(["mobile", "closed", false, false]);
  await press("Escape");
  expect(view.layout(), "Escape with the drawer shut leaves it shut").toEqual(["mobile", "closed", false, false]);
  await press("\\", MOD);
  await back();
  expect(view.layout(), "the phone's Back closes it").toEqual(["mobile", "closed", false, false]);
  await press("\\", MOD);
  await view.rerender({ thread: "side" });
  expect(view.layout()).toEqual(["mobile", "closed", false, false]);
  await press("\\", MOD);
  await size.set(false);
  expect(view.layout(), "the wide layout keeps its own choice").toEqual(["desktop", "open", true, false]);
  await size.set(true);
  expect(view.layout(), "back on the narrow screen the drawer starts shut").toEqual(["mobile", "closed", false, false]);
});

test("the shortcuts open the palette, a new thread, settings and the keyboard help, and focus the message box", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  const palette = await shell();
  await acting(() => { navigate({ view: "settings", page: "usage" }); });
  await press("k", MOD);
  expect([palette.dialog(), location.hash]).toEqual(["Command palette", "#settings/usage"]);
  await palette.unmount();

  const edited: string[] = [];
  replace(app.restores, globalThis, "__shoreEditText", async (id: string) => { await Promise.resolve(); edited.push(id); return null; });
  const focus = await shell();
  await acting(() => { navigate({ view: "settings", page: "usage" }); });
  await press("/", MOD);
  await frame();
  expect([location.hash, document.activeElement?.id, focus.dialog()]).toEqual(["", "message-composer", undefined]);
  const elsewhere = document.body.querySelector<HTMLElement>("[aria-label='Collapse sidebar']");
  elsewhere?.focus();
  expect(document.activeElement === elsewhere).toBe(true);
  await press("/", MOD, elsewhere ?? document.body);
  await frame();
  expect(document.activeElement?.id, "from the chat too").toBe("message-composer");
  await acting(() => { navigate({ view: "new" }); });
  await settle();
  elsewhere?.focus();
  await press("/", MOD, elsewhere ?? document.body);
  await frame();
  expect([location.hash, document.activeElement?.id], "the new thread's own").toEqual(["#new", "message-composer"]);
  expect(edited, "the box is only given the focus").toEqual([]);
  await focus.unmount();

  const thread = await shell();
  const opened = app.socket().sent.length;
  await press("O", { ...MOD, shiftKey: true });
  await frame();
  expect([thread.dialog(), location.hash, document.querySelector(".empty-title")?.textContent, document.activeElement?.id, thread.layout()[1]]).toEqual([undefined, "#new", "New thread with ada", "message-composer", "open"]);
  expect(made(opened), "the thread is made by its first message").toEqual([]);
  await acting(() => { navigate({ view: "chat" }); });
  await thread.unmount();

  const settings = await shell();
  localStorage.removeItem("shore.settings-page");
  await press(",", MOD);
  expect([location.hash, settings.layout()[1], settings.dialog()]).toEqual(["#settings/models", "open", undefined]);
  await settings.unmount();

  const since = app.socket().sent.length;
  const help = await shell();
  await press("?");
  expect([help.dialog(), location.hash, switched(since)], "the keys show over whatever page is open").toEqual(["Keyboard shortcuts", "#settings/models", []]);
});

test("the shortcuts follow the keys the user chose, so a moved key works and the one it left does nothing", async () => {
  localStorage.setItem("shore.key-bindings", JSON.stringify({ palette: ["Mod+P"], help: [] }));
  const view = await shell();
  expect((await press("k", MOD)).defaultPrevented).toBe(false);
  expect((await press("?")).defaultPrevented).toBe(false);
  expect([view.dialog(), location.hash]).toEqual([undefined, ""]);
  expect((await press("p", MOD)).defaultPrevented).toBe(true);
  expect(view.dialog()).toBe("Command palette");
});

test("the sidebar's search opens the switcher, where Enter goes back to the thread open before this one", async () => {
  const threads = [{ ...HOME, last_active: "2026-11-27T10:00:00Z" }, SIDE, NOTES];
  const view = await shell({ threads });
  await view.rerender({ thread: "side", threads });
  await view.rerender({ thread: "notes", threads });
  await click(document.body.querySelector("button.sidebar-search"));
  expect(view.dialog()).toBe("Command palette");
  const since = app.sent(0).length;
  await press("Enter", {}, document.body.querySelector("dialog input[type=search]") ?? document.body);
  expect(switched(since)).toEqual([{ name: "side", resync: true }]);
});

test("the palette's commands for getting around do what their shortcuts do, once it has closed", async () => {
  const threads = [HOME, { ...SIDE, unread: 2 }, NOTES];
  const view = await shell({ threads });
  const choose = async (query: string) => {
    await press("k", MOD);
    const box = document.body.querySelector("dialog input[type=search]");
    await type(box, query);
    await press("Enter", {}, box ?? document.body);
    await frame();
    expect(view.dialog()).toBeUndefined();
  };
  await choose("hide sidebar");
  expect(view.layout()[1]).toBe("closed");
  await choose("focus the message");
  expect(document.activeElement?.id).toBe("message-composer");
  const since = app.sent(0).length;
  await choose("unread");
  expect(switched(since)).toEqual([{ name: "side", resync: true }]);
  await choose("new thread");
  expect(location.hash).toBe("#new");
  await press("k", MOD);
  await type(document.body.querySelector("dialog input[type=search]"), "choose a model");
  await press("Enter", {}, document.body.querySelector("dialog input[type=search]") ?? document.body);
  expect([location.hash, view.dialog()], "the model asked for there is the new thread's").toEqual(["#new", "Model for new thread"]);
});

test("a file dropped where nothing takes it doesn't leave Shore for the file, while other drags are left alone", async () => {
  const view = await shell();
  const drag = async (name: string, types: string[], target: Element = view.host) => {
    const event = new Event(name, { bubbles: true, cancelable: true });
    const transfer = { types, files: [], dropEffect: "" };
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    await acting(() => { target.dispatchEvent(event); });
    return [event.defaultPrevented, transfer.dropEffect];
  };
  const { navigate } = await import("../../src/browser/app/route.ts");
  await acting(() => { navigate({ view: "settings", page: "appearance" }); });
  expect([await drag("dragover", ["Files"]), await drag("drop", ["Files"]), await drag("dragover", ["text/plain"]), await drag("drop", ["text/plain"])]).toEqual([[true, "none"], [true, ""], [false, ""], [false, ""]]);
  const input = view.host.appendChild(document.createElement("input"));
  input.type = "file";
  expect(await drag("drop", ["Files"], input), "a file box takes its own").toEqual([false, ""]);
  input.remove();
});

test("Escape in Settings goes back to the page it was opened from", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  await shell();
  await acting(() => { navigate({ view: "projects" }); });
  await acting(() => { navigate({ view: "settings", page: "usage" }); });
  await press("Escape");
  expect(location.hash).toBe("#projects");
  await press("Escape");
  expect(location.hash).toBe("");
});

test("a new thread needs a character, and opens from the sidebar's drawer, which it closes", async () => {
  const nobody = await shell({ character: null, thread: null });
  await press("O", { ...MOD, shiftKey: true });
  expect(location.hash).toBe("");
  await nobody.unmount();

  screen(true);
  const narrow = await shell();
  await press("\\", MOD);
  expect(narrow.layout()[1]).toBe("open");
  const since = app.socket().sent.length;
  await click(narrow.host.querySelector("[aria-label='New thread']"));
  expect([location.hash, narrow.layout(), made(since)]).toEqual(["#new", ["mobile", "closed", false, false], []]);
});

test("New project beside the sidebar's projects opens its dialog, which goes when there is no longer a character to make it for", async () => {
  localStorage.setItem("shore.sidebar.by-project", "true");
  const stories = { id: "stories", name: "Stories", folder: "making", files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user" as const, history: [] };
  const view = await shell({ projects: [stories] });
  await click(view.host.querySelector("[aria-label='New project']"));
  expect([view.dialog(), [...document.body.querySelectorAll<HTMLInputElement>("dialog input")].map((input) => input.value), document.body.querySelector("dialog datalist option")?.getAttribute("value")], "in no folder, with the ones there are to choose from").toEqual(["New project", ["", ""], "making"]);
  await view.rerender({ character: null, thread: null });
  expect(view.dialog()).toBeUndefined();
});

test("the help key is a key typed into a box while typing, and other keys are left to the page", async () => {
  const view = await shell();
  const box = document.body.querySelector("#message-composer");
  if (box === null) throw new Error("no message box");
  expect((await press("?", {}, box)).defaultPrevented).toBe(false);
  expect(view.dialog()).toBeUndefined();
  await press("?", {}, window);
  expect(view.dialog(), "a key with no element behind it").toBe("Keyboard shortcuts");
  await press("?");
  expect(view.dialog(), "the same key puts them away").toBeUndefined();
  await press("?", {}, document.body.querySelector("[aria-label='Collapse sidebar']") ?? document.body);
  expect(view.dialog()).toBe("Keyboard shortcuts");
  await press("F1", {}, document.body.querySelector("dialog") ?? document.body);
  expect(view.dialog()).toBeUndefined();
  await press("F1", {}, box);
  expect(view.dialog(), "a function key types nothing, so it works while typing").toBe("Keyboard shortcuts");
  await press("k", MOD);
  expect(view.dialog(), "another dialog's key leaves this one open").toBe("Keyboard shortcuts");
  await press("F1");
  expect((await press("x")).defaultPrevented).toBe(false);
});

test("shortcuts are left alone while composing, once another handler took the key, with a dialog open, and once the shell is gone", async () => {
  const view = await shell();
  await press(",", { ...MOD, isComposing: true });
  const taken = document.createElement("button");
  taken.addEventListener("keydown", (event) => { event.preventDefault(); });
  document.body.append(taken);
  await press(",", MOD, taken);
  taken.remove();
  expect(location.hash).toBe("");
  await press("k", MOD);
  expect(present(document.body.querySelector("dialog[open]"))).toBe(true);
  await press(",", MOD);
  expect(location.hash).toBe("");
  await view.unmount();
  await press(",", MOD);
  expect(location.hash).toBe("");
});

test("Alt and the arrows open the thread above or below, from the one opening, once connected", async () => {
  const threads = [HOME, SIDE, NOTES];
  const view = await shell({ threads });
  let since = app.socket().sent.length;
  await press("ArrowDown", { altKey: true });
  expect([switched(since), document.body.querySelector(".toast")?.textContent], "the newest thread is listed first").toEqual([[{ name: "notes", resync: true }], undefined]);
  since = app.socket().sent.length;
  await press("ArrowUp", { altKey: true });
  expect(switched(since), "up from the top is the bottom").toEqual([{ name: "side", resync: true }]);
  await view.unmount();

  const opening = await shell({ threads, opening: { character: "ada", thread: "notes" } });
  since = app.socket().sent.length;
  await press("ArrowDown", { altKey: true });
  expect(switched(since)).toEqual([{ name: "side", resync: true }]);
  await opening.unmount();

  const alone = await shell({ threads: [HOME] });
  since = app.socket().sent.length;
  await press("ArrowDown", { altKey: true });
  expect(switched(since), "there is no other thread").toEqual([]);
  await alone.unmount();

  await shell({ threads, status: "reconnecting" });
  since = app.socket().sent.length;
  await press("ArrowDown", { altKey: true });
  expect(switched(since)).toEqual([]);
});

test("Alt and the arrows follow the sidebar's order, as one list or by project", async () => {
  const stories = { id: "stories", name: "Stories", files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user" as const, history: [] };
  const tales = { ...stories, id: "tales", name: "Tales" };
  const { pinnedProjects } = app.state();
  app.restores.push(() => { pinnedProjects.set("ada", "stories", false); });
  await shell({ threads: [HOME, SIDE, { ...NOTES, project: "stories", last_active: "2026-11-01T12:00:00Z" }, { ...NOTES, id: "oldest", project: "tales", last_active: "2026-10-01T12:00:00Z" }], projects: [stories, tales] });
  const beside = async () => {
    const since = app.socket().sent.length;
    for (const key of ["ArrowUp", "ArrowDown"]) await press(key, { altKey: true });
    return switched(since).map((args) => (args as { name: string }).name);
  };
  expect(await beside(), "side, notes, story, oldest").toEqual(["notes", "oldest"]);
  localStorage.setItem("shore.sidebar.by-project", "true");
  expect(await beside(), "side and story in no project, then notes, then oldest").toEqual(["side", "notes"]);
  await acting(() => { pinnedProjects.set("ada", "stories", true); });
  expect(await beside(), "notes, then side and story, then oldest").toEqual(["side", "oldest"]);
});

test("Alt, Shift and Down open the next thread with unread messages, or say there is none", async () => {
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  app.restores.push(() => { for (const shown of toasts.getSnapshot()) toasts.dismiss(shown.id); });
  const unread = [HOME, { ...SIDE, unread: 2 }];
  const view = await shell({ threads: unread });
  let since = app.socket().sent.length;
  await press("ArrowDown", { altKey: true, shiftKey: true });
  expect([switched(since), toasts.getSnapshot()]).toEqual([[{ name: "side", resync: true }], []]);
  await view.unmount();

  const hidden = await shell({ threads: [HOME, { ...SIDE, unread: 1, hidden: "2026-11-03T00:00:00Z" }] });
  since = app.socket().sent.length;
  await press("ArrowDown", { altKey: true, shiftKey: true });
  expect([hidden.host.querySelector(".sidebar [data-thread='side']") === null, switched(since)], "one hidden from the sidebar too").toEqual([true, [{ name: "side", resync: true }]]);
  await hidden.unmount();

  const waiting = await shell({ threads: unread, status: "reconnecting" });
  since = app.socket().sent.length;
  await press("ArrowDown", { altKey: true, shiftKey: true });
  expect([switched(since), toasts.getSnapshot()]).toEqual([[], []]);
  await waiting.unmount();

  await shell();
  since = app.socket().sent.length;
  await press("ArrowDown", { altKey: true, shiftKey: true });
  expect([switched(since), toasts.getSnapshot().map((shown) => shown.text)]).toEqual([[], ["No unread messages in other threads"]]);
});

test("a thread dialog asked for from elsewhere opens over the shell, and a shell that is gone stops listening", async () => {
  const { THREAD_DIALOG_EVENT, openThreadDialog } = await import("../../src/browser/app/intents.ts");
  const added = spyOn(window, "addEventListener");
  const removed = spyOn(window, "removeEventListener");
  app.restores.push(() => { added.mockRestore(); removed.mockRestore(); });
  const threadView = await shell();
  await acting(() => { openThreadDialog("edit", "side"); });
  expect(threadView.dialog()).toBe("Edit thread");
  await threadView.unmount();
  const listening = (calls: readonly (readonly unknown[])[]) => calls.filter(([kind]) => kind === THREAD_DIALOG_EVENT).map(([, listener]) => listener);
  expect(listening(added.mock.calls)).not.toEqual([]);
  expect(listening(added.mock.calls).filter((listener) => !listening(removed.mock.calls).includes(listener))).toEqual([]);
});

test("the sidebar's character menu, and with no characters its own button, open the new character dialog, and All characters in it lists every one", async () => {
  const view = await shell();
  await click(view.host.querySelector(".sidebar-character"));
  await click([...document.body.querySelectorAll("[role=menu][aria-label='Characters'] [role=menuitem]")].find((item) => item.textContent === "All characters…"));
  expect(view.dialog()).toBe("Characters");
  await press("Escape", {}, document.body.querySelector("dialog input") ?? document.body);
  await click(view.host.querySelector(".sidebar-character"));
  await click([...document.body.querySelectorAll("[role=menu][aria-label='Characters'] [role=menuitem]")].find((item) => item.textContent === "New character…"));
  expect(view.dialog()).toBe("New character");
  await view.unmount();
  const none = await shell({ character: null, characters: [] });
  await click([...none.host.querySelectorAll(".sidebar-list button")].find((button) => button.textContent === "New character"));
  expect(none.dialog()).toBe("New character");
});

test("an error from the daemon is shown once as an error toast and then cleared", async () => {
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  app.restores.push(() => { for (const shown of toasts.getSnapshot()) toasts.dismiss(shown.id); });
  const { workspace } = app.state();
  const quiet = await shell();
  expect(toasts.getSnapshot()).toEqual([]);
  await quiet.unmount();
  await acting(() => { workspace.report("the daemon fell over"); });
  const view = await shell();
  const shown = [...view.host.querySelectorAll(".toast.error")].map((toast) => toast.textContent);
  expect([shown.length, shown[0]?.includes("the daemon fell over")]).toEqual([1, true]);
  expect(workspace.getSnapshot().error).toBe("");
});

test("the address names the open character and thread, keeps the page's hash, and each switch is a new entry in the history", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  const replaced = spyOn(history, "replaceState");
  const pushed = spyOn(history, "pushState");
  app.restores.push(() => { replaced.mockRestore(); pushed.mockRestore(); });
  const view = await shell();
  expect([location.pathname, replaced.mock.calls.length, pushed.mock.calls.length]).toEqual([START, 0, 0]);
  await view.rerender({ thread: "side" });
  expect([location.pathname, pushed.mock.calls.length, replaced.mock.calls.length]).toEqual(["/workspace/ada/side", 1, 0]);
  await view.rerender({ thread: null });
  expect([location.pathname, pushed.mock.calls.length]).toEqual(["/workspace/ada/main", 2]);
  await acting(() => { navigate({ view: "settings", page: "usage" }); });
  const settings = pushed.mock.calls.length;
  await view.rerender({ character: "a b", thread: "c/d" });
  expect([location.pathname, location.hash, pushed.mock.calls.length]).toEqual(["/workspace/a%20b/c%2Fd", "#settings/usage", settings + 1]);
  await view.rerender({ character: null, thread: null });
  expect(location.pathname, "with no character the address stays").toBe("/workspace/a%20b/c%2Fd");
});

test("an address naming a thread or character that isn't there says so once, and an address that names neither says nothing", async () => {
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const said = async (path: string, over: Partial<ChromeSnapshot> = {}) => {
    history.replaceState(null, "", path);
    const view = await shell(over);
    const shown = toasts.getSnapshot().map((toast) => [toast.text, toast.tone]);
    await view.rerender({ ...over, thread: "side" });
    const after = toasts.getSnapshot().length;
    await view.unmount();
    return [shown, after];
  };
  expect(await said("/workspace/ada/gone")).toEqual([[["Thread “gone” not found for ada; opened story instead.", "error"]], 1]);
  expect(await said("/workspace/bo/notes")).toEqual([[["Character “bo” not found; opened ada instead.", "error"]], 1]);
  expect(await said("/workspace/ada/gone", { thread: null })).toEqual([[["Thread “gone” not found for ada; opened main instead.", "error"]], 1]);
  expect(await said("/workspace")).toEqual([[], 0]);
  expect(await said(START)).toEqual([[], 0]);
});

test("an address naming a character that isn't there opens the one last open here, or else the first, and says so, but one that can't be used is left for the user to choose from", async () => {
  const { PLACE_KEY, workspace } = await import("../../src/browser/app/state.ts");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const opened: string[][] = [];
  const spies = [
    spyOn(workspace, "openCharacter").mockImplementation((name) => { opened.push([name]); return Promise.resolve(); }),
    spyOn(workspace, "openThreadIn").mockImplementation((name, thread) => { opened.push([name, thread]); return Promise.resolve(); }),
  ];
  app.restores.push(() => { for (const spy of spies) spy.mockRestore(); });
  const at = async (path: string, last: string | null, over: Partial<ChromeSnapshot> = {}) => {
    opened.length = 0;
    history.replaceState(null, "", path);
    if (last !== null) localStorage.setItem(PLACE_KEY, last);
    const nobody = { character: null, thread: null, threads: [], characters: [{ name: "ada" }, { name: "bo" }], ...over };
    const view = await shell({ ...nobody, status: "connecting" });
    const early = opened.length;
    await view.rerender(nobody);
    await view.rerender({ ...nobody, status: "reconnecting" });
    await view.rerender(nobody);
    const asked = [...opened];
    await view.rerender({ ...nobody, character: "bo", thread: "notes" });
    const said = toasts.getSnapshot().map((toast) => toast.text);
    await view.unmount();
    localStorage.removeItem(PLACE_KEY);
    return [early, asked, said];
  };
  const missing = ["Character “cal” not found; opened bo instead."];
  expect(await at("/workspace/cal/notes", "/workspace/bo/notes")).toEqual([0, [["bo", "notes"]], missing]);
  expect(await at("/workspace/cal/notes", "/workspace/cal/notes")).toEqual([0, [["ada"]], missing]);
  expect(await at("/workspace/cal/notes", null)).toEqual([0, [["ada"]], missing]);
  expect((await at("/workspace/cal/notes", null, { characters: [] }))[1]).toEqual([]);
  expect((await at("/workspace/bo/notes", "/workspace/ada/story"))[1]).toEqual([]);
  expect((await at("/workspace", null))[1]).toEqual([]);
});

test("the first address the shell sees is replaced, not added to the history", async () => {
  history.replaceState(null, "", "/workspace");
  const pushed = spyOn(history, "pushState");
  app.restores.push(() => { pushed.mockRestore(); });
  await shell();
  expect([location.pathname, pushed.mock.calls.length]).toEqual([START, 0]);
});

test("Back and Forward open the thread the address names, without adding to the history, and leave the shown thread alone", async () => {
  const pushed = spyOn(history, "pushState");
  app.restores.push(() => { pushed.mockRestore(); });
  const view = await shell();
  let revision = 10;
  const select = (thread: string, character = "ada") => { app.socket().receive({ ...HISTORY, revision: ++revision, selected_character: character, selected_thread: thread }); };
  app.restores.push(() => { select("story"); });
  app.answer((request) => {
    const name = (request["args"] as { name?: string } | undefined)?.name ?? "";
    switch (request["name"]) {
      case "switch_thread": select(name); return { character: "ada", thread: name, changed: true };
      case "switch_character": select("main", name); return { character: name, changed: true };
      default: return undefined;
    }
  });
  await acting(() => { select("side"); });
  await view.rerender({ thread: "side" });
  const back = async (path: string) => {
    const since = app.sent(0).length;
    history.replaceState(null, "", path);
    await acting(() => { dispatchEvent(new PopStateEvent("popstate")); });
    await settle();
    return app.sent(since).filter((request) => String(request["name"]).startsWith("switch_")).map((request) => [request["name"], request["args"]]);
  };
  expect(await back(START)).toEqual([["switch_thread", { name: "story", resync: true }]]);
  await view.rerender({ thread: "story" });
  expect([location.pathname, pushed.mock.calls.length], "the thread Back opened stays where it was").toEqual([START, 1]);
  expect(await back(START), "a change of hash alone opens nothing").toEqual([]);
  expect(await back("/elsewhere"), "an address that names no thread opens nothing").toEqual([]);
  expect(await back("/workspace/ada/side")).toEqual([["switch_thread", { name: "side", resync: true }]]);
  await view.rerender({ thread: "side" });
  expect(await back("/workspace/bea/main"), "another character's thread opens with it, in one step").toEqual([["switch_character", { name: "bea", thread: "main" }]]);
  await view.unmount();
  expect(await back("/workspace/ada/notes"), "a shell that is gone stops following the address").toEqual([]);
});

test("Back pressed while the thread Forward asked for is still on its way opens the thread before again, and neither thread is added to the history when it comes", async () => {
  const pushed = spyOn(history, "pushState");
  app.restores.push(() => { pushed.mockRestore(); });
  const view = await shell();
  const held: Record<string, unknown>[] = [];
  app.answer((request) => {
    switch (request["name"]) {
      case "switch_thread": held.push(request); return HOLD;
      default: return undefined;
    }
  });
  let revision = 100;
  const arrive = async (thread: string) => {
    const request = held.shift();
    await acting(async () => {
      app.socket().receive({ ...HISTORY, revision: ++revision, selected_thread: thread });
      app.socket().receive({ type: "command_output", rid: request?.["rid"], name: "switch_thread", data: { character: "ada", thread, changed: true } });
      app.socket().receive({ type: "request_finished", rid: request?.["rid"], outcome: "completed" });
      await Bun.sleep(5);
    });
  };
  const go = async (path: string) => {
    history.replaceState(null, "", path);
    await acting(() => { dispatchEvent(new PopStateEvent("popstate")); });
    await settle();
  };
  await go("/workspace/ada/side");
  await view.rerender({ opening: { character: "ada", thread: "side" } });
  await go(START);
  expect(held.map((request) => request["args"]), "Back opens story again although side has not come yet").toEqual([{ name: "side", resync: true }, { name: "story", resync: true }]);
  await arrive("side");
  await view.rerender({ thread: "side", opening: { character: "ada", thread: "story" } });
  expect([location.pathname, pushed.mock.calls.length], "side, left before it came, is not added").toEqual([START, 0]);
  await arrive("story");
  await view.rerender({ thread: "story", opening: null });
  expect([location.pathname, pushed.mock.calls.length]).toEqual([START, 0]);
  expect(app.state().workspace.getSnapshot()).toMatchObject({ thread: "story", opening: null, error: "" });
});

test("the tab title names the thread and character, the new-thread page, Activity, Archived, a project's page or settings, counts the unread replies the daemon counts, and goes back to Shore when the shell closes", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  const view = await shell();
  expect(document.title).toBe("story · ada");
  await view.rerender({ thread: "side", threads: [HOME, { ...SIDE, label: "Side quest" }] });
  expect(document.title, "a thread with a label goes by it").toBe("Side quest · ada");
  await view.rerender({ thread: "gone" });
  expect(document.title, "a thread not in the list goes by its name").toBe("gone · ada");
  await view.rerender({ thread: null });
  expect(document.title).toBe("main · ada");
  await view.rerender({ character: null, thread: null });
  expect(document.title).toBe("Shore");
  await view.rerender({ character: "ada", thread: "story" });
  await acting(() => { navigate({ view: "activity" }); });
  expect([document.title, location.hash, view.host.querySelector(".pg-title")?.textContent]).toEqual(["Activity · ada", "#activity", "Activity"]);
  await acting(() => { navigate({ view: "activity", list: "quiet", project: "stories" }); });
  expect([document.title, location.hash, view.host.querySelector(".pj-chip[aria-pressed=true]")?.textContent, view.host.querySelector(".pg-empty")?.textContent], "on the list and the project its address names").toEqual(["Activity · ada", "#activity/quiet/stories", "Quiet wakes 0", "No quiet wakes in stories."]);
  await acting(() => { navigate({ view: "archived" }); });
  expect([document.title, location.hash, view.host.querySelector(".pg-title")?.textContent]).toEqual(["Archived · ada", "#archived", "Archived"]);
  await acting(() => { navigate({ view: "hidden" }); });
  expect([document.title, location.hash, view.host.querySelector(".pg-title")?.textContent]).toEqual(["Hidden · ada", "#hidden", "Hidden"]);
  await view.rerender({ projects: [{ id: "stories", name: "Stories", files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user", history: [] }] });
  await acting(() => { navigate({ view: "projects" }); });
  expect([document.title, location.hash, view.host.querySelector(".pg-title")?.textContent]).toEqual(["Projects · ada", "#projects", "Projects"]);
  await acting(() => { navigate({ view: "project", id: "stories" }); });
  expect([document.title, location.hash, view.host.querySelector(".pg-title")?.textContent]).toEqual(["Stories · ada", "#project/stories", "Stories"]);
  await acting(() => { navigate({ view: "project", id: "nowhere" }); });
  expect(document.title, "a project not in the list goes by Project").toBe("Project · ada");
  await acting(() => { navigate({ view: "new", project: "stories" }); });
  expect([document.title, location.hash, view.host.querySelector(".empty-title")?.textContent, view.host.querySelector(".project-choice-name")?.textContent]).toEqual(["New thread in Stories · ada", "#new/stories", "New thread with ada", "Stories"]);
  await acting(() => { navigate({ view: "new", project: "nowhere" }); });
  expect(document.title).toBe("New thread in nowhere · ada");
  await acting(() => { navigate({ view: "new" }); });
  expect(document.title).toBe("New thread · ada");
  await view.rerender({ character: null, thread: null });
  await acting(() => { navigate({ view: "settings", page: "usage" }); });
  expect([document.title, view.host.querySelector(".settings-nav") !== null]).toEqual(["Settings · Shore", true]);
  await acting(() => { navigate({ view: "chat" }); });
  await view.rerender({});
  expect(present(view.host.querySelector(".settings-nav"))).toBe(false);
  let focused = true;
  replace(app.restores, document, "hasFocus", () => focused);
  await view.rerender({ threads: [{ ...HOME, unread: 2 }, { ...SIDE, unread: 3 }] });
  expect(document.title, "the open thread's replies are being read").toBe("(3) story · ada");
  focused = false;
  await acting(() => { dispatchEvent(new Event("blur")); });
  expect(document.title, "while the window is in the background they count too").toBe("(5) story · ada");
  focused = true;
  await acting(() => { dispatchEvent(new Event("focus")); });
  expect(document.title).toBe("(3) story · ada");
  await view.rerender({ threads: [{ ...HOME, unread: 2 }, { ...SIDE, unread: 1 }] });
  expect(document.title).toBe("(1) story · ada");
  await view.rerender({ threads: [{ ...HOME, unread: 2 }, { ...SIDE, unread: 1 }], characters: [{ name: "ada" }, { name: "bo" }], allThreads: [{ character: "ada", threads: [{ ...HOME, unread: 40 }] }, { character: "bo", threads: [{ ...HOME, unread: 1 }, { ...SIDE, unread: 3 }] }] });
  expect(document.title, "every character's replies count, the open thread's only in the background, and the open character by its own list").toBe("(5) story · ada");
  await view.rerender({ threads: [{ ...HOME, unread: 2 }, { ...SIDE, unread: 0 }] });
  expect(document.title).toBe("story · ada");
  await view.unmount();
  expect(document.title).toBe("Shore");
});

const project = (id: string, name: string, over: Record<string, unknown> = {}) => ({ id, name, files: [], history: [], created_at: "2026-11-01T00:00:00Z", ...over }) as unknown as ChromeSnapshot["projects"][number];

async function paletteFinds(query: string): Promise<(string | null | undefined)[][]> {
  await press("k", MOD);
  await type(document.body.querySelector("dialog input[type=search]"), query);
  const found = [...document.body.querySelectorAll("dialog [role=option]")].map((item) => [item.querySelector(".palette-label")?.textContent, item.querySelector(".palette-detail")?.textContent]);
  await press("k", MOD);
  return found;
}

test("on a project's page the palette has what its menu has, for that project, and a new thread starts in it", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  const view = await shell({ projects: [project("garden", "Garden"), project("lamps", "Lamps"), project("old", "Old", { archived: "2026-11-05T00:00:00Z" })] });
  const editing = async () => (await paletteFinds("edit project")).filter(([label]) => label === "Edit project…");
  expect(await editing()).toEqual([]);
  await acting(() => { navigate({ view: "project", id: "old" }); });
  expect(await editing(), "an archived one has no such menu").toEqual([]);
  await acting(() => { navigate({ view: "project", id: "lamps" }); });
  expect(await editing()).toEqual([["Edit project…", "Lamps"]]);
  await press("O", { ...MOD, shiftKey: true });
  expect([location.hash, view.dialog()]).toEqual(["#new/lamps", undefined]);
  await acting(() => { navigate({ view: "chat" }); });
  await view.rerender({ threads: [{ ...HOME, project: "garden" }], projects: [project("garden", "Garden")] });
  await press("O", { ...MOD, shiftKey: true });
  expect(location.hash, "as it does from a thread in one").toBe("#new/garden");
});

test("while Shore is paused every page says so and since when, with a way to resume", async () => {
  const { haltedText } = await import("../../src/browser/app/banner.tsx");
  const { navigate } = await import("../../src/browser/app/route.ts");
  const since = "2026-12-03T14:02:00.000Z";
  const view = await shell({ projects: [project("garden", "Garden")], halt: { halted: true, since } });
  const pages = [{ view: "chat" }, { view: "new" }, { view: "settings", page: "keyboard" }, { view: "activity" }, { view: "archived" }, { view: "hidden" }, { view: "projects" }, { view: "project", id: "garden" }] as const;
  const told: unknown[] = [];
  for (const page of pages) {
    await acting(() => { navigate(page); });
    told.push([page.view, [...view.host.querySelectorAll(".banner.halted")].map((banner) => [banner.firstChild?.textContent, banner.querySelector("button")?.textContent, banner.querySelector("button")?.disabled])]);
  }
  expect(told).toEqual(pages.map((page) => [page.view, [[haltedText(since), "Resume", false]]]));
});

test("on a folder's page the palette has what its menu has, for that folder, and on the page of every project it has none", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  await shell({ projects: [project("garden", "Garden", { folder: "making" }), project("lamps", "Lamps")] });
  const renaming = async () => (await paletteFinds("rename folder")).filter(([label]) => label === "Rename folder…");
  expect(await renaming()).toEqual([]);
  await acting(() => { navigate({ view: "projects" }); });
  expect(await renaming()).toEqual([]);
  await acting(() => { navigate({ view: "projects", folder: "making" }); });
  expect(await renaming()).toEqual([["Rename folder…", "making"]]);
});

test("a reminder made from the palette shows in the list it is in when Activity is open, and otherwise leaves the page as it is", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  const view = await shell({ projects: [project("garden", "Garden")] });
  app.answer((request) => request["name"] === "add_reminder" || request["name"] === "list_reminders" ? { character: "ada", reminders: [] } : undefined);
  const make = async () => {
    await press("k", MOD);
    const search = document.body.querySelector("dialog input[type=search]");
    await type(search, "new reminder");
    await press("Enter", {}, search ?? document.body);
    await frame();
    await type(document.body.querySelector("dialog textarea"), "Water it");
    const form = document.body.querySelector("dialog form");
    await acting(async () => { form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Bun.sleep(5); });
    expect(view.dialog()).toBeUndefined();
    return location.hash;
  };
  await acting(() => { navigate({ view: "settings", page: "usage" }); });
  expect(await make()).toBe("#settings/usage");
  await acting(() => { navigate({ view: "activity", list: "wakes" }); });
  expect(await make()).toBe("#activity");
  await acting(() => { navigate({ view: "activity", list: "wakes", project: "garden" }); });
  expect(await make(), "the project looked at stays").toBe("#activity/scheduled/garden");
});

test("a response that can't be generated again says why", async () => {
  const { conversation } = app.state();
  const again = spyOn(conversation, "regenerate").mockRejectedValue(new Error("There is no response to regenerate"));
  app.restores.push(() => { again.mockRestore(); });
  await shell();
  const { currentBindings } = await import("../../src/browser/app/shortcuts.ts");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const chord = String(currentBindings().regenerate[0]);
  const parts = chord.split("+");
  await press(parts.at(-1) ?? "", { ctrlKey: parts.includes("Mod") || parts.includes("Ctrl"), altKey: parts.includes("Alt"), shiftKey: parts.includes("Shift") });
  expect([again.mock.calls.length, toasts.getSnapshot().map(({ text, tone }) => [text, tone])]).toEqual([1, [["There is no response to regenerate", "error"]]]);
});

test("the address last open is kept for the next visit", async () => {
  await shell({ thread: "side" });
  expect(localStorage.getItem("shore.place")).toBe("/workspace/ada/side");
});
