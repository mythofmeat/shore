import { beforeEach, expect, spyOn, test } from "bun:test";
import { EditorView } from "@codemirror/view";

import type { ThreadView } from "../../src/protocol/operations.ts";
import type { Message } from "../../src/protocol/types.ts";
import type { Route } from "../../src/browser/app/route.ts";
import type { DraftContent } from "../../src/browser/drafts.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { HISTORY, replace } from "./daemon.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();
const settle = async (ms = 10) => { await acting(() => Bun.sleep(ms)); };
const AT = "2026-11-12T10:00:00.000Z";
const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", current: true };
const STORY = JSON.stringify(["ada", "story"]);
const LABEL = "Open the message box in your editor";
const ASKED: Message = { msg_id: "m1", role: "user", content: "And then?", images: [], content_blocks: [{ type: "text", text: "And then?" }], timestamp: AT };
let opened: [string, string][] = [];

beforeEach(() => { opened = []; });

function install(answer: () => Promise<string | null> = () => Promise.resolve(null)): void {
  Object.assign(globalThis, { __shoreEditText: (id: string, text: string) => { opened.push([id, text]); return answer(); } });
  app.restores.push(() => { Reflect.deleteProperty(globalThis, "__shoreEditText"); });
}

async function saved(id: string, text: string): Promise<void> {
  await acting(() => { dispatchEvent(new CustomEvent("shore:text-edited", { detail: { id, text } })); });
  await settle();
}

async function press(): Promise<boolean> {
  const event = new KeyboardEvent("keydown", { key: "g", ctrlKey: true, bubbles: true, cancelable: true, composed: true });
  await acting(() => { (document.activeElement ?? document.body).dispatchEvent(event); });
  await settle();
  return event.defaultPrevented;
}

async function draftOf(conversation: string, content?: DraftContent) {
  const { browserDraft } = await import("../../src/browser/drafts.ts");
  const store = browserDraft(conversation);
  if (content !== undefined) await store.save(content);
  app.restores.push(() => store.save({ text: "", images: [] }));
  return store;
}

async function keeping(): Promise<void> {
  const { keepEditedDrafts } = await import("../../src/browser/chat/text_editor.ts");
  const listening = new AbortController();
  keepEditedDrafts({ signal: listening.signal });
  app.restores.push(() => { listening.abort(); });
}

async function toasts(): Promise<[string, string | undefined][]> {
  const { toasts: shown } = await import("../../src/browser/ui/toast.tsx");
  return shown.getSnapshot().map(({ text, tone }) => [text, tone]);
}

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME], requests: [], opening: null, ...over };
}

async function shell({ over = {}, route = { view: "chat" }, messages = [] }: { over?: Partial<ChromeSnapshot>; route?: Route; messages?: Message[] } = {}) {
  const { Shell } = await import("../../src/browser/app/Shell.tsx");
  const { navigate } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { navigate({ view: "chat" }); app.socket().receive(HISTORY); });
  await acting(async () => { app.socket().receive({ ...HISTORY, messages }); await Bun.sleep(5); });
  await acting(() => { navigate(route); });
  const view = await mount(<Shell state={await chrome(over)} />);
  await settle(20);
  return {
    ...view,
    box: () => view.host.querySelector<HTMLTextAreaElement>("#message-composer"),
    editing: () => view.host.querySelector<HTMLTextAreaElement>("textarea[aria-label='Edit message']"),
    rerender: async (next: Partial<ChromeSnapshot>) => { await view.update(<Shell state={await chrome(next)} />); await settle(); },
  };
}

test("Ctrl+G opens what is in the message box in the editor, and a save there replaces it with the caret at its end", async () => {
  install();
  await keeping();
  const store = await draftOf(STORY, { text: "A first thought", images: [] });
  const selected: unknown[] = [];
  const selecting = spyOn(HTMLTextAreaElement.prototype, "setSelectionRange").mockImplementation((start, end) => { selected.push([start, end]); });
  app.restores.push(() => { selecting.mockRestore(); });
  const view = await shell();
  view.box()?.focus();
  expect([await press(), opened]).toEqual([true, [[`draft:${STORY}`, "A first thought"]]]);
  await saved(`draft:${STORY}`, "A first thought\n\nand a second");
  expect([view.box()?.value, store.current?.text, selected]).toEqual(["A first thought\n\nand a second", "A first thought\n\nand a second", [[29, 29]]]);

  await saved(`draft:${STORY}`, "A first thought\n\nand a second");
  await saved("draft:another", "Elsewhere");
  await type(view.box(), "Typed after");
  await settle();
  expect(selected.length, "a save that changes nothing here leaves the caret alone").toBe(1);
  await draftOf("another");
  await press();
  expect(opened.at(-1), "the words as they are now").toEqual([`draft:${STORY}`, "Typed after"]);

  await view.unmount();
  const { editFocusedText } = await import("../../src/browser/chat/text_editor.ts");
  editFocusedText();
  expect(opened, "a box that is gone opens nothing").toHaveLength(2);
});

