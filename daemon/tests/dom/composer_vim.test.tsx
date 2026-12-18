import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import type { DraftContent } from "../../src/browser/drafts.ts";
import { useApp } from "./app.ts";
import { HISTORY, replace } from "./daemon.ts";
import { acting, mount } from "./dom.ts";

const app = useApp();
const settle = async (ms = 5) => { await acting(() => Bun.sleep(ms)); };
const KEY = JSON.stringify(["ada", "story"]);
const META = { model: "opus", tokens: { input: 1, output: 2, cache_read: 0, cache_write: 0 }, timing: { total_ms: 10, ttft_ms: 5 } };
let revision = Date.now();
let focused: ReturnType<typeof spyOn<EditorView, "focus">>;

beforeEach(() => {
  localStorage.setItem("shore.vim-mode", "true");
  focused = spyOn(EditorView.prototype, "focus").mockImplementation(() => {});
});

afterEach(async () => {
  focused.mockRestore();
  await acting(async () => {
    for (const stream of app.state().workspace.getSnapshot().streams) if (!stream.final) app.socket().receive({ type: "stream_end", metadata: META, rid: stream.rid, content: "", is_final: true });
    for (const request of app.socket().sent) if (typeof request["rid"] === "string") app.socket().receive({ type: "request_finished", rid: request["rid"], outcome: "completed" });
    await Bun.sleep(5);
  });
  revision += 1;
  await acting(async () => { app.socket().receive({ ...HISTORY, messages: [], revision }); await Bun.sleep(5); });
  localStorage.clear();
});

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", requests: [], opening: null, ...over };
}

async function composer({ over = {}, mobile = false, draft = { text: "", images: [] } }: { over?: Partial<ChromeSnapshot>; mobile?: boolean; draft?: DraftContent } = {}) {
  const { browserDraft } = await import("../../src/browser/drafts.ts");
  const store = browserDraft(KEY);
  await store.save(draft);
  app.restores.push(() => { void store.save({ text: "", images: [] }); });
  const { Composer } = await import("../../src/browser/chat/Composer.tsx");
  const element = (state: ChromeSnapshot) => <Composer state={state} character="ada" mobile={mobile} />;
  const view = await mount(element(await chrome(over)));
  const editor = () => {
    const found = view.host.querySelector("#message-composer")?.shadowRoot?.querySelector<HTMLElement>(".cm-editor");
    return found === null || found === undefined ? null : EditorView.findFromDOM(found);
  };
  const ready = async () => { for (let tries = 0; tries < 200 && editor() === null; tries += 1) await settle(10); await settle(); };
  return {
    ...view, store, editor, ready,
    cm: () => { const found = editor(); if (found === null) throw new Error("no Vim editor"); return found; },
    rerender: async (next: Partial<ChromeSnapshot>) => { await view.update(element(await chrome(next))); await settle(); },
    press: async (key: string, init: Omit<KeyboardEventInit, "keyCode"> & { keyCode?: number } = {}) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      await acting(() => { editor()?.contentDOM.dispatchEvent(event); });
      await settle(10);
      return event.defaultPrevented;
    },
  };
}

const messages = (since: number) => app.sent(since).filter((request) => request["type"] === "message");

async function outgoing(since: number, count = 1): Promise<Record<string, unknown>[]> {
  const deadline = performance.now() + 10_000;
  while (messages(since).length < count) {
    if (performance.now() > deadline) throw new Error("the message never went out");
    await settle(2);
  }
  return messages(since);
}

test("in Vim mode the box waits, locked, for the Vim editor and then gives way to it, opening on the draft", async () => {
  const { vimEditorModule } = await import("../../src/browser/chat/Composer.tsx");
  replace(app.restores, vimEditorModule, "loaded", undefined);
  const added: [string, boolean][] = [];
  const watcher = new MutationObserver((records) => { for (const record of records) for (const node of record.addedNodes) if (node instanceof HTMLElement) for (const box of [node, ...node.querySelectorAll("textarea")]) if (box instanceof HTMLTextAreaElement) added.push([box.id, box.disabled]); });
  watcher.observe(document.body, { childList: true, subtree: true });
  const view = await composer({ draft: { text: "Kept words", images: [] } });
  await view.ready();
  watcher.disconnect();
  expect(added, "the plain box stood in, locked, until the editor came").toEqual([["message-composer", true]]);
  expect([view.host.querySelector("textarea") === null, view.cm().state.doc.toString(), view.cm().contentDOM.getAttribute("contenteditable"), focused.mock.calls.length > 0]).toEqual([true, "Kept words", "true", true]);
  await view.unmount();
  const made = spyOn(document, "createElement");
  try {
    const again = await composer();
    expect([again.editor() !== null, made.mock.calls.filter(([tag]) => tag === "textarea").length], "once loaded, the editor is there at once").toEqual([true, 0]);
  } finally { made.mockRestore(); }
});

test("on a phone Vim mode keeps the plain box", async () => {
  const view = await composer({ mobile: true });
  await settle(30);
  expect([view.host.querySelector("textarea")?.disabled, view.editor() === null]).toEqual([false, true]);
});

