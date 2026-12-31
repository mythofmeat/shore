import { afterEach, expect, spyOn, test } from "bun:test";

import type { ModelListing, ModelSummary, ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import type { ModelChoice, ModelTarget } from "../../src/browser/chat/models.tsx";
import { configAt } from "../../src/browser/settings_forms.ts";
import { HOLD, useApp } from "./app.ts";
import { LISTING, replace } from "./daemon.ts";
import { acting, button, click, mount, renderHook, type } from "./dom.ts";

const app = useApp();
const settle = async () => { await acting(() => Bun.sleep(5)); };

const model = (qualified: string, extra: Partial<ModelSummary> = {}): ModelSummary => {
  const id = qualified.slice(qualified.indexOf(":") + 1);
  return { name: id, qualified_name: qualified, sdk: qualified.slice(0, qualified.indexOf(":")), model_id: id, source: "static", hidden: false, favorite: false, ...extra };
};
const OPUS = model("anthropic:opus", { name: "Claude Opus" });
const HAIKU = model("anthropic:haiku", { favorite: true });
const GPT = model("openai:gpt");
const listing = (active: string | null, models: ModelSummary[] = [OPUS, HAIKU, GPT]): ModelListing => ({
  models: { anthropic: models.filter((item) => item.sdk === "anthropic"), openai: models.filter((item) => item.sdk === "openai") }, active, roles: [], include_hidden: false, favorites_only: false, favorite_count: 0, hidden_count: 0,
});

const STORY: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", current: true };
const SIDE: ThreadView = { id: "side", created_at: "2026-11-02T00:00:00Z", current: false, chat_model: "openai:gpt" };
const SAVED = { switch_model: { target: "current", active: "openai:gpt" }, reset_model: { target: "thread", active: null, reset_to: "default" }, thread_model: LISTING };
const CHANGES = ["thread_model", "switch_model", "reset_model"];

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [STORY, SIDE], opening: null, ...over };
}

const held: Record<string, unknown>[] = [];
afterEach(() => { held.length = 0; });

const nameIn = (args: Record<string, unknown>) => typeof args["name"] === "string" ? args["name"] : undefined;
const LEVELS: Record<string, string[]> = { "anthropic:opus": ["low", "high", "max"], "anthropic:haiku": ["low", "medium"] };
const USUAL: Record<string, string> = { "anthropic:opus": "high" };
const settings = (name: string, over: Record<string, unknown> = {}) => ({
  model: name, provider: name.slice(0, name.indexOf(":")), model_id: name.slice(name.indexOf(":") + 1), effective_sampler: { reasoning_effort: USUAL[name] }, saved_global: null, saved_character: null, scopes: {},
  setting_schema: [{ key: "reasoning_effort", kind: "string", applicability: "honored", suggestions: LEVELS[name] ?? [], allow_custom: false }], ...over,
});

function serve(answers: Record<string, (args: Record<string, unknown>) => unknown>) {
  const known: typeof answers = { model_settings: (args) => settings(nameIn(args) ?? "anthropic:opus"), ...answers };
  app.answer((request) => {
    const answer = known[String(request["name"])]?.(request["args"] as Record<string, unknown>);
    if (answer === HOLD) held.push(request);
    return answer;
  });
}

async function toastSpy() {
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); });
  return () => shown.mock.calls.map(([text, tone]) => [text, tone ?? "info"]);
}

const named = (since: number, names: string[]) => app.sent(since).filter((request) => names.includes(String(request["name"]))).map((request) => [request["name"], request["args"]]);

async function reply(name: string, data: unknown, which = 0) {
  const request = held.filter((item) => item["name"] === name)[which];
  if (request === undefined) throw new Error(`nothing held for ${name}`);
  held.splice(held.indexOf(request), 1);
  await acting(async () => {
    app.socket().receive({ type: "command_output", rid: request["rid"], name, data });
    app.socket().receive({ type: "request_finished", rid: request["rid"], outcome: "completed" });
    await Bun.sleep(5);
  });
}

const dialogs = () => [...document.body.querySelectorAll("dialog")].map((dialog) => dialog.querySelector("h2")?.textContent);
const option = (root: ParentNode, name: string) => [...root.querySelectorAll<HTMLButtonElement>("[role=option]")].find((item) => item.querySelector(".picker-name")?.textContent === name);
const options = (root: ParentNode) => [...root.querySelectorAll<HTMLButtonElement>(".picker-list button.picker-item")].map((item) => [item.textContent, item.disabled]);
const marked = (root: ParentNode) => [...root.querySelectorAll("[role=option][aria-selected=true] .picker-name")].map((name) => name.textContent);
const inherit = (root: ParentNode) => root.querySelector<HTMLButtonElement>(".picker-list > .picker-row:first-child > .picker-item");
const levels = (root: ParentNode) => [...root.querySelectorAll("[role=radiogroup][aria-label='Reasoning effort'] [role=radio]")].map((item) => `${item.textContent}${item.getAttribute("aria-checked") === "true" ? "*" : ""}`);
const level = (root: ParentNode, name: string) => [...root.querySelectorAll<HTMLButtonElement>("[role=radiogroup][aria-label='Reasoning effort'] [role=radio]")].find((item) => item.textContent === name);
const save = async (root: ParentNode, action = "Save") => { await click(button(root, action)); await settle(); };
const rows = (root: ParentNode) => [...root.querySelectorAll(".picker-row")].filter((row) => row.querySelector(".icon-button") !== null).map((row) => {
  const star = row.querySelector(".icon-button");
  return [row.className, row.querySelector("[role=option]")?.getAttribute("aria-selected"), row.querySelector(".picker-name")?.textContent, row.querySelector(".picker-detail")?.textContent ?? null,
    row.querySelector(".muted-tag")?.textContent ?? null, row.querySelector(".picker-check")?.getAttribute("width") ?? null, star?.getAttribute("aria-label"), star?.className];
});
const empty = (root: ParentNode) => root.querySelector(".picker-empty")?.textContent ?? null;
const alert = (root: ParentNode) => root.querySelector("[role=alert]")?.textContent ?? null;
const checkbox = (root: ParentNode, label: string) => [...root.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].find((item) => item.closest("label")?.textContent === label);

async function chip(state: ChromeSnapshot) {
  const { ModelChip } = await import("../../src/browser/chat/models.tsx");
  const view = await mount(<ModelChip state={state} />);
  await settle();
  const shown = () => {
    const found = view.host.querySelector<HTMLButtonElement>(".model-chip");
    return [found?.className, found?.getAttribute("aria-label"), found?.textContent, found?.disabled, found?.querySelector("svg")?.getAttribute("width") ?? null, found?.querySelector(".chip-spinner") !== null];
  };
  return { ...view, shown };
}

