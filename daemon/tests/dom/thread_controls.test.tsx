import { expect, spyOn, test } from "bun:test";

import type { ThreadView } from "../../src/protocol/operations.ts";
import { useApp } from "./app.ts";
import { LISTING, replace } from "./daemon.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();

const settle = async () => { await acting(() => Bun.sleep(5)); };

const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", current: true };
const SIDE: ThreadView = { id: "side", created_at: "2026-11-02T00:00:00Z", current: false };

const asked = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);

async function quiet(): Promise<void> {
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  await acting(() => { for (const shown of toasts.getSnapshot()) toasts.dismiss(shown.id); });
}

test("an unread count reads 99+ past 99, and tells a screen reader one message or how many", async () => {
  const { UnreadBadge } = await import("../../src/browser/sidebar/ThreadRow.tsx");
  const shown = async (count: number) => {
    const view = await mount(<UnreadBadge count={count} />);
    const text = view.host.textContent;
    await view.unmount();
    return text;
  };
  expect([await shown(1), await shown(2), await shown(99), await shown(100)]).toEqual([
    "1(1 unread message)", "2(2 unread messages)", "99(99 unread messages)", "99+(100 unread messages)",
  ]);
});

test("the open thread is marked read when it opens, when the window gets focus, when the page is shown and when a reply comes in, but only with the window focused and never once the chat is closed", async () => {
  const { Chat } = await import("../../src/browser/chat/Chat.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const { workspace } = app.state();
  let focused = true;
  const focus = spyOn(document, "hasFocus").mockImplementation(() => focused);
  app.restores.push(() => focus.mockRestore());
  const minute = (n: number) => `2026-11-26T10:${String(n).padStart(2, "0")}:00Z`;
  const reply = async (n: number) => {
    const messages = Array.from({ length: n }, (_, at) => ({ msg_id: `m${String(at)}`, role: "assistant", content: "hi", content_blocks: [], timestamp: minute(at), images: [] }));
    await acting(() => { app.socket().receive({ type: "history", messages, config: {}, revision: 2, selected_character: "ada", selected_thread: "story" }); });
  };
  const since = app.socket().sent.length;
  const marked = () => asked(since, "mark_thread_read").map((args) => (args as { through: string }).through);
  await acting(() => { workspace.applyThreadListing({ ...LISTING, threads: LISTING.threads.map((thread) => ({ ...thread, unread: 1 })) }); });
  focused = false;
  await reply(1);
  focused = true;
  const view = await mount(<Chat state={chromeOf(undefined, workspace.getSnapshot())} sidebarOpen toggleSidebar={() => {}} mobile={false} />);
  await settle();
  expect(marked()).toEqual([minute(0)]);
  focused = false;
  await reply(2);
  expect(marked(), "a reply while the window has no focus stays unread").toEqual([minute(0)]);
  focused = true;
  await acting(() => { window.dispatchEvent(new Event("focus")); });
  focused = false;
  await reply(3);
  focused = true;
  await acting(() => { document.dispatchEvent(new Event("visibilitychange")); });
  await reply(4);
  expect(marked()).toEqual([minute(0), minute(1), minute(2), minute(3)]);
  await view.unmount();
  await reply(5);
  await acting(() => { window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); });
  expect(marked(), "nothing is marked once the chat is closed").toEqual([minute(0), minute(1), minute(2), minute(3)]);
});