test("the Vim editor keeps the draft, is locked while another thread opens, and takes pasted pictures", async () => {
  const view = await composer();
  await view.ready();
  await acting(() => { view.cm().dispatch({ changes: { from: 0, insert: "Typed in Vim" } }); });
  await settle();
  expect(view.store.current?.text).toBe("Typed in Vim");
  await view.rerender({ opening: { character: "ada", thread: "side" } });
  expect(view.cm().contentDOM.getAttribute("contenteditable")).toBe("false");
  await view.rerender({ opening: null });
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", { value: { files: [new File(["AAA"], "pasted.png", { type: "image/png" })], getData: () => "", types: [] } });
  await acting(() => { view.cm().contentDOM.dispatchEvent(paste); });
  await settle(20);
  expect([...view.host.querySelectorAll(".attachment img")].map((image) => image.getAttribute("alt"))).toEqual(["pasted.png"]);
});

test("in Vim's insert mode Enter sends as the box is set to, Ctrl and Enter always sends, and the box empties", async () => {
  const view = await composer({ draft: { text: "From Vim", images: [] } });
  await view.ready();
  await acting(() => { view.cm().dispatch({ selection: EditorSelection.cursor(8) }); });
  const since = app.socket().sent.length;
  expect(await view.press("Enter", { keyCode: 13 })).toBe(true);
  expect([(await outgoing(since)).map((request) => request["text"]), view.store.current?.text, view.cm().state.doc.toString()]).toEqual([["From Vim"], "", ""]);
  await acting(async () => { app.socket().receive({ type: "request_finished", rid: messages(since)[0]?.["rid"], outcome: "completed" }); await Bun.sleep(10); });

  localStorage.setItem("shore.enter-sends", "false");
  await acting(() => { view.cm().dispatch({ changes: { from: 0, insert: "Two" }, selection: EditorSelection.cursor(3) }); });
  await settle();
  await view.press("Enter", { keyCode: 13 });
  expect([messages(since).length, view.store.current?.text]).toEqual([1, "Two\n"]);
  await view.press("Enter", { keyCode: 13, ctrlKey: true });
  expect([(await outgoing(since, 2)).map((request) => request["text"]), view.store.current?.text]).toEqual([["From Vim", "Two\n"], ""]);
});

test("in Vim's insert mode the message box's keys work as chosen, and Esc stays Vim's", async () => {
  localStorage.setItem("shore.key-bindings", JSON.stringify({ stop: ["Alt+S"] }));
  const edits: unknown[] = [];
  const edit = () => { edits.push("edit"); };
  addEventListener("shore:edit-last", edit);
  app.restores.push(() => { removeEventListener("shore:edit-last", edit); });
  const view = await composer();
  await view.ready();
  expect(await view.press("ArrowUp", { keyCode: 38 })).toBe(true);
  expect(edits).toEqual(["edit"]);
  await acting(async () => { app.socket().receive({ type: "stream_start", rid: "r_live", regen: false }); await Bun.sleep(5); });
  const cancelled = spyOn(app.state().conversation, "cancel");
  app.restores.push(() => { cancelled.mockRestore(); });
  expect(await view.press("s", { keyCode: 83, altKey: true })).toBe(true);
  expect(cancelled.mock.calls.length).toBe(1);
  localStorage.setItem("shore.key-bindings", "");
  await view.press("Escape", { keyCode: 27 });
  expect([cancelled.mock.calls.length, view.host.querySelector("#message-composer")?.shadowRoot?.querySelector(".cm-vim-panel")?.textContent?.includes("INSERT")]).toEqual([1, false]);
});

test("in Vim's normal mode Esc stops a reply on its way, and otherwise goes to the thread, and typing from elsewhere goes back to writing", async () => {
  const thread = document.createElement("div");
  thread.className = "transcript";
  thread.tabIndex = -1;
  document.body.append(thread);
  app.restores.push(() => { thread.remove(); });
  const view = await composer();
  await view.ready();
  const mode = () => view.host.querySelector("#message-composer")?.shadowRoot?.querySelector(".cm-vim-panel")?.textContent;
  const cancelled = spyOn(app.state().conversation, "cancel");
  app.restores.push(() => { cancelled.mockRestore(); });
  await view.press("Escape", { keyCode: 27 });
  expect([mode(), document.activeElement === thread], "the first leaves insert mode").toEqual(["--NORMAL--", false]);
  expect([await view.press("Escape", { keyCode: 27 }), cancelled.mock.calls.length, document.activeElement === thread]).toEqual([true, 0, true]);
  const before = focused.mock.calls.length;
  await acting(() => { dispatchEvent(new Event("shore:write")); });
  expect([focused.mock.calls.length - before, mode()]).toEqual([1, "--INSERT--"]);
  thread.blur();
  await view.press("Escape", { keyCode: 27 });
  await acting(async () => { app.socket().receive({ type: "stream_start", rid: "r_live", regen: false }); await Bun.sleep(5); });
  await view.press("Escape", { keyCode: 27 });
  expect([cancelled.mock.calls.length, document.activeElement === thread]).toEqual([1, false]);
});

test("a quote in Vim mode goes after the draft with the caret moved to its end", async () => {
  const view = await composer({ draft: { text: "Mine", images: [] } });
  await view.ready();
  const { QUOTE_EVENT } = await import("../../src/browser/chat/quote.ts");
  const before = focused.mock.calls.length;
  await acting(() => { dispatchEvent(new CustomEvent(QUOTE_EVENT, { detail: "Said" })); });
  await settle();
  const text = "Mine\n\n> Said\n\n";
  expect([view.cm().state.doc.toString(), view.cm().state.selection.main.head, focused.mock.calls.length > before]).toEqual([text, text.length, true]);
});
