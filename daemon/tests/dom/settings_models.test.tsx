import { describe, expect, spyOn, test } from "bun:test";

import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();

const settle = async () => { await acting(() => Bun.sleep(5)); };
const model = (qualified: string, extra: Record<string, unknown> = {}) => ({ name: qualified.slice(qualified.indexOf(":") + 1), qualified_name: qualified, sdk: "anthropic", model_id: qualified.slice(qualified.indexOf(":") + 1), source: "static", hidden: false, favorite: false, ...extra });
const LISTING = {
  models: { anthropic: [model("anthropic:opus"), model("anthropic:haiku")] }, active: "anthropic:opus", character_default: "anthropic:opus",
  roles: [{ role: "chat", model: "anthropic:opus", source: "character" }],
  include_hidden: false, favorites_only: false, favorite_count: 0, hidden_count: 0,
};
const info = (qualified: string, extra: Record<string, unknown> = {}) => ({
  name: qualified, qualified_name: qualified, category: "chat", provider_key: "anthropic", sdk: "anthropic", model_id: "claude-opus", api_key_env: "ANTHROPIC_API_KEY", base_url: null,
  max_context_tokens: 200000, max_output_tokens: 32000, temperature: 0.7, top_p: null, reasoning_budget_tokens: 1024, gemini_thinking_mode: null, max_tool_rounds: 50, reasoning_effort: "high",
  cache_ttl: "1h", cache_keepalive: null, cache_keepalive_pings: null, reasoning_replay: null, zai_clear_reasoning: null, supports_images: true, openrouter_routing: null, ...extra,
});
const setting = (key: string, kind: string, applicability: string, extra: Record<string, unknown> = {}) => ({ key, kind, applicability, suggestions: [], allow_custom: true, ...extra });
const detail = (extra: Record<string, unknown> = {}) => ({
  model: "anthropic:opus", provider: "anthropic", model_id: "claude-opus", effective_sampler: { temperature: 0.7, top_p: 0.9 }, saved_global: { top_p: 0.9 }, saved_character: { temperature: 0.7 },
  setting_schema: [setting("temperature", "number", "honored"), setting("top_p", "number", "ignored"), setting("stop", "string", "rejected"), setting("mode", "string", "always", { allow_custom: false }), setting("thinking", "json_object", "always")],
  scopes: { temperature: "character", top_p: "global" }, ...extra,
});
const changed = (key: string, extra: Record<string, unknown> = {}) => ({ changed: true, scope: "character", model: "anthropic:opus", provider: "anthropic", model_id: "claude-opus", key, value: 1, ...extra });

const effortOf = (name: string) => detail({ model: name, effective_sampler: name === "anthropic:opus" ? { reasoning_effort: "max" } : {}, setting_schema: [setting("reasoning_effort", "string", "honored", { suggestions: ["low", "max"], allow_custom: false })] });

function serve(overrides: Record<string, (args: Record<string, unknown>) => unknown> = {}) {
  app.answer((request) => {
    const name = String(request["name"]);
    const args = request["args"] as Record<string, unknown>;
    const own = overrides[name];
    if (own !== undefined) return own(args);
    if (name === "list_models") return LISTING;
    if (name === "model_info") return info(typeof args["name"] === "string" ? args["name"] : "anthropic:opus");
    if (name === "model_settings") return typeof args["name"] !== "string" || args["key"] !== undefined ? detail() : effortOf(args["name"]);
    return undefined;
  });
}

async function toastSpy() {
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); });
  return () => shown.mock.calls.map(([text, tone]) => [text, tone ?? "info"]);
}

async function page(extra: Record<string, unknown> = {}) {
  const { ModelsPage } = await import("../../src/browser/settings/Models.tsx");
  const threads = [{ id: "story", created_at: "2026-11-01T00:00:00Z", current: true, chat_model: "anthropic:haiku" }, { id: "side", created_at: "2026-11-01T00:00:00Z", current: false }];
  const view = await mount(<ModelsPage state={{ ...app.state().workspace.getSnapshot(), character: "ada", thread: "story", threads, ...extra }} />);
  await settle();
  return view;
}