test("a reply that comes in while nobody is at the computer stays unread until somebody is, and on a touch screen it is read at once", async () => {
  const { Chat } = await import("../../src/browser/chat/Chat.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const { workspace } = app.state();
  let now = Date.now();
  let touch = false;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  app.restores.push(() => { clock.mockRestore(); });
  replace(app.restores, document, "hasFocus", () => true);
  const media = globalThis.matchMedia.bind(globalThis);
  replace(app.restores, globalThis, "matchMedia", (query: string) => query === "(hover: none)" ? { matches: touch } : media(query));
  const arrives = async (timestamp: string) => {
    await acting(() => {
      app.socket().receive({ type: "history", messages: [{ msg_id: `m ${timestamp}`, role: "assistant", content: "hi", content_blocks: [], timestamp, images: [] }], config: {}, revision: 2, selected_character: "ada", selected_thread: "story" });
      workspace.applyThreadListing({ ...LISTING, threads: LISTING.threads.map((thread) => ({ ...thread, unread: 1 })) });
    });
  };
  const since = app.socket().sent.length;
  const marked = () => asked(since, "mark_thread_read").map((args) => (args as { through: string }).through);
  await mount(<Chat state={chromeOf(undefined, workspace.getSnapshot())} sidebarOpen toggleSidebar={() => {}} mobile={false} />);
  now += 5_000;
  await arrives("2026-11-26T10:00:00Z");
  expect(marked()).toEqual([]);
  await acting(() => { document.dispatchEvent(new WheelEvent("wheel")); });
  expect(marked()).toEqual(["2026-11-26T10:00:00Z"]);
  now += 600_000;
  touch = true;
  await arrives("2026-11-26T10:10:00Z");
  expect(marked()).toEqual(["2026-11-26T10:00:00Z", "2026-11-26T10:10:00Z"]);
});

test("the form for a new thread leaves the thread that was open unread", async () => {
  const { Chat } = await import("../../src/browser/chat/Chat.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const { workspace } = app.state();
  replace(app.restores, document, "hasFocus", () => true);
  const since = app.socket().sent.length;
  const view = await mount(<Chat state={chromeOf(undefined, workspace.getSnapshot())} sidebarOpen toggleSidebar={() => {}} mobile={false} fresh />);
  await acting(() => {
    workspace.applyThreadListing({ ...LISTING, threads: LISTING.threads.map((thread) => ({ ...thread, unread: 1 })) });
    window.dispatchEvent(new Event("focus"));
  });
  expect(asked(since, "mark_thread_read")).toEqual([]);
  await view.update(<Chat state={chromeOf(undefined, workspace.getSnapshot())} sidebarOpen toggleSidebar={() => {}} mobile={false} />);
  expect(asked(since, "mark_thread_read"), "until it is shown").toHaveLength(1);
});

const field = (root: ParentNode, name: string) => [...root.querySelectorAll("input, textarea, select")].find((control) => (control.closest("label")?.textContent ?? "").startsWith(name));

test("each kind of thread dialog opens its own form, and one for a thread no longer there opens none", async () => {
  const { ThreadDialogs } = await import("../../src/browser/chat/thread_dialogs.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const state = { ...chromeOf(undefined, app.state().workspace.getSnapshot()), threads: [HOME, SIDE] };
  const title = async (kind: "edit" | "fork" | "archive" | "move", thread = "side") => {
    const view = await mount(<ThreadDialogs state={state} request={{ kind, threads: [thread] }} close={() => {}} />);
    const shown = document.body.querySelector("dialog h2")?.textContent ?? null;
    await view.unmount();
    return shown;
  };
  expect([await title("edit"), await title("fork"), await title("archive"), await title("move"), await title("edit", "gone")]).toEqual(["Edit thread", "Fork “side”", "Archive “side”?", "Move “side”", null]);
});

test("a fork's id is made from its name, which becomes its label, copies the turns asked for, and opens once made", async () => {
  const { ThreadDialogs } = await import("../../src/browser/chat/thread_dialogs.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const state = { ...chromeOf(undefined, app.state().workspace.getSnapshot()), threads: [HOME, SIDE] };
  app.answer((request) => {
    const args = request["args"] as { name: string; turns?: number };
    switch (request["name"]) {
      case "fork_thread": return { ...LISTING, fork: { fork_id: "f1", thread: args.name, source: "story", created_at: "2026-11-27T00:00:00Z", turns: args.turns ?? 4, scope: args.turns === undefined ? "full" : "last_turns" } };
      case "thread_label": return LISTING;
      case "switch_thread": return { character: "ada", thread: args.name, changed: true };
      default: return undefined;
    }
  });
  const { navigate } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { navigate({ view: "chat" }); });
  const fork = async (name: string, turns: string) => {
    await acting(() => { for (const toast of toasts.getSnapshot()) toasts.dismiss(toast.id); });
    let closed = 0;
    const view = await mount(<ThreadDialogs state={state} request={{ kind: "fork", threads: ["story"] }} close={() => { closed += 1; }} />);
    const submit = () => document.body.querySelector<HTMLButtonElement>("dialog button[type=submit]");
    expect([document.body.querySelector("dialog h2")?.textContent, submit()?.textContent, submit()?.disabled]).toEqual(["Fork “story”", "Fork", false]);
    const since = app.socket().sent.length;
    await type(field(document.body, "Name"), name);
    await type(field(document.body, "Keep only the last N turns"), "0");
    const none = submit()?.disabled;
    await type(field(document.body, "Keep only the last N turns"), "1");
    expect([none, submit()?.disabled], "no turns can't be copied, one can").toEqual([true, false]);
    await type(field(document.body, "Keep only the last N turns"), turns);
    const ready = submit()?.disabled;
    navigate({ view: "projects" });
    await click(submit());
    await settle();
    expect(location.hash, "the fork is shown").toBe("");
    const sent = app.sent(since).filter((request) => request["type"] === "command" && request["name"] !== "list_threads").map((request) => [request["name"], request["args"]]);
    const shown = toasts.getSnapshot().map((toast) => toast.text);
    await acting(() => { for (const toast of toasts.getSnapshot()) toasts.dismiss(toast.id); });
    await view.unmount();
    return { ready, sent, shown, closed };
  };
  expect(await fork("A side road", "2")).toEqual({ ready: false, closed: 1, shown: ["Forked 2 turns into “A side road”"], sent: [
    ["fork_thread", { name: "a-side-road", from: "story", turns: 2 }], ["thread_label", { name: "a-side-road", label: "A side road" }], ["switch_thread", { name: "a-side-road", resync: true }],
  ] });
  expect(await fork("side", ""), "a name already an id needs no label, and one taken gets a number").toEqual({ ready: false, closed: 1, shown: ["Forked 4 turns into “side”"], sent: [
    ["fork_thread", { name: "side-2", from: "story" }], ["thread_label", { name: "side-2", label: "side" }], ["switch_thread", { name: "side-2", resync: true }],
  ] });
  expect(await fork(" ", "3"), "a fork left without a name is named for its thread").toEqual({ ready: false, closed: 1, shown: ["Forked 3 turns into “story (fork)”"], sent: [
    ["fork_thread", { name: "story-fork", from: "story", turns: 3 }], ["thread_label", { name: "story-fork", label: "story (fork)" }], ["switch_thread", { name: "story-fork", resync: true }],
  ] });
  expect(await fork("road", ""), "a name that is its own id needs no label").toEqual({ ready: false, closed: 1, shown: ["Forked 4 turns into “road”"], sent: [
    ["fork_thread", { name: "road", from: "story" }], ["switch_thread", { name: "road", resync: true }],
  ] });
});

test("moving a thread can make the project it goes to", async () => {
  const { ThreadDialogs } = await import("../../src/browser/chat/thread_dialogs.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const boat = { id: "boat", name: "Boat", files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user" as const, history: [] };
  app.answer((request) => request["name"] === "create_project" ? { character: "ada", projects: [boat] } : request["name"] === "thread_project" ? LISTING : undefined);
  const state = (projects: (typeof boat)[]) => ({ ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready" as const, threads: [HOME, SIDE], projects });
  const element = (projects: (typeof boat)[]) => <ThreadDialogs state={state(projects)} request={{ kind: "move", threads: ["side"] }} close={() => {}} />;
  const view = await mount(element([]));
  const titles = () => [...document.body.querySelectorAll("dialog h2")].map((title) => title.textContent);
  await click(button(document.body, "New project…"));
  expect(titles()).toEqual(["Move “side”", "New project"]);
  const making = [...document.body.querySelectorAll("dialog")].at(-1);
  await type(field(making ?? document.body, "Name"), "Boat");
  await click(making?.querySelector("button[type=submit]"));
  await settle();
  await view.update(element([boat]));
  expect([titles(), document.body.querySelector<HTMLSelectElement>("dialog select")?.selectedOptions[0]?.textContent, location.hash]).toEqual([["Move “side”"], "Boat", ""]);
  const since = app.socket().sent.length;
  await click(document.body.querySelector("dialog button[type=submit]"));
  await settle();
  expect(app.sent(since).filter((request) => request["name"] === "thread_project").map((request) => request["args"])).toEqual([{ name: "side", project: "boat" }]);
});

test("editing a thread opens on what the thread has, save nothing that wasn't changed, and choose its model in a picker for that thread alone", async () => {
  const { ThreadDialogs } = await import("../../src/browser/chat/thread_dialogs.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const kept: ThreadView = { ...SIDE, id: "kept", label: "Lighthouse", chat_model: "anthropic:opus", reasoning_effort: "high" };
  const state = { ...chromeOf(undefined, app.state().workspace.getSnapshot()), threads: [HOME, SIDE, kept] };
  const dialogs = () => [...document.body.querySelectorAll("dialog")].map((dialog) => dialog.querySelector("h2")?.textContent);
  const label = () => (field(document.body, "Name") as HTMLInputElement | undefined)?.value;
  const model = () => document.body.querySelector(".thread-model")?.textContent;

  const mine = await mount(<ThreadDialogs state={state} request={{ kind: "edit", threads: ["kept"] }} close={() => {}} />);
  expect([label(), model(), dialogs(), document.body.querySelector(".thread-model")?.getAttribute("aria-label")]).toEqual(["Lighthouse", "opus · high", ["Edit thread"], "Model: anthropic:opus · high. Change model"]);
  const since = app.socket().sent.length;
  await click(button(document.body, "Save"));
  await settle();
  expect(app.sent(since).filter((request) => request["type"] === "command").map((request) => request["name"])).toEqual(["list_threads"]);
  await mine.unmount();

  const plain = await mount(<ThreadDialogs state={state} request={{ kind: "edit", threads: ["side"] }} close={() => {}} />);
  expect([label(), model(), dialogs()]).toEqual(["", "ada’s default", ["Edit thread"]]);
  await click(document.body.querySelector(".thread-model"));
  expect(dialogs()).toEqual(["Edit thread", "Model for thread side"]);
  expect(document.body.querySelector("[role=radiogroup][aria-label='Apply to']") === null).toBe(true);
  const picker = [...document.body.querySelectorAll("dialog")].find((dialog) => dialog.querySelector("h2")?.textContent === "Model for thread side");
  await click(button(picker ?? document.body, "Close"));
  expect(dialogs()).toEqual(["Edit thread"]);
  await plain.unmount();

  const club = { id: "club", name: "Album club", files: [], chat_model: "anthropic:haiku", created_at: "2026-11-01T00:00:00Z", created_by: "user" as const, history: [] };
  const inProject = await mount(<ThreadDialogs state={{ ...state, threads: [HOME, { ...SIDE, project: "club" }], projects: [club] }} request={{ kind: "edit", threads: ["side"] }} close={() => {}} />);
  expect([model(), document.body.querySelector(".thread-model")?.getAttribute("aria-label")]).toEqual(["Album club’s model, haiku", "Model: Album club’s model, haiku. Change model"]);
  await inProject.unmount();
  await quiet();
});

test("saving an edited thread sends each change: a cleared name, and going back to the default model", async () => {
  app.answer((request) => String(request["name"]).startsWith("thread_") ? LISTING : undefined);
  const { ThreadDialogs } = await import("../../src/browser/chat/thread_dialogs.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const kept: ThreadView = { ...SIDE, id: "kept", label: "Lighthouse", chat_model: "anthropic:opus", reasoning_effort: "high" };
  const state = { ...chromeOf(undefined, app.state().workspace.getSnapshot()), threads: [HOME, kept] };

  const view = await mount(<ThreadDialogs state={state} request={{ kind: "edit", threads: ["kept"] }} close={() => {}} />);
  const since = app.socket().sent.length;
  await type(field(document.body, "Name"), "  ");
  await click(document.body.querySelector(".thread-model"));
  await click(document.body.querySelector(".picker-list .picker-item"));
  await click(button(document.body, "Choose"));
  await settle();
  await click(button(document.body, "Save"));
  await settle();

  expect(app.sent(since).filter((request) => String(request["name"]).startsWith("thread_")).map((request) => [request["name"], request["args"]])).toEqual([
    ["thread_label", { name: "kept", label: null }],
    ["thread_model", { name: "kept", model: null, include_hidden: true, effort: null }],
  ]);
  await view.unmount();
  await quiet();
});

test("an effort changed on its own is saved with the thread, with the model it had", async () => {
  const settings = { model: "anthropic:opus", provider: "anthropic", model_id: "opus", effective_sampler: { reasoning_effort: "high" }, saved_global: {}, saved_character: {}, scopes: {}, setting_schema: [{ key: "reasoning_effort", kind: "string", applicability: "honored", suggestions: ["low", "high"], allow_custom: false }] };
  app.answer((request) => request["name"] === "model_settings" ? settings : String(request["name"]).startsWith("thread_") ? LISTING : undefined);
  const { ThreadDialogs } = await import("../../src/browser/chat/thread_dialogs.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const kept: ThreadView = { ...SIDE, id: "kept", label: "Lighthouse", chat_model: "anthropic:opus", reasoning_effort: "high" };
  const view = await mount(<ThreadDialogs state={{ ...chromeOf(undefined, app.state().workspace.getSnapshot()), threads: [HOME, kept] }} request={{ kind: "edit", threads: ["kept"] }} close={() => {}} />);
  const since = app.socket().sent.length;
  await click(document.body.querySelector(".thread-model"));
  await settle();
  await click([...document.body.querySelectorAll("[role=radio]")].find((level) => level.textContent === "low"));
  await click(button(document.body, "Choose"));
  await settle();
  await click(button(document.body, "Save"));
  await settle();
  expect(app.sent(since).filter((request) => String(request["name"]).startsWith("thread_")).map((request) => [request["name"], request["args"]])).toEqual([["thread_model", { name: "kept", model: "anthropic:opus", include_hidden: true, effort: "low" }]]);
  await view.unmount();
  await quiet();
});
