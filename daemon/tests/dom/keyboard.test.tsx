import { expect, spyOn, test } from "bun:test";

import type { ThreadView } from "../../src/protocol/operations.ts";
import type { Message } from "../../src/protocol/types.ts";
import type { Route } from "../../src/browser/app/route.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { HISTORY, replace } from "./daemon.ts";
import { acting, button, click, mount } from "./dom.ts";

const app = useApp();
const settle = async (ms = 5) => { await acting(() => Bun.sleep(ms)); };
const frame = async () => { await acting(async () => { await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve(); }); }); }); };

const AT = "2026-11-12T10:00:00.000Z";
const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", last_active: "2026-11-09T00:00:00Z", current: true };
const SIDE: ThreadView = { id: "side", created_at: "2026-11-02T00:00:00Z", last_active: "2026-11-08T00:00:00Z", current: false };
const ALT = { altKey: true };
const START = "/workspace/ada/story";
const MODELS = {
  models: { anthropic: ["opus", "haiku"].map((name) => ({ name, qualified_name: `anthropic:${name}`, sdk: "anthropic", model_id: name, source: "static", hidden: false, favorite: false })) }, active: "anthropic:opus",
  roles: [{ role: "chat", model: "anthropic:opus", source: "character" }], include_hidden: false, favorites_only: false, favorite_count: 0, hidden_count: 0, character_default: "anthropic:opus",
};
const SETTINGS = {
  model: "anthropic:opus", provider: "anthropic", model_id: "opus", effective_sampler: { reasoning_effort: "high" }, saved_global: null, saved_character: null, scopes: {},
  setting_schema: [{ key: "reasoning_effort", kind: "string", applicability: "honored", suggestions: ["low", "high"], allow_custom: false }],
};

function said(msg_id: string, role: "user" | "assistant", content: string): Message {
  return { msg_id, role, content, images: [], content_blocks: [{ type: "text", text: content }], timestamp: AT };
}
const TALK = [said("m1", "user", "First question"), said("m2", "assistant", "First answer"), said("m3", "user", "Second question"), said("m4", "assistant", "Second answer")];

async function shell({ over = {}, messages = [], route = { view: "chat" }, narrow = false }: { over?: Partial<ChromeSnapshot>; messages?: Message[]; route?: Route; narrow?: boolean } = {}) {
  const { Shell } = await import("../../src/browser/app/Shell.tsx");
  const { navigate } = await import("../../src/browser/app/route.ts");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const clear = () => { for (const shown of toasts.getSnapshot()) toasts.dismiss(shown.id); };
  app.restores.push(() => { clear(); navigate({ view: "chat" }); history.replaceState(null, "", START); localStorage.clear(); app.socket().receive(HISTORY); });
  app.answer((request) => {
    switch (request["name"]) {
      case "list_models": return MODELS;
      case "model_settings": return SETTINGS;
      case "switch_thread": return { character: "ada", thread: (request["args"] as { name: string }).name, changed: false };
      case "thread_pin": return { character: "ada", threads: [HOME, SIDE], current: "story" };
      case "mark_thread_later": case "mark_thread_read": return { character: "ada", thread: (request["args"] as { name: string }).name, unread: 0, waiting: request["name"] === "mark_thread_later" };
      default: return undefined;
    }
  });
  const original = globalThis.matchMedia.bind(globalThis);
  if (narrow) replace(app.restores, globalThis, "matchMedia", (query: string) => query === "(max-width: 860px)" ? { matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} } : original(query));
  await acting(async () => { app.socket().receive({ ...HISTORY, messages }); await Bun.sleep(5); });
  await acting(() => { navigate(route); clear(); });
  const chrome = (next: Partial<ChromeSnapshot>): ChromeSnapshot => ({ ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME, SIDE], ...next });
  const view = await mount(<Shell state={chrome(over)} />);
  await settle(20);
  return {
    ...view,
    navigate: async (to: Route) => { await acting(() => { navigate(to); }); await settle(); },
    rerender: async (next: Partial<ChromeSnapshot>) => { await view.update(<Shell state={chrome(next)} />); await settle(); },
    dialog: () => document.body.querySelector("dialog h2")?.textContent,
    menu: () => document.body.querySelector("[role=menu]")?.getAttribute("aria-label") ?? null,
    toasts: () => toasts.getSnapshot().map((shown) => shown.text),
    box: () => document.body.querySelector<HTMLTextAreaElement>("#message-composer"),
  };
}

