import { expect, spyOn, test } from "bun:test";

import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import type { DraftContent } from "../../src/browser/drafts.ts";
import { useApp } from "./app.ts";
import { FakeUpload, HISTORY, replace } from "./daemon.ts";
import { acting, click, mount, type, useStorableFiles } from "./dom.ts";

const app = useApp();
useStorableFiles();
const settle = async (ms = 5) => { await acting(() => Bun.sleep(ms)); };
const META = { model: "opus", tokens: { input: 1, output: 2, cache_read: 0, cache_write: 0 }, timing: { total_ms: 10, ttft_ms: 5 } };
let revision = Date.now();
const PICTURE = { filename: "dot.png", mime_type: "image/png", file: new Blob(["hi"], { type: "image/png" }) };
const attachedTo = (request: Record<string, unknown> | undefined) => (request?.["image_data"] ?? []) as { filename: string; upload: string }[];
const SENT_PICTURE = { filename: "dot.png", mime_type: "image/png", upload: expect.stringMatching(/^[a-f0-9-]{36}$/) as string };
const AT = "2026-11-30T10:00:00.000Z";
const KEY = JSON.stringify(["ada", "story"]);

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", requests: [], opening: null, ...over };
}

async function draftStore(key = KEY) {
  const { browserDraft } = await import("../../src/browser/drafts.ts");
  return browserDraft(key);
}

async function history(messages: unknown[]) {
  revision += 1;
  await acting(async () => { app.socket().receive({ ...HISTORY, messages, revision }); await Bun.sleep(5); });
}

const frame = async (sent: Record<string, unknown>) => { await acting(async () => { app.socket().receive(sent); await Bun.sleep(5); }); };

const reply = (msg_id: string, content = "An answer.") => ({ msg_id, role: "assistant", content, content_blocks: [{ type: "text", text: content }], images: [], timestamp: AT, alt_index: 0, alt_count: 1 });
const asked = (msg_id: string, content = "A question.") => ({ msg_id, role: "user", content, content_blocks: [{ type: "text", text: content }], images: [], timestamp: AT });

async function composer({ over = {}, mobile = false, draft }: { over?: Partial<ChromeSnapshot>; mobile?: boolean; draft?: DraftContent } = {}) {
  const store = await draftStore();
  await store.save(draft ?? { text: "", images: [] });
  app.restores.push(() => store.save({ text: "", images: [] }));
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); });
  const { Composer } = await import("../../src/browser/chat/Composer.tsx");
  const element = (state: ChromeSnapshot, phone = mobile) => <Composer state={state} character="ada" mobile={phone} />;
  const view = await mount(element(await chrome(over)));
  await until(() => view.host.querySelector<HTMLButtonElement>("[aria-label='Attach files']")?.disabled === false, "the draft loading");
  const box = () => view.host.querySelector<HTMLTextAreaElement>("textarea");
  return {
    ...view,
    store,
    box,
    rerender: async (next: Partial<ChromeSnapshot>, phone = mobile) => { await view.update(element(await chrome(next), phone)); await settle(); },
    type: async (text: string) => { await type(box(), text); await settle(); },
    press: async (key: string, init: KeyboardEventInit = {}, target: Element | null = box()) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      await acting(() => { target?.dispatchEvent(event); });
      await settle();
      return event.defaultPrevented;
    },
    send: () => view.host.querySelector<HTMLButtonElement>("button.send"),
    stop: () => view.host.querySelector<HTMLButtonElement>("button.stop"),
    attach: () => view.host.querySelector<HTMLButtonElement>("[aria-label='Attach files']"),
    status: () => view.host.querySelector(".composer-status")?.textContent,
    toasts: () => shown.mock.calls.map(([text, tone]) => tone === undefined ? text : [text, tone]),
  };
}

const messages = (since: number) => app.sent(since).filter((request) => request["type"] === "message");

async function until(holds: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = performance.now() + 10_000;
  while (!(await holds())) {
    if (performance.now() > deadline) throw new Error(`${what} never happened`);
    await settle(2);
  }
}

async function outgoing(since: number, count = 1): Promise<Record<string, unknown>[]> {
  await until(() => messages(since).length >= count, "the message going out");
  return messages(since);
}

async function finish(rid: unknown, outcome: string, extra: Record<string, unknown> = {}) {
  if (typeof rid !== "string") throw new Error("there is no request to finish");
  await acting(async () => { app.socket().receive({ type: "request_finished", rid, outcome, ...extra }); await Bun.sleep(10); });
}

test("the box is one line tall and named for the character, and it and the attach button wait for the draft to load", async () => {
  const fresh = await draftStore(JSON.stringify(["ada", "unloaded"]));
  let release: (value: DraftContent) => void = () => {};
  replace(app.restores, fresh, "load", () => new Promise<DraftContent>((resolve) => { release = resolve; }));
  const { Composer } = await import("../../src/browser/chat/Composer.tsx");
  const early = await mount(<Composer state={await chrome({ thread: "unloaded" })} character="ada" mobile={false} />);
  const waiting = early.host.querySelector("textarea");
  const attach = () => early.host.querySelector<HTMLButtonElement>("[aria-label='Attach files']")?.disabled;
  expect([waiting?.disabled, attach()]).toEqual([true, true]);
  await acting(async () => { release({ text: "Loaded late", images: [] }); await Bun.sleep(5); });
  expect([waiting?.disabled, attach(), waiting?.value]).toEqual([false, false, "Loaded late"]);
  await early.unmount();

  const view = await composer();
  const box = view.box();
  expect([box?.id, box?.getAttribute("aria-label"), box?.placeholder, box?.getAttribute("rows"), box?.readOnly, box?.disabled]).toEqual(["message-composer", "Message", "Message ada", "1", false, false]);
  expect([view.send()?.getAttribute("aria-label"), view.send()?.title, view.send()?.disabled, view.stop() === null, view.status()]).toEqual(["Send", "Send", true, true, ""]);
  expect(view.host.querySelector(".composer")?.className).toBe("composer ");
});

