import { expect, spyOn, test } from "bun:test";

import type { ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { acting, button, click, mount } from "./dom.ts";
import { HOLD, replace } from "./daemon.ts";

const app = useApp();

const settle = async () => { await acting(() => Bun.sleep(5)); };

const HOME: ThreadView = { id: "story", label: "Our story", created_at: "2026-11-01T00:00:00Z", current: true };
const SIDE: ThreadView = { id: "side", label: "By the lamp", created_at: "2026-11-02T00:00:00Z", current: false };
const PICTURE = { mime_type: "image/png", data: "YWRh" };

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return {
    ...chromeOf(undefined, app.state().workspace.getSnapshot()),
    status: "ready", character: "ada", thread: "story", threads: [HOME, SIDE], opening: null,
    characters: [{ name: "bo", avatar: { mime_type: "image/png", data: "Ym8=" } }, { name: "ada", avatar: PICTURE }],
    ...over,
  };
}

async function chat(state: ChromeSnapshot, mobile = false) {
  const { Chat } = await import("../../src/browser/chat/Chat.tsx");
  const element = (next: ChromeSnapshot) => <Chat state={next} sidebarOpen toggleSidebar={() => {}} mobile={mobile} />;
  const view = await mount(element(state));
  await settle();
  const thread = () => view.host.querySelector<HTMLButtonElement>(".topbar-thread");
  return {
    ...view,
    rerender: async (next: ChromeSnapshot) => { await view.update(element(next)); await settle(); },
    name: () => view.host.querySelector(".topbar-name")?.textContent,
    thread: () => {
      const shown = thread();
      return shown === null ? null : [shown.textContent, shown.getAttribute("aria-label"), shown.disabled];
    },
    menu: async () => {
      await click(button(view.host, "Thread options"));
      const items = [...view.host.querySelectorAll<HTMLButtonElement>(".topbar [role=menuitem]")];
      const shown = items.map((item) => [item.textContent, item.disabled, item.classList.contains("danger")]);
      await click(button(view.host, "Thread options"));
      return shown;
    },
  };
}

test("the topbar shows the character's own picture and the open thread's label, the thread a switch is opening, and no thread while a character opens", async () => {
  const view = await chat(await chrome());
  const avatar = view.host.querySelector<HTMLImageElement>(".topbar img.avatar");
  expect([avatar?.getAttribute("src"), avatar?.style.width]).toEqual(["data:image/png;base64,YWRh", "30px"]);
  expect([view.name(), view.thread()]).toEqual(["ada", ["Our story", "Our story. Edit thread", false]]);

  await view.rerender(await chrome({ opening: { character: "ada", thread: "side" } }));
  expect(view.thread()).toEqual(["By the lamp", "By the lamp. Edit thread", true]);

  await view.rerender(await chrome({ opening: { character: "bo", thread: null } }));
  expect([view.name(), view.thread()]).toEqual(["bo", null]);

  await view.rerender(await chrome({ thread: "gone" }));
  expect(view.thread()).toEqual(["gone", "gone. Edit thread", false]);

  await view.rerender(await chrome({ thread: null }));
  expect(view.thread()).toBeNull();

  await view.rerender(await chrome({ status: "reconnecting" }));
  expect(view.thread()).toEqual(["Our story", "Our story. Edit thread", true]);
});

test("opening the chat on a thread with unread replies marks them read at once while the window has focus", async () => {
  replace(app.restores, document, "hasFocus", () => true);
  const { workspace } = app.state();
  await acting(() => {
    workspace.applyThreadListing({ character: "ada", threads: [{ ...HOME, unread: 1 }, SIDE], current: "story" });
    app.socket().receive({ type: "history", messages: [{ msg_id: "m_new", role: "assistant", content: "hi", content_blocks: [], timestamp: "2026-11-27T10:00:00.000Z", images: [] }], config: {}, revision: 45, selected_character: "ada", selected_thread: "story" });
  });
  const { Chat } = await import("../../src/browser/chat/Chat.tsx");
  const state = await chrome();
  app.answer(() => HOLD);
  const since = app.socket().sent.length;
  await mount(<Chat state={state} sidebarOpen toggleSidebar={() => {}} mobile={false} />);
  expect(app.sent(since).filter((request) => request["name"] === "mark_thread_read").map((request) => request["args"]), "with nothing else changing").toEqual([{ name: "story", through: "2026-11-27T10:00:00.000Z" }]);
});

