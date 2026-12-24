import { expect, test } from "bun:test";

import { replace } from "./daemon.ts";
import { acting, mount, useDom } from "./dom.ts";

useDom();

const load = async () => await import("../../src/browser/sidebar/width.tsx");

class Watcher {
  static made: Watcher[] = [];
  watched: Element[] = [];
  stopped = false;
  constructor(readonly tell: () => void) { Watcher.made.push(this); }
  observe(target: Element): void { this.watched.push(target); }
  disconnect(): void { this.stopped = true; }
}

async function resizer(chosen: number | undefined, wide = 300) {
  const restores: (() => void)[] = [];
  Watcher.made = [];
  replace(restores, globalThis, "ResizeObserver", Watcher);
  const { SidebarResizer } = await load();
  const chose: (number | undefined)[] = [];
  let width = wide;
  const tree = (picked: number | undefined) => <div className="shell"><aside className="sidebar"><SidebarResizer chosen={picked} choose={(next) => { chose.push(next); }} /></aside></div>;
  const view = await mount(tree(chosen));
  const shell = view.host.querySelector<HTMLElement>(".shell");
  const aside = view.host.querySelector<HTMLElement>("aside");
  const handle = view.host.querySelector<HTMLElement>(".sidebar-resizer");
  if (shell === null || aside === null || handle === null) throw new Error("the resizer wasn't drawn");
  aside.getBoundingClientRect = () => ({ width } as DOMRect);
  await acting(() => { for (const watcher of Watcher.made) watcher.tell(); });
  const key = async (name: string) => {
    const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
    await acting(() => { handle.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  const pointer = async (type: string, x: number, button = 0) => {
    const event = new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, button, pointerId: 1 });
    await acting(() => { handle.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  return {
    ...view, shell, handle, chose, key, pointer,
    resize: async (next: number) => { width = next; await acting(() => { for (const watcher of Watcher.made) watcher.tell(); }); },
    choose: async (next: number | undefined) => { await view.update(tree(next)); },
    said: () => [handle.getAttribute("aria-valuenow"), handle.getAttribute("aria-valuetext")],
    restore: () => { for (const undo of restores.reverse()) undo(); },
  };
}

test("a stored width is read as a whole number of pixels between the narrowest and widest, and anything else lets the sidebar fit the window", async () => {
  const { chosenWidth, clampWidth, widthStyle, widthValue, NARROWEST, WIDEST } = await load();
  expect([chosenWidth(""), chosenWidth("  "), chosenWidth("wide"), chosenWidth("NaN"), chosenWidth("Infinity")]).toEqual([undefined, undefined, undefined, undefined, undefined]);
  expect([chosenWidth("320"), chosenWidth("300.6"), chosenWidth("10"), chosenWidth("9000")]).toEqual([320, 301, NARROWEST, WIDEST]);
  expect([clampWidth(NARROWEST - 1), clampWidth(NARROWEST), clampWidth(WIDEST), clampWidth(WIDEST + 1)]).toEqual([NARROWEST, NARROWEST, WIDEST, WIDEST]);
  expect(widthValue(320)).toBe("min(320px, max(240px, 100vw - 560px))");
  expect([widthStyle(undefined), widthStyle(320) as Record<string, unknown> | undefined]).toEqual([undefined, { "--sidebar-width": "min(320px, max(240px, 100vw - 560px))" }]);
});

test("the sidebar's edge says how wide the sidebar is, and whether it fits the window, as it is resized", async () => {
  const view = await resizer(undefined);
  try {
    expect([view.handle.getAttribute("role"), view.handle.getAttribute("aria-orientation"), view.handle.getAttribute("aria-label"), view.handle.getAttribute("tabindex"), view.handle.getAttribute("aria-valuemin"), view.handle.getAttribute("aria-valuemax")])
      .toEqual(["separator", "vertical", "Sidebar width", "0", "240", "480"]);
    expect(Watcher.made.flatMap((watcher) => watcher.watched).map((each) => each === view.shell.querySelector("aside"))).toEqual([true]);
    expect(view.said()).toEqual(["300", "Auto, 300 pixels"]);
    await view.resize(312.4);
    expect(view.said()).toEqual(["312", "Auto, 312 pixels"]);
    await view.choose(400);
    expect(view.said(), "a chosen width is said as it is, not as measured").toEqual(["400", "400 pixels"]);
    await view.unmount();
    expect(Watcher.made.map((watcher) => watcher.stopped)).toEqual([true]);
  } finally { view.restore(); }
});

test("the arrow keys widen and narrow the sidebar a step at a time, from the width shown, and Home and End go to the narrowest and widest", async () => {
  const view = await resizer(undefined);
  try {
    expect(await view.key("ArrowRight")).toBe(true);
    expect(await view.key("ArrowLeft")).toBe(true);
    expect(await view.key("Home")).toBe(true);
    expect(await view.key("End")).toBe(true);
    expect(await view.key("Enter"), "other keys are left alone").toBe(false);
    expect(view.chose).toEqual([316, 284, 240, 480]);
    await view.choose(470);
    view.chose.length = 0;
    await view.key("ArrowRight");
    await view.choose(250);
    await view.key("ArrowLeft");
    expect(view.chose, "a step past either end stops there").toEqual([480, 240]);
  } finally { view.restore(); }
});

test("dragging the edge resizes the sidebar as it moves and keeps the width where it is let go, and a double-click lets it fit the window again", async () => {
  const view = await resizer(undefined);
  try {
    const captured: number[] = [];
    view.handle.setPointerCapture = (id) => { captured.push(id); };
    expect(await view.pointer("pointerdown", 300, 2), "only the main button drags").toBe(false);
    expect([view.shell.hasAttribute("data-resizing"), view.chose, captured]).toEqual([false, [], []]);
    await view.pointer("pointermove", 400);
    expect(view.shell.style.getPropertyValue("--sidebar-width")).toBe("");
    expect(await view.pointer("pointerdown", 300), "a drag selects no text").toBe(true);
    expect([view.shell.hasAttribute("data-resizing"), captured], "and goes on past the edge itself").toEqual([true, [1]]);
    await view.pointer("pointerup", 300);
    expect([view.shell.hasAttribute("data-resizing"), view.chose], "a press that doesn't move changes nothing").toEqual([false, []]);
    await view.pointer("pointerdown", 300);
    await view.pointer("pointermove", 340);
    expect(view.shell.style.getPropertyValue("--sidebar-width")).toBe("min(340px, max(240px, 100vw - 560px))");
    await view.pointer("pointermove", 1000);
    expect(view.shell.style.getPropertyValue("--sidebar-width")).toBe("min(480px, max(240px, 100vw - 560px))");
    await view.pointer("pointermove", 360);
    expect(view.chose, "nothing is kept until it is let go").toEqual([]);
    await view.pointer("pointerup", 360);
    expect([view.shell.hasAttribute("data-resizing"), view.chose]).toEqual([false, [360]]);
    await view.pointer("pointerup", 360);
    expect(view.chose, "a second release keeps nothing more").toEqual([360]);
    await view.choose(360);
    await view.pointer("pointerdown", 360);
    await view.pointer("pointermove", 100);
    await view.pointer("pointercancel", 100);
    expect([view.shell.hasAttribute("data-resizing"), view.chose], "a chosen width is dragged from, and a cancelled drag keeps where it got to").toEqual([false, [360, 240]]);
    await acting(() => { view.handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    expect(view.chose).toEqual([360, 240, undefined]);
  } finally { view.restore(); }
});
