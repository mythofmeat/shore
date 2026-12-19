import { afterEach, expect, spyOn, test } from "bun:test";

import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount, renderHook } from "./dom.ts";

const app = useApp();
const settle = async () => { await acting(() => Bun.sleep(5)); };

const setting = (key: string, applicability: string, suggestions: string[]) => ({ key, kind: "string", applicability, suggestions, allow_custom: false });
const LEVELS = ["low", "medium", "high"];
const detail = (over: Record<string, unknown> = {}) => ({
  model: "anthropic:opus", provider: "anthropic", model_id: "opus", effective_sampler: { reasoning_effort: "high" }, saved_global: null, saved_character: null,
  setting_schema: [setting("temperature", "honored", []), setting("reasoning_effort", "honored", LEVELS)], scopes: {}, ...over,
});
const thread = (id: string, effort?: string) => ({ id, created_at: "2026-12-01T00:00:00Z", current: id === "story", ...(effort === undefined ? {} : { reasoning_effort: effort }) });
const listing = (effort: string | undefined) => ({ character: "ada", threads: [thread("main"), thread("story", effort)], current: "story" });

const held: Record<string, unknown>[] = [];
afterEach(() => { held.length = 0; });

function serve(answers: Record<string, (args: Record<string, unknown>) => unknown>) {
  app.answer((request) => {
    const answer = answers[String(request["name"])]?.(request["args"] as Record<string, unknown>);
    if (answer === HOLD) held.push(request);
    return answer;
  });
}

async function reply(name: string, data: unknown) {
  const request = held.find((item) => item["name"] === name);
  if (request === undefined) throw new Error(`nothing held for ${name}`);
  held.splice(held.indexOf(request), 1);
  await acting(async () => {
    app.socket().receive({ type: "command_output", rid: request["rid"], name, data });
    app.socket().receive({ type: "request_finished", rid: request["rid"], outcome: "completed" });
    await Bun.sleep(5);
  });
}

async function toastSpy() {
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); });
  return () => shown.mock.calls.map(([text, tone]) => [text, tone ?? "info"]);
}

const asked = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", opening: null, config: { active_model: "anthropic:opus" }, ...over };
}

async function chip(state: ChromeSnapshot) {
  const { EffortChip } = await import("../../src/browser/chat/effort.tsx");
  const view = await mount(<EffortChip state={state} />);
  await settle();
  const trigger = () => view.host.querySelector<HTMLButtonElement>(".effort-chip");
  return {
    ...view,
    trigger,
    rerender: async (next: ChromeSnapshot) => { await view.update(<EffortChip state={next} />); await settle(); },
    shown: () => {
      const found = trigger();
      return found === null ? null : [found.className, found.getAttribute("aria-label"), found.textContent, found.querySelector("svg")?.getAttribute("width") ?? null, found.querySelector(".chip-spinner") !== null];
    },
    menu: () => {
      const list = view.host.querySelector("[role=menu]");
      return list === null ? null : [...list.children].map((item) => item.getAttribute("role") === "separator" ? "separator" : [item.querySelector(".menu-label")?.textContent, item.querySelector(".menu-detail")?.textContent ?? null]);
    },
  };
}

test("the effort chip shows the effort a model honours, as saved or the model's default, and no chip for a model that ignores effort or offers no levels", async () => {
  let shown = detail();
  serve({ model_settings: () => shown });
  const since = app.socket().sent.length;
  const looks = async (next: ReturnType<typeof detail>, state?: ChromeSnapshot) => {
    shown = next;
    const view = await chip(state ?? await chrome());
    const seen = view.shown();
    await view.unmount();
    return seen;
  };
  expect(await looks(detail())).toEqual(["effort-chip ", "Reasoning effort: high. Change reasoning effort", "Effort high", "14", false]);
  expect(asked(since, "model_settings")).toEqual([{}]);
  expect(await looks(detail({ effective_sampler: {} }))).toEqual(["effort-chip ", "Reasoning effort: default. Change reasoning effort", "Effort default", "14", false]);
  expect((await looks(detail({ effective_sampler: { reasoning_effort: 3 } })))?.[2]).toBe("Effort default");
  expect((await looks(detail({ setting_schema: [setting("reasoning_effort", "honored", ["max"])] })))?.[2], "one level is enough").toBe("Effort high");
  expect(await looks(detail({ setting_schema: [setting("reasoning_effort", "ignored", LEVELS)] }))).toBeNull();
  expect(await looks(detail({ setting_schema: [setting("reasoning_effort", "honored", [])] }))).toBeNull();
  expect(await looks(detail({ setting_schema: [setting("temperature", "honored", LEVELS)] }))).toBeNull();
  const before = app.socket().sent.length;
  expect([await looks(detail(), await chrome({ character: null })), asked(before, "model_settings")]).toEqual([null, []]);
});