test("a model's short name leaves out its provider, no name reads as no model, and favorites come first in a listing", async () => {
  const { flattenModels, shortModel } = await import("../../src/browser/chat/models.tsx");
  expect([shortModel("anthropic:opus"), shortModel(":opus"), shortModel("opus"), shortModel(null), shortModel(undefined), shortModel("")]).toEqual(["opus", "opus", "opus", "No model", "No model", "No model"]);
  expect(flattenModels(listing(null, [GPT, OPUS, HAIKU, model("openai:mini", { favorite: true })])).map((item) => item.qualified_name)).toEqual(["anthropic:haiku", "openai:mini", "anthropic:opus", "openai:gpt"]);
  expect(flattenModels(undefined)).toEqual([]);
});

test("the chat's model chip waits for the daemon, then asks for the shown models and names the active one, and shows it at once when it comes back", async () => {
  serve({ list_models: () => listing("anthropic:opus") });
  const since = app.socket().sent.length;
  const offline = await chip(await chrome({ character: "cy", status: "reconnecting" }));
  expect([offline.shown(), named(since, ["list_models"])]).toEqual([["model-chip ", "Chat model: unknown. Choose a model", "…", true, "14", false], []]);
  await offline.unmount();
  const nobody = await chip(await chrome({ character: null }));
  expect(named(since, ["list_models"])).toEqual([]);
  await nobody.unmount();

  const view = await chip(await chrome());
  expect([view.shown(), named(since, ["list_models"])]).toEqual([["model-chip ", "Chat model: anthropic:opus, high. Choose a model", "opushigh", false, "14", false], [["list_models", { include_hidden: false }]]]);
  await view.unmount();

  app.answer(() => HOLD);
  const back = await chip(await chrome());
  expect(back.shown()).toEqual(["model-chip ", "Chat model: anthropic:opus, high. Choose a model", "opushigh", false, "14", false]);
  await back.unmount();
  const other = await chip(await chrome({ character: "bo" }));
  expect(other.shown()[2], "another character's model isn't shown for this one").toBe("…");
});

test("the chip opens the picker when clicked or asked for by name, defaulting to this thread, and the picker closes", async () => {
  serve({ list_models: () => listing("anthropic:opus") });
  const { openConversationDialog } = await import("../../src/browser/app/intents.ts");
  const scopes = () => [...document.body.querySelectorAll("[role=radiogroup][aria-label='Apply to'] [role=radio]")].map((item) => [item.textContent, item.getAttribute("aria-checked")]);
  const view = await chip(await chrome());
  await acting(() => { openConversationDialog("take"); });
  expect(dialogs()).toEqual([]);
  await acting(() => { openConversationDialog("model"); });
  await settle();
  expect([dialogs(), scopes()]).toEqual([["Choose a model"], [["This thread", "true"], ["ada’s default", "false"]]]);
  await click(button(document.body, "ada’s default"));
  expect(scopes()).toEqual([["This thread", "false"], ["ada’s default", "true"]]);
  await click(button(document.body, "Close"));
  expect(dialogs()).toEqual([]);
  await view.unmount();

  const own = await chip(await chrome({ thread: "side" }));
  await click(own.host.querySelector(".model-chip"));
  await settle();
  expect([dialogs(), scopes()]).toEqual([["Choose a model"], [["This thread", "true"], ["ada’s default", "false"]]]);
  await click(button(document.body, "ada’s default"));
  expect(scopes()).toEqual([["This thread", "false"], ["ada’s default", "true"]]);
});

test("the picker asked for from the palette opens once, and not again in the next thread", async () => {
  serve({ list_models: () => listing("anthropic:opus") });
  const { openConversationDialog } = await import("../../src/browser/app/intents.ts");
  const view = await chip(await chrome());
  await acting(() => { openConversationDialog("model"); });
  await settle();
  expect(dialogs()).toEqual(["Choose a model"]);
  await click(button(document.body, "Close"));
  await view.unmount();
  await chip(await chrome({ thread: "side" }));
  expect(dialogs()).toEqual([]);
});

test("a model and effort chosen from the chip show as saving until they are saved together, then the threads, models and effort are fetched again and the chip names what the daemon now uses", async () => {
  const toasts = await toastSpy();
  let active = "openai:gpt";
  serve({ list_models: () => listing(active), model_settings: (args) => settings(nameIn(args) ?? active, args["name"] === undefined && active === "anthropic:opus" ? { effective_sampler: { reasoning_effort: "max" } } : {}), thread_model: () => HOLD });
  const view = await chip(await chrome());
  expect(view.shown().slice(0, 3), "a model without effort levels is named alone").toEqual(["model-chip ", "Chat model: openai:gpt. Choose a model", "gpt"]);
  const beside = await chip(await chrome({ thread: "side" }));
  await click(view.host.querySelector(".model-chip"));
  await settle();
  await click(option(document.body, "anthropic:opus"));
  await settle();
  expect([dialogs(), levels(document.body)], "choosing a model leaves the picker open to choose its effort").toEqual([["Choose a model"], ["low", "high*", "max"]]);
  await click(level(document.body, "max"));
  const since = app.socket().sent.length;
  await save(document.body);
  expect(dialogs()).toEqual([]);
  expect(view.shown()).toEqual(["model-chip pending", "Chat model: anthropic:opus, max, saving. Choose a model", "opusmax", false, null, true]);
  expect(beside.shown()[0], "another thread's chip isn't saving").toBe("model-chip ");
  active = "anthropic:opus";
  await reply("thread_model", SAVED.thread_model);
  await settle();
  expect(view.shown()).toEqual(["model-chip ", "Chat model: anthropic:opus, max. Choose a model", "opusmax", false, "14", false]);
  expect(app.sent(since).filter((request) => request["type"] === "command").map((request) => [request["name"], request["args"]])).toEqual([
    ["thread_model", { name: "story", model: "anthropic:opus", include_hidden: true, effort: "max" }], ["list_threads", {}], ["list_models", { include_hidden: false }], ["model_settings", {}],
  ]);
  expect([configAt(app.state().workspace.getSnapshot().config, "active_model"), toasts()]).toEqual(["anthropic:opus", [["This thread now uses opus · max", "info"]]]);
});

