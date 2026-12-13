import { expect, spyOn, test } from "bun:test";

import type { ThreadView } from "../../src/protocol/operations.ts";
import { useApp } from "./app.ts";
import { LISTING } from "./daemon.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();

const settle = async () => { await acting(() => Bun.sleep(5)); };

const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", compaction: true, home: true, current: true };
const SIDE: ThreadView = { id: "side", created_at: "2026-11-02T00:00:00Z", compaction: false, home: false, current: false };

const answered = (name: string) => (request: Record<string, unknown>) => request["name"] === name ? LISTING : undefined;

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

test("a thread's settings show whether it compacts or trims when it gets long, and saving a change sends it", async () => {
  app.answer(answered("thread_compaction"));
  const { ThreadDialogs } = await import("../../src/browser/chat/thread_dialogs.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const state = { ...chromeOf(undefined, app.state().workspace.getSnapshot()), threads: [HOME, SIDE] };
  const choice = () => [...document.body.querySelectorAll("select")].find((select) => (select.closest("label")?.textContent ?? "").startsWith("Compact older turns"));

  const compacting = await mount(<ThreadDialogs state={state} request={{ kind: "settings", thread: "story" }} close={() => {}} />);
  expect(choice()?.value).toBe("compact");
  await compacting.unmount();

  const trimming = await mount(<ThreadDialogs state={state} request={{ kind: "settings", thread: "side" }} close={() => {}} />);
  expect(choice()?.value).toBe("trim");
  const since = app.socket().sent.length;
  await type(choice(), "compact");
  expect(choice()?.value).toBe("compact");
  await click(button(document.body, "Save"));
  await settle();
  expect(asked(since, "thread_compaction")).toEqual([{ name: "side", compaction: true }]);
  await trimming.unmount();
});

test("a thread that isn't home can be made home from its options once the daemon is ready, and the home thread has no such option", async () => {
  app.answer(answered("thread_home"));
  const { Chat } = await import("../../src/browser/chat/Chat.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const chrome = chromeOf(undefined, app.state().workspace.getSnapshot());
  const elsewhere = { ...chrome, threads: chrome.threads.map((thread) => ({ ...thread, home: false })) };
  const option = async (state: typeof chrome) => {
    const view = await mount(<Chat state={state} sidebarOpen toggleSidebar={() => {}} mobile={false} />);
    await settle();
    await click(button(view.host, "Thread options"));
    return { view, item: [...view.host.querySelectorAll<HTMLButtonElement>(".topbar [role=menuitem]")].find((item) => item.textContent === "Make home") };
  };

  const home = await option(chrome);
  expect(home.item).toBeUndefined();
  await home.view.unmount();

  const waiting = await option({ ...elsewhere, status: "connecting" });
  expect(waiting.item?.disabled).toBe(true);
  await waiting.view.unmount();

  const side = await option(elsewhere);
  expect(side.item?.disabled).toBe(false);
  const since = app.socket().sent.length;
  await click(side.item);
  await settle();
  expect(asked(since, "thread_home")).toEqual([{ name: "story" }]);
  await side.view.unmount();
  await quiet();
});

test("the palette offers to make the open thread home unless it already is, and opens the reasoning effort menu in the chat from wherever the user is", async () => {
  app.answer(answered("thread_home"));
  const { Palette } = await import("../../src/browser/app/Palette.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const { navigate } = await import("../../src/browser/app/route.ts");
  const { EFFORT_MENU_EVENT } = await import("../../src/browser/app/intents.ts");
  app.restores.push(() => { navigate({ view: "chat" }); });
  const chrome = chromeOf(undefined, app.state().workspace.getSnapshot());
  const elsewhere = { ...chrome, threads: chrome.threads.map((thread) => ({ ...thread, home: false })) };
  const palette = async (state: typeof chrome) => await mount(<Palette state={state} close={() => {}} newThread={() => {}} newProject={() => {}} newCharacter={() => {}} openCharacters={() => {}} />);
  const option = (host: HTMLElement, label: string) => [...host.querySelectorAll("[role=option]")].find((item) => (item.textContent ?? "").startsWith(label));

  const home = await palette(chrome);
  expect(option(home.host, "Make home")).toBeUndefined();
  await home.unmount();

  const side = await palette(elsewhere);
  const since = app.socket().sent.length;
  await click(option(side.host, "Make home"));
  await settle();
  expect(asked(since, "thread_home")).toEqual([{ name: "story" }]);
  await side.unmount();
  await quiet();

  let opened = 0;
  const heard = () => { opened += 1; };
  addEventListener(EFFORT_MENU_EVENT, heard);
  app.restores.push(() => { removeEventListener(EFFORT_MENU_EVENT, heard); });
  navigate({ view: "settings", page: "models" });
  const away = await palette(chrome);
  await click(option(away.host, "Change reasoning effort"));
  expect(location.hash).toBe("");
  await acting(async () => { await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve(); }); }); });
  expect(opened).toBe(1);
  await away.unmount();
});

const field = (root: ParentNode, name: string) => [...root.querySelectorAll("input, textarea, select")].find((control) => (control.closest("label")?.textContent ?? "").startsWith(name));

