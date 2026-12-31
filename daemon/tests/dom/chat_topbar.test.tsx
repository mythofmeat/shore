import { expect, spyOn, test } from "bun:test";

import type { ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";
import { HOLD, replace } from "./daemon.ts";

const app = useApp();

const settle = async () => { await acting(() => Bun.sleep(5)); };

const HOME: ThreadView = { id: "story", label: "Our story", created_at: "2026-11-01T00:00:00Z", current: true };
const SIDE: ThreadView = { id: "side", label: "By the lamp", created_at: "2026-11-02T00:00:00Z", current: false };
const PICTURE = { mime_type: "image/png", data: "YWRh" };
let revision = Date.now();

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
    app.socket().receive({ type: "history", messages: [{ msg_id: "m_new", role: "assistant", content: "hi", content_blocks: [], timestamp: "2026-11-27T10:00:00.000Z", images: [] }], config: {}, revision: (revision += 1), selected_character: "ada", selected_thread: "story" });
  });
  const { Chat } = await import("../../src/browser/chat/Chat.tsx");
  const state = await chrome();
  app.answer(() => HOLD);
  const since = app.socket().sent.length;
  await mount(<Chat state={state} sidebarOpen toggleSidebar={() => {}} mobile={false} />);
  expect(app.sent(since).filter((request) => request["name"] === "mark_thread_read").map((request) => request["args"]), "with nothing else changing").toEqual([{ name: "story", through: "2026-11-27T10:00:00.000Z" }]);
});

