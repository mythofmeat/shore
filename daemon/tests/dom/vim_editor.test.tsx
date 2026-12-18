import { expect, spyOn, test } from "bun:test";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

import type { VimEditorProps, VimInput } from "../../src/browser/chat/VimEditor.tsx";
import { acting, mount, useDom } from "./dom.ts";

useDom();



type Handlers = Pick<VimEditorProps, "change" | "submit" | "pressed" | "escaped" | "paste">;

async function editor({ text = "hi", editable = true, autoFocus = false, handlers = {} }: { text?: string; editable?: boolean; autoFocus?: boolean; handlers?: Partial<Handlers> } = {}) {
  const { default: VimEditor } = await import("../../src/browser/chat/VimEditor.tsx");
  const calls: unknown[][] = [];
  const base: Handlers = {
    change: (next) => { calls.push(["change", next]); },
    submit: (mod) => { calls.push(["submit", mod]); return true; },
    pressed: (event) => { calls.push(["pressed", event.key]); return false; },
    escaped: (event) => { calls.push(["escaped", event.key]); return true; },
    paste: (files) => { calls.push(["paste", files.map((file) => file.name)]); },
  };
  const handle: { current: VimInput | null } = { current: null };
  const element = (props: { text: string; editable: boolean; autoFocus: boolean; handlers: Partial<Handlers> }) => <VimEditor ref={handle} text={props.text} placeholder="Message ada" editable={props.editable} autoFocus={props.autoFocus} {...base} {...props.handlers} />;
  const view = await mount(element({ text, editable, autoFocus, handlers }));
  const host = view.host.querySelector<HTMLElement>("#message-composer");
  const root = host?.shadowRoot;
  const found = root?.querySelector<HTMLElement>(".cm-editor");
  if (host === null || root === undefined || root === null || found === null || found === undefined) throw new Error("no editor");
  const cm = EditorView.findFromDOM(found);
  if (cm === null) throw new Error("no editor view");
  const content = () => root.querySelector<HTMLElement>(".cm-content");
  return {
    ...view,
    host, root, cm, calls, handle,
    rerender: async (props: { text?: string; editable?: boolean; autoFocus?: boolean; handlers?: Partial<Handlers> }) => { await view.update(element({ text: props.text ?? text, editable: props.editable ?? editable, autoFocus: props.autoFocus ?? autoFocus, handlers: props.handlers ?? handlers })); },
    doc: () => cm.state.doc.toString(),
    head: () => cm.state.selection.main.head,
    mode: () => root.querySelector(".cm-vim-panel")?.textContent ?? "",
    content,
    press: async (key: string, init: Omit<KeyboardEventInit, "keyCode"> & { keyCode?: number } = {}) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      await acting(() => { content()?.dispatchEvent(event); });
      return event.defaultPrevented;
    },
  };
}

test("the editor opens on the draft in insert mode, with the caret at its end, named as the message box, drawn for a dark page, inside a shadow root that passes focus on", async () => {
  const shadow = spyOn(HTMLElement.prototype, "attachShadow");
  try {
    const view = await editor({ text: "hello" });
    expect(shadow.mock.calls).toEqual([[{ mode: "open", delegatesFocus: true }]]);
    expect([view.host.className, view.doc(), view.head(), view.mode(), view.content()?.getAttribute("aria-label"), view.cm.state.facet(EditorView.darkTheme)]).toEqual(["vim-composer", "hello", 5, "--INSERT--", "Message", true]);
    expect(view.root.querySelector(".cm-placeholder") === null).toBe(true);
    const empty = await editor({ text: "" });
    expect(empty.root.querySelector(".cm-placeholder")?.textContent).toBe("Message ada");
  } finally { shadow.mockRestore(); }
});

test("in insert mode Enter asks to send and else starts a new line, Shift or Alt and Enter start one, and Ctrl and Enter asks to send from either mode", async () => {
  let sends = true;
  const view = await editor({ text: "hi", handlers: { submit: (mod) => { view.calls.push(["submit", mod]); return sends; } } });
  expect(await view.press("Enter", { keyCode: 13 })).toBe(true);
  expect([view.calls, view.doc()]).toEqual([[["submit", false]], "hi"]);
  sends = false;
  await view.press("Enter", { keyCode: 13 });
  expect(view.doc()).toBe("hi\n");
  await view.press("Enter", { keyCode: 13, shiftKey: true });
  await view.press("Enter", { keyCode: 13, altKey: true });
  expect([view.doc(), view.calls.filter(([name]) => name === "submit").length]).toEqual(["hi\n\n\n", 2]);
  sends = true;
  expect(await view.press("Enter", { keyCode: 13, ctrlKey: true })).toBe(true);
  expect(view.calls.at(-1)).toEqual(["submit", true]);
  await view.press("Escape", { keyCode: 27 });
  expect(view.mode()).not.toContain("INSERT");
  const before = view.calls.length;
  await view.press("Enter", { keyCode: 13 });
  await view.press("Enter", { keyCode: 13, shiftKey: true });
  await view.press("Enter", { keyCode: 13, altKey: true });
  expect(view.calls.slice(before).filter(([name]) => name === "submit"), "in normal mode Enter is Vim's").toEqual([]);
  await view.press("Enter", { keyCode: 13, ctrlKey: true });
  expect(view.calls.at(-1)).toEqual(["submit", true]);
});

