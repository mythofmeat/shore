import { afterEach, expect, spyOn, test } from "bun:test";

import type { ModelListing, ModelSummary, ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import type { ModelTarget } from "../../src/browser/chat/models.tsx";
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

function serve(answers: Record<string, (args: Record<string, unknown>) => unknown>) {
  app.answer((request) => {
    const answer = answers[String(request["name"])]?.(request["args"] as Record<string, unknown>);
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
const rows = (root: ParentNode) => [...root.querySelectorAll(".picker-row")].map((row) => {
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
  expect([view.shown(), named(since, ["list_models"])]).toEqual([["model-chip ", "Chat model: anthropic:opus. Choose a model", "opus", false, "14", false], [["list_models", { include_hidden: false }]]]);
  await view.unmount();

  app.answer(() => HOLD);
  const back = await chip(await chrome());
  expect(back.shown()).toEqual(["model-chip ", "Chat model: anthropic:opus. Choose a model", "opus", false, "14", false]);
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

test("the picker asked for from the palette opens once, at once or when the chip is next shown, and not again in the next thread", async () => {
  serve({ list_models: () => listing("anthropic:opus") });
  const { openConversationDialog } = await import("../../src/browser/app/intents.ts");
  const view = await chip(await chrome());
  await acting(() => { openConversationDialog("model", true); });
  await settle();
  expect(dialogs()).toEqual(["Choose a model"]);
  await click(button(document.body, "Close"));
  await view.unmount();
  const next = await chip(await chrome({ thread: "side" }));
  expect(dialogs()).toEqual([]);
  await next.unmount();

  openConversationDialog("model", true);
  const later = await chip(await chrome());
  await settle();
  expect(dialogs()).toEqual(["Choose a model"]);
  await click(button(document.body, "Close"));
  await later.unmount();
  await chip(await chrome());
  expect(dialogs()).toEqual([]);
});

test("a model chosen from the chip shows as saving until it is saved, then the threads and models are fetched again and the chip names what the daemon now uses", async () => {
  const toasts = await toastSpy();
  let active = "anthropic:opus";
  serve({ list_models: () => listing(active), thread_model: () => HOLD });
  const view = await chip(await chrome());
  const beside = await chip(await chrome({ thread: "side" }));
  await click(view.host.querySelector(".model-chip"));
  await settle();
  const since = app.socket().sent.length;
  await click(option(document.body, "openai:gpt"));
  expect(dialogs()).toEqual([]);
  expect(view.shown()).toEqual(["model-chip pending", "Chat model: openai:gpt, saving. Choose a model", "gpt", false, null, true]);
  expect(beside.shown()[0], "another thread's chip isn't saving").toBe("model-chip ");
  active = "openai:gpt";
  await reply("thread_model", SAVED.thread_model);
  await settle();
  expect(view.shown()).toEqual(["model-chip ", "Chat model: openai:gpt. Choose a model", "gpt", false, "14", false]);
  expect(app.sent(since).filter((request) => request["type"] === "command").map((request) => [request["name"], request["args"]])).toEqual([
    ["thread_model", { name: "story", model: "openai:gpt" }], ["list_threads", {}], ["list_models", { include_hidden: false }],
  ]);
  expect([configAt(app.state().workspace.getSnapshot().config, "active_model"), toasts()]).toEqual(["openai:gpt", [["This thread now uses gpt", "info"]]]);
});

test("only the newest of two quick choices ends the chip's saving, and a choice that fails says why and stops saving", async () => {
  const toasts = await toastSpy();
  serve({ list_models: () => listing("anthropic:opus"), thread_model: () => HOLD });
  const view = await chip(await chrome());
  const pick = async (name: string) => {
    await click(view.host.querySelector(".model-chip"));
    await settle();
    await click(option(document.body, name));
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
  expect(view.shown().slice(0, 3)).toEqual(["model-chip ", "Chat model: anthropic:opus. Choose a model", "opus"]);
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
  await acting(() => { pendingModels.set({ character: "ada", thread: "story", model: "openai:gpt", attempt: 0 }); });
  expect([view.shown()[0], told > 0]).toEqual(["model-chip pending", true]);
  await view.unmount();
  const before = told;
  await acting(() => { pendingModels.set(null); });
  expect(told).toBe(before);
});

test("the picker marks the model in use, names each model's details, and finds models by either name", async () => {
  serve({ list_models: () => listing("anthropic:opus", [OPUS, HAIKU, GPT, model("openai:old", { hidden: true })]) });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const view = await mount(<ModelPicker state={await chrome()} close={() => {}} />);
  await settle();
  expect([view.host.querySelector(".picker-search svg")?.getAttribute("width"), view.host.querySelector("p.form-text")?.textContent, alert(view.host)]).toEqual(["16", "Active model: anthropic:opus.", null]);
  expect(rows(view.host)).toEqual([
    ["picker-row ", "false", "anthropic:haiku", null, null, null, "Remove anthropic:haiku from favorites", "icon-button favorite"],
    ["picker-row on focused", "true", "anthropic:opus", "Claude Opus", null, "16", "Add anthropic:opus to favorites", "icon-button "],
    ["picker-row ", "false", "openai:gpt", null, null, null, "Add openai:gpt to favorites", "icon-button "],
    ["picker-row ", "false", "openai:old", null, "hidden", null, "Add openai:old to favorites", "icon-button "],
  ]);
  const search = view.host.querySelector("input[type=search]");
  await type(search, "claude");
  expect([rows(view.host).map((row) => row[2]), empty(view.host)]).toEqual([["anthropic:opus"], null]);
  await type(search, " ANTHROPIC ");
  expect(rows(view.host).map((row) => row[2])).toEqual(["anthropic:haiku", "anthropic:opus"]);
  await type(search, "nothing like it");
  expect([rows(view.host), empty(view.host)]).toEqual([[], "No models match."]);
});

test("the arrow keys go through the models from the one in use, a search starts again at its first, and Enter takes the one shown", async () => {
  serve({ list_models: () => listing("openai:gpt") });
  const scrolled: unknown[] = [];
  replace(app.restores, HTMLElement.prototype, "scrollIntoView", function scroll(this: HTMLElement, how?: boolean | ScrollIntoViewOptions) { scrolled.push([this.querySelector(".picker-name")?.textContent, how]); });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const picked: (string | null)[] = [];
  const view = await mount(<ModelPicker state={await chrome()} target={{ kind: "thread" }} scopes={false} current="anthropic:opus" pick={(name) => { picked.push(name); }} close={() => {}} />);
  await settle();
  const search = view.host.querySelector<HTMLInputElement>("input[type=search]");
  const lit = () => [...view.host.querySelectorAll(".picker-row.focused .picker-name")].map((name) => name.textContent);
  const press = async (key: string) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    await acting(() => { search?.dispatchEvent(event); });
    return [event.defaultPrevented, ...lit()];
  };
  expect([lit(), scrolled.at(-1)]).toEqual([["anthropic:opus"], ["anthropic:opus", { block: "nearest" }]]);
  expect([await press("ArrowDown"), scrolled.at(-1)]).toEqual([[true, "openai:gpt"], ["openai:gpt", { block: "nearest" }]]);
  expect([await press("ArrowDown"), await press("ArrowUp"), await press("PageUp"), await press("ArrowUp"), await press("x")]).toEqual([[true, "openai:gpt"], [true, "anthropic:opus"], [true, "anthropic:haiku"], [true, "anthropic:haiku"], [false, "anthropic:haiku"]]);
  await press("PageDown");
  await type(search, "anthropic");
  expect(lit(), "the first that fits").toEqual(["anthropic:haiku"]);
  await press("ArrowDown");
  await type(search, "");
  expect(lit(), "back at the one in use").toEqual(["anthropic:opus"]);
  for (const label of ["Favorites", "Show hidden"]) {
    await press("PageDown");
    expect(lit()).toEqual(["openai:gpt"]);
    await click(checkbox(view.host, label));
    await settle();
    expect(lit(), label).toEqual(["anthropic:opus"]);
  }
  await type(search, "nothing like it");
  expect(await press("ArrowDown")).toEqual([false]);
  await type(search, "gpt");
  expect([await press("Enter"), picked]).toEqual([[true, "openai:gpt"], ["openai:gpt"]]);
  await view.unmount();

  const unlisted = await mount(<ModelPicker state={await chrome()} target={{ kind: "thread" }} scopes={false} current="gone:away" pick={() => {}} close={() => {}} />);
  await settle();
  expect([...unlisted.host.querySelectorAll(".picker-row.focused .picker-name")].map((name) => name.textContent), "with the one in use not listed, the first").toEqual(["anthropic:haiku"]);
});

test("when the list gets shorter under the highlight, the highlight goes to its last model", async () => {
  let offered = [HAIKU, OPUS, GPT];
  serve({ list_models: () => listing("anthropic:haiku", offered), favorite_model: () => ({ qualified_name: "openai:gpt", provider: "openai", model_id: "gpt", favorite: true, changed: true, favorites: ["openai:gpt"] }) });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const view = await mount(<ModelPicker state={await chrome()} target={{ kind: "thread" }} scopes={false} close={() => {}} />);
  await settle();
  const lit = () => [...view.host.querySelectorAll(".picker-row.focused .picker-name")].map((name) => name.textContent);
  await acting(() => { view.host.querySelector("input[type=search]")?.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true })); });
  expect(lit()).toEqual(["openai:gpt"]);
  offered = [HAIKU, OPUS];
  await click(button(view.host, "Add openai:gpt to favorites"));
  await settle();
  expect([rows(view.host).length, lit()]).toEqual([2, ["anthropic:opus"]]);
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
  expect([alert(view.host), checkbox(view.host, "Favorites")?.checked, checkbox(view.host, "Show hidden")?.checked, view.host.querySelector("p.form-text")?.textContent]).toEqual(["the models are out of reach", false, false, "Active model: default."]);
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

test("a star changes at once and is saved, the listing is fetched again, and a star that can't be saved goes back and says why", async () => {
  const toasts = await toastSpy();
  serve({ list_models: () => listing("anthropic:opus"), favorite_model: () => HOLD });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const view = await mount(<ModelPicker state={await chrome()} close={() => {}} />);
  await settle();
  const since = app.socket().sent.length;
  const star = (name: string) => button(view.host, `Add ${name} to favorites`);
  await click(star("openai:gpt"));
  expect(rows(view.host).find((row) => row[2] === "openai:gpt")?.slice(6)).toEqual(["Remove openai:gpt from favorites", "icon-button favorite"]);
  await click(button(view.host, "Remove anthropic:haiku from favorites"));
  await reply("favorite_model", { qualified_name: "openai:gpt", provider: "openai", model_id: "gpt", favorite: true, changed: true, favorites: ["openai:gpt"] });
  expect(named(since, ["favorite_model", "list_models"])).toEqual([
    ["favorite_model", { name: "openai:gpt", favorite: true }], ["favorite_model", { name: "anthropic:haiku", favorite: false }], ["list_models", { include_hidden: false }],
  ]);
  serve({ list_models: () => listing("anthropic:opus"), favorite_model: () => { throw new Error("the list is locked"); } });
  await click(star("anthropic:opus"));
  await settle();
  expect([rows(view.host).find((row) => row[2] === "anthropic:opus")?.slice(6), toasts()]).toEqual([["Add anthropic:opus to favorites", "icon-button "], [["the list is locked", "error"]]]);
});

test("a choice for the chat closes the picker at once, while one for another thread or the wakes waits in the picker until it is saved", async () => {
  const toasts = await toastSpy();
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const state = await chrome();
  const shown = (disabled: boolean, reset?: string) => [...(reset === undefined ? [] : [[reset, disabled]]), ["anthropic:haiku", disabled], ["anthropic:opusClaude Opus", disabled], ["openai:gpt", disabled]];
  const choose = async (target: ModelTarget, name: string | null) => {
    serve({ list_models: () => listing("anthropic:opus"), ...Object.fromEntries(CHANGES.map((change) => [change, () => HOLD])) });
    const seen: string[] = [];
    const view = await mount(<ModelPicker state={state} target={target} close={() => { seen.push("closed"); }} changed={() => { seen.push("changed"); }} />);
    await settle();
    await click(checkbox(view.host, "Show hidden"));
    await settle();
    const since = app.socket().sent.length;
    await click(name === null ? view.host.querySelector<HTMLButtonElement>(".picker-list > button.picker-item") : option(view.host, name));
    await settle();
    const waiting = { seen: [...seen], options: options(view.host) };
    while (held.some((request) => CHANGES.includes(String(request["name"])))) {
      const change = String(held.find((request) => CHANGES.includes(String(request["name"])))?.["name"]);
      await reply(change, SAVED[change as keyof typeof SAVED]);
      if (named(since, CHANGES).length > 1) break;
    }
    await settle();
    await view.unmount();
    return { waiting, seen, asked: named(since, CHANGES) };
  };

  expect(await choose({ kind: "thread" }, "openai:gpt")).toEqual({ waiting: { seen: ["closed"], options: shown(false) }, seen: ["closed", "changed"], asked: [["thread_model", { name: "story", model: "openai:gpt" }]] });
  expect(await choose({ kind: "character" }, null)).toEqual({ waiting: { seen: ["closed"], options: shown(false, "Use default model") }, seen: ["closed", "changed"], asked: [["reset_model", {}]] });
  expect(await choose({ kind: "thread", id: "side" }, "anthropic:haiku")).toEqual({ waiting: { seen: [], options: shown(true, "Use ada’s default") }, seen: ["changed", "closed"], asked: [["thread_model", { name: "side", model: "anthropic:haiku" }]] });
  expect(toasts()).toEqual([
    ["This thread now uses gpt", "info"], ["ada’s default now uses the default model", "info"], ["Thread side now uses haiku", "info"],
  ]);
});

test("a choice for elsewhere that fails says why and leaves the picker open to try again", async () => {
  const toasts = await toastSpy();
  serve({ list_models: () => listing("anthropic:opus"), thread_model: () => { throw new Error("the thread is busy"); } });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  let closed = 0;
  const view = await mount(<ModelPicker state={await chrome()} target={{ kind: "thread", id: "side" }} close={() => { closed += 1; }} />);
  await settle();
  await click(option(view.host, "openai:gpt"));
  await settle();
  expect([closed, toasts(), options(view.host).map(([, disabled]) => disabled)]).toEqual([0, [["the thread is busy", "error"]], [false, false, false, false]]);
});

test("a picker that hands its choice back saves nothing, closes, offers the default, and marks the model it was given", async () => {
  serve({ list_models: () => listing("anthropic:opus") });
  const { ModelPicker } = await import("../../src/browser/chat/models.tsx");
  const picked: (string | null)[] = [];
  let closed = 0;
  const since = app.socket().sent.length;
  const view = await mount(<ModelPicker state={await chrome()} target={{ kind: "thread", id: "story" }} scopes={false} current="openai:gpt" pick={(name) => { picked.push(name); }} close={() => { closed += 1; }} />);
  await settle();
  expect([dialogs(), view.host.querySelector("p.form-text")?.textContent, rows(view.host).find((row) => row[1] === "true")?.[2]]).toEqual([["Model for thread story"], "Active model: openai:gpt.", "openai:gpt"]);
  await click(option(view.host, "anthropic:haiku"));
  await click(button(view.host, "Use ada’s default"));
  expect([picked, closed, named(since, CHANGES)]).toEqual([["anthropic:haiku", null], 2, []]);
  await view.unmount();

  const unset = await mount(<ModelPicker state={await chrome()} target={{ kind: "thread" }} scopes={false} current={null} close={() => {}} />);
  await settle();
  expect([unset.host.querySelector("p.form-text")?.textContent, options(unset.host)[0]?.[0]]).toEqual(["Active model: default.", "anthropic:haiku"]);
  await unset.unmount();
  const own = await mount(<ModelPicker state={await chrome({ thread: "side" })} target={{ kind: "thread" }} scopes={false} close={() => {}} />);
  await settle();
  expect(options(own.host)[0]?.[0]).toBe("Use ada’s default");
});

test("a reload of the models clears an earlier failure", async () => {
  let failing = true;
  serve({ list_models: () => { if (failing) throw new Error("not yet"); return listing("anthropic:opus"); } });
  const { useModelListing } = await import("../../src/browser/chat/models.tsx");
  const hook = await renderHook((state: ChromeSnapshot) => useModelListing(state), await chrome());
  await settle();
  expect([hook.current().error, hook.current().listing]).toEqual(["not yet", undefined]);
  failing = false;
  await acting(async () => { await hook.current().reload(); });
  expect([hook.current().error, hook.current().listing?.active]).toEqual(["", "anthropic:opus"]);
});

test("in a thread of a project the picker can choose for the project, starts there when the project has a model and the thread hasn't, and a thread of it goes back to the project's model", async () => {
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
  expect([scopes(), options(view.host)[0]?.[0]]).toEqual([[["This thread", "true"], ["This project", "false"], ["ada’s default", "false"]], "anthropic:haiku"]);
  await click(radio("This project"));
  expect(options(view.host)[0]?.[0]).toBe("Use ada’s default");
  const since = app.socket().sent.length;
  await click(option(view.host, "anthropic:opus"));
  await settle();
  expect([closed, named(since, ["edit_project", "thread_model"]), app.state().workspace.getSnapshot().projects.map((each) => each.chat_model), toasts()]).toEqual([
    ["closed"], [["edit_project", { id: "club", model: "anthropic:opus" }]], ["anthropic:opus"], [["Project Album club now uses opus", "info"]],
  ]);
  await view.unmount();

  const own = await mount(<ModelPicker state={await chrome({ threads: [story, side], projects: [club] })} target={{ kind: "thread", id: "side" }} scopes={false} close={() => {}} />);
  await settle();
  expect(options(own.host)[0]?.[0]).toBe("Use Album club’s model");
  await own.unmount();
  const project = await mount(<ModelPicker state={await chrome({ threads: [story, side], projects: [club] })} target={{ kind: "project", id: "club", name: "Album club" }} scopes={false} close={() => {}} />);
  await settle();
  expect([dialogs().at(-1), options(project.host)[0]?.[0]]).toEqual(["Model for project Album club", "Use ada’s default"]);
  await project.unmount();
  const bare = await mount(<ModelPicker state={await chrome({ threads: [story, side], projects: [unset] })} target={{ kind: "project", id: "club", name: "Album club" }} scopes={false} close={() => {}} />);
  await settle();
  expect(options(bare.host)[0]?.[0], "a project without a model has none to clear").toBe("anthropic:haiku");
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
    const waiting = [...closed];
    await reply("edit_project", { character: "ada", projects: [{ ...club, chat_model: "anthropic:opus" }] });
    await view.unmount();
    return [waiting, closed];
  };
  expect([await choose("story"), await choose("side")]).toEqual([[["closed"], ["closed"]], [[], ["closed"]]]);
});