test("the key waits for the draft to load", async () => {
  install();
  const unloaded = JSON.stringify(["ada", "unloaded"]);
  const store = await draftOf(unloaded);
  let release: (value: DraftContent) => void = () => {};
  replace(app.restores, store, "load", () => new Promise<DraftContent>((resolve) => { release = resolve; }));
  await shell({ over: { thread: "unloaded" } });
  expect([await press(), opened]).toEqual([true, []]);
  await acting(async () => { release({ text: "Loaded late", images: [] }); await Bun.sleep(5); });
  await press();
  expect(opened).toEqual([[`draft:${unloaded}`, "Loaded late"]]);
});

test("a save goes to the draft it was opened from, whichever thread is shown, and keeps its pictures", async () => {
  await keeping();
  const elsewhere = JSON.stringify(["ada", "side"]);
  const picture = { filename: "dot.png", mime_type: "image/png", file: new Blob(["hi"], { type: "image/png" }) };
  const store = await draftOf(elsewhere, { text: "For later", images: [picture] });
  const view = await shell();
  await saved(`draft:${elsewhere}`, "For later, longer");
  expect([view.box()?.value, store.current]).toEqual(["", { text: "For later, longer", images: [picture] }]);
  await saved("message:m1", "Not a draft");
  const { unsentConversations } = await import("../../src/browser/drafts.ts");
  expect([...await unsentConversations()]).toEqual([elsewhere]);
});

test("a save made since the page was opened is added to the draft as it was kept, and one whose draft can't be read or kept still shows", async () => {
  await keeping();
  const unread = JSON.stringify(["ada", "unread"]);
  const store = await draftOf(unread);
  const kept = { text: "Kept", images: [], options: { model: "opus" } };
  replace(app.restores, store, "load", () => Promise.resolve(kept));
  await saved(`draft:${unread}`, "Edited");
  expect(store.current).toEqual({ ...kept, text: "Edited" });

  const lost = JSON.stringify(["ada", "lost"]);
  const broken = await draftOf(lost);
  replace(app.restores, broken, "load", () => Promise.reject(new Error("unreadable")));
  await saved(`draft:${lost}`, "Still here");
  expect(broken.current).toEqual({ text: "Still here", images: [] });

  const reported = spyOn(app.state().workspace, "report").mockImplementation(() => {});
  app.restores.push(() => { reported.mockRestore(); });
  const full = new Error("Draft storage is full");
  replace(app.restores, broken, "save", () => Promise.reject(full));
  await saved(`draft:${lost}`, "Once more");
  expect(reported.mock.calls).toEqual([[full]]);
});

test("the box of a new thread opens its own draft", async () => {
  install();
  const fresh = JSON.stringify(["ada", null, "new"]);
  await draftOf(fresh, { text: "Shall we begin?", images: [] });
  await shell({ route: { view: "new" }, over: { threads: [{ ...HOME, archived: AT }] } });
  await press();
  expect([opened, await toasts()], "whatever the thread left behind is").toEqual([[[`draft:${fresh}`, "Shall we begin?"]], []]);
});

test("while a message is being edited, the key opens that message, and a save there goes to it", async () => {
  install();
  await keeping();
  const store = await draftOf(STORY, { text: "A draft", images: [] });
  const view = await shell({ messages: [ASKED] });
  const row = view.host.querySelector("article.message[data-msg-id=m1]");
  if (row === null) throw new Error("the message isn't shown");
  await click(button(row, "Edit"));
  await settle();
  expect(document.activeElement === view.editing()).toBe(true);
  expect([await press(), opened]).toEqual([true, [["message:m1", "And then?"]]]);
  await saved("message:m2", "Another message");
  expect(view.editing()?.value).toBe("And then?");
  await saved("message:m1", "And then, later?");
  expect([view.editing()?.value, view.box()?.value, store.current?.text]).toEqual(["And then, later?", "A draft", "A draft"]);
  view.box()?.focus();
  await press();
  expect(opened.at(-1), "from the message box it is the box that opens").toEqual([`draft:${STORY}`, "A draft"]);
  const edit = view.host.querySelector(".edit-box");
  await click(button(row, "Cancel"));
  edit?.dispatchEvent(new Event("shore:edit-text"));
  await saved("message:m1", "Too late");
  await click(button(row, "Edit"));
  expect([opened.length, view.editing()?.value], "an edit that was called off is over").toEqual([2, "And then?"]);
});