test("in insert mode every other key is offered to the message box first, and one it takes goes no further", async () => {
  const taken = new Set(["ArrowUp"]);
  const view = await editor({ text: "ab", handlers: { pressed: (event) => { view.calls.push(["pressed", event.key, event.altKey]); return taken.has(event.key); } } });
  await acting(() => { view.cm.dispatch({ selection: EditorSelection.cursor(1) }); });
  expect(await view.press("ArrowUp", { keyCode: 38 })).toBe(true);
  expect(await view.press("ArrowLeft", { keyCode: 37, altKey: true })).toBe(false);
  expect(view.calls).toEqual([["pressed", "ArrowUp", false], ["pressed", "ArrowLeft", true]]);
  await view.press("Escape", { keyCode: 27 });
  const before = view.calls.length;
  await view.press("ArrowUp", { keyCode: 38 });
  await view.press("s", { keyCode: 83, altKey: true });
  expect(view.calls.slice(before).filter(([name]) => name === "pressed"), "normal mode keeps its keys, even ones it has no use for").toEqual([]);
});

test("Esc is the message box's once Vim has no use for it: in normal mode with no keys waiting for more", async () => {
  const view = await editor({ text: "one two" });
  const escaped = () => view.calls.filter(([name]) => name === "escaped").length;
  const escape = async () => { const taken = await view.press("Escape", { keyCode: 27 }); return [taken, escaped(), view.mode()]; };
  expect(await escape(), "leaving insert mode").toEqual([true, 0, "--NORMAL--"]);
  expect(await escape()).toEqual([true, 1, "--NORMAL--"]);
  await view.press("2", { keyCode: 50 });
  expect((await escape())[1], "a count is called off first").toBe(1);
  await view.press("d", { keyCode: 68 });
  expect((await escape())[1], "and so is a command half given").toBe(1);
  await view.press("v", { keyCode: 86 });
  expect(view.mode()).toBe("--VISUAL--");
  expect(await escape(), "leaving visual mode").toEqual([true, 1, "--NORMAL--"]);
  await view.press("x", { keyCode: 88 });
  expect([view.doc().length, (await escape())[1]], "a finished command leaves nothing waiting").toEqual([6, 2]);
});

test("asked to write, the editor takes the focus in insert mode, after the letter the caret was on", async () => {
  const view = await editor({ text: "abc" });
  await acting(() => { view.handle.current?.write(); });
  expect([document.activeElement === view.host, view.mode(), view.head()], "already in insert mode, the caret stays").toEqual([true, "--INSERT--", 3]);
  await view.press("Escape", { keyCode: 27 });
  expect([view.mode(), view.head()]).toEqual(["--NORMAL--", 2]);
  await acting(() => { view.handle.current?.write(); });
  expect([view.mode(), view.head()]).toEqual(["--INSERT--", 3]);
});

test("the focus given to the box as a whole goes to its text, not to what scrolls it", async () => {
  const view = await editor({ text: "abc" });
  const scroller = view.root.querySelector<HTMLElement>(".cm-scroller");
  await acting(() => { scroller?.focus(); });
  expect(view.root.activeElement === view.content()).toBe(true);
});

test("what is typed is reported, a new draft from outside replaces the text without being reported back, and the same draft leaves the selection alone", async () => {
  const view = await editor({ text: "hello world" });
  await acting(() => { view.cm.dispatch({ changes: { from: 11, insert: "!" } }); });
  expect(view.calls).toEqual([["change", "hello world!"]]);
  await acting(() => { view.cm.dispatch({ selection: EditorSelection.cursor(3) }); });
  expect(view.calls.length, "moving the caret changes nothing").toBe(1);
  await view.rerender({ text: "hey" });
  expect([view.doc(), view.head(), view.calls.length]).toEqual(["hey", 3, 1]);
  await view.rerender({ text: "a much longer draft" });
  expect([view.doc(), view.head()]).toEqual(["a much longer draft", 3]);
  await acting(() => { view.cm.dispatch({ changes: { from: 0, insert: "(" }, selection: EditorSelection.range(2, 6) }); });
  expect(view.calls.at(-1)).toEqual(["change", "(a much longer draft"]);
  await view.rerender({ text: "(a much longer draft", handlers: { change: () => { view.calls.push(["changed again"]); } } });
  expect([view.doc(), view.cm.state.selection.main.anchor, view.head()], "what was typed, handed back, leaves the selection as it was").toEqual(["(a much longer draft", 2, 6]);
  await acting(() => { view.cm.dispatch({ changes: { from: 0, insert: ">" } }); });
  expect(view.calls.at(-1), "the newest handler hears it").toEqual(["changed again"]);
});