test("only the newest of two quick choices ends the chip's saving, and a choice that fails says why and stops saving", async () => {
  const toasts = await toastSpy();
  serve({ list_models: () => listing("anthropic:opus"), thread_model: () => HOLD });
  const view = await chip(await chrome());
  const pick = async (name: string) => {
    await click(view.host.querySelector(".model-chip"));
    await settle();
    await click(option(document.body, name));
    await settle();
    await save(document.body);
  };
  await pick("openai:gpt");
  await pick("anthropic:haiku");
  await reply("thread_model", SAVED.thread_model);
  await settle();
  expect(view.shown().slice(0, 3)).toEqual(["model-chip pending", "Chat model: anthropic:haiku, saving. Choose a model", "haiku"]);
  await reply("thread_model", SAVED.thread_model);
  await settle();
  expect(view.shown()[0]).toBe("model-chip ");

  serve({ list_models: () => listing("anthropic:opus"), thread_model: () => { throw new Error("no such model"); } });
  await pick("openai:gpt");
  await settle();
  expect(view.shown().slice(0, 3)).toEqual(["model-chip ", "Chat model: anthropic:opus, high. Choose a model", "opushigh"]);
  expect(toasts().at(-1)).toEqual(["no such model", "error"]);
});

test("the store of models being saved tells whoever is listening about each choice and its end, until they leave", async () => {
  serve({ list_models: () => listing("anthropic:opus"), thread_model: () => HOLD });
  const { pendingModels } = await import("../../src/browser/chat/models.tsx");
  const heard: (string | null | undefined)[] = [];
  const leave = pendingModels.subscribe(() => { heard.push(pendingModels.getSnapshot()?.model); });
  const view = await chip(await chrome());
  const pick = async (name: string) => {
    await click(view.host.querySelector(".model-chip"));
    await settle();
    await click(option(document.body, name));
    await settle();
    await save(document.body);
  };
  await pick("openai:gpt");
  await reply("thread_model", SAVED.thread_model);
  await settle();
  expect(heard).toEqual(["openai:gpt", undefined]);
  leave();
  await pick("anthropic:haiku");
  await reply("thread_model", SAVED.thread_model);
  await settle();
  expect([heard, pendingModels.getSnapshot()]).toEqual([["openai:gpt", undefined], null]);
});

test("a chip that is gone is no longer told about a model being saved", async () => {
  serve({ list_models: () => listing("anthropic:opus") });
  const { pendingModels } = await import("../../src/browser/chat/models.tsx");
  const subscribe = pendingModels.subscribe;
  let told = 0;
  replace(app.restores, pendingModels, "subscribe", (listener: () => void) => subscribe(() => { told += 1; listener(); }));
  app.restores.push(() => { pendingModels.set(null); });
  const view = await chip(await chrome());
  await acting(() => { pendingModels.set({ character: "ada", thread: "story", model: "openai:gpt", effort: null, attempt: 0 }); });
  expect([view.shown()[0], told > 0]).toEqual(["model-chip pending", true]);
  await view.unmount();
  const before = told;
  await acting(() => { pendingModels.set(null); });
  expect(told).toBe(before);
});

test("the picker marks the model the thread uses, says which one it would inherit, names each model's details, and finds models by either name", async () => {
  serve({ list_models: () => ({ ...listing("anthropic:opus", [OPUS, HAIKU, GPT, model("openai:old", { hidden: true })]), character_default: "openai:gpt" }) });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const since = app.socket().sent.length;
  const view = await mount(<ModelPicker state={await chrome({ threads: [{ ...STORY, chat_model: "anthropic:opus" }, SIDE] })} close={() => {}} />);
  await settle();
  expect(named(since, ["list_threads"]), "what the threads use is asked for again").toEqual([["list_threads", {}]]);
  expect([view.host.querySelector(".picker-search svg")?.getAttribute("width"), alert(view.host), inherit(view.host)?.textContent, inherit(view.host)?.getAttribute("aria-selected")]).toEqual(["16", null, "Use ada’s defaultgpt", "false"]);
  expect(rows(view.host)).toEqual([
    ["picker-row ", "false", "anthropic:haiku", null, null, null, "Remove anthropic:haiku from favorites", "icon-button favorite"],
    ["picker-row on", "true", "anthropic:opus", "Claude Opus", null, "16", "Add anthropic:opus to favorites", "icon-button "],
    ["picker-row ", "false", "openai:gpt", null, null, null, "Add openai:gpt to favorites", "icon-button "],
    ["picker-row ", "false", "openai:old", null, "hidden", null, "Add openai:old to favorites", "icon-button "],
  ]);
  const tabStops = () => [...view.host.querySelectorAll<HTMLElement>(".picker-list button")].filter((item) => item.tabIndex !== -1).map((item) => [item.getAttribute("aria-label"), item.tabIndex]);
  const first = () => view.host.querySelector(".picker-list > .picker-row");
  expect([tabStops(), first()?.className], "Tab passes the models by, stopping once").toEqual([[["Add anthropic:opus to favorites", 0]], "picker-row "]);
  const search = view.host.querySelector("input[type=search]");
  await type(search, "claude");
  expect([rows(view.host).map((row) => row[2]), options(view.host).length, empty(view.host)]).toEqual([["anthropic:opus"], 1, null]);
  await type(search, " ANTHROPIC ");
  expect(rows(view.host).map((row) => row[2])).toEqual(["anthropic:haiku", "anthropic:opus"]);
  await type(search, "nothing like it");
  expect([rows(view.host), empty(view.host), button(view.host, "Save").disabled]).toEqual([[], "No models match.", true]);
  await type(search, "");
  await click(inherit(view.host));
  expect([marked(view.host), view.host.querySelector(".picker-check")?.closest(".picker-row") === first(), first()?.className, tabStops()]).toEqual([["Use ada’s default"], true, "picker-row on", [["Remove anthropic:haiku from favorites", 0]]]);
});

