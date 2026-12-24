import { afterEach, expect, spyOn, test } from "bun:test";

import { useDom } from "./dom.ts";

useDom();

const restores: (() => void)[] = [];
const restoreAll = () => { for (const restore of restores.splice(0).reverse()) restore(); };
afterEach(() => {
  restoreAll();
  document.body.replaceChildren();
});

async function focusing() { return await import("../../src/browser/ui/focus.ts"); }

const at = () => document.activeElement?.id ?? "nowhere";
const find = (id: string): HTMLElement => {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`nothing is called ${id}`);
  return found;
};

function lay(tops: Readonly<Record<string, readonly [number, number]>>): void {
  const boxes = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function measured(this: HTMLElement) {
    const [top, bottom] = tops[this.id] ?? [0, 0];
    return { top, bottom, left: 0, right: 100, width: 100, height: bottom - top, x: 0, y: top, toJSON: () => ({}) };
  });
  restores.push(() => { boxes.mockRestore(); });
}

const THREAD = `<div class="shell"><div class="transcript" id="thread" tabindex="-1">
  <article class="message user" data-msg-id="1" id="one"><button id="inside">Copy</button></article><div class="system-note">a note</div>
  <article class="message assistant" data-msg-id="2" id="two"></article>
  <article class="message user" data-msg-id="3" id="three"></article>
  <article class="message assistant streaming" id="live"></article>
</div><textarea id="message-composer"></textarea></div>`;

test("the focus counts as lost on the page itself, and goes home to the message box, then the thread, then a page, but never by itself on a phone", async () => {
  const { focusHome, focusLost } = await focusing();
  expect(focusLost()).toBe(true);
  focusHome();
  expect(focusLost(), "there is nowhere to go").toBe(true);
  document.body.innerHTML = `<div class="shell" data-layout="desktop"><main class="pg-scroll" id="page" tabindex="-1"></main><nav class="settings-nav"><button id="off"></button><button class="on" id="on"></button></nav><div class="transcript" id="thread" tabindex="-1"></div><textarea id="message-composer"></textarea></div>`;
  const went: string[] = [];
  for (const gone of ["message-composer", "thread", "on", "page"]) {
    focusHome();
    went.push(at());
    if (gone === "message-composer") find(gone).setAttribute("disabled", ""); else find(gone).remove();
  }
  expect(went).toEqual(["message-composer", "thread", "on", "page"]);
  document.body.innerHTML = `<div class="shell" data-layout="mobile"><textarea id="message-composer"></textarea></div>`;
  focusHome();
  expect(focusLost()).toBe(true);
});

test("a selected message has the focus, is scrolled to, and can't be focused again by a click once it is left", async () => {
  const { selectedMessage, selectMessage } = await focusing();
  document.body.innerHTML = THREAD;
  const seen: unknown[] = [];
  const scrolling = spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function scrolled(this: HTMLElement, how) { seen.push([this.id, how]); });
  restores.push(() => { scrolling.mockRestore(); });
  expect(selectedMessage() === undefined).toBe(true);
  const two = find("two");
  const focus = spyOn(two, "focus");
  selectMessage(two);
  expect([selectedMessage() === two, two.getAttribute("tabindex"), focus.mock.calls, seen]).toEqual([true, "-1", [[{ preventScroll: true }]], [["two", { block: "nearest" }]]]);
  find("message-composer").focus();
  expect([selectedMessage() === undefined, two.hasAttribute("tabindex")]).toEqual([true, false]);
  selectMessage(two);
  two.dispatchEvent(new FocusEvent("blur"));
  expect(two.getAttribute("tabindex"), "the window losing the focus leaves it selected").toBe("-1");
  find("message-composer").focus();
  expect(two.hasAttribute("tabindex")).toBe(false);
  two.tabIndex = 0;
  two.focus();
  find("message-composer").focus();
  expect(two.getAttribute("tabindex"), "once left, it is let go of for good").toBe("0");
  find("inside").focus();
  expect(selectedMessage() === undefined, "a button in a message is not the message").toBe(true);
  Object.defineProperty(two, "offsetHeight", { configurable: true, value: 900 });
  Object.defineProperty(find("thread"), "clientHeight", { configurable: true, value: 500 });
  selectMessage(two);
  expect(seen.at(-1), "one taller than the thread starts at its top").toEqual(["two", { block: "start" }]);
});

test("going into the thread selects the last message in view, or the last there is, and the thread itself when it has none", async () => {
  const { enterThread } = await focusing();
  enterThread();
  expect(document.activeElement === document.body, "with no thread").toBe(true);
  document.body.innerHTML = THREAD;
  lay({ thread: [0, 100], one: [-50, 0], two: [0, 99], three: [100, 200] });
  enterThread();
  expect(at(), "touching the edge is not in view").toBe("two");
  restoreAll();
  lay({ thread: [0, 100], one: [200, 300], two: [300, 400], three: [400, 500] });
  enterThread();
  expect(at()).toBe("three");
  document.body.innerHTML = `<div class="transcript" id="thread" tabindex="-1"></div>`;
  enterThread();
  expect(at()).toBe("thread");
});