test("the effort chip asks again when the effort of the thread's project changes, and not for another project's", async () => {
  const club = (id: string, effort?: string) => ({ id, name: id, files: [], created_at: "2026-12-01T00:00:00Z", created_by: "user" as const, history: [], ...(effort === undefined ? {} : { reasoning_effort: effort }) });
  const threads = [{ ...thread("story"), project: "club" }];
  let current = detail();
  serve({ model_settings: () => current });
  const view = await chip(await chrome({ threads, projects: [club("club"), club("other")] }));
  current = detail({ effective_sampler: { reasoning_effort: "low" } });
  const since = app.socket().sent.length;
  await view.rerender(await chrome({ threads, projects: [club("club"), club("other", "low")] }));
  expect([view.shown()?.[2], asked(since, "model_settings")]).toEqual(["Effort high", []]);
  await view.rerender(await chrome({ threads, projects: [club("club", "low"), club("other", "low")] }));
  expect([view.shown()?.[2], asked(since, "model_settings")]).toEqual(["Effort low", [{}]]);
  await view.unmount();
});

test("a level fits a model that offers it, and any level fits one that takes its own, if only it offers some", async () => {
  const { useModelEffort } = await import("../../src/browser/chat/effort.tsx");
  const fits = async (levels: string[], custom: boolean) => {
    serve({ model_settings: () => detail({ setting_schema: [{ ...setting("reasoning_effort", "honored", levels), allow_custom: custom }] }) });
    const hook = await renderHook((state: ChromeSnapshot) => useModelEffort(state, "anthropic:opus"), await chrome());
    await settle();
    expect(hook.current().known).toBe(true);
    return ["low", "odd"].map((level) => hook.current().fits(level));
  };
  expect([await fits(["low"], false), await fits(["low"], true), await fits([], true), await fits([], false)]).toEqual([[true, false], [true, true], [false, false], [false, false]]);
});

test("the effort chip shows the last effort it knew for the same character while it loads again, but not for another character or after a failure", async () => {
  serve({ model_settings: () => detail({ effective_sampler: { reasoning_effort: "medium" } }) });
  await (await chip(await chrome())).unmount();
  serve({ model_settings: () => HOLD });
  const again = await chip(await chrome());
  expect(again.shown()?.[2]).toBe("Effort medium");
  await again.unmount();
  const other = await chip(await chrome({ character: "bo" }));
  expect(other.shown()).toBeNull();
  await other.unmount();
  serve({ model_settings: () => { throw new Error("the settings are out of reach"); } });
  const failed = await chip(await chrome());
  expect(failed.shown()).toBeNull();
});

test("an effort chosen shows as saving, is saved for the thread, and the chip then shows what the thread runs with, offering the character's again once the thread has its own", async () => {
  const toasts = await toastSpy();
  let current = detail();
  serve({ model_settings: () => current, thread_effort: () => HOLD });
  const view = await chip(await chrome());
  await click(view.trigger());
  expect(view.menu()).toEqual([["low", null], ["medium", null], ["high", "Current"]]);
  const since = app.socket().sent.length;
  await click(button(view.host, "low"));
  expect(view.shown()).toEqual(["effort-chip pending", "Reasoning effort: low, saving. Change reasoning effort", "Effort low", null, true]);
  expect(asked(since, "thread_effort")).toEqual([{ name: "story", effort: "low" }]);
  current = detail({ effective_sampler: { reasoning_effort: "low" }, scopes: { reasoning_effort: "thread" } });
  await reply("thread_effort", listing("low"));
  await settle();
  expect([view.shown(), toasts(), asked(since, "list_threads").length, asked(since, "model_settings")]).toEqual([
    ["effort-chip ", "Reasoning effort: low. Change reasoning effort", "Effort low", "14", false], [], 1, [{}],
  ]);

  await view.rerender(await chrome({ threads: [thread("side", "max"), thread("story")] }));
  await click(view.trigger());
  expect(view.menu(), "another thread's effort is not this one's").toEqual([["low", "Current"], ["medium", null], ["high", null]]);
  await click(view.trigger());
  await view.rerender(await chrome({ threads: [thread("story", "low")] }));
  await click(view.trigger());
  expect(view.menu()).toEqual([["low", "Current"], ["medium", null], ["high", null], "separator", ["Reset to default", null]]);
  current = detail({ effective_sampler: {} });
  await click(button(view.host, "Reset to default"));
  expect(view.shown()?.slice(0, 3)).toEqual(["effort-chip pending", "Reasoning effort: default, saving. Change reasoning effort", "Effort default"]);
  await reply("thread_effort", listing(undefined));
  await settle();
  expect([view.shown()?.slice(0, 3), toasts().length, asked(since, "thread_effort").at(-1)]).toEqual([
    ["effort-chip ", "Reasoning effort: default. Change reasoning effort", "Effort default"], 0, { name: "story", effort: null },
  ]);
});