test("the picker says before anything is saved when a model can't read the thinking already in the threads it would run, and not when it can or when the thread's model couldn't either", async () => {
  const AGENT = model("claude_agent:claude-opus-5-6");
  const [NEWER, OLDER] = [model("anthropic:claude-opus-5-6"), model("anthropic:claude-opus-5-5")];
  const all: ModelListing = { ...listing(null, []), models: { anthropic: [NEWER, OLDER], claude_agent: [AGENT] }, character_default: OLDER.qualified_name };
  serve({ list_models: () => all });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const thought = (by: string) => ({ thinking: [{ provider: by.slice(0, by.indexOf(":")), model: by.slice(by.indexOf(":") + 1) }] });
  const warnings = async (state: Partial<ChromeSnapshot>, props: Partial<Parameters<typeof ModelPicker>[0]>, names: string[]) => {
    const view = await mount(<ModelPicker state={await chrome(state)} close={() => {}} {...props} />);
    await settle();
    const said = [view.host.querySelector(".picker-warning")?.textContent ?? null];
    for (const name of names) {
      await click(option(view.host, name));
      said.push(view.host.querySelector(".picker-warning")?.textContent ?? null);
    }
    await view.unmount();
    return said;
  };
  const HERE = "This model can’t read earlier thinking in this thread.";
  const models = [AGENT.qualified_name, NEWER.qualified_name, OLDER.qualified_name];

  expect(await warnings({ threads: [{ ...STORY, chat_model: OLDER.qualified_name, ...thought(OLDER.qualified_name) }] }, {}, models)).toEqual([null, HERE, null, null]);
  expect(await warnings({ threads: [{ ...STORY, chat_model: NEWER.qualified_name, ...thought(NEWER.qualified_name) }] }, {}, [OLDER.qualified_name, "Use ada’s default"]), "an older model can't read a newer one's").toEqual([null, HERE, HERE]);
  expect(await warnings({ threads: [{ ...STORY, chat_model: AGENT.qualified_name, ...thought(NEWER.qualified_name) }] }, {}, [OLDER.qualified_name, NEWER.qualified_name]), "nothing is lost that wasn't already").toEqual([null, null, null]);
  expect(await warnings({ threads: [{ ...STORY, chat_model: OLDER.qualified_name }] }, {}, models)).toEqual([null, null, null, null]);

  const shed = { id: "shed", name: "Shed", created_at: STORY.created_at, created_by: "user" as const, files: [] };
  const threads: ThreadView[] = [
    { ...STORY, ...thought(OLDER.qualified_name) }, { ...SIDE, ...thought(OLDER.qualified_name) },
    { id: "loft", created_at: STORY.created_at, current: false, project: "shed", ...thought(OLDER.qualified_name) },
    { id: "gone", created_at: STORY.created_at, current: false, archived: STORY.created_at, ...thought(OLDER.qualified_name) },
  ];
  const world: Partial<ChromeSnapshot> = { threads, projects: [shed] as unknown as ChromeSnapshot["projects"] };
  expect(await warnings(world, { target: { kind: "character" } }, models)).toEqual([null, "This model can’t read earlier thinking in 2 threads.", null, null]);
  expect(await warnings(world, { target: { kind: "project", id: "shed", name: "Shed" } }, models)).toEqual([null, "This model can’t read earlier thinking in 1 thread.", null, null]);
  expect(await warnings({ ...world, projects: [{ ...shed, chat_model: OLDER.qualified_name }] as unknown as ChromeSnapshot["projects"] }, { target: { kind: "character" } }, models)).toEqual([null, HERE, null, null]);
  expect(await warnings(world, { target: { kind: "thread" }, scopes: false, within: null, current: { model: null, effort: null }, pick: () => {} }, models), "a new thread has nothing to lose").toEqual([null, null, null, null]);
});

test("the arrow keys go through the models from the one in use, a search starts again at its first, and Enter takes the one marked", async () => {
  serve({ list_models: () => listing("openai:gpt") });
  const scrolled: unknown[] = [];
  replace(app.restores, HTMLElement.prototype, "scrollIntoView", function scroll(this: HTMLElement, how?: boolean | ScrollIntoViewOptions) { scrolled.push([this.querySelector(".picker-name")?.textContent, how]); });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const picked: ModelChoice[] = [];
  const view = await mount(<ModelPicker state={await chrome()} target={{ kind: "thread" }} scopes={false} current={{ model: "anthropic:opus", effort: null }} pick={(choice) => { picked.push(choice); }} close={() => {}} />);
  await settle();
  const search = view.host.querySelector<HTMLInputElement>("input[type=search]");
  const press = async (key: string, from: Element | null | undefined = search) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    await acting(() => { from?.dispatchEvent(event); });
    return [event.defaultPrevented, ...marked(view.host)];
  };
  expect([marked(view.host), scrolled.at(-1)]).toEqual([["anthropic:opus"], ["anthropic:opus", { block: "nearest" }]]);
  expect([await press("Enter"), picked], "with nothing changed there is nothing to take").toEqual([[true, "anthropic:opus"], []]);
  expect([await press("ArrowDown"), scrolled.at(-1)]).toEqual([[true, "openai:gpt"], ["openai:gpt", { block: "nearest" }]]);
  expect([await press("ArrowDown"), await press("ArrowUp"), await press("PageUp"), await press("ArrowDown"), await press("x")]).toEqual([[true, "openai:gpt"], [true, "anthropic:opus"], [true, "Use ada’s default"], [true, "anthropic:haiku"], [false, "anthropic:haiku"]]);
  await press("PageDown");
  await type(search, "anthropic");
  expect(marked(view.host), "the first that fits").toEqual(["anthropic:haiku"]);
  await press("ArrowDown");
  await type(search, "");
  expect(marked(view.host), "back at the one in use").toEqual(["anthropic:opus"]);
  await click(option(view.host, "openai:gpt"));
  await type(search, "a");
  expect(marked(view.host), "at its first even when the one chosen before it fits too").toEqual(["anthropic:haiku"]);
  await type(search, "");
  await click(option(view.host, "anthropic:haiku"));
  expect(await press("ArrowDown", option(view.host, "anthropic:haiku")), "the keys work from a model that was clicked").toEqual([true, "anthropic:opus"]);
  expect([await press("ArrowDown", button(view.host, "Add openai:gpt to favorites")), await press("Enter", button(view.host, "Add openai:gpt to favorites"))], "but not from a star").toEqual([[false, "anthropic:opus"], [false, "anthropic:opus"]]);
  for (const label of ["Favorites", "Show hidden"]) {
    await press("PageDown");
    await click(checkbox(view.host, label));
    await settle();
    expect(marked(view.host), `${label} leaves the choice alone`).toEqual(["openai:gpt"]);
  }
  await type(search, "nothing like it");
  expect(await press("ArrowDown")).toEqual([false]);
  await type(search, "gpt");
  await press("Enter");
  await settle();
  expect(picked).toEqual([{ model: "openai:gpt", effort: null }]);
  await view.unmount();

  const unlisted = await mount(<ModelPicker state={await chrome()} target={{ kind: "thread" }} scopes={false} current={{ model: "gone:away", effort: null }} pick={() => {}} close={() => {}} />);
  await settle();
  const away = () => { const row = option(unlisted.host, "gone:away")?.closest(".picker-row"); return [row?.className, row?.querySelector(".picker-check")?.getAttribute("width") ?? null, row?.querySelector("button")?.tabIndex]; };
  expect(away()).toEqual(["picker-row on", "16", -1]);
  expect([marked(unlisted.host), [...unlisted.host.querySelectorAll(".picker-name")].map((name) => name.textContent)], "one that isn't listed is shown all the same").toEqual([["gone:away"], ["Use ada’s default", "gone:away", "anthropic:haiku", "anthropic:opus", "openai:gpt"]]);
  await click(option(unlisted.host, "openai:gpt"));
  expect(away()).toEqual(["picker-row ", null, -1]);
  await acting(() => { option(unlisted.host, "openai:gpt")?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })); });
  expect(marked(unlisted.host)).toEqual(["anthropic:opus"]);
  await click(option(unlisted.host, "gone:away"));
  expect([marked(unlisted.host), button(unlisted.host, "Choose").disabled]).toEqual([["gone:away"], true]);
});

