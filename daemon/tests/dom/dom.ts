import { afterAll, afterEach, beforeAll } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement, type ReactElement } from "react";

const mounted = new Set<() => Promise<void>>();
const storable = { Blob: globalThis.Blob, File: globalThis.File };

export interface InsideDom {
  start?: () => unknown;
  stop?: () => unknown;
}

export function useDom(url = "http://shore.test:7340/", inside: InsideDom = {}): void {
  afterEach(async () => { for (const unmount of Array.from(mounted)) await unmount(); });
  beforeAll(async () => {
    GlobalRegistrator.register({ url });
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    await inside.start?.();
  });
  afterAll(async () => {
    await inside.stop?.();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    await GlobalRegistrator.unregister();
  });
}

export function useStorableFiles(): void {
  beforeAll(() => { Object.assign(globalThis, storable); });
}

export async function acting(work: () => unknown): Promise<void> {
  await act(async () => { await work(); });
}

export async function mount(element: ReactElement) {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await acting(() => { root.render(element); });
  const unmount = async () => {
    if (!mounted.delete(unmount)) return;
    await acting(() => { root.unmount(); });
    host.remove();
  };
  mounted.add(unmount);
  return {
    host,
    update: async (next: ReactElement) => { await acting(() => { root.render(next); }); },
    unmount,
  };
}

export async function renderHook<T, P>(hook: (props: P) => T, initial: P) {
  const seen: T[] = [];
  function Probe(props: { value: P }): null {
    seen.push(hook(props.value));
    return null;
  }
  const view = await mount(createElement(Probe, { value: initial }));
  return {
    ...view,
    current: (): T => {
      const latest = seen.at(-1);
      if (latest === undefined) throw new Error("the hook never rendered");
      return latest;
    },
    renders: () => seen.length,
    rerender: async (props: P) => { await view.update(createElement(Probe, { value: props })); },
  };
}

export function blockStorage(): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { throw new Error("storage is blocked"); } });
  return () => { if (original === undefined) Reflect.deleteProperty(globalThis, "localStorage"); else Object.defineProperty(globalThis, "localStorage", original); };
}

export function phoneBack(restores: (() => void)[]): () => Promise<void> {
  const watching = new Set<Watcher>();
  class Watcher {
    onclose: (() => void) | null = null;
    constructor() { watching.add(this); }
    destroy(): void { watching.delete(this); }
  }
  Reflect.set(globalThis, "CloseWatcher", Watcher);
  restores.push(() => { Reflect.deleteProperty(globalThis, "CloseWatcher"); });
  return async () => { await acting(() => { [...watching].at(-1)?.onclose?.(); }); };
}

export async function type(element: Element | null | undefined, value: string): Promise<void> {
  if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement)) throw new Error("nothing to type into");
  await acting(() => {
    Reflect.set(Object.getPrototypeOf(element) as object, "value", value, element);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

export async function click(element: Element | null | undefined): Promise<void> {
  if (!(element instanceof HTMLElement)) throw new Error("nothing to click");
  await acting(() => { element.click(); });
}

export function button(root: ParentNode, name: string): HTMLButtonElement {
  const found = [...root.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === name || item.textContent === name);
  if (found === undefined) throw new Error(`no button named ${name}`);
  return found;
}
