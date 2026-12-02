import { afterEach, expect, spyOn, test } from "bun:test";

import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount } from "./dom.ts";

const app = useApp();
const settle = async () => { await acting(() => Bun.sleep(5)); };

const setting = (key: string, applicability: string, suggestions: string[]) => ({ key, kind: "string", applicability, suggestions, allow_custom: false });
const LEVELS = ["low", "medium", "high"];
const detail = (over: Record<string, unknown> = {}) => ({
  model: "anthropic:opus", provider: "anthropic", model_id: "opus", effective_sampler: { reasoning_effort: "high" }, saved_global: null, saved_character: null,
  setting_schema: [setting("temperature", "honored", []), setting("reasoning_effort", "honored", LEVELS)], scopes: {}, ...over,
});
const saved = (value: string | null, over: Record<string, unknown> = {}) => ({ changed: true, scope: "character", model: "anthropic:opus", provider: "anthropic", model_id: "opus", key: "reasoning_effort", value, ...over });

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
  expect(await looks(detail())).toEqual(["effort-chip ", "Reasoning effort: high. Change reasoning effort", "Efforthigh", "14", false]);
  expect(asked(since, "model_settings")).toEqual([{}]);
  expect(await looks(detail({ effective_sampler: {} }))).toEqual(["effort-chip ", "Reasoning effort: model default. Change reasoning effort", "Effortdefault", "14", false]);
  expect((await looks(detail({ effective_sampler: { reasoning_effort: 3 } })))?.[2]).toBe("Effortdefault");
  expect((await looks(detail({ setting_schema: [setting("reasoning_effort", "honored", ["max"])] })))?.[2], "one level is enough").toBe("Efforthigh");
  expect(await looks(detail({ setting_schema: [setting("reasoning_effort", "ignored", LEVELS)] }))).toBeNull();
  expect(await looks(detail({ setting_schema: [setting("reasoning_effort", "honored", [])] }))).toBeNull();
  expect(await looks(detail({ setting_schema: [setting("temperature", "honored", LEVELS)] }))).toBeNull();
  const before = app.socket().sent.length;
  expect([await looks(detail(), await chrome({ character: null })), asked(before, "model_settings")]).toEqual([null, []]);
});

test("the effort chip shows the last effort it knew for the same character while it loads again, but not for another character or after a failure", async () => {
  serve({ model_settings: () => detail({ effective_sampler: { reasoning_effort: "medium" } }) });
  await (await chip(await chrome())).unmount();
  serve({ model_settings: () => HOLD });
  const again = await chip(await chrome());
  expect(again.shown()?.[2]).toBe("Effortmedium");
  await again.unmount();
  const other = await chip(await chrome({ character: "bo" }));
  expect(other.shown()).toBeNull();
  await other.unmount();
  serve({ model_settings: () => { throw new Error("the settings are out of reach"); } });
  const failed = await chip(await chrome());
  expect(failed.shown()).toBeNull();
});

test("an effort chosen shows as saving, is saved for the character's model with any warning said, and the chip then shows what the model uses", async () => {
  const toasts = await toastSpy();
  let current = detail();
  serve({ model_settings: () => current, set_model_setting: () => HOLD });
  const view = await chip(await chrome());
  await click(view.trigger());
  expect(view.menu()).toEqual([["low", null], ["medium", null], ["high", "Current"]]);
  const since = app.socket().sent.length;
  await click(button(view.host, "low"));
  expect(view.shown()).toEqual(["effort-chip pending", "Reasoning effort: low, saving. Change reasoning effort", "Effortlow", null, true]);
  expect(asked(since, "set_model_setting")).toEqual([{ key: "reasoning_effort", scope: "character", value: "low", name: "anthropic:opus" }]);
  current = detail({ effective_sampler: { reasoning_effort: "low" }, saved_character: { reasoning_effort: "low" } });
  await reply("set_model_setting", saved("low", { warning: "Opus thinks less at low effort" }));
  await settle();
  expect([view.shown(), toasts()]).toEqual([["effort-chip ", "Reasoning effort: low. Change reasoning effort", "Effortlow", "14", false], [["Opus thinks less at low effort", "error"]]]);

  await click(view.trigger());
  expect(view.menu()).toEqual([["low", "Current"], ["medium", null], ["high", null], "separator", ["Reset to default", null]]);
  current = detail({ effective_sampler: {} });
  await click(button(view.host, "Reset to default"));
  expect(view.shown()?.slice(0, 3)).toEqual(["effort-chip pending", "Reasoning effort: model default, saving. Change reasoning effort", "Effortdefault"]);
  await reply("set_model_setting", saved(null));
  await settle();
  expect([view.shown()?.slice(0, 3), toasts().length, asked(since, "set_model_setting").at(-1)]).toEqual([
    ["effort-chip ", "Reasoning effort: model default. Change reasoning effort", "Effortdefault"], 1, { key: "reasoning_effort", scope: "character", value: null, name: "anthropic:opus" },
  ]);
});

test("of two quick choices only the newest fetches the settings again and ends the saving, and a choice that fails says why", async () => {
  const toasts = await toastSpy();
  serve({ model_settings: () => detail(), set_model_setting: () => HOLD });
  const view = await chip(await chrome());
  const choose = async (level: string) => { await click(view.trigger()); await click(button(view.host, level)); };
  await choose("low");
  await choose("medium");
  const since = app.socket().sent.length;
  await reply("set_model_setting", saved("low"));
  expect([view.shown()?.slice(0, 3), asked(since, "model_settings")]).toEqual([["effort-chip pending", "Reasoning effort: medium, saving. Change reasoning effort", "Effortmedium"], []]);
  await reply("set_model_setting", saved("medium"));
  await settle();
  expect([view.shown()?.[0], asked(since, "model_settings")]).toEqual(["effort-chip ", [{}]]);

  serve({ model_settings: () => detail(), set_model_setting: () => { throw new Error("the model is locked"); } });
  await choose("low");
  await settle();
  expect([view.shown()?.slice(0, 3), toasts()]).toEqual([["effort-chip ", "Reasoning effort: high. Change reasoning effort", "Efforthigh"], [["the model is locked", "error"]]]);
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
  expect(toasts()).toEqual([["This model has no reasoning effort setting.", "info"]]);
  serve({ model_settings: () => detail() });
  await none.rerender(await chrome({ character: "eve", config: { active_model: "anthropic:haiku" } }));
  expect([none.shown()?.[2], none.menu()], "a request already answered doesn't open the menu later").toEqual(["Efforthigh", null]);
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