test("Send waits for words or a picture and for the connection, and for the daemon to take messages", async () => {
  const view = await composer();
  await view.type("   ");
  expect(view.send()?.disabled, "spaces are no message").toBe(true);
  await view.type("Hello");
  expect(view.send()?.disabled).toBe(false);
  await view.rerender({ status: "reconnecting" });
  expect(view.send()?.disabled).toBe(true);
  await view.rerender({ requests: [{ name: "message", label: "Send message", scope: "character", effects: [], available: false } as never] });
  expect(view.send()?.disabled).toBe(true);
  await view.rerender({ requests: [{ name: "message", label: "Send message", scope: "character", effects: [], available: true } as never] });
  expect(view.send()?.disabled).toBe(false);
  await view.rerender({ requests: [{ name: "regen", label: "Regenerate", scope: "character", effects: [], available: false } as never] });
  expect(view.send()?.disabled, "only the message request counts").toBe(false);
  await view.type("");
  await acting(async () => { await view.store.save({ text: "", images: [PICTURE] }); });
  await settle();
  expect([view.send()?.disabled, view.host.querySelectorAll(".attachment").length], "a picture alone can be sent").toEqual([false, 1]);
});

test("what is typed is kept as the draft and comes back with the box, and a draft that can't be kept says so", async () => {
  const view = await composer();
  await view.type("Kept for later");
  expect([view.box()?.value, view.store.current?.text]).toEqual(["Kept for later", "Kept for later"]);
  await view.unmount();
  const { Composer } = await import("../../src/browser/chat/Composer.tsx");
  const again = await mount(<Composer state={await chrome()} character="ada" mobile={false} />);
  await until(() => again.host.querySelector("textarea")?.disabled === false, "the draft loading");
  expect(again.host.querySelector("textarea")?.value).toBe("Kept for later");
  await again.unmount();

  const failing = await composer();
  replace(app.restores, failing.store, "save", () => Promise.reject(new Error("The disk is full")));
  await failing.type("Not kept");
  expect([failing.box()?.value, failing.status(), app.state().workspace.getSnapshot().error]).toEqual(["Not kept", "Draft not saved locally", "The disk is full"]);
  await acting(() => { app.state().workspace.dismissError(); });
  const since = app.socket().sent.length;
  await failing.press("Enter");
  expect((await outgoing(since)).map((request) => request["text"]), "what the box shows still goes").toEqual(["Not kept"]);
});

test("a draft changed elsewhere shows in the box, and says it isn't kept only once it is done trying", async () => {
  const store = await draftStore();
  let listener: ((value: DraftContent) => void) | undefined;
  let unsubscribed = 0;
  const subscribe = store.subscribe.bind(store);
  replace(app.restores, store, "subscribe", (next: (value: DraftContent) => void) => { listener = next; const stop = subscribe(next); return () => { unsubscribed += 1; stop(); }; });
  const view = await composer();
  await acting(async () => { await store.save({ text: "From another tab", images: [] }); });
  await settle();
  expect([view.box()?.value, view.status()]).toEqual(["From another tab", ""]);
  const since = app.socket().sent.length;
  await view.press("Enter");
  expect((await outgoing(since)).map((request) => request["text"]), "the box sends what it shows").toEqual(["From another tab"]);
  await finish(messages(since)[0]?.["rid"], "completed");

  const state = (unsaved: boolean, saving: boolean) => {
    Object.defineProperty(store, "unsaved", { configurable: true, get: () => unsaved });
    Object.defineProperty(store, "saving", { configurable: true, get: () => saving });
  };
  app.restores.push(() => { Reflect.deleteProperty(store, "unsaved"); Reflect.deleteProperty(store, "saving"); });
  const told = listener;
  for (const [unsaved, saving, shown] of [[true, true, ""], [false, false, ""], [true, false, "Draft not saved locally"]] as const) {
    state(unsaved, saving);
    await acting(() => { told?.({ text: "x", images: [] }); });
    expect(view.status(), JSON.stringify([unsaved, saving])).toBe(shown);
  }
  await view.unmount();
  expect(unsubscribed).toBe(1);
});

test("a draft that can't be read leaves the box to type in, saying the draft isn't kept", async () => {
  const store = await draftStore();
  replace(app.restores, store, "load", () => Promise.reject(new Error("Storage is blocked")));
  const view = await composer();
  expect([view.box()?.disabled, view.status()]).toEqual([false, "Draft not saved locally"]);
});

test("the box grows with what is in it, up to a bound that is lower on a phone", async () => {
  let natural = 120;
  const had = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get(this: HTMLElement) { return this.style.height === "auto" ? natural : 999; } });
  app.restores.push(() => { if (had === undefined) Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight"); else Object.defineProperty(HTMLElement.prototype, "scrollHeight", had); });
  const view = await composer();
  expect(view.box()?.style.height).toBe("120px");
  natural = 600;
  await view.type("Many lines");
  expect(view.box()?.style.height).toBe("280px");
  await view.rerender({}, true);
  expect(view.box()?.style.height).toBe("160px");
  natural = 159;
  await view.type("Fewer lines");
  expect(view.box()?.style.height).toBe("159px");
});

test("on a computer the box takes the focus once its draft is there, after any open dialog closes, and on a phone it waits to be tapped", async () => {
  const store = await draftStore();
  let release: (value: DraftContent) => void = () => {};
  replace(app.restores, store, "load", () => new Promise<DraftContent>((resolve) => { release = resolve; }));
  app.restores.push(() => store.save({ text: "", images: [] }));
  const { Composer } = await import("../../src/browser/chat/Composer.tsx");
  const view = await mount(<Composer state={await chrome()} character="ada" mobile={false} />);
  const box = view.host.querySelector("textarea");
  expect(document.activeElement === box, "not before the draft is there").toBe(false);
  const dialog = document.createElement("dialog");
  dialog.setAttribute("open", "");
  document.body.append(dialog);
  await acting(async () => { release({ text: "", images: [] }); await Bun.sleep(5); });
  expect(document.activeElement === box, "not behind a dialog").toBe(false);
  dialog.remove();
  await acting(() => { dispatchEvent(new Event("shore:dialog-closed")); });
  expect(document.activeElement === box).toBe(true);
  await view.unmount();

  Reflect.deleteProperty(store, "load");
  (document.activeElement as HTMLElement | null)?.blur();
  const phone = await composer({ mobile: true, draft: { text: "On the phone", images: [] } });
  expect([phone.box()?.value, phone.box()?.disabled, document.activeElement === phone.box()], "its draft is there, and still it waits").toEqual(["On the phone", false, false]);
});