test("each kind of thread dialog opens its own form, and one for a thread no longer there opens none", async () => {
  const { ThreadDialogs } = await import("../../src/browser/chat/thread_dialogs.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const state = { ...chromeOf(undefined, app.state().workspace.getSnapshot()), threads: [HOME, SIDE] };
  const title = async (kind: "settings" | "fork" | "archive" | "rename" | "move", thread = "side") => {
    const view = await mount(<ThreadDialogs state={state} request={{ kind, thread }} close={() => {}} />);
    const shown = document.body.querySelector("dialog h2")?.textContent ?? null;
    await view.unmount();
    return shown;
  };
  expect([await title("settings"), await title("fork"), await title("archive"), await title("rename"), await title("move"), await title("settings", "gone")]).toEqual(["Thread settings", "Fork “side”", "Archive “side”?", "Rename thread", "Move “side”", null]);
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
  const fork = async (name: string, turns: string) => {
    let closed = 0;
    const view = await mount(<ThreadDialogs state={state} request={{ kind: "fork", thread: "story" }} close={() => { closed += 1; }} />);
    const submit = () => document.body.querySelector<HTMLButtonElement>("dialog button[type=submit]");
    expect([document.body.querySelector("dialog h2")?.textContent, submit()?.textContent, submit()?.disabled]).toEqual(["Fork “story”", "Fork", true]);
    const since = app.socket().sent.length;
    await type(field(document.body, "Name"), name);
    await type(field(document.body, "Copy only the last turns"), "0");
    const none = submit()?.disabled;
    await type(field(document.body, "Copy only the last turns"), "1");
    expect([none, submit()?.disabled], "no turns can't be copied, one can").toEqual([true, false]);
    await type(field(document.body, "Copy only the last turns"), turns);
    const ready = submit()?.disabled;
    await click(submit());
    await settle();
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
  expect(await fork("road", ""), "a name that is its own id needs no label").toEqual({ ready: false, closed: 1, shown: ["Forked 4 turns into “road”"], sent: [
    ["fork_thread", { name: "road", from: "story" }], ["switch_thread", { name: "road", resync: true }],
  ] });
});

test("a thread's settings open on what the thread has, save nothing that wasn't changed, and choose its model in a picker for that thread alone", async () => {
  const { ThreadDialogs } = await import("../../src/browser/chat/thread_dialogs.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const kept: ThreadView = { ...SIDE, id: "kept", label: "Lighthouse", chat_model: "anthropic:opus" };
  const state = { ...chromeOf(undefined, app.state().workspace.getSnapshot()), threads: [HOME, SIDE, kept] };
  const dialogs = () => [...document.body.querySelectorAll("dialog")].map((dialog) => dialog.querySelector("h2")?.textContent);
  const label = () => (field(document.body, "Label") as HTMLInputElement | undefined)?.value;
  const model = () => document.body.querySelector(".thread-model")?.textContent;

  const mine = await mount(<ThreadDialogs state={state} request={{ kind: "settings", thread: "kept" }} close={() => {}} />);
  expect([label(), model(), dialogs()]).toEqual(["Lighthouse", "opus", ["Thread settings"]]);
  const since = app.socket().sent.length;
  await click(button(document.body, "Save"));
  await settle();
  expect(app.sent(since).filter((request) => request["type"] === "command").map((request) => request["name"])).toEqual(["list_threads"]);
  await mine.unmount();

  const plain = await mount(<ThreadDialogs state={state} request={{ kind: "settings", thread: "side" }} close={() => {}} />);
  expect([label(), model(), dialogs()]).toEqual(["", "ada’s default", ["Thread settings"]]);
  await click(document.body.querySelector(".thread-model"));
  expect(dialogs()).toEqual(["Thread settings", "Model for thread side"]);
  expect(document.body.querySelector("[role=radiogroup][aria-label='Apply to']")).toBeNull();
  const picker = [...document.body.querySelectorAll("dialog")].find((dialog) => dialog.querySelector("h2")?.textContent === "Model for thread side");
  await click(button(picker ?? document.body, "Close"));
  expect(dialogs()).toEqual(["Thread settings"]);
  await plain.unmount();

  const club = { id: "club", name: "Album club", files: [], chat_model: "anthropic:haiku", created_at: "2026-11-01T00:00:00Z", created_by: "user" as const, history: [] };
  const inProject = await mount(<ThreadDialogs state={{ ...state, threads: [HOME, { ...SIDE, project: "club" }], projects: [club] }} request={{ kind: "settings", thread: "side" }} close={() => {}} />);
  expect([model(), document.body.querySelector(".thread-model")?.getAttribute("aria-label")]).toEqual(["Album club’s model, haiku", "Model: Album club’s model, haiku. Change model"]);
  await inProject.unmount();
  await quiet();
});

test("saving a thread's settings sends each change: a cleared label, compacting instead of trimming, and going back to the default model", async () => {
  app.answer((request) => String(request["name"]).startsWith("thread_") ? LISTING : undefined);
  const { ThreadDialogs } = await import("../../src/browser/chat/thread_dialogs.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const kept: ThreadView = { ...SIDE, id: "kept", label: "Lighthouse", chat_model: "anthropic:opus" };
  const state = { ...chromeOf(undefined, app.state().workspace.getSnapshot()), threads: [HOME, kept] };

  const view = await mount(<ThreadDialogs state={state} request={{ kind: "settings", thread: "kept" }} close={() => {}} />);
  const since = app.socket().sent.length;
  await type(field(document.body, "Label"), "  ");
  await type(field(document.body, "Compact older turns"), "compact");
  await click(document.body.querySelector(".thread-model"));
  await click(button(document.body, "Use ada’s default"));
  await click(button(document.body, "Save"));
  await settle();

  expect(app.sent(since).filter((request) => String(request["name"]).startsWith("thread_")).map((request) => [request["name"], request["args"]])).toEqual([
    ["thread_label", { name: "kept", label: null }],
    ["thread_compaction", { name: "kept", compaction: true }],
    ["thread_model", { name: "kept", model: null }],
  ]);
  await view.unmount();
  await quiet();
});
