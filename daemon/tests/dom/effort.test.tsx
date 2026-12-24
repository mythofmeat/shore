import { expect, test } from "bun:test";

import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, mount, renderHook } from "./dom.ts";

const app = useApp();
const settle = async () => { await acting(() => Bun.sleep(5)); };

const setting = (key: string, applicability: string, suggestions: string[]) => ({ key, kind: "string", applicability, suggestions, allow_custom: false });
const LEVELS = ["low", "medium", "high"];
const detail = (over: Record<string, unknown> = {}) => ({
  model: "anthropic:opus", provider: "anthropic", model_id: "opus", effective_sampler: { reasoning_effort: "high" }, saved_global: null, saved_character: null,
  setting_schema: [setting("temperature", "honored", []), setting("reasoning_effort", "honored", LEVELS)], scopes: {}, ...over,
});
const thread = (id: string, effort?: string) => ({ id, created_at: "2026-12-01T00:00:00Z", current: id === "story", ...(effort === undefined ? {} : { reasoning_effort: effort }) });

const MODELS = { models: { anthropic: [] }, active: "anthropic:opus", roles: [], include_hidden: false, favorites_only: false, favorite_count: 0, hidden_count: 0 };

function serve(settings: () => unknown, models: () => unknown = () => MODELS) {
  app.answer((request) => request["name"] === "model_settings" ? settings() : request["name"] === "list_models" ? models() : undefined);
}

const asked = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", opening: null, config: { active_model: "anthropic:opus" }, ...over };
}

async function chip(state: ChromeSnapshot) {
  const { ModelChip } = await import("../../src/browser/chat/models.tsx");
  const view = await mount(<ModelChip state={state} />);
  await settle();
  return {
    ...view,
    rerender: async (next: ChromeSnapshot) => { await view.update(<ModelChip state={next} />); await settle(); },
    effort: () => view.host.querySelector(".model-chip .chip-effort")?.textContent ?? null,
  };
}

test("the model chip shows the effort a model honours, and none for a model that ignores effort, offers no levels or has none set", async () => {
  let shown = detail();
  serve(() => shown);
  const since = app.socket().sent.length;
  const looks = async (next: ReturnType<typeof detail>, state?: ChromeSnapshot) => {
    shown = next;
    const view = await chip(state ?? await chrome());
    const seen = view.effort();
    await view.unmount();
    return seen;
  };
  expect([await looks(detail()), asked(since, "model_settings")]).toEqual(["high", [{}]]);
  expect(await looks(detail({ effective_sampler: {} }))).toBeNull();
  expect(await looks(detail({ effective_sampler: { reasoning_effort: 3 } }))).toBeNull();
  expect(await looks(detail({ setting_schema: [setting("reasoning_effort", "honored", ["max"])] })), "one level is enough").toBe("high");
  expect(await looks(detail({ setting_schema: [setting("reasoning_effort", "ignored", LEVELS)] }))).toBeNull();
  expect(await looks(detail({ setting_schema: [setting("reasoning_effort", "honored", [])] }))).toBeNull();
  expect(await looks(detail({ setting_schema: [setting("temperature", "honored", LEVELS)] }))).toBeNull();
  const before = app.socket().sent.length;
  expect([await looks(detail(), await chrome({ character: null })), asked(before, "model_settings")]).toEqual([null, []]);
});

test("the model chip asks again when the model or effort of its thread or that thread's project changes, and not for another's", async () => {
  const club = (id: string, over: Record<string, unknown> = {}) => ({ id, name: id, files: [], created_at: "2026-12-01T00:00:00Z", created_by: "user" as const, history: [], ...over });
  const story = { ...thread("story"), project: "club" };
  let current = detail();
  let models = MODELS;
  serve(() => current, () => models);
  const view = await chip(await chrome({ threads: [story, thread("main")], projects: [club("club"), club("other")] }));
  const changed = async (over: Partial<ChromeSnapshot>) => {
    const since = app.socket().sent.length;
    await view.rerender(await chrome({ threads: [story, thread("main")], projects: [club("club"), club("other")], ...over }));
    return [view.host.querySelector(".model-chip")?.textContent, asked(since, "model_settings").length, asked(since, "list_models").length];
  };
  current = detail({ effective_sampler: { reasoning_effort: "low" } });
  models = { ...MODELS, active: "anthropic:haiku" };
  expect(await changed({ threads: [story, thread("main", "low")], projects: [club("club"), club("other", { reasoning_effort: "low", chat_model: "anthropic:haiku" })] })).toEqual(["opushigh", 0, 0]);
  expect(await changed({ projects: [club("club", { reasoning_effort: "low" })] })).toEqual(["haikulow", 1, 1]);
  expect((await changed({ projects: [club("club", { reasoning_effort: "low", chat_model: "anthropic:haiku" })] })).slice(1)).toEqual([1, 1]);
  expect((await changed({ threads: [{ ...story, reasoning_effort: "low" }] })).slice(1)).toEqual([1, 1]);
  expect((await changed({ threads: [{ ...story, reasoning_effort: "low", chat_model: "anthropic:haiku" }] })).slice(1)).toEqual([1, 1]);
});

test("the model chip shows the last effort it knew for the same character while it loads again, but not for another character or after a failure", async () => {
  serve(() => detail());
  const first = await chip(await chrome());
  expect(first.effort()).toBe("high");
  await first.unmount();
  serve(() => HOLD);
  const again = await chip(await chrome());
  expect(again.effort()).toBe("high");
  await again.unmount();
  const other = await chip(await chrome({ character: "bo" }));
  expect(other.effort()).toBeNull();
  await other.unmount();
  serve(() => detail());
  await (await chip(await chrome())).unmount();
  serve(() => { throw new Error("the settings are out of reach"); });
  const failed = await chip(await chrome());
  expect(failed.effort()).toBeNull();
});

test("a level fits a model that offers it, and any level fits one that takes its own, if only it offers some", async () => {
  const { useModelEffort } = await import("../../src/browser/chat/effort.tsx");
  const fits = async (levels: string[], custom: boolean) => {
    serve(() => detail({ setting_schema: [{ ...setting("reasoning_effort", "honored", levels), allow_custom: custom }] }));
    const hook = await renderHook((state: ChromeSnapshot) => useModelEffort(state, "anthropic:opus"), await chrome());
    await settle();
    expect(hook.current().known).toBe(true);
    return [...["low", "odd"].map((level) => hook.current().fits(level)), hook.current().usual];
  };
  expect([await fits(["low"], false), await fits(["low"], true), await fits([], true), await fits([], false)]).toEqual([[true, false, "high"], [true, true, "high"], [false, false, undefined], [false, false, undefined]]);
});