test("stepping goes message by message, stays at the first, goes back to the box past the last, and starts from what is in view once scrolled away", async () => {
  const { selectMessage, stepMessage } = await focusing();
  stepMessage(1);
  document.body.innerHTML = THREAD;
  lay({ thread: [0, 100], one: [0, 30], two: [30, 60], three: [60, 90] });
  const went: string[] = [];
  for (const step of [-1, -1, -1, -1, 1, 1, 1] as const) { stepMessage(step); went.push(at()); }
  expect(went).toEqual(["three", "two", "one", "one", "two", "three", "message-composer"]);
  restoreAll();
  lay({ thread: [0, 100], one: [-100, 0], two: [10, 40], three: [50, 90] });
  selectMessage(find("one"));
  stepMessage(1);
  expect(at()).toBe("two");
  selectMessage(find("one"));
  stepMessage(-1);
  expect(at()).toBe("three");
  restoreAll();
  lay({ thread: [0, 100], one: [-200, -100], two: [-100, -50], three: [10, 90] });
  selectMessage(find("one"));
  stepMessage(1);
  expect(at(), "even when a single one is in view").toBe("three");
  restoreAll();
  lay({ thread: [0, 100], one: [200, 300], two: [300, 400], three: [400, 500] });
  selectMessage(find("one"));
  stepMessage(1);
  expect(at(), "with none in view it goes on from the one selected").toBe("two");
});

const ROWS = `<aside data-rows id="list"><div class="menu-row" id="a-line"><div data-row tabindex="0" id="a"></div><button id="a-menu"></button></div>
  <button data-row disabled id="b"></button><div data-row tabindex="0" aria-disabled="true" id="c"></div>
  <div class="menu-row" id="d-line"><button data-row id="d"></button></div><button data-row id="e"></button></aside><button id="loose"></button><textarea id="message-composer"></textarea>`;

test("what had the focus gets it back, unless it has gone somewhere else since", async () => {
  const { rememberFocus } = await focusing();
  document.body.innerHTML = ROWS;
  find("loose").focus();
  const back = rememberFocus();
  find("a").focus();
  back();
  expect(at(), "it was moved on purpose").toBe("a");
  find("a").blur();
  const focus = spyOn(find("loose"), "focus");
  back();
  expect([at(), focus.mock.calls]).toEqual(["loose", [[{ preventScroll: true }]]]);
  find("loose").blur();
  const fallback = rememberFocus(find("e"));
  fallback();
  expect(at(), "with nothing focused, what it was told to fall back on").toBe("e");
  find("e").blur();
  rememberFocus()();
  expect(at(), "or else home").toBe("message-composer");
});

test("a row that has gone gives the focus to the next one that can be used, then the one before, then home", async () => {
  const { rememberFocus, rowOf, usableRows } = await focusing();
  document.body.innerHTML = ROWS;
  expect(usableRows(find("list")).map((row) => row.id)).toEqual(["a", "d", "e"]);
  expect([rowOf(find("a-menu"))?.id, rowOf(find("d"))?.id, rowOf(find("loose")) === undefined]).toEqual(["a", "d", true]);
  find("a-menu").focus();
  const fromMenu = rememberFocus();
  find("a-menu").remove();
  fromMenu();
  expect(at(), "its own row is still there").toBe("a");
  const fromRow = rememberFocus();
  find("a-line").remove();
  fromRow();
  expect(at()).toBe("d");
  find("e").focus();
  const fromLast = rememberFocus();
  find("e").remove();
  fromLast();
  expect(at()).toBe("d");
  const fromOnly = rememberFocus();
  find("d-line").remove();
  fromOnly();
  expect(at()).toBe("message-composer");
  find("loose").focus();
  const fromLoose = rememberFocus();
  find("loose").remove();
  fromLoose();
  expect(at(), "something in no list has no neighbour").toBe("message-composer");
});

test("a message that has gone gives the selection to the next one, or the one before", async () => {
  const { rememberFocus, selectedMessage, selectMessage } = await focusing();
  document.body.innerHTML = THREAD;
  selectMessage(find("two"));
  const fromTwo = rememberFocus();
  find("two").remove();
  fromTwo();
  expect([selectedMessage()?.id, find("three").getAttribute("tabindex")]).toEqual(["three", "-1"]);
  const fromThree = rememberFocus();
  find("three").remove();
  fromThree();
  expect(selectedMessage()?.id).toBe("one");
  find("inside").focus();
  const fromInside = rememberFocus();
  find("inside").remove();
  fromInside();
  expect(at(), "a button in a message, pressed with the mouse, selects nothing").toBe("message-composer");
});
