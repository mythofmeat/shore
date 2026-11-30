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
  expect([view.host.querySelector("textarea")?.disabled, shown.mock.calls]).toEqual([false, [["Vim mode couldn’t load: its code didn’t arrive", "error"]]]);
  await view.update(<Composer state={{ ...state }} character="ada" mobile={false} />);
  await acting(() => Bun.sleep(30));
  expect(shown.mock.calls.length, "it doesn't try again while open").toBe(1);
});
