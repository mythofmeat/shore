import { expect, spyOn, test } from "bun:test";

import { useApp } from "./app.ts";
import { replace } from "./daemon.ts";
import { acting, mount } from "./dom.ts";

const app = useApp();

test("a Vim editor that can't load says so once and leaves the plain box to type in", async () => {
  localStorage.setItem("shore.vim-mode", "true");
  app.restores.push(() => { localStorage.clear(); });
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); });
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const { Composer, vimEditorModule } = await import("../../src/browser/chat/Composer.tsx");
  replace(app.restores, vimEditorModule, "loaded", undefined);
  replace(app.restores, vimEditorModule, "load", () => Promise.reject(new Error("its code didn’t arrive")));
  const state = { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready" as const, character: "ada", thread: "story", requests: [], opening: null };
  const view = await mount(<Composer state={state} character="ada" mobile={false} />);
  await acting(() => Bun.sleep(30));
  expect([view.host.querySelector("textarea")?.disabled, shown.mock.calls]).toEqual([false, [["Failed to load Vim mode: its code didn’t arrive", "error"]]]);
  await view.update(<Composer state={{ ...state }} character="ada" mobile={false} />);
  await acting(() => Bun.sleep(30));
  expect(shown.mock.calls.length, "it doesn't try again while open").toBe(1);
});

test("the Vim editor's code is fetched only once Vim mode is on, and a failure after Vim mode was turned off says nothing and lets it try again", async () => {
  app.restores.push(() => { localStorage.clear(); });
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); });
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const { storedChanged } = await import("../../src/browser/stored.ts");
  const { Composer, vimEditorModule } = await import("../../src/browser/chat/Composer.tsx");
  const failures: ((error: Error) => void)[] = [];
  replace(app.restores, vimEditorModule, "loaded", undefined);
  replace(app.restores, vimEditorModule, "load", () => new Promise((_resolve, reject: (error: Error) => void) => { failures.push(reject); }));
  const vimMode = async (on: boolean) => { await acting(async () => { localStorage.setItem("shore.vim-mode", String(on)); storedChanged(); await Bun.sleep(10); }); };
  const state = { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready" as const, character: "ada", thread: "story", requests: [], opening: null };
  const view = await mount(<Composer state={state} character="ada" mobile={false} />);
  await acting(() => Bun.sleep(30));
  const box = () => view.host.querySelector("textarea")?.disabled;
  expect([failures.length, box()], "not while Vim mode is off").toEqual([0, false]);
  await vimMode(true);
  expect([failures.length, box()]).toEqual([1, true]);
  await vimMode(false);
  await acting(async () => { failures[0]?.(new Error("too late to matter")); await Bun.sleep(10); });
  expect([shown.mock.calls, box()]).toEqual([[], false]);
  await vimMode(true);
  expect([failures.length, box()], "turned on again, it tries again").toEqual([2, true]);
});