test("the thread menu leaves redoing a reply to the reply itself, with a reply there or not", async () => {
  const said = (id: string, role: string, revision: number) => ({ type: "history", messages: [{ msg_id: id, role, content: "hi", content_blocks: [], timestamp: "2026-11-27T10:00:00.000Z", images: [] }], config: {}, revision, selected_character: "ada", selected_thread: "side" });
  const labels = async (view: Awaited<ReturnType<typeof chat>>) => (await view.menu()).map(([label]) => label);
  const view = await chat(await chrome({ thread: "side" }));
  const offered = ["Images…", "Compact…", "Fork…", "Roll back…", "Mark as waiting", "Edit thread…", "Pin", "Move to project…", "Hide from sidebar", "Archive…"];
  expect(await labels(view)).toEqual(offered);
  await acting(() => { app.socket().receive(said("m_reply", "assistant", 51)); });
  expect(await labels(view)).toEqual(offered);
});

test("an archived thread opens to read, with one bar that unarchives it, and a menu that unarchives it instead of offering to redo or move it", async () => {
  const archived: ThreadView = { ...SIDE, archived: "2026-11-27T10:00:00Z" };
  const view = await chat(await chrome({ thread: "side", threads: [HOME, archived] }));
  const notice = () => view.host.querySelector(".archived-bar[role=status]");
  expect([notice()?.textContent, view.host.querySelector("textarea, .cm-editor") === null]).toEqual([
    "This thread is archived and read-only. Unarchive it to send messages to ada.Unarchive",
    true,
  ]);
  const labels = (await view.menu()).map(([label, disabled, danger]) => [label, disabled, danger]);
  expect(labels.filter(([label]) => ["Another take", "Regenerate with a reason…", "Make home", "Archive…", "Unarchive"].includes(String(label)))).toEqual([["Unarchive", false, false]]);
  const since = app.socket().sent.length;
  await click(button(view.host, "Unarchive"));
  await click(button(view.host, "Thread options"));
  await click([...view.host.querySelectorAll<HTMLButtonElement>(".topbar [role=menuitem]")].find((item) => item.textContent === "Unarchive"));
  await settle();
  expect(app.sent(since).filter((request) => request["name"] === "unarchive_thread").map((request) => request["args"])).toEqual([{ name: "side" }, { name: "side" }]);
  await view.rerender(await chrome({ thread: "side", threads: [HOME, archived], status: "reconnecting" }));
  expect([button(view.host, "Unarchive").disabled, (await view.menu()).find(([label]) => label === "Unarchive")?.[1]]).toEqual([true, true]);
  await view.rerender(await chrome({ thread: "side" }));
  expect([notice() === null, view.host.querySelector(".composer-note") === null]).toEqual([true, true]);
});

test("a full thread asks to be compacted, unless it is archived and nothing can be written in it", async () => {
  app.answer((request) => request["name"] === "context_use" ? { thread: "side", turns: 12, message_tokens: 120_000, message_budget: 108_000, room: "none" } : undefined);
  const view = await chat(await chrome({ thread: "side" }));
  const asks = () => [...view.host.querySelectorAll(".banner")].filter((banner) => /Context is full/.test(banner.textContent ?? "")).length;
  expect(asks()).toBe(1);
  await view.rerender(await chrome({ thread: "side", threads: [HOME, { ...SIDE, archived: "2026-11-27T10:00:00Z" }] }));
  expect(asks()).toBe(0);
});