test("a quote is added under what is written, with the caret after it, once the draft is there, and anything else sent that way is left alone", async () => {
  const { QUOTE_EVENT, QUOTE_READY_EVENT } = await import("../../src/browser/chat/quote.ts");
  let [ready, over] = [0, 0];
  const hear = () => { ready += 1; };
  const lose = () => { over += 1; };
  addEventListener(QUOTE_READY_EVENT, hear);
  addEventListener("shore:quote-unready", lose);
  app.restores.push(() => { removeEventListener(QUOTE_READY_EVENT, hear); removeEventListener("shore:quote-unready", lose); });
  const selected: unknown[] = [];
  const selectRange = spyOn(HTMLTextAreaElement.prototype, "setSelectionRange").mockImplementation(function (this: HTMLTextAreaElement, start: number | null, end: number | null) { selected.push([this.id, start, end]); });
  app.restores.push(() => { selectRange.mockRestore(); });
  const view = await composer({ draft: { text: "My thought", images: [] } });
  expect([ready, selected], "nothing is selected before a quote").toEqual([1, []]);
  const box = view.box();
  Object.defineProperty(box, "scrollHeight", { configurable: true, get: () => 77 });
  (document.activeElement as HTMLElement | null)?.blur();
  await acting(() => { dispatchEvent(new CustomEvent(QUOTE_EVENT, { detail: "The sea" })); });
  await settle();
  expect([box?.value, document.activeElement === box, selected, box?.scrollTop]).toEqual(["My thought\n\n> The sea\n\n", true, [["message-composer", 23, 23]], 77]);
  await view.type("Mine");
  expect(selected.length, "typing afterwards moves nothing").toBe(1);

  await acting(() => {
    dispatchEvent(new Event(QUOTE_EVENT));
    dispatchEvent(new CustomEvent(QUOTE_EVENT, { detail: 7 }));
    dispatchEvent(new CustomEvent(QUOTE_EVENT, { detail: "   " }));
  });
  await settle();
  expect([box?.value, selected.length]).toEqual(["Mine", 1]);
  await view.type("Mine, still");
  expect(selected.length, "a quote that added nothing leaves the next typing alone").toBe(1);
  expect(over).toBe(0);
  await view.unmount();
  expect([ready, over], "the desktop app hears when there is no box to quote into").toEqual([1, 1]);
  await acting(() => { dispatchEvent(new CustomEvent(QUOTE_EVENT, { detail: "After" })); });
  expect((await draftStore()).current?.text, "a box that is gone stops listening").toBe("Mine, still");
});

test("a quote waits for the draft to load", async () => {
  const { QUOTE_EVENT, QUOTE_READY_EVENT } = await import("../../src/browser/chat/quote.ts");
  const store = await draftStore();
  let release: (value: DraftContent) => void = () => {};
  replace(app.restores, store, "load", () => new Promise<DraftContent>((resolve) => { release = resolve; }));
  app.restores.push(() => store.save({ text: "", images: [] }));
  let ready = 0;
  const hear = () => { ready += 1; };
  addEventListener(QUOTE_READY_EVENT, hear);
  app.restores.push(() => { removeEventListener(QUOTE_READY_EVENT, hear); });
  const { Composer } = await import("../../src/browser/chat/Composer.tsx");
  const view = await mount(<Composer state={await chrome()} character="ada" mobile={false} />);
  await acting(() => { dispatchEvent(new CustomEvent(QUOTE_EVENT, { detail: "Too soon" })); });
  expect([ready, view.host.querySelector("textarea")?.value]).toEqual([0, ""]);
  await acting(async () => { release({ text: "", images: [] }); await Bun.sleep(5); });
  expect([ready, view.host.querySelector("textarea")?.value]).toEqual([1, ""]);
});

function picture(name: string, kind = "image/png", size = 3): File {
  return new File([new Uint8Array(size).fill(65)], name, { type: kind });
}