test("the thread menu leaves redoing a reply to the reply itself, with a reply there or not", async () => {
  const said = (id: string, role: string) => ({ type: "history", messages: [{ msg_id: id, role, content: "hi", content_blocks: [], timestamp: "2026-11-27T10:00:00.000Z", images: [] }], config: {}, revision: (revision += 1), selected_character: "ada", selected_thread: "side" });
  const labels = async (view: Awaited<ReturnType<typeof chat>>) => (await view.menu()).map(([label]) => label);
  const view = await chat(await chrome({ thread: "side" }));
  const offered = ["Images…", "Compact…", "Roll back…", "Edit thread…", "Fork…", "Pin", "Move to project…", "Hide from sidebar", "Archive…"];
  expect(await labels(view)).toEqual(offered);
  await acting(() => { app.socket().receive(said("m_reply", "assistant")); });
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
  revision += 1;
  await acting(() => { app.socket().receive({ type: "history", messages: [{ msg_id: "m_1", role: "user", content: "Hello", images: [], content_blocks: [], timestamp: "2026-11-12T10:00:00.000Z" }, { msg_id: "m_2", role: "assistant", content: "Hi", images: [], content_blocks: [{ type: "text", text: "Hi" }], timestamp: "2026-11-12T10:00:00.000Z" }], config: {}, revision, selected_character: "ada", selected_thread: "story" }); });
  await settle();
  expect([...view.host.querySelectorAll("article.message")].map((row) => [...row.querySelectorAll("button")].map((each) => each.getAttribute("aria-label"))), "what was said can be copied and a reply marked, and no more").toEqual([["Copy"], ["Copy", "Like", "Dislike"]]);
  expect(labels, "nothing that changes what was said, or files it").toEqual([["Images…", false, false], ["Edit thread…", false, false], ["Fork…", false, false], ["Unarchive", false, false]]);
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

test("a full thread asks to be compacted and says how full it is, unless it is archived and nothing can be written in it", async () => {
  app.answer((request) => request["name"] === "context_use" ? { thread: "side", turns: 12, message_tokens: 120_000, message_budget: 108_000, room: "none" } : undefined);
  const asks = (view: Awaited<ReturnType<typeof chat>>) => [[...view.host.querySelectorAll(".banner")].filter((banner) => /Context is full/.test(banner.textContent ?? "")).length, view.host.querySelector(".topbar .budget-chip")?.textContent];
  const view = await chat(await chrome({ thread: "side" }));
  expect(asks(view)).toEqual([1, "Context 100%"]);
  const archived = await chrome({ thread: "side", threads: [HOME, { ...SIDE, archived: "2026-11-27T10:00:00Z" }] });
  await view.rerender(archived);
  expect(asks(view), "archived while it is open").toEqual([0, undefined]);
  expect(asks(await chat(archived))).toEqual([0, undefined]);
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

test("the topbar names the project of a thread in one and the folder that is in, and nothing for a thread in none", async () => {
  const view = await chat(await chrome({ thread: "side", threads: [HOME, { ...SIDE, project: "garden" }], projects: [{ id: "garden", name: "Garden", folder: "outside", files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user", history: [] }] }));
  expect([...view.host.querySelectorAll(".topbar-title > *")].map((each) => each.textContent)).toEqual(["ada/outside/Garden", "/", "By the lamp"]);
  const { THREAD_DIALOG_EVENT } = await import("../../src/browser/app/intents.ts");
  const wanted: unknown[] = [];
  const heard = (event: Event) => { wanted.push((event as CustomEvent<unknown>).detail); };
  addEventListener(THREAD_DIALOG_EVENT, heard);
  app.restores.push(() => { removeEventListener(THREAD_DIALOG_EVENT, heard); });
  await click(view.host.querySelector(".topbar-thread"));
  expect(wanted, "the thread's name leads to its dialog").toEqual([{ kind: "edit", threads: ["side"] }]);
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
  expect(pick(await view.menu())).toEqual([["Compact…", false, false], ["Roll back…", false, true], ["Edit thread…", false, false], ["Fork…", false, false], ["Archive…", false, true]]);
  await view.rerender(await chrome());
  expect(pick(await view.menu()).at(-1)).toEqual(["Archive…", false, true]);
  await view.rerender(await chrome({ thread: "side", status: "reconnecting" }));
  expect(pick(await view.menu())).toEqual([["Compact…", true, false], ["Roll back…", true, true], ["Edit thread…", true, false], ["Fork…", true, false], ["Archive…", true, true]]);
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

test("Images… in the thread menu shows every picture and video of the thread", async () => {
  const view = await chat(await chrome());
  const images = [...["dot.png", "leaf.png", "lamp.png"].map((path) => ({ path, data: "iVBORw0KGgo=", caption: path })), { path: "walk.mp4", embed: "walk.mp4", data: null, caption: "A walk" }];
  await acting(() => { app.socket().receive({ type: "history", messages: images.map((image, at) => ({ msg_id: `m_${String(at)}`, role: "assistant", content: "", content_blocks: [], timestamp: "2026-11-27T10:00:00.000Z", images: [image] })), config: {}, revision: (revision += 1), selected_character: "ada", selected_thread: "story" }); });
  await click(button(view.host, "Thread options"));
  await click([...view.host.querySelectorAll<HTMLButtonElement>(".topbar [role=menuitem]")].find((item) => item.textContent === "Images…"));
  await settle();
  const dialog = document.body.querySelector("dialog");
  expect([dialog?.querySelector("h2")?.textContent, [...(dialog?.querySelectorAll(".image-thumb") ?? [])].map((thumb) => thumb.getAttribute("aria-label"))]).toEqual(["Images in current context", ["Open dot.png", "Open leaf.png", "Open lamp.png", "Open A walk"]]);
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
  const listening = (calls: readonly (readonly unknown[])[]) => calls.filter(([name]) => name === CONVERSATION_DIALOG_EVENT).map(([, listener]) => listener);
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
  const { Chat } = await import("../../src/browser/chat/Chat.tsx");
  const { unreadElsewhere } = await import("../../src/browser/sidebar/SidebarToggle.tsx");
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
  const elsewhere = (threads: ThreadView[], bo: ThreadView[] = []) => unreadElsewhere({ character: "ada", characters: [{ name: "ada" }, { name: "bo" }], thread: "story", threads, allThreads: [{ character: "ada", threads }, { character: "bo", threads: bo }] });
  expect([elsewhere([HOME, { ...SIDE, unread: 0 }]), elsewhere([HOME, { ...SIDE, unread: 2 }]), elsewhere([HOME]), elsewhere([{ ...HOME, unread: 1 }], [SIDE])]).toEqual([false, true, false, false]);
  expect(elsewhere([HOME], [{ ...HOME, unread: 1 }]), "another character's count, one message or more").toBe(true);
});

test("with no character open the chat asks for one to be chosen, or to be made when there are none", async () => {
  const { Chat } = await import("../../src/browser/chat/Chat.tsx");
  const empty = async (characters: ChromeSnapshot["characters"]) => {
    const view = await mount(<Chat state={await chrome({ character: null, thread: null, characters })} sidebarOpen toggleSidebar={() => {}} mobile={false} />);
    const shown = [view.host.querySelector(".topbar-name")?.textContent, view.host.querySelector(".empty-title")?.textContent, view.host.querySelector(".empty-text")?.textContent, [...view.host.querySelectorAll(".character-choices button")].map((each) => each.textContent)];
    await view.unmount();
    return shown;
  };
  let made = 0;
  const offers = async (status: ChromeSnapshot["status"], newCharacter?: () => void) => {
    const view = await mount(<Chat state={await chrome({ status, character: null, thread: null, characters: [] })} sidebarOpen toggleSidebar={() => {}} mobile={false} newCharacter={newCharacter} />);
    const shown = [...view.host.querySelectorAll<HTMLButtonElement>(".empty-actions button")].map((each) => [each.textContent, each.disabled]);
    if (newCharacter !== undefined) await click(button(view.host, "New character"));
    await view.unmount();
    return shown;
  };
  const make = () => { made += 1; };
  expect([await offers("ready", make), await offers("reconnecting", make), await offers("ready")]).toEqual([
    [["New character", false], ["Configure providers", false]], [["New character", true], ["Configure providers", false]], [["Configure providers", false]],
  ]);
  expect(made).toBe(1);
  expect(await empty([])).toEqual(["Shore", "Welcome to Shore", "Connect a model provider and create your first character to start chatting.", []]);
  expect(await empty([{ name: "ada" }])).toEqual(["Shore", "Choose a character", undefined, ["Aada"]]);
  app.answer((request) => request["name"] === "switch_character" ? { character: "bo", changed: false } : undefined);
  const view = await chat(await chrome({ character: null, thread: null }));
  const since = app.socket().sent.length;
  await click([...view.host.querySelectorAll(".character-choices button")].find((each) => each.textContent?.endsWith("bo")));
  await settle();
  expect(app.sent(since).filter((request) => request["name"] === "switch_character").map((request) => request["args"])).toEqual([{ name: "bo" }]);
});

test("what is typed in one thread isn't in another's message box, and is there again on coming back", async () => {
  const { until } = await import("../support/until.ts");
  const view = await chat(await chrome());
  const box = async () => {
    const shown = () => view.host.querySelector<HTMLTextAreaElement>("#message-composer");
    await until(() => shown()?.disabled === false, "the draft loading");
    return shown();
  };
  await type(await box(), "Water the beans");
  await view.rerender(await chrome({ thread: "side" }));
  expect((await box())?.value).toBe("");
  await view.rerender(await chrome());
  expect((await box())?.value).toBe("Water the beans");
  await type(await box(), "");
  await settle();
});
