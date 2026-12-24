import { expect, test } from "bun:test";

import { useApp } from "./app.ts";
import { replace } from "./daemon.ts";
import { acting, click, mount } from "./dom.ts";

const app = useApp();

const PAGE = `<p class="before">Before the thread.</p>
  <article class="message user" data-role="user" data-msg-id="m_ask"><div class="message-body"><p class="first">Tell me.</p><p class="second">Then more.</p></div></article>
  <article class="message user" data-role="user" data-msg-id="m_two"><div class="message-body"><p class="other">Second one.</p></div></article>
  <p class="after">After the thread.</p>`;

async function quoting() {
  const { QuoteButton } = await import("../../src/browser/chat/QuoteButton.tsx");
  const { QUOTE_EVENT } = await import("../../src/browser/chat/quote.ts");
  let rect = { left: 400, width: 100, top: 100, bottom: 120, right: 500, height: 20, x: 400, y: 100 };
  replace(app.restores, Range.prototype, "getBoundingClientRect", () => rect);
  const page = document.createElement("div");
  page.innerHTML = PAGE;
  document.body.append(page);
  const quoted: string[] = [];
  const errors: unknown[] = [];
  const heard = (event: Event) => { quoted.push((event as CustomEvent<string>).detail); };
  const failed = (event: ErrorEvent) => { errors.push(event.error); };
  addEventListener(QUOTE_EVENT, heard);
  addEventListener("error", failed);
  app.restores.push(() => { removeEventListener(QUOTE_EVENT, heard); removeEventListener("error", failed); getSelection()?.removeAllRanges(); });
  const view = await mount(<QuoteButton />);
  const text = (selector: string): Node => {
    const found = page.querySelector(selector)?.firstChild;
    if (found === null || found === undefined) throw new Error(`no text in ${selector}`);
    return found;
  };
  const choose = async (from: [string, number], to: [string, number]) => {
    const range = document.createRange();
    range.setStart(text(from[0]), from[1]);
    range.setEnd(text(to[0]), to[1]);
    await acting(() => { getSelection()?.removeAllRanges(); getSelection()?.addRange(range); document.dispatchEvent(new Event("selectionchange")); });
  };
  const quote = () => view.host.querySelector<HTMLButtonElement>("button.quote-selection");
  const fire = async (target: EventTarget, event: Event) => { await acting(() => { target.dispatchEvent(event); }); return event; };
  return { ...view, page, quoted, errors, choose, quote, fire, at: (next: Partial<typeof rect>) => { rect = { ...rect, ...next }; } };
}

const pointer = (type: string) => new PointerEvent(type, { bubbles: true, cancelable: true });

test("words chosen in one message get a Quote button, which quotes them on press or click and then goes", async () => {
  const view = await quoting();
  await view.choose([".first", 0], [".first", 4]);
  expect([view.quote()?.textContent, view.quote()?.querySelector("svg")?.getAttribute("width")]).toEqual(["Quote", "14"]);
  const press = await view.fire(view.quote() as HTMLButtonElement, pointer("pointerdown"));
  expect([press.defaultPrevented, view.quoted, view.quote() === null]).toEqual([true, ["Tell"], true]);
  await view.choose([".second", 5], [".second", 10]);
  await click(view.quote());
  expect([view.quoted, view.quote() === null]).toEqual([["Tell", "more."], true]);
});

test("Quote goes the moment it is pressed, so the click that follows the press doesn't quote again, even before the page hears the selection changed", async () => {
  const view = await quoting();
  await view.choose([".first", 0], [".first", 4]);
  const unheard = (event: Event) => { event.stopPropagation(); };
  addEventListener("selectionchange", unheard, true);
  app.restores.push(() => { removeEventListener("selectionchange", unheard, true); });
  const pressed = view.quote() as HTMLButtonElement;
  await view.fire(pressed, pointer("pointerdown"));
  await click(pressed);
  expect([view.quoted, view.quote() === null]).toEqual([["Tell"], true]);
});

test("words chosen across two messages or outside them get no button, and words running past a message's edge are cut to the message", async () => {
  const view = await quoting();
  await view.choose([".first", 0], [".first", 4]);
  await view.choose([".first", 0], [".other", 6]);
  expect(view.quote() === null).toBe(true);
  await view.choose([".first", 0], [".first", 4]);
  await view.choose([".before", 0], [".before", 6]);
  expect(view.quote() === null).toBe(true);
  await view.choose([".before", 7], [".second", 4]);
  await click(view.quote());
  await view.choose([".second", 5], [".after", 5]);
  await click(view.quote());
  expect([view.quoted, view.errors]).toEqual([["Tell me.Then", "more."], []]);
});