test("Favorites leaves only the starred models, without the one in use when it has no star, and the keys then start at the top", async () => {
  serve({ list_models: (args) => listing("anthropic:haiku", args["favorites_only"] === true ? [OPUS] : [HAIKU, OPUS, GPT]) });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const view = await mount(<ModelPicker state={await chrome()} target={{ kind: "thread" }} scopes={false} current={{ model: "openai:gpt", effort: null }} pick={() => {}} close={() => {}} />);
  await settle();
  const shown = () => [...view.host.querySelectorAll(".picker-name")].map((name) => name.textContent);
  expect([shown(), marked(view.host)]).toEqual([["Use ada’s default", "anthropic:haiku", "anthropic:opus", "openai:gpt"], ["openai:gpt"]]);
  await click(checkbox(view.host, "Favorites"));
  await settle();
  expect([shown(), marked(view.host), button(view.host, "Choose").disabled]).toEqual([["Use ada’s default", "anthropic:opus"], [], true]);
  const press = async () => { await acting(() => { view.host.querySelector("input[type=search]")?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })); }); };
  await press();
  expect(marked(view.host)).toEqual(["Use ada’s default"]);
  await press();
  expect([marked(view.host), button(view.host, "Choose").disabled]).toEqual([["anthropic:opus"], false]);
  await click(checkbox(view.host, "Favorites"));
  await settle();
  expect(shown()).toHaveLength(4);
});

test("when the model chosen leaves the list, the choice goes back to the one in use", async () => {
  let offered = [HAIKU, OPUS, GPT];
  serve({ list_models: () => listing("anthropic:haiku", offered) });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const view = await mount(<ModelPicker state={await chrome({ threads: [{ ...STORY, chat_model: "anthropic:haiku" }] })} target={{ kind: "thread" }} scopes={false} close={() => {}} />);
  await settle();
  await acting(() => { view.host.querySelector("input[type=search]")?.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true })); });
  expect(marked(view.host)).toEqual(["openai:gpt"]);
  offered = [HAIKU, OPUS];
  await click(checkbox(view.host, "Show hidden"));
  await settle();
  expect([rows(view.host).length, marked(view.host)]).toEqual([2, ["anthropic:haiku"]]);
});

test("the picker asks for favorites alone or hidden models too, says when there are no favorites, and says why the models couldn't be listed until a listing works", async () => {
  serve({ list_models: (args) => {
    if (args["favorites_only"] === true) return listing(null, []);
    if (args["include_hidden"] === false) throw new Error("the models are out of reach");
    return listing(null);
  } });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const since = app.socket().sent.length;
  const view = await mount(<ModelPicker state={await chrome()} close={() => {}} />);
  await settle();
  expect([alert(view.host), checkbox(view.host, "Favorites")?.checked, checkbox(view.host, "Show hidden")?.checked]).toEqual(["the models are out of reach", false, false]);
  await click(checkbox(view.host, "Show hidden"));
  await settle();
  expect([alert(view.host), rows(view.host).length]).toEqual([null, 3]);
  await click(checkbox(view.host, "Favorites"));
  await settle();
  expect([empty(view.host), named(since, ["list_models"])]).toEqual(["No favorite models yet. Star a model to add it.", [
    ["list_models", { include_hidden: false }], ["list_models", { include_hidden: true }], ["list_models", { include_hidden: true, favorites_only: true }],
  ]]);
});

test("the picker shows a spinner until the models come, and only the listing it asked for last", async () => {
  serve({ list_models: () => HOLD });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const view = await mount(<ModelPicker state={await chrome()} close={() => {}} />);
  await settle();
  expect(view.host.querySelector(".picker-empty [role=status]")?.getAttribute("aria-label")).toBe("Loading models");
  await click(checkbox(view.host, "Show hidden"));
  await reply("list_models", listing("anthropic:opus", [GPT]), 1);
  await reply("list_models", listing("anthropic:opus", [OPUS]), 0);
  expect(rows(view.host).map((row) => row[2])).toEqual(["openai:gpt"]);
});

test("a star changes at once and is saved, with its row staying where it is, and a star that can't be saved goes back and says why", async () => {
  const toasts = await toastSpy();
  serve({ list_models: () => listing("anthropic:opus"), favorite_model: () => HOLD });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const view = await mount(<ModelPicker state={await chrome()} close={() => {}} />);
  await settle();
  const since = app.socket().sent.length;
  const star = (name: string) => button(view.host, `Add ${name} to favorites`);
  const order = rows(view.host).map((row) => row[2]);
  await click(star("openai:gpt"));
  expect(rows(view.host).find((row) => row[2] === "openai:gpt")?.slice(6)).toEqual(["Remove openai:gpt from favorites", "icon-button favorite"]);
  await click(button(view.host, "Remove anthropic:haiku from favorites"));
  await reply("favorite_model", { qualified_name: "openai:gpt", provider: "openai", model_id: "gpt", favorite: true, changed: true, favorites: ["openai:gpt"] });
  expect(named(since, ["favorite_model", "list_models"])).toEqual([
    ["favorite_model", { name: "openai:gpt", favorite: true }], ["favorite_model", { name: "anthropic:haiku", favorite: false }],
  ]);
  expect(rows(view.host).map((row) => row[2])).toEqual(order);
  serve({ list_models: () => listing("anthropic:opus"), favorite_model: () => { throw new Error("the list is locked"); } });
  await click(star("anthropic:opus"));
  await settle();
  expect([rows(view.host).find((row) => row[2] === "anthropic:opus")?.slice(6), toasts()]).toEqual([["Add anthropic:opus to favorites", "icon-button "], [["the list is locked", "error"]]]);
});