async function press(key: string, init: KeyboardEventInit = {}, target: Element = document.activeElement ?? document.body): Promise<boolean> {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, composed: true, ...init });
  await acting(() => { target.dispatchEvent(event); });
  await settle();
  return event.defaultPrevented;
}

async function leave(): Promise<void> { await acting(() => { (document.activeElement as HTMLElement).blur(); }); }

function at(): string {
  const now = document.activeElement;
  if (now === null || now === document.body) return "nothing";
  return now.getAttribute("data-msg-id") ?? now.closest("[data-thread]")?.getAttribute("data-thread") ?? (now.id === "message-composer" ? "box" : now.getAttribute("aria-label") ?? now.textContent);
}

async function row(thread: string): Promise<void> {
  await acting(() => { document.querySelector<HTMLElement>(`[data-thread=${thread}] [data-row]`)?.focus(); });
}

const commands = (since: number, ...names: string[]) => app.sent(since).filter((request) => names.includes(String(request["name"]))).map((request) => [request["name"], (request["args"] as { name?: string }).name]);

test("what is done to the open thread has a key, which works while typing", async () => {
  const view = await shell({ messages: TALK });
  const opens: [string, KeyboardEventInit, string][] = [["F2", {}, "Edit thread"], ["a", ALT, "Archive “story”?"], ["m", ALT, "Choose a model"], ["R", { altKey: true, shiftKey: true }, "Another take"], ["K", { ctrlKey: true, shiftKey: true }, "Characters"]];
  for (const [key, init, title] of opens) {
    view.box()?.focus();
    expect(await press(key, init), title).toBe(true);
    expect(view.dialog()).toBe(title);
    await acting(() => { document.querySelector("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true })); });
    await settle();
    expect([view.dialog(), at()], `${title}, closed`).toEqual([undefined, "box"]);
  }
  await press("e", ALT);
  expect([view.menu(), at()]).toEqual(["Reasoning effort", "highCurrent"]);
  await press("Escape");
  expect([view.menu(), at()]).toEqual([null, "box"]);
  let since = app.socket().sent.length;
  await press("r", ALT);
  expect(app.sent(since).filter((request) => request["type"] === "regen")).toHaveLength(1);
  since = app.socket().sent.length;
  expect([await press("r", ALT), await press("R", { altKey: true, shiftKey: true }), view.dialog(), app.sent(since).filter((request) => request["type"] === "regen").length]).toEqual([true, true, undefined, 0]);
  expect(new Set(view.toasts())).toEqual(new Set(["Wait for the current response to finish"]));
});

test("a response that can't be regenerated says why", async () => {
  const view = await shell({ messages: TALK });
  const since = app.socket().sent.length;
  await press("r", ALT);
  const rid = app.sent(since).find((request) => request["type"] === "regen")?.["rid"];
  await acting(async () => { app.socket().receive({ type: "request_finished", rid, outcome: "failed", error: { code: "internal_error", message: "nothing to regenerate" } }); await Bun.sleep(5); });
  expect(view.toasts()).toEqual(["nothing to regenerate"]);
});

test("pinning and marking a thread say what was done, and undo it when it is already so", async () => {
  const view = await shell();
  const since = app.socket().sent.length;
  await press("p", ALT);
  await press("w", ALT);
  await view.rerender({ threads: [{ ...HOME, pinned: AT, waiting: true, label: "The story" }, SIDE] });
  await press("p", ALT);
  await press("w", ALT);
  expect(commands(since, "thread_pin", "mark_thread_later", "mark_thread_read")).toEqual([["thread_pin", "story"], ["mark_thread_later", "story"], ["thread_pin", "story"], ["mark_thread_read", "story"]]);
  expect(app.sent(since).filter((request) => request["name"] === "thread_pin").map((request) => (request["args"] as { pinned: boolean }).pinned)).toEqual([true, false]);
  expect(view.toasts().slice(-3)).toEqual(["Marked as waiting for you", "Unpinned “The story”", "Done with “The story”"]);
  app.answer((request) => { if (request["name"] === "thread_pin" || request["name"] === "mark_thread_read") throw new Error(`no ${request["name"]}`); return undefined; });
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  await acting(() => { for (const shown of toasts.getSnapshot()) toasts.dismiss(shown.id); });
  await press("p", ALT);
  await press("w", ALT);
  expect(view.toasts(), "a failure is not reported as done").toEqual(["no thread_pin", "no mark_thread_read"]);
});

test("with a thread's row focused in the sidebar, the keys that file a thread act on that one, and the rest on the open one", async () => {
  const view = await shell({ messages: TALK });
  await row("side");
  const since = app.socket().sent.length;
  await press("p", ALT);
  await press("w", ALT);
  expect([commands(since, "thread_pin", "mark_thread_later"), at()]).toEqual([[["thread_pin", "side"], ["mark_thread_later", "side"]], "side"]);
  await press("a", ALT);
  expect([view.dialog(), document.querySelector("dialog")?.textContent.includes("side")]).toEqual(["Archive “side”?", true]);
  await acting(() => { document.querySelector("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true })); });
  expect(at(), "back on the row").toBe("side");
  await press("r", ALT);
  expect(app.sent(since).filter((request) => request["type"] === "regen")).toHaveLength(1);
});

test("an archived thread can be edited and unarchived by key, and nothing else", async () => {
  const view = await shell({ over: { threads: [{ ...HOME, archived: AT }, SIDE] } });
  const since = app.socket().sent.length;
  for (const key of ["p", "w", "m", "e", "r"]) await press(key, ALT);
  expect([view.dialog(), view.menu(), new Set(view.toasts()), commands(since, "thread_pin", "mark_thread_later"), app.sent(since).filter((request) => request["type"] === "regen")]).toEqual([undefined, null, new Set(["This thread is archived"]), [], []]);
  await press("a", ALT);
  expect([view.dialog(), commands(since, "unarchive_thread")]).toEqual([undefined, [["unarchive_thread", "story"]]]);
  await press("F2");
  expect(view.dialog()).toBe("Edit thread");
  await view.unmount();
  const fresh = await shell({ over: { threads: [{ ...HOME, archived: AT }, SIDE] } });
  await press("a", ALT);
  await press("F2");
  expect(fresh.toasts(), "neither is refused").not.toContain("This thread is archived");
});

test("on a project's page the key that archives a thread does it to those ticked there, or to the one in focus, and Esc stops the ticking before it leaves the page", async () => {
  const { selectedIn, selectIn, stopSelecting } = await import("../../src/browser/app/selection.ts");
  app.restores.push(stopSelecting);
  const garden = { id: "garden", name: "Garden", files: [], created_at: AT, created_by: "user" as const, history: [] };
  const inside = (id: string, more: Partial<ThreadView> = {}): ThreadView => ({ id, created_at: AT, current: false, project: "garden", ...more });
  const threads = [HOME, SIDE, inside("beans"), inside("peas"), inside("slugs"), inside("gone", { archived: AT })];
  const view = await shell({ over: { threads, projects: [garden] }, route: { view: "project", id: "garden" } });
  const shut = async () => { await acting(() => { document.querySelector("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true })); }); await settle(); };
  const focusRow = async (thread: string) => { await acting(() => { document.querySelector<HTMLElement>(`.pg-scroll [data-thread=${thread}] [data-row]`)?.focus(); }); };
  await press("a", ALT);
  expect([view.dialog(), view.toasts()]).toEqual([undefined, ["Open a thread first"]]);
  await focusRow("peas");
  await press("a", ALT);
  expect(view.dialog()).toBe("Archive “peas”?");
  await shut();
  await acting(() => { selectIn("ada", "garden", ["slugs", "gone", "beans", "side"]); });
  await focusRow("peas");
  await press("a", ALT);
  expect([view.dialog(), document.querySelector("dialog .form-text")?.textContent.split(".")[0]], "what is ticked goes before what is in focus, and only what is listed").toEqual(["Archive 2 threads?", "“beans” and “slugs” will move to Archived"]);
  await shut();
  for (const [ticked, asks] of [[["beans"], "Archive “beans”?"], [[], "Archive “peas”?"]] as const) {
    await acting(() => { selectIn("ada", "garden", ticked); });
    await focusRow("peas");
    await press("a", ALT);
    expect(view.dialog(), `with ${String(ticked.length)} ticked`).toBe(asks);
    await shut();
  }
  await acting(() => { selectIn("ada", "garden", ["slugs", "beans"]); });
  await row("side");
  await press("a", ALT);
  expect(view.dialog(), "in the sidebar it is still the thread in focus there").toBe("Archive “side”?");
  await shut();
  await press("F2");
  expect(view.dialog(), "and the other keys never act on what is ticked").toBe("Edit thread");
  await shut();

  const focused = () => [document.activeElement?.closest("[data-thread]")?.getAttribute("data-thread"), document.activeElement?.className];
  for (const [from, to] of [[".pg-selection [role=checkbox]", "beans"], ["[data-thread=slugs] > [aria-label='Open slugs']", "slugs"], ["[data-thread=peas] > .pg-open", "peas"]] as const) {
    await acting(() => { selectIn("ada", "garden", ["beans"]); });
    await acting(() => { document.querySelector<HTMLElement>(`.pg-scroll ${from}`)?.focus(); });
    expect([await press("Escape"), selectedIn("ada", "garden"), location.hash, focused()], "the focus stays on the thread it was at, or goes to the first from the box that ticks them all").toEqual([true, undefined, "#project/garden", [to, "pg-open"]]);
  }
  expect([await press("Escape"), location.hash]).toEqual([true, ""]);
  await acting(() => { selectIn("ada", "garden", ["beans"]); });
  await press("a", ALT);
  expect([view.dialog(), selectedIn("ada", "garden")], "nor from another page").toEqual(["Archive “story”?", ["beans"]]);
  await shut();
  await view.navigate({ view: "projects" });
  expect([await press("Escape"), location.hash, selectedIn("ada", "garden")], "where Esc leaves it alone too").toEqual([true, "", ["beans"]]);
});

test("a new thread has its model and effort to choose and nothing to file, other pages have no thread, and nothing is done while disconnected", async () => {
  const view = await shell({ route: { view: "new" } });
  await press("m", ALT);
  expect(view.dialog()).toBe("Model for new thread");
  await acting(() => { document.querySelector("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true })); });
  await press("e", ALT);
  expect([view.menu(), at(), view.toasts()]).toEqual(["Reasoning effort", "highCurrent", []]);
  await press("Escape");
  for (const [key, init] of [["F2", {}], ["p", ALT], ["r", ALT]] as const) await press(key, init);
  expect([view.dialog(), new Set(view.toasts())]).toEqual([undefined, new Set(["Open a thread first"])]);
  await view.navigate({ view: "projects" });
  await press("m", ALT);
  expect(view.dialog()).toBeUndefined();
  await view.navigate({ view: "chat" });
  expect(view.dialog(), "nothing was left waiting to open").toBeUndefined();
  await view.rerender({ status: "reconnecting" });
  await press("F2");
  expect(view.dialog()).toBeUndefined();
});

test("a key goes to the sidebar, at the open thread, showing it first if it is hidden, and back again", async () => {
  const view = await shell();
  await press("t", ALT);
  await frame();
  expect(at()).toBe("story");
  await press("ArrowDown");
  expect(at()).toBe("side");
  await press("t", ALT);
  expect(at()).toBe("box");
  await click(button(view.host, "Collapse sidebar"));
  await press("t", ALT);
  await frame();
  expect([at(), view.host.querySelector(".shell")?.getAttribute("data-sidebar")]).toEqual(["story", "open"]);
  await press("Escape");
  expect(at(), "Esc goes back too").toBe("box");
  await view.rerender({ thread: null });
  await press("t", ALT);
  await frame();
  expect([at(), document.activeElement?.hasAttribute("data-row")], "with no thread open, at its first row").not.toEqual(["box", false]);
  await row("side");
  expect([await press("x"), at()], "a letter typed there is for the message box").toEqual([false, "box"]);
  await view.navigate({ view: "projects" });
  await press("t", ALT);
  expect([document.activeElement?.closest(".sidebar") instanceof Element, view.toasts()], "it needs no thread open").toEqual([true, []]);
});

test("a thread's row keeps the focus when the thread moves to another part of the sidebar, and gives it to the next when the thread goes", async () => {
  const third: ThreadView = { id: "third", created_at: "2026-11-03T00:00:00Z", last_active: "2026-11-07T00:00:00Z", current: false };
  const view = await shell({ over: { threads: [HOME, SIDE, third] } });
  await row("side");
  await view.rerender({ threads: [HOME, { ...SIDE, waiting: true }, third] });
  expect([document.activeElement?.closest("[role=group]")?.querySelector("h3")?.textContent, at()]).toEqual(["Waiting for you", "side"]);
  await view.rerender({ threads: [HOME, SIDE, third] });
  expect(at()).toBe("side");
  await view.rerender({ threads: [HOME, third] });
  expect(at()).toBe("third");
});

test("choosing the open thread in the sidebar goes to its message box", async () => {
  const view = await shell();
  await row("story");
  const since = app.socket().sent.length;
  await press("Enter");
  expect([at(), commands(since, "switch_thread")]).toEqual(["box", []]);
  await row("side");
  await press("Enter");
  expect(commands(since, "switch_thread")).toEqual([["switch_thread", "side"]]);
  expect(view.dialog()).toBeUndefined();
});

test("Esc in the box selects the last message, K and J move, and J past the last or Esc goes back to the box", async () => {
  const view = await shell({ messages: TALK });
  expect(at()).toBe("box");
  expect(await press("k"), "a letter in the box is text").toBe(false);
  const went: string[] = [];
  for (const key of ["Escape", "k", "k", "k", "k", "j"]) { expect(await press(key), key).toBe(true); went.push(at()); }
  expect(went).toEqual(["m4", "m3", "m2", "m1", "m1", "m2"]);
  await press("Escape");
  expect(at()).toBe("box");
  expect([await press("k", ALT), at()]).toEqual([true, "m4"]);
  expect([await press("j"), at()]).toEqual([true, "box"]);
  const draft = view.box()?.value;
  await press("Escape");
  expect([await press("x"), at(), view.box()?.value === draft], "a key that means nothing to a message does nothing").toEqual([false, "m4", true]);
  await view.navigate({ view: "new" });
  await leave();
  expect([await press("k", ALT), at()], "a new thread has no messages").toEqual([false, "nothing"]);
});

test("a letter typed with nothing selected goes to the message box, and keys that scroll go to what scrolls", async () => {
  const view = await shell({ messages: TALK });
  const from = async (start: () => void, key: string, init: KeyboardEventInit = {}) => { await leave(); await acting(start); const stopped = await press(key, init); return [stopped, at()]; };
  const nowhere = () => {};
  await press("Escape");
  await press("e");
  expect([await press("x"), at()], "a letter typed into a message being edited stays there").toEqual([false, "Edit message"]);
  await press("Escape");
  await row("side");
  await acting(() => { document.activeElement?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  expect([await press("z"), view.menu() !== null, document.activeElement?.closest("[role=menu]") instanceof Element], "and one that a menu has no use for goes nowhere").toEqual([false, true, true]);
  await press("Escape");
  const onButton = () => { button(view.host, "Copy").focus(); };
  expect([await from(nowhere, "h"), await from(nowhere, "H", { shiftKey: true }), await from(onButton, "h")], "the letter is left to land there").toEqual([[false, "box"], [false, "box"], [false, "box"]]);
  expect([await from(onButton, " "), await from(onButton, "Enter"), await from(onButton, "ArrowDown")], "a button keeps its keys").toEqual([[false, "Copy"], [false, "Copy"], [false, "Copy"]]);
  for (const key of ["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]) expect(await from(nowhere, key), key).toEqual([false, "Thread with ada"]);
  expect(await from(nowhere, "Enter")).toEqual([false, "nothing"]);
  expect(await from(nowhere, "c", { ctrlKey: true })).toEqual([false, "nothing"]);
  await view.navigate({ view: "settings", page: "usage" });
  expect([await from(nowhere, "h"), await from(nowhere, "PageDown")]).toEqual([[false, "nothing"], [false, "Usage & limits"]]);
});

test("opening a page goes to it, and Esc there goes back to the thread, by way of the page from a box or a setting", async () => {
  const view = await shell();
  await view.navigate({ view: "projects" });
  expect(at()).toBe("Projects");
  expect([await press("Escape"), location.hash, at()]).toEqual([true, "", "box"]);
  await view.navigate({ view: "settings", page: "keyboard" });
  expect(at()).toBe("Keyboard shortcuts");
  expect(view.host.querySelector(".settings-content")?.getAttribute("tabindex")).toBe("-1");
  await acting(() => { view.host.querySelector<HTMLElement>("[aria-label='Enter sends']")?.focus(); });
  expect([await press("Escape"), at(), location.hash]).toEqual([true, "Keyboard shortcuts", "#settings/keyboard"]);
  await row("story");
  expect([await press("Escape"), at(), location.hash], "from the sidebar to the page").toEqual([true, "Keyboard shortcuts", "#settings/keyboard"]);
  expect([await press("Escape"), location.hash]).toEqual([true, ""]);

  const garden = { id: "garden", name: "Garden", files: [], created_at: AT, created_by: "user" as const, history: [] };
  await view.rerender({ projects: [garden, { ...garden, id: "poems", name: "Poems" }] });
  for (const route of [{ view: "project", id: "garden" }, { view: "project", id: "poems" }, { view: "activity" }, { view: "projects" }] as const) {
    await view.navigate(route);
    expect(document.activeElement?.className, JSON.stringify(route)).toBe("pg-scroll");
    await row("story");
  }

  await view.navigate({ view: "settings", page: "usage" });
  const page = view.host.querySelector(".settings-content");
  const escapeFrom = async (tag: string, set: (box: HTMLInputElement) => void = () => {}) => {
    const box = document.createElement(tag) as HTMLInputElement;
    set(box);
    page?.append(box);
    await acting(() => { box.focus(); });
    const stopped = await press("Escape");
    const left = document.activeElement !== box;
    box.remove();
    await leave();
    return [left, stopped, location.hash];
  };
  const here = "#settings/usage";
  expect([await escapeFrom("input"), await escapeFrom("input", (box) => { box.type = "search"; })], "an empty box is left for the page").toEqual([[true, false, here], [true, false, here]]);
  expect([await escapeFrom("input", (box) => { box.type = "search"; box.value = "x"; }), await escapeFrom("textarea"), await escapeFrom("select")], "a search is cleared first, and long text is not left by accident").toEqual([[false, false, here], [false, false, here], [false, false, here]]);
});

test("on a phone no page takes the focus by itself, and Esc closes the drawer before anything else", async () => {
  const view = await shell({ narrow: true, route: { view: "projects" } });
  expect(at()).toBe("nothing");
  await press("\\", { ctrlKey: true });
  expect(view.host.querySelector("aside.sidebar") !== null).toBe(true);
  await press("Escape");
  expect([view.host.querySelector("aside.sidebar") === null, location.hash]).toEqual([true, "#projects"]);
  await press("Escape");
  expect(location.hash, "with no drawer open it goes back to the thread").toBe("");
});

test("a page opened while a dialog is still closing takes the focus once it has", async () => {
  const view = await shell();
  await press("k", { ctrlKey: true });
  await acting(() => { [...document.querySelectorAll<HTMLElement>("dialog .palette-item")].find((item) => item.textContent.startsWith("Projects"))?.click(); });
  await settle();
  expect([view.dialog(), location.hash, at()]).toEqual([undefined, "#projects", "Projects"]);
});

test("a dialog's own key closes it again, and goes no further", async () => {
  const view = await shell();
  await row("side");
  for (const [key, init, title] of [["k", { ctrlKey: true }, "Command palette"], ["K", { ctrlKey: true, shiftKey: true }, "Characters"], ["F1", {}, "Keyboard shortcuts"]] as const) {
    await press(key, init);
    expect(view.dialog()).toBe(title);
    expect([await press(key, init), view.dialog(), at()], title).toEqual([true, undefined, "side"]);
  }
});

test("in settings the arrow keys go through the pages, and Right goes into the one shown", async () => {
  const view = await shell({ route: { view: "settings", page: "keyboard" } });
  const chosen = () => document.activeElement?.textContent;
  expect(chosen()).toBe("Keyboard shortcuts");
  const pages = [...view.host.querySelectorAll(".settings-nav [data-row]")].map((item) => item.textContent);
  expect([await press("ArrowDown"), chosen()]).toEqual([true, pages[pages.indexOf("Keyboard shortcuts") + 1]]);
  expect([await press("ArrowLeft"), chosen()]).toEqual([false, pages[pages.indexOf("Keyboard shortcuts") + 1]]);
  expect([await press("ArrowRight"), document.activeElement === view.host.querySelector(".settings-content button, .settings-content input")]).toEqual([true, true]);
});

test("a shell that is gone no longer takes what is typed", async () => {
  const { WRITE_EVENT } = await import("../../src/browser/chat/quote.ts");
  const added = spyOn(window, "addEventListener");
  const removed = spyOn(window, "removeEventListener");
  app.restores.push(() => { added.mockRestore(); removed.mockRestore(); });
  const view = await shell();
  await view.unmount();
  const listening = (calls: readonly (readonly unknown[])[]) => calls.filter(([type]) => type === WRITE_EVENT).map(([, listener]) => listener);
  expect(listening(added.mock.calls).length).toBeGreaterThan(0);
  expect(listening(added.mock.calls).filter((listener) => !listening(removed.mock.calls).includes(listener))).toEqual([]);
});

test("with a single thread the keys to the next one show it from another page, and do nothing in it", async () => {
  const view = await shell({ over: { threads: [HOME] } });
  const since = app.socket().sent.length;
  for (const key of ["ArrowDown", "ArrowUp"]) {
    for (const route of [{ view: "settings", page: "usage" }, { view: "new" }, { view: "chat" }] as const) {
      await view.navigate(route);
      await press(key, ALT);
      expect([location.hash, commands(since, "switch_thread")], `${key} from ${route.view}`).toEqual(["", []]);
    }
  }
});

test("going to another thread by key from a page or a new thread shows that thread", async () => {
  const view = await shell();
  for (const route of [{ view: "projects" }, { view: "new" }, { view: "settings", page: "usage" }] as const) {
    for (const [key, init] of [["ArrowDown", ALT], ["ArrowUp", ALT], ["ArrowDown", { altKey: true, shiftKey: true }]] as const) {
      await view.rerender({ threads: [HOME, { ...SIDE, unread: 1 }] });
      await view.navigate(route);
      const since = app.socket().sent.length;
      await press(key, init);
      expect([commands(since, "switch_thread"), location.hash, location.pathname], `${key} from ${route.view}`).toEqual([[["switch_thread", "side"]], "", "/workspace/ada/side"]);
      await acting(() => { history.replaceState(null, "", START); });
    }
  }
});

test("the list of shortcuts shows the keys as they are now, leaves out the ones with none, and leads to changing them", async () => {
  localStorage.setItem("shore.key-bindings", JSON.stringify({ palette: ["Mod+P"], pin: [] }));
  const view = await shell();
  await press("F1");
  const sheet = document.querySelector("dialog");
  expect([...(sheet?.querySelectorAll("section") ?? [])].map((part) => [part.getAttribute("aria-label"), part.querySelector("h3")?.textContent, part.querySelector("p") === null])).toEqual([["Anywhere", "Anywhere", true], ["Message box", "Message box", true], ["Thread", "Thread", false], ["Sidebar, lists and menus", "Sidebar, lists and menus", false]]);
  const listed = (place: string) => [...(sheet?.querySelectorAll(`section[aria-label='${place}'] dt`) ?? [])].map((name) => name.textContent);
  expect(["Switch character", "Copy message", "Move between rows"].map((name) => ["Anywhere", "Thread", "Sidebar, lists and menus"].map((place) => listed(place).includes(name)))).toEqual([[true, false, false], [false, true, false], [false, false, true]]);
  const keys = new Map([...(sheet?.querySelectorAll("dl > div") ?? [])].map((line) => [line.querySelector("dt")?.textContent, [...line.querySelectorAll(".chord")].map((chord) => chord.getAttribute("aria-label"))]));
  expect([keys.get("Open the command palette"), keys.get("Show keyboard shortcuts"), keys.has("Pin or unpin thread"), keys.get("Send (Shift+Enter for a newline)"), keys.has("Stop response, or select a message")]).toEqual([["Ctrl+P"], ["F1", "?"], false, ["Enter"], true]);
  await click(button(sheet ?? document.body, "Change shortcuts…"));
  expect([view.dialog(), location.hash]).toEqual([undefined, "#settings/keyboard"]);
  await acting(() => { localStorage.setItem("shore.vim-mode", "true"); localStorage.setItem("shore.enter-sends", "false"); });
  await press("F1");
  const named = new Set([...document.querySelectorAll("dialog dt")].map((name) => name.textContent));
  expect(["Send from any mode (Enter inserts a newline in insert mode)", "Stop response, or select a message (Esc does so from normal mode)"].map((name) => named.has(name))).toEqual([true, true]);
});

test("buttons that have a key name it when pointed at, as it is now, and go by the same name", async () => {
  localStorage.setItem("shore.key-bindings", JSON.stringify({ model: ["Alt+Y"] }));
  const view = await shell({ messages: TALK });
  const named = (...selectors: string[]) => selectors.map((selector) => { const found = view.host.querySelector(selector); return [found?.getAttribute("aria-label"), found?.getAttribute("title")]; });
  const effort = "Reasoning effort: high. Change reasoning effort";
  expect(named(".model-chip", ".effort-chip", "[aria-label=Regenerate]", "[aria-label='Another take…']", "[aria-label=Copy]", "[aria-label='New thread']", "[aria-label='Collapse sidebar']")).toEqual([
    ["Chat model: anthropic:opus. Choose a model", "Choose a model (Alt+Y)"], [effort, `${effort} (Alt+E)`], ["Regenerate", "Regenerate (Alt+R)"], ["Another take…", "Another take… (Alt+Shift+R)"], ["Copy", "Copy"], ["New thread", "New thread (Ctrl+Shift+O)"], ["Collapse sidebar", "Collapse sidebar (Ctrl+\\)"],
  ]);
  await view.navigate({ view: "new" });
  await settle(20);
  expect(named(".model-chip", ".effort-chip")).toEqual([["Chat model: anthropic:opus. Choose a model", "Choose a model (Alt+Y)"], [effort, `${effort} (Alt+E)`]]);
  await row("side");
  await acting(() => { document.activeElement?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  expect([...document.querySelectorAll("[role=menuitem]")].map((item) => [item.querySelector(".menu-label")?.textContent, item.querySelector(".menu-keys")?.getAttribute("data-keys") ?? null])).toEqual([["Mark as waiting", "Alt+W"], ["Edit thread…", "F2"], ["Pin", "Alt+P"], ["Move to project…", null], ["Hide from sidebar", null], ["Archive…", "Alt+A"]]);
});

test("the message box shows the keys for a selected message, as they are now", async () => {
  localStorage.setItem("shore.key-bindings", JSON.stringify({ "copy-message": ["Y"], "quote-message": [] }));
  const view = await shell();
  const hints = view.host.querySelector(".message-hints");
  expect([hints?.getAttribute("aria-hidden"), [...(hints?.children ?? [])].map((hint) => [[...hint.querySelectorAll("kbd")].map((key) => key.textContent), hint.lastChild?.textContent])]).toEqual(["true", [[["J", "K"], "move"], [["Y"], "copy"], [["E"], "edit"], [["Esc"], "back"]]]);
});