test("the thread menu pins the open thread or unpins it, edits it, moves it to a project and hides it from the sidebar, only edits an archived thread, and offers none of these for one not in the list", async () => {
  const listed = (shown: unknown[][]) => shown.filter(([label]) => /^(Pin|Unpin|Edit thread…|Move to project…|Hide from sidebar|Show in sidebar|Archive…)$/.test(String(label))).map(([label, disabled]) => [label, disabled]);
  const view = await chat(await chrome({ thread: "side" }));
  expect(listed(await view.menu())).toEqual([["Edit thread…", false], ["Pin", false], ["Move to project…", false], ["Hide from sidebar", false], ["Archive…", false]]);
  await view.rerender(await chrome({ thread: "side", threads: [HOME, { ...SIDE, pinned: "2026-11-27T10:00:00Z" }], status: "reconnecting" }));
  expect(listed(await view.menu())).toEqual([["Edit thread…", true], ["Unpin", true], ["Move to project…", true], ["Hide from sidebar", true], ["Archive…", true]]);
  await view.rerender(await chrome({ thread: "side", threads: [HOME, { ...SIDE, archived: "2026-11-27T10:00:00Z" }] }));
  expect(listed(await view.menu())).toEqual([["Edit thread…", false]]);
  await view.rerender(await chrome({ thread: "side", threads: [HOME, { ...SIDE, hidden: "2026-11-27T10:00:00Z" }] }));
  expect(listed(await view.menu())).toEqual([["Edit thread…", false], ["Pin", false], ["Move to project…", false], ["Show in sidebar", false], ["Archive…", false]]);
  await view.rerender(await chrome({ thread: "gone" }));
  expect(listed(await view.menu())).toEqual([]);
});

test("the thread menu marks the open thread as waiting, or is done with it once it waits, and offers neither for an archived one", async () => {
  app.answer((request) => request["name"] === "mark_thread_later" ? { character: "ada", thread: "side", unread: 0, waiting: true } : request["name"] === "mark_thread_read" ? { character: "ada", thread: "side", unread: 0 } : undefined);
  const offered = async () => (await view.menu()).filter(([label]) => /waiting|Done/.test(String(label))).map(([label, disabled]) => [label, disabled]);
  const pick = async (label: string) => {
    await click(button(view.host, "Thread options"));
    await click([...view.host.querySelectorAll<HTMLButtonElement>(".topbar [role=menuitem]")].find((item) => item.textContent === label));
    await settle();
  };
  const since = app.socket().sent.length;
  const marks = () => app.sent(since).filter((request) => String(request["name"]).startsWith("mark_thread")).map((request) => [request["name"], request["args"]]);
  const view = await chat(await chrome({ thread: "side" }));
  expect(await offered()).toEqual([["Mark as waiting", false]]);
  await view.rerender(await chrome({ thread: "side", threads: [HOME, { ...SIDE, unread: 2 }] }));
  expect(await offered(), "what is unread in the thread being read doesn't make it wait").toEqual([["Mark as waiting", false]]);
  await pick("Mark as waiting");
  expect(marks()).toEqual([["mark_thread_later", { name: "side" }]]);
  const waits = { ...SIDE, waiting: true };
  await view.rerender(await chrome({ thread: "side", threads: [HOME, waits] }));
  expect(await offered()).toEqual([["Done", false]]);
  await pick("Done");
  expect(marks().slice(1)).toEqual([["mark_thread_read", { name: "side", done: true }]]);
  await view.rerender(await chrome({ thread: "side", threads: [HOME, waits], status: "reconnecting" }));
  expect(await offered()).toEqual([["Done", true]]);
  await view.rerender(await chrome({ thread: "side", threads: [HOME, { ...SIDE, archived: "2026-11-27T10:00:00Z" }] }));
  expect(await offered()).toEqual([]);
});

test("Pin in the thread menu pins the open thread, and Unpin unpins it", async () => {
  app.answer((request) => request["name"] === "thread_pin" ? { character: "ada", threads: [HOME, SIDE], current: "side" } : undefined);
  const pick = async (view: Awaited<ReturnType<typeof chat>>, label: string) => {
    await click(button(view.host, "Thread options"));
    await click([...view.host.querySelectorAll<HTMLButtonElement>(".topbar [role=menuitem]")].find((item) => item.textContent === label));
    await settle();
  };
  const since = app.socket().sent.length;
  const view = await chat(await chrome({ thread: "side" }));
  await pick(view, "Pin");
  await view.rerender(await chrome({ thread: "side", threads: [HOME, { ...SIDE, pinned: "2026-11-27T10:00:00Z" }] }));
  await pick(view, "Unpin");
  expect(app.sent(since).filter((request) => request["name"] === "thread_pin").map((request) => request["args"])).toEqual([{ name: "side", pinned: true }, { name: "side", pinned: false }]);
});