const section = (root: ParentNode, title: string) => [...root.querySelectorAll(".settings-section")].find((item) => item.querySelector("h2")?.textContent === title);
const choices = (root: ParentNode | undefined) => [...root?.querySelectorAll(".setting-row") ?? []].map((item) => [item.querySelector(".setting-label")?.textContent, item.querySelector(".select-button")?.textContent, item.querySelector(".setting-description")?.textContent ?? null]);
const named = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);
const settingRow = (root: ParentNode, label: string) => {
  const found = [...root.querySelectorAll(".setting-row")].find((item) => item.querySelector(".setting-label")?.textContent === label);
  if (found === undefined) throw new Error(`no setting ${label}`);
  return found;
};

describe("the models page", () => {
  test("needs a character, then shows the model and effort each part uses and where that choice comes from", async () => {
    serve();
    const none = await page({ character: null });
    expect([none.host.querySelector(".settings-description")?.textContent, none.host.querySelectorAll(".character-choices button").length]).toEqual(["Choose a character", app.state().workspace.getSnapshot().characters.length]);
    const choice = none.host.querySelector<HTMLButtonElement>(".character-choices button");
    expect([choice?.disabled, choice?.querySelector<HTMLElement>(".avatar")?.style.width]).toEqual([false, "24px"]);
    const away = await page({ character: null, status: "reconnecting" });
    expect(away.host.querySelector<HTMLButtonElement>(".character-choices button")?.disabled).toBe(true);
    const view = await page();
    expect(view.host.querySelector(":scope > .settings-description")?.textContent).toBe("Model selection for ada. Changes apply on the next response.");
    expect(choices(section(view.host, "Chat"))).toEqual([["ada’s default", "anthropic:opus · max", "Character default (ada)"], ["This thread", "anthropic:haiku", "Thread override (story)"]]);
    expect([...view.host.querySelectorAll(".settings-section h2")].map((title) => title.textContent)).toEqual(["Chat", "Model details", "Settings for opus"]);
    const plain = await page({ thread: "side" });
    expect(choices(section(plain.host, "Chat"))[1]).toEqual(["This thread", "Not set", "Uses ada’s default"]);
    const set = await page({ threads: [{ id: "story", created_at: "2026-11-01T00:00:00Z", current: true, chat_model: "anthropic:haiku", reasoning_effort: "low" }, { id: "side", created_at: "2026-11-01T00:00:00Z", current: false, reasoning_effort: "low" }] });
    expect(choices(section(set.host, "Chat"))[1]?.[1]).toBe("anthropic:haiku · low");
    const effortOnly = await page({ thread: "side", threads: [{ id: "side", created_at: "2026-11-01T00:00:00Z", current: true, reasoning_effort: "low" }] });
    expect(choices(section(effortOnly.host, "Chat"))[1]?.[1]).toBe("low");
    serve({ list_models: () => ({ ...LISTING, active: "anthropic:haiku", roles: [{ role: "chat", model: "anthropic:haiku", source: "thread story" }] }) });
    const overridden = await page();
    expect(choices(section(overridden.host, "Chat"))[0], "the default is the character's own, whatever the open thread uses").toEqual(["ada’s default", "anthropic:opus · max", "Character default (ada)"]);
    const threadless = await page({ thread: null });
    expect(choices(section(threadless.host, "Chat")).length).toBe(1);
  });

  test("a thread in a project has a row for the project's model, and a thread without one of its own says it has the project's", async () => {
    serve();
    const club = { id: "club", name: "Album club", files: [], chat_model: "anthropic:haiku", reasoning_effort: "low", created_at: "2026-11-01T00:00:00Z", created_by: "user", history: [] };
    const threads = [{ id: "story", created_at: "2026-11-01T00:00:00Z", current: true, project: "club" }];
    const view = await page({ threads, projects: [club] });
    expect(choices(section(view.host, "Chat")).slice(1)).toEqual([["Project Album club", "anthropic:haiku · low", "Project override (Album club)"], ["This thread", "Not set", "Inherited from project (Album club)"]]);
    await click(settingRow(view.host, "Project Album club").querySelector("button"));
    expect(document.querySelector("dialog h2")?.textContent).toBe("Model for project Album club");
    await click(button(document.querySelector("dialog") ?? document, "Close"));
    await click(settingRow(view.host, "This thread").querySelector("button"));
    expect(document.querySelector("dialog h2")?.textContent).toBe("Model for this thread");
    await click(button(document.querySelector("dialog") ?? document, "Close"));
    const { chat_model: _model, reasoning_effort: _effort, ...bare } = club;
    const unset = await page({ threads, projects: [bare] });
    expect(choices(section(unset.host, "Chat")).slice(1)).toEqual([["Project Album club", "Not set", "Uses ada’s default"], ["This thread", "Not set", "Uses ada’s default"]]);
    const archived = await page({ threads, projects: [{ ...club, archived: "2026-11-02T00:00:00Z" }] });
    expect(choices(section(archived.host, "Chat")).map(([label]) => label)).toEqual(["ada’s default", "This thread"]);
  });

  test("model details follow the chat, or any model, and only the chat has settings", async () => {
    serve({ model_info: (args) => args["name"] === "anthropic:haiku" ? info("anthropic:haiku", { supports_images: false, base_url: "https://proxy.example", top_p: 0.9 }) : info("anthropic:opus") });
    const before = app.socket().sent.length;
    const view = await page();
    const details = section(view.host, "Model details");
    const facts = () => [details?.querySelector(".setting-label")?.textContent, ...[...details?.querySelectorAll(".kv-row") ?? []].map((item) => [item.querySelector("dt")?.textContent, item.querySelector("dd")?.textContent, item.querySelector("dd")?.className].join("|"))];
    expect(facts()).toEqual([
      "anthropic:opus", "Provider|anthropic|", "Model ID|claude-opus|mono", "SDK|anthropic|", `Context window|${(200000).toLocaleString()}|`, `Max output|${(32000).toLocaleString()}|`,
      "Temperature|0.7|", "Reasoning effort|high|", "Thinking budget|1024|", "Images|Supported|", "Prompt cache TTL|1h|", "Tool rounds|50|", "API key variable|ANTHROPIC_API_KEY|mono",
    ]);
    expect(details?.querySelector(".setting-label")?.className).toBe("setting-label mono");
    const select = view.host.querySelector<HTMLSelectElement>("select[aria-label='Show details for']");
    expect([...select?.querySelectorAll("option") ?? []].map((option) => [option.getAttribute("value"), option.textContent, option.parentElement?.tagName])).toEqual([
      ["character", "Chat", "SELECT"], ["model:anthropic:haiku", "anthropic:haiku", "OPTGROUP"], ["model:anthropic:opus", "anthropic:opus", "OPTGROUP"],
    ]);
    expect(select?.querySelector("optgroup")?.getAttribute("label")).toBe("Any model");
    const values = [select?.value];
    await type(select, "model:anthropic:haiku");
    await settle();
    values.push(select?.value);
    expect(facts().filter((fact) => fact?.startsWith("Images") === true || fact?.startsWith("Base URL") === true || fact?.startsWith("Top P") === true)).toEqual(["Top P|0.9|", "Images|Not supported|", "Base URL|https://proxy.example|mono"]);
    expect([facts()[0], section(view.host, "Model settings") === undefined, view.host.querySelector("[aria-label='Save settings for']") === null]).toEqual(["anthropic:haiku", true, true]);
    await type(select, "character");
    await settle();
    values.push(select?.value);
    expect(values).toEqual(["character", "model:anthropic:haiku", "character"]);
    expect(named(before, "model_info"), "details are read again once the model list arrives").toEqual([{}, {}, { name: "anthropic:haiku" }, {}]);
    expect(named(before, "model_settings").filter((args) => (args as { name?: string }).name === undefined)).toEqual([{}, {}]);
    expect(named(before, "tools"), "the page no longer asks which sub-agents there are").toEqual([]);
  });

  test("says while model details load or why they could not be read", async () => {
    serve({ model_info: () => HOLD, model_settings: () => HOLD });
    const waiting = await page();
    expect([section(waiting.host, "Model details")?.querySelector("[aria-label='Loading model details']") !== null, section(waiting.host, "Model settings")?.querySelector("[aria-label='Loading model settings']") !== null]).toEqual([true, true]);
    serve({ model_info: () => { throw new Error("unknown model"); }, model_settings: () => { throw new Error("no settings"); } });
    const failing = await page();
    expect([section(failing.host, "Model details")?.querySelector("[role=alert]")?.textContent, section(failing.host, "Model details")?.querySelector("[role=status]") === null, section(failing.host, "Model settings")?.querySelector("[role=alert]")?.textContent, section(failing.host, "Model settings")?.querySelector("[role=status]") === null]).toEqual(["unknown model", true, "no settings", true]);
    serve({ model_settings: () => ({ overview: true, character: "ada", roles: [] }) });
    const overview = await page();
    expect(section(overview.host, "Model settings")?.querySelector("[aria-label='Loading model settings']") !== null, "an overview is not a model's settings").toBe(true);
  });

  test("model settings are saved for the character or everyone, reset, and say where a value is set", async () => {
    const toasts = await toastSpy();
    let saving: (args: Record<string, unknown>) => unknown = () => HOLD;
    let settings = detail();
    serve({ set_model_setting: (args) => saving(args), model_settings: (args) => args["key"] === undefined ? settings : detail({ saved_global: { temperature: 0.8 } }) });
    const view = await page();
    const panel = section(view.host, "Settings for opus");
    expect(panel?.querySelector(".settings-section-head .settings-description")?.textContent).toBe("Settings supported by this model’s provider. Empty fields inherit the configured default.");
    const scope = () => [...view.host.querySelectorAll("[aria-label='Save settings for'] [role=radio]")].map((radio) => [radio.textContent, radio.getAttribute("aria-checked")]);
    expect(scope()).toEqual([["ada", "true"], ["All characters", "false"]]);
    const labels = () => [...panel?.querySelectorAll(".rows > .setting-row") ?? []].map((item) => [item.querySelector(".setting-label")?.textContent, item.querySelector(".setting-description")?.textContent, [...item.querySelectorAll(".setting-control > button")].map((action) => action.textContent)]);
    expect(labels(), "Top P, which this provider ignores, is left out while nothing is saved for it").toEqual([["Temperature", "Current value: 0.7", ["Save", "Reset", ""]], ["Thinking", "Current value: —", ["Save", ""]]]);
    const temperature = settingRow(view.host, "Temperature");
    const field = temperature.querySelector<HTMLInputElement>("input[aria-label=Temperature]");
    expect([field?.value, button(temperature, "Save").disabled, button(temperature, "Where is Temperature set?").tagName]).toEqual(["0.7", true, "BUTTON"]);
    await type(field, "0.5");
    expect(button(temperature, "Save").disabled).toBe(false);
    const before = app.socket().sent.length;
    await click(button(temperature, "Save"));
    expect([button(temperature, "Save").disabled, button(temperature, "Reset").disabled]).toEqual([true, true]);
    settings = detail({ saved_character: { temperature: 0.55 } });
    const held = app.sent(before).find((request) => request["name"] === "set_model_setting");
    app.socket().receive({ type: "command_output", rid: held?.["rid"], name: "set_model_setting", data: changed("temperature") });
    app.socket().receive({ type: "request_finished", rid: held?.["rid"], outcome: "completed" });
    await settle();
    expect([button(temperature, "Reset").disabled, named(before, "model_settings")]).toEqual([false, [{}]]);
    expect(button(temperature, "Save").disabled, "the field takes the value the daemon kept").toBe(true);
    settings = detail();
    saving = (args) => args["value"] === null ? changed("temperature", { warning: "temperature is ignored by this model" }) : changed(String(args["key"]));
    await click(button(temperature, "Reset"));
    await settle();
    saving = () => { throw new Error("read-only config"); };
    await type(settingRow(view.host, "Temperature").querySelector("input[aria-label=Temperature]"), "0.6");
    await click(button(settingRow(view.host, "Temperature"), "Save"));
    await settle();
    expect(named(before, "set_model_setting")).toEqual([
      { key: "temperature", scope: "character", value: 0.5, name: "anthropic:opus" }, { key: "temperature", scope: "character", value: null, name: "anthropic:opus" }, { key: "temperature", scope: "character", value: 0.6, name: "anthropic:opus" },
    ]);
    expect(toasts()).toEqual([["Temperature saved", "info"], ["temperature is ignored by this model", "error"], ["read-only config", "error"]]);
    await click(button(settingRow(view.host, "Temperature"), "Where is Temperature set?"));
    await settle();
    expect(settingRow(view.host, "Temperature").querySelector(".setting-description")?.textContent).toBe("Character override: 0.7; global override: 0.8; effective: 0.7; source: character");
    await click(button(view.host, "All characters"));
    expect(labels().find(([label]) => label === "Top P"), "saved for everyone, it shows so it can be reset").toEqual(["Top P", "Ignored by this provider. Reset to clear.", ["Save", "Reset", ""]]);
    await click(button(settingRow(view.host, "Top P"), "Where is Top P set?"));
    await settle();
    expect(settingRow(view.host, "Top P").querySelector(".setting-description")?.textContent).toBe("Not set for character; not set globally; effective: 0.9; source: global");
    expect(named(before, "model_settings").slice(-2)).toEqual([{ key: "temperature", name: "anthropic:opus" }, { key: "top_p", name: "anthropic:opus" }]);
    settings = detail({ saved_character: null, saved_global: null, scopes: {} });
    serve({ model_settings: (args) => args["key"] === undefined ? settings : detail({ saved_character: null, saved_global: null, scopes: { thinking: null } }) });
    const bare = await page();
    await click(button(settingRow(bare.host, "Thinking"), "Where is Thinking set?"));
    await settle();
    expect(settingRow(bare.host, "Thinking").querySelector(".setting-description")?.textContent).toBe("Not set for character; not set globally; effective: —");
    serve({ model_settings: (args) => args["key"] === undefined ? settings : { overview: true, character: "ada", roles: [] } });
    const odd = await page();
    await click(button(settingRow(odd.host, "Temperature"), "Where is Temperature set?"));
    await settle();
    expect([settingRow(odd.host, "Temperature").querySelector(".setting-description")?.textContent, toasts().length], "an overview leaves the note alone").toEqual(["Current value: 0.7", 3]);
  });

  test("settings for everyone show the shared values, and going back to the character saves for the character", async () => {
    serve({ set_model_setting: (args) => changed(String(args["key"])) });
    const view = await page();
    await click(button(view.host, "All characters"));
    const panel = () => section(view.host, "Settings for opus");
    expect([...view.host.querySelectorAll("[aria-label='Save settings for'] [role=radio]")].map((radio) => radio.getAttribute("aria-checked"))).toEqual(["false", "true"]);
    const shown = () => [...panel()?.querySelectorAll(".rows > .setting-row") ?? []].map((item) => [item.querySelector<HTMLInputElement>("input, textarea")?.value, [...item.querySelectorAll(".setting-control > button")].map((action) => action.textContent).join(",")]);
    expect(shown()).toEqual([["", "Save,"], ["0.9", "Save,Reset,"], ["", "Save,"]]);
    const before = app.socket().sent.length;
    await type(settingRow(view.host, "Thinking").querySelector("textarea"), "{\"type\":\"enabled\"}");
    await click(button(settingRow(view.host, "Thinking"), "Save"));
    await settle();
    await click(button(view.host, "ada"));
    await type(settingRow(view.host, "Temperature").querySelector("input"), "0.2");
    await click(button(settingRow(view.host, "Temperature"), "Save"));
    await settle();
    await click(button(settingRow(view.host, "Temperature"), "Where is Temperature set?"));
    await settle();
    expect(named(before, "set_model_setting")).toEqual([
      { key: "thinking", scope: "global", value: { type: "enabled" }, name: "anthropic:opus" }, { key: "temperature", scope: "character", value: 0.2, name: "anthropic:opus" },
    ]);
    expect(named(before, "model_settings").at(-1)).toEqual({ key: "temperature", name: "anthropic:opus" });
  });

  test("the default model and its effort are changed together in the picker, and the page then shows both", async () => {
    const toasts = await toastSpy();
    let listing = LISTING;
    let saved: string | undefined;
    serve({
      list_models: () => listing, switch_model: () => { saved = "low"; return { target: "current", active: "anthropic:haiku" }; },
      model_settings: (args) => args["name"] === "anthropic:haiku" ? { ...effortOf("anthropic:haiku"), effective_sampler: { reasoning_effort: saved } } : typeof args["name"] === "string" ? effortOf(args["name"]) : detail(),
    });
    const view = await page({ threads: [{ id: "story", created_at: "2026-11-01T00:00:00Z", current: true }] });
    const row = () => section(view.host, "Chat")?.querySelector(".select-button") ?? null;
    await click(row());
    await settle();
    const dialog = () => view.host.querySelector("dialog");
    expect([dialog()?.querySelector("h2")?.textContent, dialog()?.querySelector("[aria-label='Apply to']") === null, dialog()?.querySelector("[role=option][aria-selected=true]")?.textContent, dialog()?.querySelector("[role=radio][aria-checked=true]")?.textContent]).toEqual(["Model for ada’s default", true, "anthropic:opus", "max"]);
    await click([...dialog()?.querySelectorAll("[role=option]") ?? []].find((option) => option.textContent?.startsWith("anthropic:haiku")));
    await settle();
    await click([...dialog()?.querySelectorAll("[role=radio]") ?? []].find((level) => level.textContent === "low"));
    listing = { ...LISTING, active: "anthropic:haiku", character_default: "anthropic:haiku" };
    const before = app.socket().sent.length;
    await click(button(view.host.querySelector("dialog footer") ?? view.host, "Save"));
    await settle();
    expect([dialog(), app.state().workspace.getSnapshot().config]).toMatchObject([null, { active_model: "anthropic:haiku" }]);
    expect(named(before, "switch_model")).toEqual([{ name: "anthropic:haiku", include_hidden: true, effort: "low" }]);
    expect(named(before, "model_info").length, "the details follow the new listing").toBe(1);
    expect([row()?.textContent, toasts()]).toEqual(["anthropic:haiku · low", [["ada’s default now uses haiku · low", "info"]]]);
  });

  test("effort has no setting of its own, as it goes with the model", async () => {
    serve({ model_settings: (args) => typeof args["name"] === "string" ? effortOf(args["name"]) : detail({ setting_schema: [setting("temperature", "number", "honored"), setting("reasoning_effort", "string", "honored", { suggestions: ["low"] })] }) });
    const view = await page();
    expect([...section(view.host, "Settings for opus")?.querySelectorAll(".setting-label") ?? []].map((label) => label.textContent)).toEqual(["Temperature"]);
  });

  test("the details picker always shows the details being shown, even when the page is drawn again", async () => {
    serve();
    const { ModelsPage } = await import("../../src/browser/settings/Models.tsx");
    const view = await page();
    const select = () => view.host.querySelector<HTMLSelectElement>("select[aria-label='Show details for']");
    await type(select(), "model:anthropic:haiku");
    await settle();
    const shown = select();
    if (shown !== null) shown.value = "character";
    await view.update(<ModelsPage state={{ ...app.state().workspace.getSnapshot(), character: "ada", thread: "story", threads: [] }} />);
    await settle();
    expect(select()?.value).toBe("model:anthropic:haiku");
  });

  test("coming back to the chat's details starts its settings saving for this character again, after any model was looked at", async () => {
    serve();
    const view = await page();
    const scopes = () => [...view.host.querySelectorAll("[aria-label='Save settings for'] [role=radio]")].map((radio) => radio.getAttribute("aria-checked"));
    const seen = [scopes()];
    await click(button(view.host, "All characters"));
    seen.push(scopes());
    for (const part of ["model:anthropic:haiku", "character"]) {
      await type(view.host.querySelector("select[aria-label='Show details for']"), part);
      await settle();
      seen.push(scopes());
    }
    expect(seen).toEqual([["true", "false"], ["false", "true"], [], ["true", "false"]]);
  });
});