test("a choice for the chat closes the picker at once, while one for another thread, or a default the open thread doesn't use, waits in the picker until it is saved", async () => {
  const toasts = await toastSpy();
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const shown = (disabled: boolean, reset: string) => [[reset, disabled], ["anthropic:haiku", disabled], ["anthropic:opusClaude Opus", disabled], ["openai:gpt", disabled]];
  const choose = async (target: ModelTarget, name: string | null, thread = "story") => {
    serve({ list_models: () => ({ ...listing("anthropic:opus"), character_default: "anthropic:opus" }), ...Object.fromEntries(CHANGES.map((change) => [change, () => HOLD])) });
    const seen: string[] = [];
    const view = await mount(<ModelPicker state={await chrome({ thread })} target={target} close={() => { seen.push("closed"); }} changed={() => { seen.push("changed"); }} />);
    await settle();
    await click(checkbox(view.host, "Show hidden"));
    await settle();
    const since = app.socket().sent.length;
    await click(name === null ? inherit(view.host) : option(view.host, name));
    await settle();
    await save(view.host);
    const waiting = { seen: [...seen], options: options(view.host) };
    const change = String(held.find((request) => CHANGES.includes(String(request["name"])))?.["name"]);
    await reply(change, SAVED[change as keyof typeof SAVED]);
    await settle();
    await view.unmount();
    return { waiting, seen, asked: named(since, CHANGES) };
  };

  expect(await choose({ kind: "thread" }, "openai:gpt")).toEqual({ waiting: { seen: ["closed"], options: shown(false, "Use ada’s defaultopus") }, seen: ["closed", "changed"], asked: [["thread_model", { name: "story", model: "openai:gpt", include_hidden: true, effort: null }]] });
  expect(await choose({ kind: "character" }, null)).toEqual({ waiting: { seen: ["closed"], options: shown(false, "Use default model") }, seen: ["closed", "changed"], asked: [["reset_model", {}]] });
  expect(await choose({ kind: "thread", id: "side" }, "anthropic:haiku")).toEqual({ waiting: { seen: [], options: shown(true, "Use ada’s defaultopus") }, seen: ["changed", "closed"], asked: [["thread_model", { name: "side", model: "anthropic:haiku", include_hidden: true, effort: null }]] });
  expect(await choose({ kind: "character" }, "anthropic:haiku", "side")).toEqual({ waiting: { seen: [], options: shown(true, "Use default model") }, seen: ["changed", "closed"], asked: [["switch_model", { name: "anthropic:haiku", include_hidden: true }]] });
  expect(toasts()).toEqual([
    ["This thread now uses gpt", "info"], ["ada’s default now uses the default model", "info"], ["Thread side now uses haiku", "info"], ["ada’s default now uses haiku", "info"],
  ]);
});

test("the character's default is set with its effort: the one saved for the model, else the one in use when the model has it, or the one chosen, and only what isn't already the model's is sent", async () => {
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const NEWER = model("anthropic:newer");
  let usual: Record<string, string> = { "anthropic:opus": "max" };
  const choose = async (steps: (host: HTMLElement) => Promise<void>) => {
    serve({
      list_models: () => ({ ...listing("anthropic:opus", [OPUS, HAIKU, NEWER]), character_default: "anthropic:opus" }), switch_model: () => SAVED.switch_model,
      model_settings: (args) => { const name = String(args["name"]); const known = settings(name === "anthropic:newer" ? "anthropic:opus" : name); return { ...known, model: name, effective_sampler: { reasoning_effort: usual[name] } }; },
    });
    const view = await mount(<ModelPicker state={await chrome()} target={{ kind: "character" }} scopes={false} close={() => {}} />);
    await settle();
    const opened = [marked(view.host), levels(view.host), button(view.host, "Save").disabled];
    await steps(view.host);
    await settle();
    const seen = levels(view.host);
    const since = app.socket().sent.length;
    await save(view.host);
    await view.unmount();
    return [opened, seen, named(since, ["switch_model"]).map(([, args]) => args)];
  };
  const opened = [["anthropic:opus"], ["low", "high", "max*"], true];
  const pick = (name: string) => async (host: HTMLElement) => { await click(option(host, name)); await settle(); };
  expect(await choose(pick("anthropic:newer")), "nothing is saved for the new model, so the effort in use goes with it").toEqual([opened, ["low", "high", "max*"], [{ name: "anthropic:newer", include_hidden: true, effort: "max" }]]);
  expect(await choose(pick("anthropic:haiku")), "one the new model doesn't have stays behind").toEqual([opened, ["low", "medium"], [{ name: "anthropic:haiku", include_hidden: true }]]);
  expect(await choose(async (host) => { await click(level(host, "low")); })).toEqual([opened, ["low*", "high", "max"], [{ name: "anthropic:opus", include_hidden: true, effort: "low" }]]);
  expect(await choose(async (host) => { await click(level(host, "max")); }), "the effort it has already").toEqual([opened, ["low", "high", "max*"], []]);
  expect(await choose(async (host) => { await click(level(host, "low")); await pick("anthropic:newer")(host); }), "an effort chosen first stays chosen").toEqual([opened, ["low*", "high", "max"], [{ name: "anthropic:newer", include_hidden: true, effort: "low" }]]);
  usual = { "anthropic:opus": "max", "anthropic:newer": "low" };
  expect(await choose(pick("anthropic:newer")), "its own saved effort comes first and stays as it is").toEqual([opened, ["low*", "high", "max"], [{ name: "anthropic:newer", include_hidden: true }]]);
});

