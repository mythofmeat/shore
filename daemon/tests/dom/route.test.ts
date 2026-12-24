import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { acting, blockStorage, renderHook, useDom } from "./dom.ts";

const START = "/workspace/ada?x=1#settings/usage";
useDom(`http://shore.test:7340${START}`);

const restores: (() => void)[] = [];
let copy = 0;
beforeEach(() => { copy += 1; history.replaceState(null, "", START); localStorage.clear(); });
afterEach(() => { for (const restore of restores.splice(0)) restore(); });

async function routes() { return await import(`../../src/browser/app/route.ts?own-${String(copy)}`) as typeof import("../../src/browser/app/route.ts"); }

async function drain(): Promise<void> {
  await new Promise((resolve) => { setTimeout(resolve, 5); });
}

describe("the page's route", () => {
  test("starts from the address, and follows navigation, recording each settings page and its history entry", async () => {
    const { navigate, subscribeRoute, useRoute } = await routes();
    const hook = await renderHook(() => useRoute(), undefined);
    expect(hook.current()).toEqual({ view: "settings", page: "usage" });
    let heard: string[] = [];
    const leave = subscribeRoute(() => { heard.push(location.hash); });
    const pushes = spyOn(history, "pushState");
    restores.push(() => { pushes.mockRestore(); });
    navigate({ view: "settings", page: "models" });
    expect(heard).toEqual(["#settings/models"]);
    expect(localStorage.getItem("shore.settings-page")).toBe("models");
    await acting(drain);
    expect(hook.current()).toEqual({ view: "settings", page: "models" });
    heard = [];
    navigate({ view: "settings", page: "models" });
    expect(heard).toEqual([]);
    expect(pushes).toHaveBeenCalledTimes(1);
    navigate({ view: "chat" });
    expect(heard).toEqual([""]);
    expect(pushes.mock.calls.at(-1)).toEqual([null, "", "/workspace/ada?x=1"]);
    await acting(drain);
    expect(hook.current()).toEqual({ view: "chat" });
    heard = [];
    navigate({ view: "chat" });
    expect(heard).toEqual([]);
    expect(pushes).toHaveBeenCalledTimes(2);
    leave();
    navigate({ view: "settings", page: "usage" });
    await acting(drain);
    expect(heard).toEqual([]);
    expect(hook.current()).toEqual({ view: "settings", page: "usage" });
    await hook.unmount();
  });

  test("Back and Forward show the page they lead to, whichever way the browser says so", async () => {
    const { useRoute } = await routes();
    const hook = await renderHook(() => useRoute(), undefined);
    for (const [event, hash, view] of [["popstate", "#new", "new"], ["hashchange", "#activity", "activity"]] as const) {
      history.replaceState(null, "", `/workspace/ada${hash}`);
      await acting(() => { dispatchEvent(new Event(event)); });
      expect(hook.current().view, event).toBe(view);
    }
    await hook.unmount();
  });

  test("leaving Settings goes back to the page it was opened from, or to the chat once another character is open", async () => {
    const { navigate, leaveSettings } = await routes();
    navigate({ view: "project", id: "garden" }, "/workspace/ada");
    navigate({ view: "settings", page: "models" });
    navigate({ view: "settings", page: "usage" });
    leaveSettings();
    expect(location.hash).toBe("#project/garden");
    navigate({ view: "settings", page: "models" });
    history.replaceState(null, "", "/workspace/bo#settings/models");
    leaveSettings();
    expect(location.hash).toBe("");
    history.replaceState(null, "", "/workspace/ada?x=1");
  });

  test("knows the new route as soon as it navigates, before the page says the address changed", async () => {
    const { navigate, useRoute } = await routes();
    const { act } = await import("react");
    const hook = await renderHook(() => useRoute(), undefined);
    act(() => { navigate({ view: "settings", page: "models" }); });
    expect(hook.current()).toEqual({ view: "settings", page: "models" });
    act(() => { navigate({ view: "chat" }); });
    expect(hook.current()).toEqual({ view: "chat" });
    await acting(drain);
    await hook.unmount();
  });

  test("knows a route put in place of the current one at once, at the path it is given, without a new history entry", async () => {
    const { navigate, replaceRoute, useRoute } = await routes();
    const { act } = await import("react");
    const hook = await renderHook(() => useRoute(), undefined);
    act(() => { navigate({ view: "activity" }); });
    const entries = history.length;
    act(() => { replaceRoute({ view: "archived" }, "/workspace/ada/elsewhere"); });
    expect([hook.current(), location.pathname, location.hash, history.length]).toEqual([{ view: "archived" }, "/workspace/ada/elsewhere", "#archived", entries]);
    act(() => { replaceRoute({ view: "chat" }); });
    expect([hook.current(), location.pathname, location.hash]).toEqual([{ view: "chat" }, "/workspace/ada/elsewhere", ""]);
    await acting(drain);
    await hook.unmount();
  });

  test("follows a change of address made outside it", async () => {
    const { navigate, useRoute } = await routes();
    await acting(() => { navigate({ view: "chat" }); });
    const hook = await renderHook(() => useRoute(), undefined);
    history.replaceState(null, "", "#settings/models");
    await acting(() => { dispatchEvent(new Event("hashchange")); });
    expect(hook.current()).toEqual({ view: "settings", page: "models" });
    await hook.unmount();
  });

  test("navigates even when storage is blocked", async () => {
    const { navigate } = await routes();
    restores.push(blockStorage());
    navigate({ view: "settings", page: "usage" });
    expect(location.hash).toBe("#settings/usage");
  });

  test("settings open on the page last used, or on models", async () => {
    const { navigate, openSettings } = await routes();
    navigate({ view: "chat" });
    localStorage.setItem("shore.settings-page", "usage");
    openSettings();
    expect(location.hash).toBe("#settings/usage");
    navigate({ view: "chat" });
    localStorage.setItem("shore.settings-page", "nowhere");
    openSettings();
    expect(location.hash).toBe("#settings/models");
    navigate({ view: "chat" });
    localStorage.setItem("shore.settings-page", "usage");
    restores.push(blockStorage());
    openSettings();
    expect(location.hash).toBe("#settings/models");
  });
});
