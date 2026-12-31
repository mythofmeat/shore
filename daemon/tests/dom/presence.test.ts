import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

import { replace } from "./daemon.ts";
import { useDom } from "./dom.ts";

useDom();

const restores: (() => void)[] = [];
let page = { visible: true, focused: true, touch: false };

beforeEach(() => {
  page = { visible: true, focused: true, touch: false };
  jest.useFakeTimers();
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => page.visible ? "visible" : "hidden" });
  restores.push(() => { Reflect.deleteProperty(document, "visibilityState"); });
  replace(restores, document, "hasFocus", () => page.focused);
  replace(restores, globalThis, "matchMedia", (query: string) => ({ matches: page.touch && query === "(hover: none)" }));
});
afterEach(() => {
  jest.useRealTimers();
  for (const restore of restores.splice(0).reverse()) restore();
});

async function watching() {
  const { Presence } = await import("../../src/browser/presence.ts");
  const presence = new Presence();
  let back = 0;
  const stop = presence.watch(() => { back += 1; });
  restores.push(stop);
  return { here: presence.here, back: () => back, stop };
}

const pointer = (screenX: number, screenY: number) => { document.body.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, screenX, screenY })); };

describe("whether somebody is at the page", () => {
  test("is so for 5 seconds after each sign of them, and the first sign after that says that they are back", async () => {
    const { here, back } = await watching();
    expect([here(), back()], "opening the thread is a sign").toEqual([true, 1]);
    jest.advanceTimersByTime(4_999);
    expect(here()).toBe(true);
    jest.advanceTimersByTime(1);
    expect(here()).toBe(false);

    pointer(10, 10);
    pointer(10, 10);
    expect([here(), back()], "a page that moves under a still pointer isn't a sign").toEqual([false, 1]);
    const signs: [string, (n: number) => void][] = [
      ["the pointer goes across", (n) => { pointer(10 + n, 10); }],
      ["the pointer goes down", (n) => { pointer(12, 10 + n); }],
      ["a press", () => { document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); }],
      ["the wheel", () => { document.body.dispatchEvent(new WheelEvent("wheel", { bubbles: true })); }],
      ["a key", () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "a" })); }],
    ];
    for (const [at, [name, sign]] of signs.entries()) {
      sign(1);
      expect([here(), back()], name).toEqual([true, at + 2]);
      jest.advanceTimersByTime(4_000);
      sign(2);
      jest.advanceTimersByTime(4_000);
      expect([here(), back()], `${name}, twice`).toEqual([true, at + 2]);
      jest.advanceTimersByTime(1_000);
      expect(here()).toBe(false);
    }
  });

  test("a key or a moving pointer that goes no further on the page counts too", async () => {
    const { here } = await watching();
    jest.advanceTimersByTime(5_000);
    const button = document.body.appendChild(document.createElement("button"));
    for (const type of ["keydown", "pointermove"]) button.addEventListener(type, (event) => { event.stopPropagation(); });
    button.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    expect(here()).toBe(true);
    jest.advanceTimersByTime(5_000);
    expect(here()).toBe(false);
    for (const screenX of [1, 2]) button.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, screenX }));
    expect(here(), "a pointer that moves over it").toBe(true);
    button.remove();
  });

  test("coming back to the window or the tab says so each time, and nobody is there while the page is hidden or without the focus", async () => {
    const { here, back } = await watching();
    page.focused = false;
    expect(here()).toBe(false);
    page.focused = true;
    dispatchEvent(new Event("focus"));
    expect([here(), back()]).toEqual([true, 2]);
    page.visible = false;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(here()).toBe(false);
    jest.advanceTimersByTime(60_000);
    page.visible = true;
    document.dispatchEvent(new Event("visibilitychange"));
    expect([here(), back()]).toEqual([true, 4]);
  });

  test("a touch screen that shows the page needs no sign and no focus", async () => {
    page = { visible: true, focused: false, touch: true };
    const { here } = await watching();
    jest.advanceTimersByTime(600_000);
    expect(here()).toBe(true);
    page.visible = false;
    expect(here()).toBe(false);
  });

  test("nothing is noted any more once the thread is closed", async () => {
    const { here, back, stop } = await watching();
    stop();
    jest.advanceTimersByTime(5_000);
    for (const type of ["pointerdown", "wheel", "keydown"]) document.dispatchEvent(new Event(type));
    pointer(1, 1);
    pointer(2, 2);
    dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect([here(), back()]).toEqual([false, 1]);
  });
});