test("pictures and other files are attached from the button, a paste or a drop anywhere on the page, shown with a way to remove each, and refused when there are too many or their names are too long", async () => {
  const view = await composer();
  const input = view.host.querySelector<HTMLInputElement>("input[type=file]");
  expect([input?.hidden, input?.multiple, input?.accept]).toEqual([true, true, ""]);
  let picked = 0;
  input?.addEventListener("click", () => { picked += 1; });
  await click(view.attach());
  expect(picked).toBe(1);
  let chosen = "";
  Object.defineProperty(input, "value", { configurable: true, get: () => chosen, set: (next: string) => { chosen = next; } });
  const urls = new Map<string, Blob>();
  let made = 0;
  replace(app.restores, URL, "createObjectURL", (blob: Blob) => { made += 1; urls.set(`blob:${String(made)}`, blob); return `blob:${String(made)}`; });
  replace(app.restores, URL, "revokeObjectURL", (url: string) => { urls.delete(url); });
  const shown = () => [...view.host.querySelectorAll(".attachment img")].map((image) => [image.getAttribute("alt"), image.getAttribute("src")]);
  const fileChips = () => [...view.host.querySelectorAll(".attachment-file")].map((file) => [file.getAttribute("title"), file.textContent, file.querySelector("svg")?.getAttribute("width")]);
  const taken = async (work: () => void) => {
    const before = [view.host.querySelectorAll(".attachment").length, view.toasts().length].join();
    await acting(work);
    await until(() => [view.host.querySelectorAll(".attachment").length, view.toasts().length].join() !== before, "the attachments being taken or refused");
  };
  const choose = async (files: File[]) => {
    Object.defineProperty(input, "files", { configurable: true, get: () => files });
    chosen = files.length === 0 ? "" : `C:\\fakepath\\${files[0]?.name ?? ""}`;
    if (files.length === 0) await acting(() => { input?.dispatchEvent(new Event("change", { bubbles: true })); });
    else await taken(() => { input?.dispatchEvent(new Event("change", { bubbles: true })); });
  };
  await choose([picture("one.png"), picture("two.gif", "image/gif")]);
  expect(shown()).toEqual([["one.png", "blob:1"], ["two.gif", "blob:2"]]);
  expect(await Promise.all([...urls.values()].map(async (blob) => [blob.type, await blob.text()]))).toEqual([["image/png", "AAA"], ["image/gif", "AAA"]]);
  expect([input?.value, view.send()?.disabled], "the same picture can be chosen again").toEqual(["", false]);
  const remove = view.host.querySelector<HTMLButtonElement>("[aria-label='Remove one.png']");
  expect(remove?.querySelector("svg")?.getAttribute("width")).toBe("12");
  await click(remove);
  await settle();
  expect(shown().map(([alt]) => alt)).toEqual(["two.gif"]);
  expect([...urls.keys()], "only what is shown is held on to").toEqual(shown().map(([, source]) => source ?? ""));
  const saved = spyOn(view.store, "save");
  app.restores.push(() => { saved.mockRestore(); });
  await choose([]);
  expect([shown().map(([alt]) => alt), saved.mock.calls.length], "choosing nothing leaves the draft alone").toEqual([["two.gif"], 0]);
  saved.mockRestore();

  const unread = picture("unread.png");
  const reading = spyOn(unread, "arrayBuffer");
  await choose(Array.from({ length: 16 }, (_, index) => index === 0 ? unread : picture(`${String(index)}.png`)));
  await choose([picture(`${"x".repeat(300)}.png`)]);
  expect([view.toasts(), reading.mock.calls.length], "too many is said before any is read").toEqual([[["Maximum 16 attachments allowed", "error"], ["Attachment filename or media type is too long", "error"]], 0]);
  expect(shown().map(([alt]) => alt)).toEqual(["two.gif"]);
  await choose([picture("note.txt", "text/plain"), picture("talk.wav", "audio/wav", 21 * 1024 * 1024), picture("photo.jpg", "image/jpeg", 21 * 1024 * 1024)]);
  expect([shown().map(([alt]) => alt), fileChips()], "a file that isn't a picture is shown by its name, and either may be big").toEqual([["two.gif", "photo.jpg"], [["note.txt", "note.txt", "16"], ["talk.wav", "talk.wav", "16"]]]);
  await choose(Array.from({ length: 12 }, (_, index) => picture(`${String(index)}.png`)));
  expect(view.host.querySelectorAll(".attachment").length, "sixteen is allowed").toBe(16);

  const paste = async (files: File[]) => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files } });
    if (files.length > 0) await taken(() => { view.box()?.dispatchEvent(event); });
    else await acting(() => { view.box()?.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  await acting(async () => { await view.store.save({ text: "", images: [] }); });
  await settle();
  expect(await paste([])).toBe(false);
  expect(await paste([picture("pasted.webp", "image/webp")])).toBe(true);
  expect(await paste([picture("note.txt", "text/plain"), picture("todo.txt", "text/plain")])).toBe(true);
  expect([shown().map(([alt]) => alt), fileChips().map(([name]) => name)]).toEqual([["pasted.webp"], ["note.txt", "todo.txt"]]);

  const zone = view.host.querySelector(".composer");
  const elsewhere = document.body.appendChild(document.createElement("section"));
  const drag = async (name: string, files: string[]) => {
    const event = new Event(name, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { types: files, files: files.length === 0 ? [] : [picture("dropped.jpg", "image/jpeg")] } });
    if (name === "dragleave") Object.defineProperty(event, "relatedTarget", { value: files.length === 0 ? null : zone });
    if (name === "drop") await taken(() => { elsewhere.dispatchEvent(event); });
    else await acting(() => { elsewhere.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  expect([await drag("dragover", ["text/plain"]), zone?.className]).toEqual([false, "composer "]);
  expect([await drag("dragover", ["Files"]), zone?.className]).toEqual([true, "composer dragging"]);
  await drag("dragleave", ["Files"]);
  expect(zone?.className, "still over the page").toBe("composer dragging");
  await drag("dragleave", []);
  expect(zone?.className).toBe("composer ");
  await drag("dragover", ["Files"]);
  expect([await drag("drop", ["Files"]), zone?.className]).toEqual([true, "composer "]);
  expect(shown().map(([alt]) => alt)).toEqual(["pasted.webp", "dropped.jpg"]);
});

test("a message sent while its files are still being read waits for them all", async () => {
  const view = await composer();
  const input = view.host.querySelector<HTMLInputElement>("input[type=file]");
  const reads: (() => void)[] = [];
  const choose = async (name: string) => {
    const file = picture(name);
    replace(app.restores, file, "arrayBuffer", () => new Promise<ArrayBuffer>((resolve) => { reads.push(() => { resolve(new ArrayBuffer(3)); }); }));
    Object.defineProperty(input, "files", { configurable: true, get: () => [file] });
    await acting(() => { input?.dispatchEvent(new Event("change", { bubbles: true })); });
  };
  await type(view.box(), "With both");
  await choose("slow.png");
  await choose("quick.png");
  const since = app.socket().sent.length;
  await click(view.send());
  await acting(() => { reads[1]?.(); });
  await settle();
  expect([app.sent(since), view.box()?.value]).toEqual([[], "With both"]);
  await acting(() => { reads[0]?.(); });
  const [sent] = await outgoing(since);
  expect([sent?.["text"], attachedTo(sent).map(({ filename }) => filename)]).toEqual(["With both", ["quick.png", "slow.png"]]);
});

test("a file is copied as it is when it is attached, unless it is over 64 MiB, and one that can't be read says so", async () => {
  const { readAttachment } = await import("../../src/browser/chat/attachments.tsx");
  const chosen = (name: string, size: number) => {
    const file = picture(name, "video/mp4");
    Object.defineProperty(file, "size", { value: size });
    return file;
  };
  const [small, big] = [chosen("small.mp4", 64 * 1024 * 1024), chosen("big.mp4", 64 * 1024 * 1024 + 1)];
  const [copied, held] = [await readAttachment(small), await readAttachment(big)];
  expect([copied.filename, copied.mime_type, copied.file === small, copied.file.type, await copied.file.text()]).toEqual(["small.mp4", "video/mp4", false, "video/mp4", "AAA"]);
  expect([held.filename, held.mime_type, held.file === big]).toEqual(["big.mp4", "video/mp4", true]);

  const view = await composer();
  const broken = picture("broken.png");
  replace(app.restores, broken, "arrayBuffer", () => Promise.reject(new DOMException("gone", "NotReadableError")));
  const input = view.host.querySelector<HTMLInputElement>("input[type=file]");
  Object.defineProperty(input, "files", { configurable: true, get: () => [broken] });
  await acting(() => { input?.dispatchEvent(new Event("change", { bubbles: true })); });
  await until(() => view.toasts().length > 0, "the failure being said");
  expect([view.toasts(), view.host.querySelectorAll(".attachment").length]).toEqual([[["Failed to read broken.png", "error"]], 0]);
});

test("while a reply is on its way here the box offers Stop instead of Send, which stops it once, and a finished stream doesn't count", async () => {
  const view = await composer();
  expect([view.send() !== null, view.stop() === null]).toEqual([true, true]);
  await frame({ type: "stream_start", rid: "r_live", regen: false });
  await frame({ type: "stream_chunk", rid: "r_live", text: "Hel", content_type: "text" });
  expect([view.send() === null, view.stop()?.textContent, view.stop()?.disabled]).toEqual([true, "Stop", false]);
  expect(view.stop()?.querySelector("svg")?.getAttribute("width")).toBe("14");
  const cancelled = spyOn(app.state().conversation, "cancel");
  app.restores.push(() => { cancelled.mockRestore(); });
  await click(view.stop());
  expect([view.stop()?.textContent, view.stop()?.disabled, cancelled.mock.calls.length, view.stop()?.querySelector(".spinner") !== null]).toEqual(["Stopping…", true, 1, true]);
  await frame({ type: "stream_end", metadata: META, rid: "r_live", content: "Hello", is_final: true });
  expect([view.send() !== null, view.stop() === null]).toEqual([true, true]);
  const spinners: Node[] = [];
  const watcher = new MutationObserver((records) => { spinners.push(...records.flatMap((record) => [...record.addedNodes, ...record.removedNodes]).filter((node) => node instanceof Element && node.classList.contains("spinner"))); });
  watcher.observe(view.host, { subtree: true, childList: true });
  await frame({ type: "stream_start", rid: "r_next", regen: false });
  watcher.disconnect();
  expect([view.stop()?.textContent, view.stop()?.disabled, spinners.length], "the next one can be stopped again, with no moment of Stopping… first").toEqual(["Stop", false, 0]);
  await view.unmount();

  const { Composer } = await import("../../src/browser/chat/Composer.tsx");
  const opened = await mount(<Composer state={await chrome()} character="ada" mobile={false} />);
  await settle(20);
  const late = opened.host.querySelector<HTMLButtonElement>("button.stop");
  expect([late?.textContent, late?.disabled], "a box opened while a reply is on its way can stop it").toEqual(["Stop", false]);
});

test("a message sent from this tab shows Stop until the daemon is done with it", async () => {
  const view = await composer();
  await view.type("Tell me");
  const since = app.socket().sent.length;
  await view.press("Enter");
  const [sent] = await outgoing(since);
  expect([view.stop()?.textContent, view.box()?.value]).toEqual(["Stop", ""]);
  await finish(sent?.["rid"], "completed");
  expect([view.stop() === null, view.send() !== null]).toEqual([true, true]);
});

async function leftover(rid: unknown): Promise<string[]> {
  const { handOverSending, unclaimedSending } = await import("../../src/browser/drafts.ts");
  handOverSending(String(rid));
  return (await unclaimedSending()).filter((row) => row.rid === rid).map((row) => row.text);
}

test("in an empty box ↑ opens the last message to edit, and Alt+← / Alt+→ step through existing responses without regenerating", async () => {
  await history([asked("m_ask"), { ...reply("m_reply"), alt_index: 1, alt_count: 3 }]);
  const edits: unknown[] = [];
  const edit = () => { edits.push("edit"); };
  addEventListener("shore:edit-last", edit);
  app.restores.push(() => { removeEventListener("shore:edit-last", edit); });
  app.answer((request) => request["name"] === "alt" ? { msg_id: "m_reply", alt_index: 0, alt_count: 3 } : undefined);
  const view = await composer();
  expect(await view.press("ArrowUp")).toBe(true);
  expect(edits).toEqual(["edit"]);
  const since = app.socket().sent.length;
  expect(await view.press("ArrowLeft", { altKey: true })).toBe(true);
  expect(await view.press("ArrowRight", { altKey: true })).toBe(true);
  expect(app.sent(since).filter((request) => request["name"] === "alt").map((request) => request["args"])).toEqual([{ ref: "m_reply", direction: "prev" }, { ref: "m_reply", direction: "next" }]);
  await history([asked("m_ask"), { ...reply("m_reply"), alt_index: 2, alt_count: 3 }]);
  const regens = app.socket().sent.length;
  expect(await view.press("ArrowRight", { altKey: true })).toBe(true);
  expect(app.sent(regens).filter((request) => request["type"] === "regen" || request["name"] === "alt"), "there is none after the last").toEqual([]);
  expect([await view.press("ArrowLeft"), await view.press("ArrowUp", { shiftKey: true }), await view.press("a"), edits.length]).toEqual([false, false, false, 1]);
});

test("the response keys wait for an answer to step through and for the reply to finish, and say why a step failed", async () => {
  await history([asked("m_ask")]);
  const view = await composer();
  expect(await view.press("ArrowLeft", { altKey: true }), "no answer yet").toBe(false);
  await history([asked("m_ask"), { ...reply("m_reply"), alt_index: 1, alt_count: 2 }]);
  await frame({ type: "stream_start", rid: "r_live", regen: false });
  const since = app.socket().sent.length;
  expect([await view.press("ArrowLeft", { altKey: true }), await view.press("ArrowUp")], "↑ still edits while a reply comes").toEqual([false, true]);
  expect(app.sent(since).filter((request) => request["name"] === "alt")).toEqual([]);
  await frame({ type: "stream_end", metadata: META, rid: "r_live", content: "", is_final: true });
  app.answer((request) => { if (request["name"] === "alt") throw new Error("That response is gone"); return undefined; });
  expect(await view.press("ArrowLeft", { altKey: true })).toBe(true);
  await until(() => view.toasts().length > 0, "the failure being said");
  expect(view.toasts()).toEqual([["That response is gone", "error"]]);
});

test("words or a picture in the box leave the arrows to move the caret", async () => {
  await history([asked("m_ask"), { ...reply("m_reply"), alt_index: 1, alt_count: 2 }]);
  const edits: unknown[] = [];
  const edit = () => { edits.push("edit"); };
  addEventListener("shore:edit-last", edit);
  app.restores.push(() => { removeEventListener("shore:edit-last", edit); });
  const view = await composer({ draft: { text: "Half", images: [] } });
  const since = app.socket().sent.length;
  expect([await view.press("ArrowUp"), await view.press("ArrowLeft"), await view.press("ArrowRight")]).toEqual([false, false, false]);
  await acting(async () => { await view.store.save({ text: "", images: [PICTURE] }); });
  await settle();
  expect([await view.press("ArrowUp"), await view.press("ArrowLeft")]).toEqual([false, false]);
  expect([edits, app.sent(since).filter((request) => request["name"] === "alt" || request["type"] === "regen")]).toEqual([[], []]);
});

test("typing from elsewhere goes to the message box, until it is gone", async () => {
  const view = await composer();
  (document.activeElement as HTMLElement).blur();
  await acting(() => { dispatchEvent(new Event("shore:write")); });
  const box = view.box();
  expect(document.activeElement === box).toBe(true);
  const focus = box === null || box === undefined ? null : spyOn(box, "focus");
  await view.unmount();
  dispatchEvent(new Event("shore:write"));
  expect(focus?.mock.calls.length).toBe(0);
});

test("Esc stops a reply on its way, and otherwise moves to the thread", async () => {
  const thread = document.createElement("div");
  thread.className = "transcript";
  thread.tabIndex = -1;
  document.body.append(thread);
  const view = await composer();
  view.box()?.focus();
  expect(await view.press("Escape")).toBe(true);
  expect(document.activeElement === thread).toBe(true);
  await frame({ type: "stream_start", rid: "r_live", regen: false });
  const cancelled = spyOn(app.state().conversation, "cancel");
  app.restores.push(() => { cancelled.mockRestore(); });
  view.box()?.focus();
  expect(await view.press("Escape")).toBe(true);
  expect([cancelled.mock.calls.length, view.stop()?.textContent, document.activeElement === view.box()]).toEqual([1, "Stopping…", true]);
  thread.remove();
  await frame({ type: "stream_end", metadata: META, rid: "r_live", content: "", is_final: true });
  expect(await view.press("Escape"), "with no thread to move to").toBe(true);
});

test("the message box's keys are the ones chosen on the keyboard page", async () => {
  localStorage.setItem("shore.key-bindings", JSON.stringify({ stop: ["Alt+S"], "edit-last": ["Mod+E"], "previous-response": [] }));
  await history([asked("m_ask"), { ...reply("m_reply"), alt_index: 1, alt_count: 2 }]);
  const edits: unknown[] = [];
  const edit = () => { edits.push("edit"); };
  addEventListener("shore:edit-last", edit);
  app.restores.push(() => { removeEventListener("shore:edit-last", edit); });
  const view = await composer();
  await frame({ type: "stream_start", rid: "r_live", regen: false });
  const cancelled = spyOn(app.state().conversation, "cancel");
  app.restores.push(() => { cancelled.mockRestore(); });
  expect([await view.press("Escape"), cancelled.mock.calls.length]).toEqual([false, 0]);
  expect([await view.press("s", { altKey: true }), cancelled.mock.calls.length]).toEqual([true, 1]);
  await frame({ type: "stream_end", metadata: META, rid: "r_live", content: "", is_final: true });
  expect([await view.press("ArrowUp"), await view.press("e", { ctrlKey: true }), edits]).toEqual([false, true, ["edit"]]);
  expect(await view.press("ArrowLeft"), "a key taken away does nothing").toBe(false);
});

test("Enter sends unless Shift or Alt is held, Ctrl or Command and Enter always send, and a phone or Enter sends being off leaves Enter for new lines", async () => {
  const sends = async (view: Awaited<ReturnType<typeof composer>>, key: string, init: KeyboardEventInit = {}) => {
    await view.type("Line");
    const since = app.socket().sent.length;
    const prevented = await view.press(key, init);
    const sent = prevented ? await outgoing(since) : messages(since);
    for (const request of sent) await finish(request["rid"], "completed");
    return [prevented, sent.length];
  };
  const view = await composer();
  expect([await sends(view, "Enter"), await sends(view, "Enter", { shiftKey: true }), await sends(view, "Enter", { altKey: true }), await sends(view, "Enter", { ctrlKey: true }), await sends(view, "Enter", { metaKey: true }), await sends(view, "Enter", { isComposing: true })]).toEqual([
    [true, 1], [false, 0], [false, 0], [true, 1], [true, 1], [false, 0],
  ]);
  await view.rerender({}, true);
  expect([await sends(view, "Enter"), await sends(view, "Enter", { ctrlKey: true })], "on a phone").toEqual([[false, 0], [true, 1]]);
  await view.rerender({}, false);
  localStorage.setItem("shore.enter-sends", "false");
  expect([await sends(view, "Enter"), await sends(view, "Enter", { ctrlKey: true })], "with Enter sends off").toEqual([[false, 0], [true, 1]]);
});

test("a single picture goes on its own, with no words", async () => {
  const view = await composer({ draft: { text: "", images: [PICTURE] } });
  const since = app.socket().sent.length;
  await view.press("Enter");
  const [sent] = await outgoing(since);
  expect(sent).toMatchObject({ type: "message", text: "", image_data: [SENT_PICTURE] });
  await finish(sent?.["rid"], "completed");
});

test("a message goes with its words and pictures, streamed unless streaming is off, and the box empties for the next one", async () => {
  const view = await composer({ draft: { text: "Look at this", images: [PICTURE] } });
  const closed = spyOn(app.state().workspace, "closeSegment");
  app.restores.push(() => { closed.mockRestore(); });
  const since = app.socket().sent.length;
  await click(view.send());
  const [sent] = await outgoing(since);
  const ids = attachedTo(sent).map(({ upload }) => upload);
  expect(sent).toMatchObject({ type: "message", text: "Look at this", image_data: [SENT_PICTURE], stream: true });
  expect(FakeUpload.started.map((started) => [started.asked, started.body === PICTURE.file])).toEqual(ids.map((id) => [`PUT /api/attachments/${id}`, true]));
  expect([view.box()?.value, view.host.querySelectorAll(".attachment").length, closed.mock.calls.length]).toEqual(["", 0, 1]);
  await finish(sent?.["rid"], "completed");
  expect([view.toasts(), await leftover(sent?.["rid"])], "nothing is kept to send again").toEqual([[], []]);

  localStorage.setItem("shore.stream", "false");
  await view.type("Quietly");
  const later = app.socket().sent.length;
  await view.press("Enter");
  expect((await outgoing(later)).map((request) => [request["text"], request["stream"]])).toEqual([["Quietly", false]]);
});

test("nothing is sent from an empty box, while a reply is on its way, or away from the daemon", async () => {
  const view = await composer();
  const since = app.socket().sent.length;
  await view.type("   ");
  await view.press("Enter");
  await view.type("Too soon");
  await frame({ type: "stream_start", rid: "r_live", regen: false });
  await view.press("Enter");
  expect([view.toasts(), view.box()?.value]).toEqual([[["Wait for the current response to finish or stop it before sending.", "error"]], "Too soon"]);
  await frame({ type: "stream_end", metadata: META, rid: "r_live", content: "", is_final: true });
  await view.rerender({ status: "reconnecting" });
  await view.press("Enter");
  await view.rerender({ requests: [{ name: "message", label: "Send message", scope: "character", effects: [], available: false } as never] });
  await view.press("Enter");
  expect([messages(since), view.toasts().length, view.box()?.value]).toEqual([[], 1, "Too soon"]);
});

test("a message isn't sent once the thread it was written in is no longer the open one, before or while it is put aside", async () => {
  const view = await composer();
  await view.type("For the story");
  replace(app.restores, app.state().workspace.connection, "status", "reconnecting");
  const since = app.socket().sent.length;
  await view.press("Enter");
  await acting(() => Bun.sleep(20));
  expect([messages(since), view.toasts(), view.box()?.value]).toEqual([[], [["Thread changed before sending. Your draft was preserved.", "error"]], "For the story"]);
  app.restores.pop()?.();

  const workspace = app.state().workspace;
  const snapshot = workspace.getSnapshot.bind(workspace);
  const store = view.store;
  const send = store.send.bind(store);
  replace(app.restores, store, "send", async (rid: string, sent: DraftContent) => {
    await send(rid, sent);
    replace(app.restores, workspace, "getSnapshot", () => ({ ...snapshot(), thread: "elsewhere" }));
  });
  await view.press("Enter");
  await until(() => view.toasts().length === 2 && view.box()?.value === "For the story", "the draft coming back");
  expect([messages(since), view.toasts().at(-1), view.box()?.value]).toEqual([[], ["Thread changed before sending. Your draft was preserved.", "error"], "For the story"]);
});

test("each part of the open thread must still match: what the page shows and what the daemon was told", async () => {
  const workspace = app.state().workspace;
  const connection = workspace.connection;
  const snapshot = workspace.getSnapshot.bind(workspace);
  const selected = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(connection) as object, "selection")?.get?.bind(connection) as (() => { character: string | null; thread: string | null }) | undefined;
  const selection = (): { character: string | null; thread: string | null } => selected?.() ?? { character: null, thread: null };
  const swap = (target: object, key: string, value: PropertyDescriptor): (() => void) => {
    const had = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, ...value });
    return () => { if (had === undefined) Reflect.deleteProperty(target, key); else Object.defineProperty(target, key, had); };
  };
  const cases: [string, () => () => void][] = [
    ["opening", () => swap(workspace, "getSnapshot", { value: () => ({ ...snapshot(), opening: { character: "ada", thread: "side" } }) })],
    ["character shown", () => swap(workspace, "getSnapshot", { value: () => ({ ...snapshot(), character: "bo" }) })],
    ["thread shown", () => swap(workspace, "getSnapshot", { value: () => ({ ...snapshot(), thread: "side" }) })],
    ["character told", () => swap(connection, "selection", { get: () => ({ ...selection(), character: "bo" }) })],
    ["thread told", () => swap(connection, "selection", { get: () => ({ ...selection(), thread: "side" }) })],
  ];
  const view = await composer();
  for (const [name, change] of cases) {
    await view.type(name);
    const undo = change();
    const since = app.socket().sent.length;
    await view.press("Enter");
    undo();
    expect([messages(since).length, view.box()?.value], name).toEqual([0, name]);
  }
});