test("a selection that goes away takes the button with it", async () => {
  const view = await quoting();
  await view.choose([".first", 0], [".first", 4]);
  await acting(() => { getSelection()?.removeAllRanges(); document.dispatchEvent(new Event("selectionchange")); });
  expect([view.quote() === null, view.errors]).toEqual([true, []]);
});

test("pressing elsewhere hides the button until the press ends, and Esc hides it until the words change", async () => {
  const view = await quoting();
  await view.choose([".first", 0], [".first", 4]);
  await view.fire(view.page.querySelector(".after") as Element, pointer("pointerdown"));
  expect(view.quote() === null).toBe(true);
  await view.choose([".first", 0], [".first", 2]);
  expect(view.quote() === null).toBe(true);
  await view.fire(view.page.querySelector(".after") as Element, pointer("pointerup"));
  expect(view.quote() !== null).toBe(true);
  await view.choose([".first", 0], [".first", 4]);
  expect(view.quote() !== null).toBe(true);

  await view.fire(document.body, new KeyboardEvent("keydown", { key: "a", bubbles: true }));
  expect(view.quote() !== null).toBe(true);
  await view.fire(document.body, new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(view.quote() === null).toBe(true);
  await view.fire(view.page.querySelector(".after") as Element, pointer("pointerup"));
  expect(view.quote() === null).toBe(true);
});

test("presses are seen even on parts of the page that keep them to themselves, and the button follows the words when anything scrolls or the window resizes", async () => {
  const view = await quoting();
  const stubborn = view.page.querySelector(".after") as Element;
  for (const type of ["pointerdown", "pointerup"]) stubborn.addEventListener(type, (event) => { event.stopPropagation(); });
  await view.choose([".first", 0], [".first", 4]);
  await view.fire(stubborn, pointer("pointerdown"));
  expect(view.quote() === null).toBe(true);
  await view.fire(stubborn, pointer("pointerup"));
  expect(view.quote()?.style.top).toBe("128px");

  view.at({ top: 200, bottom: 220 });
  await view.fire(view.page.querySelector("article") as Element, new Event("scroll"));
  expect(view.quote()?.style.top).toBe("228px");
  view.at({ top: 300, bottom: 320 });
  await view.fire(window, new Event("resize"));
  expect(view.quote()?.style.top).toBe("328px");
});

test("the button sits just below the words, or above them when there is no room below, and never above the window", async () => {
  const view = await quoting();
  const placed = async (top: number, bottom: number) => {
    view.at({ top, bottom });
    await view.choose([".first", 0], [".first", 4]);
    await view.fire(window, new Event("resize"));
    return view.quote()?.style.top;
  };
  expect(await placed(80, 100)).toBe("108px");
  expect(await placed(innerHeight - 60, innerHeight - 40)).toBe(`${String(innerHeight - 32)}px`);
  expect(await placed(innerHeight - 60, innerHeight - 39)).toBe(`${String(innerHeight - 100)}px`);
  expect(await placed(10, innerHeight - 10)).toBe("8px");
});

test("asking to quote the selection quotes the words chosen, cut to their message, or else whatever is selected, and nothing without a selection", async () => {
  const { QUOTE_SELECTION_EVENT } = await import("../../src/browser/chat/quote.ts");
  const view = await quoting();
  const ask = () => view.fire(window, new Event(QUOTE_SELECTION_EVENT));
  await view.choose([".before", 7], [".first", 4]);
  await ask();
  await view.choose([".before", 0], [".before", 6]);
  await ask();
  expect(view.quoted).toEqual(["Tell", "Before"]);
  replace(app.restores, globalThis, "getSelection", () => null);
  await ask();
  expect([view.quoted, view.errors]).toEqual([["Tell", "Before"], []]);
});

test("once the button is gone from the page, asking to quote the selection does nothing", async () => {
  const { QUOTE_SELECTION_EVENT } = await import("../../src/browser/chat/quote.ts");
  const view = await quoting();
  await view.choose([".first", 0], [".first", 4]);
  await view.unmount();
  await view.fire(window, new Event(QUOTE_SELECTION_EVENT));
  expect(view.quoted).toEqual([]);
});