test("words saved from the editor stay when the message's newest copy arrives after them", async () => {
  let answer: (value: unknown) => void = () => {};
  const { workspace } = app.state();
  const run = workspace.actions.run.bind(workspace.actions);
  replace(app.restores, workspace.actions, "run", (name: string, args: never) => name === "get" ? new Promise((resolve) => { answer = resolve; }) : run(name as never, args));
  const view = await shell({ messages: [ASKED] });
  const row = view.host.querySelector("article.message[data-msg-id=m1]");
  if (row === null) throw new Error("the message isn't shown");
  await click(button(row, "Edit"));
  await saved("message:m1", "From the editor");
  await acting(async () => { answer({ ...ASKED, content: "The newest copy" }); await Bun.sleep(5); });
  expect(view.editing()?.value).toBe("From the editor");
});

test("where there is no message box to open the key says why, and an editor that won't open says so", async () => {
  install(() => Promise.resolve("no application found"));
  const view = await shell();
  await press();
  expect(await toasts()).toEqual([["Failed to open your editor: no application found", "error"]]);
  await view.unmount();
  const clear = async () => { const { toasts: shown } = await import("../../src/browser/ui/toast.tsx"); await acting(() => { for (const { id } of shown.getSnapshot()) shown.dismiss(id); }); };

  await clear();
  install(() => Promise.reject(new Error("the app went away")));
  const again = await shell();
  await press();
  expect(await toasts()).toEqual([["Failed to open your editor: the app went away", "error"]]);
  await clear();
  opened = [];
  await again.rerender({ threads: [{ ...HOME, archived: AT }] });
  await press();
  expect([opened, await toasts()]).toEqual([[], [["This thread is archived", "info"]]]);
  await clear();
  await again.rerender({ character: null, thread: null, threads: [] });
  await press();
  expect([opened, await toasts()]).toEqual([[], [["Open a thread first", "info"]]]);
  await again.unmount();
  await clear();
  await shell({ route: { view: "projects" } });
  await press();
  expect([opened, await toasts()]).toEqual([[], [["Open a thread first", "info"]]]);
});

test("the key is left to the browser, and listed nowhere, without an app that can open an editor", async () => {
  const { shortcutRows, DEFAULT_BINDINGS } = await import("../../src/browser/app/shortcuts.ts");
  const { Palette } = await import("../../src/browser/app/Palette.tsx");
  const listed = () => shortcutRows(DEFAULT_BINDINGS, true).filter((row) => row.id === "text-editor");
  const acts: string[] = [];
  const offered = async (view: Route["view"], over: Partial<ChromeSnapshot> = {}) => {
    const shown = await mount(<Palette state={await chrome(over)} view={view} close={() => { acts.push("closed"); }} act={(action) => { acts.push(action); }} newReminder={() => {}} newProject={() => {}} newCharacter={() => {}} openCharacters={() => {}} />);
    const found = [...shown.host.querySelectorAll("[role=group][aria-label=Thread] [role=option]")].find((item) => item.querySelector(".palette-label")?.textContent === LABEL);
    const keys = found?.querySelector("kbd")?.textContent;
    if (found !== undefined) await click(found);
    await shown.unmount();
    return keys;
  };
  const view = await shell();
  const { openTextEditor } = await import("../../src/browser/chat/text_editor.ts");
  await openTextEditor("draft:x", "Nowhere to go");
  expect([await press(), listed(), await offered("chat"), await toasts()]).toEqual([false, [], undefined, []]);
  install();
  expect([await press(), listed()]).toEqual([true, [{ id: "text-editor", description: LABEL, where: "Anywhere", keys: ["Mod+G"] }]]);
  await view.unmount();
  acts.length = 0;
  expect([await offered("chat"), await offered("new"), acts]).toEqual(["Ctrl G", "Ctrl G", ["closed", "text-editor", "closed", "text-editor"]]);
  expect([await offered("projects"), await offered("chat", { threads: [{ ...HOME, archived: AT }] })], "nor where there is no message box").toEqual([undefined, undefined]);
});

test("in Vim mode a save puts the cursor at the end of the new words", async () => {
  localStorage.setItem("shore.vim-mode", "true");
  const focused = spyOn(EditorView.prototype, "focus").mockImplementation(() => {});
  app.restores.push(() => { focused.mockRestore(); });
  await keeping();
  await draftOf(STORY, { text: "", images: [] });
  const view = await shell();
  const editor = () => {
    const found = view.host.querySelector("#message-composer")?.shadowRoot?.querySelector<HTMLElement>(".cm-editor");
    return found === null || found === undefined ? null : EditorView.findFromDOM(found);
  };
  for (let tries = 0; tries < 200 && editor() === null; tries += 1) await settle();
  await settle();
  await saved(`draft:${STORY}`, "Written elsewhere");
  expect([editor()?.state.doc.toString(), editor()?.state.selection.main.head]).toEqual(["Written elsewhere", 17]);
});