test("a message is sent once however fast the keys come, and the next one after it", async () => {
  const view = await composer();
  const store = view.store;
  const send = store.send.bind(store);
  const waiting: (() => void)[] = [];
  replace(app.restores, store, "send", (rid: string, sent: DraftContent) => new Promise<void>((resolve) => { waiting.push(() => { void send(rid, sent).then(resolve); }); }));
  await view.type("Once");
  const since = app.socket().sent.length;
  await acting(() => {
    for (let count = 0; count < 2; count += 1) view.box()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  const button = () => [view.send()?.getAttribute("aria-label"), view.send()?.disabled, view.send()?.querySelector(".spinner") !== null];
  await settle();
  expect(button()).toEqual(["Sending", true, true]);
  await acting(async () => { for (const release of waiting.splice(0)) release(); await Bun.sleep(10); });
  const sent = await outgoing(since);
  expect(sent.map((request) => request["text"])).toEqual(["Once"]);
  await finish(sent[0]?.["rid"], "completed");
  Reflect.deleteProperty(store, "send");
  await view.type("Twice");
  expect(button()).toEqual(["Send", false, false]);
  await view.press("Enter");
  expect((await outgoing(since, 2)).map((request) => request["text"])).toEqual(["Once", "Twice"]);
});

test("a message on its way is shown after the newest message there was when it was sent", async () => {
  await history([asked("m_1"), reply("m_2")]);
  const view = await composer();
  const shown = spyOn(app.state().conversation, "show");
  app.restores.push(() => { shown.mockRestore(); });
  await view.type("And then?");
  const since = app.socket().sent.length;
  await view.press("Enter");
  const [sent] = await outgoing(since);
  expect(shown.mock.calls).toEqual([[sent?.["rid"] as string, "And then?", [], "m_2"]]);
  await finish(sent?.["rid"], "completed");
});

test("a picture whose name is too long is refused before anything goes", async () => {
  const view = await composer({ draft: { text: "With a bad name", images: [{ ...PICTURE, filename: "x".repeat(300) }] } });
  const since = app.socket().sent.length;
  await view.press("Enter");
  expect([messages(since), view.toasts(), view.box()?.value]).toEqual([[], [["Attachment filename or media type is too long", "error"]], "With a bad name"]);
});

test("once the daemon took a message, a failed reply is kept for its thread and the draft stays empty", async () => {
  const view = await composer();
  const { conversation } = app.state();
  const here = { character: "ada", thread: "story" };
  for (const [error, said] of [[{ code: "internal_error", message: "The model refused" }, "The model refused"], [undefined, "Response failed."]] as const) {
    await view.type("Taken");
    const since = app.socket().sent.length;
    await view.press("Enter");
    expect([conversation.outgoing(here)?.text, view.box()?.value], "it is in the thread and not in the box at once").toEqual(["Taken", ""]);
    const rid = (await outgoing(since))[0]?.["rid"];
    expect(conversation.failure(here), "sending again lets go of the last failure").toBeUndefined();
    await frame({ type: "request_accepted", rid });
    await until(async () => (await leftover(rid)).length === 0, "the taken message being let go");
    await finish(rid, "failed", error === undefined ? {} : { error });
    await until(() => conversation.failure(here) !== undefined, "the failure being kept");
    expect([conversation.failure(here), view.toasts(), view.box()?.value]).toEqual([said, [], ""]);
  }
  await view.type("Finished");
  const since = app.socket().sent.length;
  await view.press("Enter");
  const rid = (await outgoing(since))[0]?.["rid"];
  await frame({ type: "request_accepted", rid });
  await finish(rid, "completed");
  await until(() => view.stop() === null, "the reply being done");
  expect([conversation.failure(here), view.toasts()]).toEqual([undefined, []]);
});

test("a message the daemon never took comes back to the box, saying why unless it was stopped", async () => {
  const view = await composer({ draft: { text: "", images: [] } });
  const cases: [string, Record<string, unknown>, [string, string] | undefined][] = [
    ["failed", { error: { code: "invalid_request", message: "Too long for the model" } }, ["Too long for the model", "error"]],
    ["failed", {}, ["Message not sent (failed). Draft restored.", "error"]],
    ["superseded", {}, ["Message not sent (superseded). Draft restored.", "error"]],
    ["cancelled", {}, undefined],
  ];
  for (const [outcome, extra, said] of cases) {
    const before = view.toasts().length;
    await view.type(`Sent ${outcome}`);
    const since = app.socket().sent.length;
    await view.press("Enter");
    const rid = (await outgoing(since))[0]?.["rid"];
    expect(view.box()?.value).toBe("");
    await finish(rid, outcome, extra);
    await until(() => view.box()?.value === `Sent ${outcome}` && view.toasts().length === before + (said === undefined ? 0 : 1), "the draft coming back");
    expect([view.box()?.value, view.toasts().slice(before).at(0)]).toEqual([`Sent ${outcome}`, said]);
  }

  const { forgetSending } = await import("../../src/browser/drafts.ts");
  await view.type("Taken back elsewhere");
  const since = app.socket().sent.length;
  await view.press("Enter");
  const rid = (await outgoing(since))[0]?.["rid"];
  const told = view.toasts().length;
  await acting(async () => { await forgetSending(String(rid)); });
  await finish(rid, "failed", {});
  await until(() => view.toasts().length > told, "the failure being said");
  expect(view.box()?.value, "a message already put back somewhere else doesn't come back twice").toBe("");
});

test("a message cut off by the connection is left for the page to recover, and one that fails to go comes back, unless the daemon had taken it", async () => {
  const view = await composer();
  const { InterruptedRequestError } = await import("../../src/browser/connection.ts");
  const { unclaimedSending } = await import("../../src/browser/drafts.ts");
  const { connection } = app.state().workspace;
  const submit = connection.submit.bind(connection);
  const failing = (error: (rid: string) => Error) => {
    replace(app.restores, connection, "submit", (_request: unknown, rid = "") => ({ rid, finished: Promise.reject(error(rid)) }));
  };
  failing((rid) => new InterruptedRequestError(rid));
  await view.type("Cut off");
  await view.press("Enter");
  await until(async () => (await unclaimedSending()).length > 0, "the cut-off message being left for the page");
  expect([view.box()?.value, view.toasts(), (await unclaimedSending()).map((row) => row.text)]).toEqual(["", [], ["Cut off"]]);

  failing(() => new Error("The socket closed"));
  await view.type("Not gone");
  await view.press("Enter");
  await until(() => view.toasts().length > 0, "the failure being said");
  expect([view.box()?.value, view.toasts()]).toEqual(["Not gone", [["The socket closed", "error"]]]);

  replace(app.restores, connection, "submit", (request: Parameters<typeof submit>[0], chosen?: string) => {
    const { rid, finished } = submit(request, chosen);
    return { rid, finished: finished.then(() => { throw new Error("Lost after it was taken"); }) };
  });
  const since = app.socket().sent.length;
  await view.press("Enter");
  const rid = (await outgoing(since))[0]?.["rid"];
  await acting(() => { app.socket().receive({ type: "request_accepted", rid }); });
  await finish(rid, "completed");
  await until(() => view.stop() === null, "the reply being done");
  expect([view.box()?.value, view.toasts().length]).toEqual(["", 1]);
});

test("a message whose draft couldn't be put aside still goes, and comes back from what was sent if the daemon doesn't take it", async () => {
  const view = await composer();
  const store = view.store;
  replace(app.restores, store, "send", (rid: string, sent: DraftContent) => store.save({ ...sent, text: "", images: [] }).then(() => { throw new Error("Storage is full"); }));
  await view.type("Unkept");
  const since = app.socket().sent.length;
  await view.press("Enter");
  expect([(await outgoing(since)).map((request) => request["text"]), view.status(), app.state().workspace.getSnapshot().error]).toEqual([["Unkept"], "Draft not saved locally", "Storage is full"]);
  await acting(() => { app.state().workspace.dismissError(); });
  await finish(messages(since)[0]?.["rid"], "failed", { error: { code: "internal_error", message: "No" } });
  await until(() => view.box()?.value === "Unkept", "the draft coming back");
  expect(view.box()?.value).toBe("Unkept");

  replace(app.restores, store, "restore", () => Promise.reject(new Error("Can't put it back")));
  Reflect.deleteProperty(store, "send");
  const again = app.socket().sent.length;
  await view.press("Enter");
  const told = view.toasts().length;
  await finish((await outgoing(again))[0]?.["rid"], "failed", { error: { code: "internal_error", message: "Refused" } });
  await until(() => view.toasts().length > told, "the failure being said");
  expect([view.toasts().at(-1), app.state().workspace.getSnapshot().error]).toEqual([["Refused", "error"], "Can't put it back"]);
  await acting(() => { app.state().workspace.dismissError(); });
});

test("while another character or thread is opening, the box shows its draft but can't be changed", async () => {
  const view = await composer({ over: { opening: { character: "ada", thread: "side" } }, draft: { text: "Wait", images: [] } });
  expect([view.box()?.readOnly, view.box()?.value]).toEqual([true, "Wait"]);
  await view.rerender({ opening: null });
  expect(view.box()?.readOnly).toBe(false);
});