test("files pasted in go to the message box and dropped files are left to the box", async () => {
  const view = await editor({ text: "" });
  const paste = async (files: File[], text: string) => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files, getData: (type: string) => type === "text/plain" ? text : "", types: ["text/plain"] } });
    await acting(() => { view.content()?.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  expect([await paste([], "words"), view.doc()], "the editor pastes words itself").toEqual([true, "words"]);
  expect([await paste([new File(["x"], "one.png", { type: "image/png" }), new File(["x"], "note.txt", { type: "text/plain" })], " and more"), view.doc()]).toEqual([true, "words"]);
  expect(view.calls.filter(([name]) => name === "paste")).toEqual([["paste", ["one.png", "note.txt"]]]);
  await acting(() => { view.cm.dispatch({ changes: { from: 0, to: view.cm.state.doc.length, insert: "" } }); });

  const dispatch = document.dispatchEvent.bind(document);
  Object.defineProperty(document, "dispatchEvent", { configurable: true, value: (event: Event) => { if (event.type !== "selectionchange") return dispatch(event); setTimeout(() => dispatch(event)); return true; } });
  const drop = async (types: string[], files: File[], text = "") => {
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(event, { clientX: 0, clientY: 0 });
    Object.defineProperty(event, "dataTransfer", { value: { types, files, getData: (type: string) => type === "Text" || type === "text/plain" ? text : "" } });
    await acting(async () => { view.content()?.dispatchEvent(event); await Bun.sleep(20); });
  };
  await drop(["Files"], [new File(["file words"], "words.txt", { type: "text/plain" })]);
  expect(view.doc()).toBe("");
  await drop(["text/plain"], [], "dropped words");
  Reflect.deleteProperty(document, "dispatchEvent");
  expect(view.doc()).toBe("dropped words");
});

test("the editor can be locked, and unlocked", async () => {
  const view = await editor({ text: "hello", editable: false });
  expect(view.content()?.getAttribute("contenteditable")).toBe("false");
  await view.rerender({ editable: true });
  expect(view.content()?.getAttribute("contenteditable")).toBe("true");
});

test("the editor takes the focus when it is told to open focused or asked to, and can be sent to the end of its text", async () => {
  const focused = spyOn(EditorView.prototype, "focus").mockImplementation(() => {});
  try {
    const view = await editor({ text: "hello", autoFocus: false });
    expect(focused.mock.calls.length).toBe(0);
    await acting(() => { view.handle.current?.focus(); });
    expect(focused.mock.calls.length).toBe(1);
    await view.rerender({ autoFocus: true });
    expect(focused.mock.calls.length).toBe(2);
    await acting(() => { view.cm.dispatch({ selection: EditorSelection.cursor(1) }); });
    const dispatched: unknown[] = [];
    const dispatch = view.cm.dispatch.bind(view.cm);
    Object.defineProperty(view.cm, "dispatch", { configurable: true, value: (...specs: Parameters<EditorView["dispatch"]>) => { dispatched.push(specs[0]); dispatch(...specs); } });
    await acting(() => { view.handle.current?.toEnd(); });
    expect([view.head(), focused.mock.calls.length, (dispatched[0] as { scrollIntoView?: boolean }).scrollIntoView]).toEqual([5, 3, true]);
    const opened = await editor({ autoFocus: true });
    expect([focused.mock.calls.length, opened.doc()]).toEqual([4, "hi"]);
  } finally { focused.mockRestore(); }
});

test("a closed editor is taken down and asking it to focus or move does nothing", async () => {
  const view = await editor({ text: "hello" });
  await acting(() => { view.cm.dispatch({ selection: EditorSelection.cursor(1) }); });
  const kept = view.handle.current;
  await view.unmount();
  expect(view.root.querySelector(".cm-editor") === null).toBe(true);
  expect(() => { kept?.focus(); kept?.write(); kept?.toEnd(); }).not.toThrow();
  expect(view.head()).toBe(1);
});