test("a thread keeps the effort it has until another is chosen, and going back to the default gives up both its model and its effort", async () => {
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const choose = async (thread: Partial<ThreadView>, steps: (host: HTMLElement) => Promise<void>, project?: Record<string, unknown>) => {
    serve({ list_models: () => ({ ...listing("anthropic:opus"), character_default: "anthropic:opus" }), thread_model: () => LISTING });
    const club = { id: "club", name: "Album club", files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user" as const, history: [], ...project };
    const view = await mount(<ModelPicker state={await chrome({ threads: [{ ...STORY, ...thread, ...(project === undefined ? {} : { project: "club" }) }], projects: project === undefined ? [] : [club] })} close={() => {}} />);
    await settle();
    const opened = [marked(view.host), levels(view.host)];
    await steps(view.host);
    await settle();
    const seen = levels(view.host);
    const since = app.socket().sent.length;
    await save(view.host);
    await view.unmount();
    return [opened, seen, named(since, ["thread_model"]).map(([, args]) => { const { model: name, effort } = args as { model: unknown; effort: unknown }; return [name, effort]; })];
  };
  const pick = (name: string) => async (host: HTMLElement) => { await click(option(host, name)); };
  const reset = async (host: HTMLElement) => { await click(inherit(host)); };
  expect(await choose({}, async (host) => { await click(level(host, "low")); }), "an effort alone").toEqual([[["Use ada’s default"], ["low", "high*", "max"]], ["low*", "high", "max"], [[null, "low"]]]);
  expect(await choose({ reasoning_effort: "max" }, reset)).toEqual([[["Use ada’s default"], ["low", "high", "max*"]], ["low", "high*", "max"], [[null, null]]]);
  expect(await choose({ chat_model: "anthropic:opus", reasoning_effort: "max" }, reset)).toEqual([[["anthropic:opus"], ["low", "high", "max*"]], ["low", "high*", "max"], [[null, null]]]);
  expect(await choose({ chat_model: "anthropic:opus", reasoning_effort: "max" }, pick("anthropic:opus")), "the model it has already").toEqual([[["anthropic:opus"], ["low", "high", "max*"]], ["low", "high", "max*"], []]);
  expect(await choose({}, pick("anthropic:opus")), "a model chosen for the thread keeps the effort shown with it").toEqual([[["Use ada’s default"], ["low", "high*", "max"]], ["low", "high*", "max"], [["anthropic:opus", "high"]]]);
  expect(await choose({ reasoning_effort: "medium" }, async () => {}), "one its model doesn't have isn't what it runs with").toEqual([[["Use ada’s default"], ["low", "high*", "max"]], ["low", "high*", "max"], []]);
  expect(await choose({}, async () => {}, { chat_model: "anthropic:opus", reasoning_effort: "low" }), "the project's effort comes before the model's").toEqual([[["Use Album club’s model"], ["low*", "high", "max"]], ["low*", "high", "max"], []]);
  expect(await choose({}, async () => {}, { reasoning_effort: "medium" }), "unless the model doesn't have it").toEqual([[["Use ada’s default"], ["low", "high*", "max"]], ["low", "high*", "max"], []]);
});

test("a model without effort levels says so, one with a level of its own shows it, and Enter among the levels saves", async () => {
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const field = (host: HTMLElement) => host.querySelector(".picker-effort")?.textContent;
  serve({ list_models: () => ({ ...listing("anthropic:opus"), character_default: "anthropic:opus" }), thread_model: () => LISTING, model_settings: (args) => args["name"] === "anthropic:haiku" ? HOLD : args["name"] === "openai:gpt" ? settings("openai:gpt") : settings("anthropic:opus", { effective_sampler: { reasoning_effort: "2048" }, setting_schema: [{ key: "reasoning_effort", kind: "string", applicability: "honored", suggestions: ["low", "high"], allow_custom: true }] }) });
  let closed = 0;
  const view = await mount(<ModelPicker state={await chrome()} close={() => { closed += 1; }} />);
  await settle();
  expect(levels(view.host)).toEqual(["low", "high", "2048*"]);
  await click(option(view.host, "openai:gpt"));
  await settle();
  expect([field(view.host), levels(view.host)]).toEqual(["Reasoning effortThis model does not support reasoning effort.", []]);
  await click(option(view.host, "anthropic:haiku"));
  await settle();
  expect(field(view.host), "nothing is said until it is known").toBe("Reasoning effort");
  const since = app.socket().sent.length;
  await click(button(view.host, "Save"));
  expect([closed, named(since, ["thread_model"]), button(view.host, "Save").disabled], "saving waits for it").toEqual([0, [], true]);
  await reply("model_settings", settings("anthropic:haiku", { effective_sampler: { reasoning_effort: "medium" } }));
  await settle();
  expect([closed, named(since, ["thread_model"])]).toEqual([1, [["thread_model", { name: "story", model: "anthropic:haiku", include_hidden: true, effort: "medium" }]]]);
  await view.unmount();

  const keyed = await mount(<ModelPicker state={await chrome()} close={() => { closed += 1; }} />);
  await settle();
  const press = async (key: string) => { const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }); await acting(() => { (document.activeElement ?? document.body).dispatchEvent(event); }); await settle(); return event.defaultPrevented; };
  await acting(() => { level(keyed.host, "low")?.focus(); });
  await press("ArrowRight");
  expect(levels(keyed.host)).toEqual(["low", "high*"]);
  const before = app.socket().sent.length;
  expect(await press("Enter"), "Enter saves, and doesn't press the level it is on").toBe(true);
  expect([closed, named(before, ["thread_model"])]).toEqual([2, [["thread_model", { name: "story", model: null, include_hidden: true, effort: "high" }]]]);
});

test("a choice for elsewhere that fails says why and leaves the picker open to try again", async () => {
  const toasts = await toastSpy();
  serve({ list_models: () => listing("anthropic:opus"), thread_model: () => { throw new Error("the thread is busy"); } });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  let closed = 0;
  const view = await mount(<ModelPicker state={await chrome()} target={{ kind: "thread", id: "side" }} close={() => { closed += 1; }} />);
  await settle();
  await click(option(view.host, "anthropic:haiku"));
  await settle();
  await save(view.host);
  expect([closed, toasts(), options(view.host).map(([, disabled]) => disabled), button(view.host, "Save").disabled]).toEqual([0, [["the thread is busy", "error"]], [false, false, false, false], false]);
  await click(button(view.host, "Cancel"));
  expect(closed).toBe(1);
});

test("a picker that hands its choice back saves nothing, closes, offers the default, and marks what it was given", async () => {
  serve({ list_models: () => listing("anthropic:opus") });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const picked: ModelChoice[] = [];
  let closed = 0;
  const since = app.socket().sent.length;
  const view = await mount(<ModelPicker state={await chrome()} target={{ kind: "thread", id: "story" }} scopes={false} current={{ model: "anthropic:opus", effort: "max" }} pick={(choice) => { picked.push(choice); }} close={() => { closed += 1; }} />);
  await settle();
  expect([dialogs(), marked(view.host), levels(view.host)]).toEqual([["Model for thread story"], ["anthropic:opus"], ["low", "high", "max*"]]);
  await click(level(view.host, "low"));
  await save(view.host, "Choose");
  await click(inherit(view.host));
  await settle();
  await save(view.host, "Choose");
  expect([picked, closed, named(since, CHANGES)]).toEqual([[{ model: "anthropic:opus", effort: "low" }, { model: null, effort: null }], 2, []]);
});

test("a reload of the models clears an earlier failure", async () => {
  let failing = true;
  serve({ list_models: () => { if (failing) throw new Error("not yet"); return listing("anthropic:opus"); } });
  const { useModelListing } = await import("../../src/browser/chat/models.tsx");
  const since = app.socket().sent.length;
  const hook = await renderHook((state: ChromeSnapshot) => useModelListing(state), await chrome());
  await settle();
  expect([hook.current().error, hook.current().listing]).toEqual(["not yet", undefined]);
  failing = false;
  await acting(async () => { await hook.current().reload(); });
  expect([hook.current().error, hook.current().listing?.active]).toEqual(["", "anthropic:opus"]);
  expect(named(since, ["list_models"]), "hidden models and favorites alone only when asked").toEqual([["list_models", { include_hidden: false }], ["list_models", { include_hidden: false }]]);
});