test("of two quick choices only the newest fetches the settings again and ends the saving, a choice that fails says why, and with no thread chosen it names none", async () => {
  const toasts = await toastSpy();
  serve({ model_settings: () => detail(), thread_effort: () => HOLD });
  const view = await chip(await chrome());
  const choose = async (level: string) => { await click(view.trigger()); await click(button(view.host, level)); };
  await choose("low");
  await choose("medium");
  const since = app.socket().sent.length;
  await reply("thread_effort", listing("low"));
  expect([view.shown()?.slice(0, 3), asked(since, "model_settings"), asked(since, "list_threads")]).toEqual([["effort-chip pending", "Reasoning effort: medium, saving. Change reasoning effort", "Effort medium"], [], []]);
  await reply("thread_effort", listing("medium"));
  await settle();
  expect([view.shown()?.[0], asked(since, "model_settings"), asked(since, "list_threads").length]).toEqual(["effort-chip ", [{}], 1]);

  serve({ model_settings: () => detail(), thread_effort: () => { throw new Error("the model is locked"); } });
  await choose("low");
  await settle();
  expect([view.shown()?.slice(0, 3), toasts()]).toEqual([["effort-chip ", "Reasoning effort: high. Change reasoning effort", "Effort high"], [["the model is locked", "error"]]]);
  await view.unmount();

  serve({ model_settings: () => detail(), thread_effort: () => listing("low") });
  const unthreaded = await chip(await chrome({ thread: null }));
  const before = app.socket().sent.length;
  await click(unthreaded.trigger());
  await click(button(unthreaded.host, "low"));
  await settle();
  expect(asked(before, "thread_effort")).toEqual([{ name: "", effort: "low" }]);
});

test("asking for the effort menu opens it, or waits for the daemon and the model's settings, and says when the model has no effort setting or its settings couldn't be loaded", async () => {
  const { openEffortMenu } = await import("../../src/browser/app/intents.ts");
  const toasts = await toastSpy();
  serve({ model_settings: () => detail() });
  const ready = await chip(await chrome());
  await acting(() => { openEffortMenu(); });
  await settle();
  expect([ready.menu()?.length, toasts()]).toEqual([3, []]);
  await ready.unmount();

  serve({ model_settings: () => HOLD });
  const loading = await chip(await chrome({ character: "cy" }));
  await acting(() => { openEffortMenu(); });
  await settle();
  expect([loading.shown(), toasts()]).toEqual([null, []]);
  await reply("model_settings", detail());
  expect(loading.menu()?.length).toBe(3);
  await loading.unmount();

  serve({ model_settings: () => detail() });
  const away = await chip(await chrome({ character: "dee", status: "reconnecting" }));
  await acting(() => { openEffortMenu(); });
  await settle();
  expect([away.shown(), toasts()]).toEqual([null, []]);
  await away.rerender(await chrome({ character: "dee" }));
  expect(away.menu()?.length).toBe(3);
  await away.unmount();

  serve({ model_settings: () => detail({ setting_schema: [setting("reasoning_effort", "ignored", LEVELS)] }) });
  const none = await chip(await chrome({ character: "eve" }));
  await acting(() => { openEffortMenu(); });
  await settle();
  expect(toasts()).toEqual([["This model does not support reasoning effort.", "info"]]);
  serve({ model_settings: () => detail() });
  await none.rerender(await chrome({ character: "eve", config: { active_model: "anthropic:haiku" } }));
  expect([none.shown()?.[2], none.menu()], "a request already answered doesn't open the menu later").toEqual(["Effort high", null]);
  await none.unmount();

  serve({ model_settings: () => { throw new Error("the settings are out of reach"); } });
  await chip(await chrome({ character: "fay" }));
  await acting(() => { openEffortMenu(); });
  await settle();
  expect(toasts().at(-1)).toEqual(["the settings are out of reach", "error"]);
});

test("a chip that is gone stops listening for the effort menu", async () => {
  const { EFFORT_MENU_EVENT } = await import("../../src/browser/app/intents.ts");
  const added = spyOn(window, "addEventListener");
  const removed = spyOn(window, "removeEventListener");
  app.restores.push(() => { added.mockRestore(); removed.mockRestore(); });
  serve({ model_settings: () => detail() });
  const view = await chip(await chrome());
  await view.unmount();
  const listening = (calls: readonly (readonly unknown[])[]) => calls.filter(([type]) => type === EFFORT_MENU_EVENT).map(([, listener]) => listener);
  expect(listening(added.mock.calls).length).toBe(2);
  expect(listening(added.mock.calls).filter((listener) => !listening(removed.mock.calls).includes(listener))).toEqual([]);
});