test("the topbar names the project of a thread in one, and nothing for a thread in none", async () => {
  const view = await chat(await chrome({ thread: "side", threads: [HOME, { ...SIDE, project: "garden" }], projects: [{ id: "garden", name: "Garden", files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user", history: [] }] }));
  expect([...view.host.querySelectorAll(".topbar-title > *")].map((each) => each.textContent)).toEqual(["ada", "/", "Garden", "/", "By the lamp"]);
  await view.rerender(await chrome({ thread: "side" }));
  expect([...view.host.querySelectorAll(".topbar-title > *")].map((each) => each.textContent)).toEqual(["ada", "/", "By the lamp"]);
});

test("the new thread page shows the character's own picture, large", async () => {
  const { Chat } = await import("../../src/browser/chat/Chat.tsx");
  const { navigate } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { navigate({ view: "chat" }); });
  await acting(() => { navigate({ view: "new" }); });
  const view = await mount(<Chat state={await chrome({ characters: [{ name: "bo", avatar: { mime_type: "image/png", data: "Ym8=" } }, { name: "ada", avatar: PICTURE }] })} sidebarOpen toggleSidebar={() => {}} mobile={false} fresh />);
  const picture = view.host.querySelector<HTMLImageElement>(".empty img.avatar");
  expect([picture?.getAttribute("src"), picture?.style.width]).toEqual(["data:image/png;base64,YWRh", "56px"]);
});

test("the thread menu waits for the connection, and whichever thread is open can be archived", async () => {
  const pick = (shown: unknown[][]) => shown.filter(([label]) => ["Edit thread…", "Compact…", "Fork…", "Roll back…", "Archive…"].includes(String(label)));
  const view = await chat(await chrome({ thread: "side" }));
  expect(pick(await view.menu())).toEqual([["Compact…", false, false], ["Fork…", false, false], ["Roll back…", false, true], ["Edit thread…", false, false], ["Archive…", false, true]]);
  await view.rerender(await chrome());
  expect(pick(await view.menu()).at(-1)).toEqual(["Archive…", false, true]);
  await view.rerender(await chrome({ thread: "side", status: "reconnecting" }));
  expect(pick(await view.menu())).toEqual([["Compact…", true, false], ["Fork…", true, false], ["Roll back…", true, true], ["Edit thread…", true, false], ["Archive…", true, true]]);
});

test("Roll back… in the thread menu asks for the time to roll back to", async () => {
  const { PURGE_EVENT } = await import("../../src/browser/chat/purge.tsx");
  const wanted: unknown[] = [];
  const heard = (event: Event) => { wanted.push((event as CustomEvent).detail); };
  addEventListener(PURGE_EVENT, heard);
  app.restores.push(() => { removeEventListener(PURGE_EVENT, heard); });
  const view = await chat(await chrome({ thread: "side" }));
  await click(button(view.host, "Thread options"));
  await click([...view.host.querySelectorAll<HTMLButtonElement>(".topbar [role=menuitem]")].find((item) => item.textContent === "Roll back…"));
  expect(wanted).toEqual([{ kind: "rollback" }]);
});

test("a dialog asked for from elsewhere opens over the chat, closes when the thread or character changes, and a chat that is gone stops listening", async () => {
  const { openConversationDialog, CONVERSATION_DIALOG_EVENT } = await import("../../src/browser/app/intents.ts");
  const title = () => document.body.querySelector("dialog h2")?.textContent;
  const added = spyOn(window, "addEventListener");
  const removed = spyOn(window, "removeEventListener");
  app.restores.push(() => { added.mockRestore(); removed.mockRestore(); });
  const view = await chat(await chrome());
  await acting(() => { openConversationDialog("system"); });
  expect(title()).toBe("Add system message");
  await view.rerender(await chrome({ thread: "side" }));
  expect(title()).toBeUndefined();
  await acting(() => { openConversationDialog("compact"); });
  expect(title()).toBe("Compact thread");
  await view.rerender(await chrome({ character: "bo", thread: "side" }));
  expect(title()).toBeUndefined();

  await view.unmount();
  const listening = (calls: readonly (readonly unknown[])[]) => calls.filter(([type]) => type === CONVERSATION_DIALOG_EVENT).map(([, listener]) => listener);
  expect(listening(added.mock.calls)).not.toEqual([]);
  expect(listening(added.mock.calls).filter((listener) => !listening(removed.mock.calls).includes(listener))).toEqual([]);
});

test("on a phone the topbar leaves the context and usage chips out", async () => {
  const { display } = app.state();
  display.change("usage", "always");
  app.restores.push(() => { display.change("usage", "off"); });
  const asked = async (mobile: boolean) => {
    const since = app.socket().sent.length;
    const view = await chat(await chrome({ thread: "side" }), mobile);
    await view.unmount();
    return app.sent(since).filter((request) => ["usage", "context_use"].includes(String(request["name"]))).map((request) => [request["name"], request["args"]]);
  };
  expect(await asked(false)).toEqual([["usage", { budget: true }], ["context_use", {}]]);
  expect(await asked(true), "how full the thread is still matters, for the notice that it wants compacting").toEqual([["context_use", {}]]);
});

test("the context chip sits in the topbar, not over the message box, and opens the compact dialog with how full the thread is", async () => {
  app.answer((request) => request["name"] === "context_use" ? { thread: "side", turns: 3, message_tokens: 150, message_budget: 773_000, room: "enough" } : undefined);
  const view = await chat(await chrome({ thread: "side" }));
  const chip = view.host.querySelector<HTMLButtonElement>(".topbar button[title$='Compact thread…']");
  expect([chip?.textContent, view.host.querySelectorAll("button[title$='Compact thread…']").length]).toEqual(["Context 0%", 1]);
  await click(chip);
  await settle();
  const dialog = document.body.querySelector("dialog");
  expect([dialog?.querySelector("h2")?.textContent, dialog?.querySelector(".context-limit")?.textContent]).toEqual(["Compact thread", "Messages150 of 773k tokens"]);
});

test("with the sidebar closed the topbar offers to open it, as a menu on a phone, and marks unread messages in another thread only", async () => {
  const { Chat, unreadElsewhere } = await import("../../src/browser/chat/Chat.tsx");
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const drawn = async (name: "menu" | "panel") => {
    const icon = await mount(<Icon name={name} />);
    const html = icon.host.innerHTML;
    await icon.unmount();
    return html;
  };
  const toggle = async (threads: ThreadView[], { open = false, mobile = false } = {}) => {
    let toggled = 0;
    const view = await mount(<Chat state={await chrome({ threads })} sidebarOpen={open} toggleSidebar={() => { toggled += 1; }} mobile={mobile} />);
    await settle();
    const found = view.host.querySelector(".sidebar-toggle");
    const shown = found === null ? null : [found.querySelector("button")?.getAttribute("aria-label"), found.querySelector("svg")?.outerHTML, found.querySelector(".unread-dot") !== null];
    if (found !== null) await click(found.querySelector("button"));
    await view.unmount();
    return [shown, toggled];
  };
  const PANEL = await drawn("panel");
  expect(await toggle([HOME, SIDE], { open: true })).toEqual([null, 0]);
  expect(await toggle([HOME, SIDE])).toEqual([["Expand sidebar", PANEL, false], 1]);
  expect(await toggle([HOME, SIDE], { mobile: true })).toEqual([["Open sidebar", await drawn("menu"), false], 1]);
  expect(await toggle([HOME, { ...SIDE, unread: 1 }])).toEqual([["Expand sidebar (unread messages in another thread)", PANEL, true], 1]);
  expect(await toggle([{ ...HOME, unread: 3 }, SIDE]), "the open thread's own unread messages don't count").toEqual([["Expand sidebar", PANEL, false], 1]);
  expect([unreadElsewhere({ thread: "story", threads: [HOME, { ...SIDE, unread: 0 }] }), unreadElsewhere({ thread: "story", threads: [HOME, { ...SIDE, unread: 2 }] }), unreadElsewhere({ thread: "story", threads: [HOME] })]).toEqual([false, true, false]);
});

test("with no character open the chat asks for one to be chosen, or to be made when there are none", async () => {
  const { Chat } = await import("../../src/browser/chat/Chat.tsx");
  const empty = async (characters: ChromeSnapshot["characters"]) => {
    const view = await mount(<Chat state={await chrome({ character: null, thread: null, characters })} sidebarOpen toggleSidebar={() => {}} mobile={false} />);
    const shown = [view.host.querySelector(".topbar-name")?.textContent, view.host.querySelector(".empty-title")?.textContent, view.host.querySelector(".empty-text")?.textContent];
    await view.unmount();
    return shown;
  };
  expect(await empty([])).toEqual(["Shore", "Welcome to Shore", "Connect a model provider and create your first character to start chatting."]);
  expect(await empty([{ name: "ada" }])).toEqual(["Shore", "Choose a character", "Select a character from the sidebar to view their threads."]);
});