test("the picker for another thread or a project marks what that one uses, and with no default for the character nothing is marked until one is chosen", async () => {
  serve({ list_models: () => listing(null) });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const project = (id: string, chat_model: string) => ({ id, name: id, files: [], chat_model, created_at: "2026-11-01T00:00:00Z", created_by: "user" as const, history: [] });
  const open = async (target: ModelTarget) => {
    const view = await mount(<ModelPicker state={await chrome({ projects: [project("attic", "anthropic:haiku"), project("club", "anthropic:opus")] })} target={target} scopes={false} close={() => {}} />);
    await settle();
    return view.host;
  };
  expect(marked(await open({ kind: "thread", id: "side" }))).toEqual(["openai:gpt"]);
  expect(marked(await open({ kind: "project", id: "club", name: "club" }))).toEqual(["anthropic:opus"]);
  const character = await open({ kind: "character" });
  expect(marked(character)).toEqual([]);
  await click(inherit(character));
  expect(marked(character)).toEqual(["Use default model"]);
});

test("a model always reads its own thinking, whatever its name, and one named without a provider isn't judged", async () => {
  const { losesThinking } = await import("../../src/browser/chat/models.tsx");
  const thread = { thinking: [{ provider: "openrouter", model: "vendor/glm:free" }] };
  expect([losesThinking(thread, undefined, "openrouter:vendor/glm:free"), losesThinking(thread, null, "openrouter:vendor/glm"), losesThinking(thread, null, "glm"), losesThinking({}, null, "openai:gpt")]).toEqual([false, true, false, false]);
});

test("in a thread of a project the picker can choose for the project, and a thread of it goes back to the project's model", async () => {
  const toasts = await toastSpy();
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const club = { id: "club", name: "Album club", files: [], chat_model: "anthropic:haiku", created_at: "2026-11-01T00:00:00Z", created_by: "user" as const, history: [] };
  const story = { ...STORY, project: "club" };
  const side = { ...SIDE, project: "club" };
  const { chat_model: _model, ...unset } = club;
  serve({ list_models: () => listing("anthropic:haiku"), edit_project: () => ({ character: "ada", projects: [{ ...club, chat_model: "anthropic:opus" }] }) });
  const scopes = () => [...document.body.querySelectorAll("[role=radiogroup][aria-label='Apply to'] [role=radio]")].map((item) => [item.textContent, item.getAttribute("aria-checked")]);
  const radio = (label: string) => [...document.body.querySelectorAll<HTMLButtonElement>("[role=radio]")].find((item) => item.textContent === label) ?? null;
  const closed: string[] = [];
  const view = await mount(<ModelPicker state={await chrome({ threads: [story, side], projects: [club] })} close={() => { closed.push("closed"); }} />);
  await settle();
  expect([scopes(), options(view.host)[0]?.[0]]).toEqual([[["This thread", "true"], ["This project", "false"], ["ada’s default", "false"]], "Use Album club’s modelhaiku"]);
  await click(radio("This project"));
  expect(options(view.host)[0]?.[0]).toBe("Use ada’s default");
  const since = app.socket().sent.length;
  await click(option(view.host, "anthropic:opus"));
  await settle();
  await save(view.host);
  expect([closed, named(since, ["edit_project", "thread_model"]), app.state().workspace.getSnapshot().projects.map((each) => each.chat_model), toasts()]).toEqual([
    ["closed"], [["edit_project", { id: "club", model: "anthropic:opus", include_hidden: true, effort: "high" }]], ["anthropic:opus"], [["Project Album club now uses opus · high", "info"]],
  ]);
  await view.unmount();

  const own = await mount(<ModelPicker state={await chrome({ threads: [story, side], projects: [club] })} target={{ kind: "thread", id: "side" }} scopes={false} close={() => {}} />);
  await settle();
  expect(options(own.host)[0]?.[0]).toBe("Use Album club’s modelhaiku");
  await own.unmount();
  const project = await mount(<ModelPicker state={await chrome({ threads: [story, side], projects: [club] })} target={{ kind: "project", id: "club", name: "Album club" }} scopes={false} close={() => {}} />);
  await settle();
  expect([dialogs().at(-1), options(project.host)[0]?.[0]]).toEqual(["Model for project Album club", "Use ada’s default"]);
  await project.unmount();
  const bare = await mount(<ModelPicker state={await chrome({ threads: [story, side], projects: [unset] })} target={{ kind: "project", id: "club", name: "Album club" }} scopes={false} close={() => {}} />);
  await settle();
  expect([options(bare.host)[0]?.[0], marked(bare.host)], "a project without a model has the character's").toEqual(["Use ada’s default", ["Use ada’s default"]]);
  await bare.unmount();

  const archived = await mount(<ModelPicker state={await chrome({ threads: [story, side], projects: [{ ...club, archived: "2026-11-03T00:00:00Z" }] })} close={() => {}} />);
  await settle();
  expect(scopes().map(([label]) => label), "an archived project can't be changed").toEqual(["This thread", "ada’s default"]);
  await archived.unmount();
});

test("a model chosen for the project of a thread that uses it closes the picker at once, and one for the project of a thread with its own model waits until it is saved", async () => {
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const club = { id: "club", name: "Album club", files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user" as const, history: [] };
  const radio = (label: string) => [...document.body.querySelectorAll<HTMLButtonElement>("[role=radio]")].find((item) => item.textContent === label) ?? null;
  const choose = async (thread: string) => {
    serve({ list_models: () => listing("anthropic:haiku"), edit_project: () => HOLD });
    const closed: string[] = [];
    const view = await mount(<ModelPicker state={await chrome({ thread, threads: [{ ...STORY, project: "club" }, { ...SIDE, project: "club" }], projects: [club] })} close={() => { closed.push("closed"); }} />);
    await settle();
    await click(radio("This project"));
    await click(option(view.host, "anthropic:opus"));
    await settle();
    await save(view.host);
    const waiting = [...closed];
    await reply("edit_project", { character: "ada", projects: [{ ...club, chat_model: "anthropic:opus" }] });
    await view.unmount();
    return [waiting, closed];
  };
  expect([await choose("story"), await choose("side")]).toEqual([[["closed"], ["closed"]], [[], ["closed"]]]);
});
