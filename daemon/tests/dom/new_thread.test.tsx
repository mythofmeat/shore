import { expect, spyOn, test } from "bun:test";

import type { ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { HISTORY, HOLD, LISTING, replace } from "./daemon.ts";
import { acting, button, click, mount, type, useStorableFiles } from "./dom.ts";
import { outcomeOf } from "../support/outcome.ts";

const app = useApp();
useStorableFiles();
const settle = async (ms = 5) => { await acting(() => Bun.sleep(ms)); };
const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", current: true };
const ID = "lighthouse-photos-from-yesterday-please";
const FIRST = "Lighthouse photos from yesterday, please sort them";
const FRESH: ThreadView = { id: ID, auto_label: true, created_at: "2026-12-13T00:00:00Z", current: true };
let revision = Date.now();

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME], requests: [], opening: null, ...over };
}

async function until(holds: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = performance.now() + 10_000;
  while (!(await holds())) {
    if (performance.now() > deadline) throw new Error(`${what} never happened`);
    await settle(2);
  }
}

const asked = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);
const messages = (since: number) => app.sent(since).filter((request) => request["type"] === "message");

async function page(project?: string, over: Partial<ChromeSnapshot> = {}) {
  const { navigate } = await import("../../src/browser/app/route.ts");
  const { parseRoute } = await import("../../src/browser/app/routing.ts");
  const { Chat } = await import("../../src/browser/chat/Chat.tsx");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const { browserDraft } = await import("../../src/browser/drafts.ts");
  const { newThreadDraft } = await import("../../src/browser/chat/new_thread.ts");
  const shown = spyOn(toasts, "show");
  const clear = async () => { for (const key of [newThreadDraft("ada"), JSON.stringify(["ada", ID])]) await browserDraft(key).save({ text: "", images: [] }); };
  await clear();
  app.restores.push(() => { shown.mockRestore(); navigate({ view: "chat" }); });
  await acting(() => { navigate(project === undefined ? { view: "new" } : { view: "new", project }); });
  const element = (state: ChromeSnapshot) => {
    const route = parseRoute(location.hash);
    return <Chat state={state} sidebarOpen toggleSidebar={() => {}} mobile={false} fresh={route.view === "new"} project={route.view === "new" ? route.project : undefined} />;
  };
  const view = await mount(element(await chrome(over)));
  const attach = () => view.host.querySelector<HTMLButtonElement>("[aria-label='Attach files']");
  await until(() => attach()?.disabled === false, "the draft loading");
  return {
    ...view,
    unmount: async () => { await view.unmount(); await acting(clear); },
    rerender: async (more: Partial<ChromeSnapshot>) => { await view.update(element(await chrome({ ...over, ...more }))); await settle(); },
    box: () => view.host.querySelector<HTMLTextAreaElement>("textarea"),
    send: () => view.host.querySelector<HTMLButtonElement>("button.send"),
    topbar: () => [view.host.querySelector(".topbar-thread")?.textContent, view.host.querySelector("[aria-label='Thread options']") !== null, view.host.querySelector(".chip") !== null],
    empty: () => [...view.host.querySelectorAll(".empty p")].map((line) => line.textContent),
    toasts: () => shown.mock.calls.map(([text, tone]) => tone === undefined ? text : [text, tone]),
    draft: async (key: string) => (await browserDraft(key).load()).text,
  };
}

test("a new thread starts as an empty page with only the message box, and its first message makes the thread, with an id from its first words and its name left to the daemon, opens it and is sent there", async () => {
  const { newThreadDraft } = await import("../../src/browser/chat/new_thread.ts");
  app.answer((request) => {
    if (request["name"] === "create_thread") return LISTING;
    if (request["name"] === "switch_thread") return { character: "ada", thread: ID, changed: true };
    return undefined;
  });
  const view = await page();
  expect(view.topbar()).toEqual(["New thread", false, false]);
  expect(view.empty()).toEqual(["New thread with ada", "Send a message to start the thread and generate its title."]);
  expect(view.box()?.placeholder).toBe("Message ada");

  const { subscribeRoute } = await import("../../src/browser/app/route.ts");
  let heard = 0;
  const stop = subscribeRoute(() => { heard += 1; });
  app.restores.push(stop);
  const entries = history.length;
  const since = app.socket().sent.length;
  await type(view.box(), FIRST);
  await click(view.send());
  await until(() => asked(since, "switch_thread").length === 1, "the new thread opening");
  expect(asked(since, "create_thread")).toEqual([{ name: ID, auto_label: true }]);
  expect(messages(since), "nothing is sent before the thread is open").toEqual([]);
  revision += 1;
  await acting(async () => { app.socket().receive({ ...HISTORY, selected_thread: ID, revision }); await Bun.sleep(5); });
  await until(() => location.hash === "", "the chat showing");
  expect([location.pathname, history.length], "Back from the new thread goes where the new thread page was opened from").toEqual([`/workspace/ada/${ID}`, entries]);
  expect(heard, "the page hears the address and the view change, which replacing a history entry doesn't announce by itself").toBeGreaterThanOrEqual(2);
  expect(await view.draft(newThreadDraft("ada")), "the new thread page is empty for the next one").toBe("");

  await view.rerender({ thread: ID, threads: [HOME, FRESH] });
  await until(() => messages(since).length === 1, "the first message going out");
  expect(messages(since)[0]).toMatchObject({ type: "message", text: FIRST });
  expect([view.topbar()[0], view.toasts()]).toEqual(["New thread", []]);
  for (const request of messages(since)) await acting(async () => { app.socket().receive({ type: "request_finished", rid: request["rid"], outcome: "completed" }); await Bun.sleep(5); });
  revision += 1;
  await acting(async () => { app.socket().receive({ ...HISTORY, revision }); await Bun.sleep(5); });
  await view.unmount();
});

const summary = (qualified: string) => {
  const id = qualified.slice(qualified.indexOf(":") + 1);
  return { name: id, qualified_name: qualified, sdk: qualified.slice(0, qualified.indexOf(":")), model_id: id, source: "static", hidden: false, favorite: false };
};
const MODELS = { models: { anthropic: [summary("anthropic:opus"), summary("anthropic:haiku")] }, active: "anthropic:haiku", character_default: "anthropic:opus", roles: [], include_hidden: false, favorites_only: false, favorite_count: 0, hidden_count: 0 };
const setting = (key: string, suggestions: string[]) => ({ key, kind: "string", applicability: "honored", suggestions, allow_custom: false });
const settingsOf = (model: string) => ({
  model, provider: "anthropic", model_id: model.slice(model.indexOf(":") + 1), effective_sampler: { reasoning_effort: model === "anthropic:opus" ? "high" : "low" }, saved_global: null, saved_character: null,
  setting_schema: [setting("reasoning_effort", model === "anthropic:opus" ? ["low", "high", "max"] : ["low", "medium"])], scopes: {},
});

test("a new thread's first message waits while another thread is on its way", async () => {
  app.answer((request) => {
    if (request["name"] === "create_thread") return LISTING;
    if (request["name"] === "switch_thread") return { character: "ada", thread: ID, changed: true };
    return undefined;
  });
  const view = await page();
  const since = app.socket().sent.length;
  await type(view.box(), FIRST);
  await click(view.send());
  await until(() => asked(since, "switch_thread").length === 1, "the new thread opening");
  revision += 1;
  await acting(async () => { app.socket().receive({ ...HISTORY, selected_thread: ID, revision }); await Bun.sleep(5); });
  await until(() => location.hash === "", "the chat showing");
  await view.rerender({ thread: ID, threads: [HOME, FRESH], opening: { character: "ada", thread: "elsewhere" } });
  await settle(20);
  expect(messages(since)).toEqual([]);
  await view.rerender({ thread: ID, threads: [HOME, FRESH], opening: null });
  await until(() => messages(since).length === 1, "the first message going out");
  for (const request of messages(since)) await acting(async () => { app.socket().receive({ type: "request_finished", rid: request["rid"], outcome: "completed" }); await Bun.sleep(5); });
  revision += 1;
  await acting(async () => { app.socket().receive({ ...HISTORY, revision }); await Bun.sleep(5); });
  await view.unmount();
});

test("a new thread's first message waits for Shore to take messages, and goes once the page has its thread, whatever told it so", async () => {
  const { hasFirstMessage, startThread } = await import("../../src/browser/chat/new_thread.ts");
  const { Composer } = await import("../../src/browser/chat/Composer.tsx");
  const { workspace } = app.state();
  app.answer((request) => request["name"] === "create_thread" ? LISTING : request["name"] === "switch_thread" ? { character: "ada", thread: ID, changed: true } : undefined);
  const { navigate } = await import("../../src/browser/app/route.ts");
  const { browserDraft } = await import("../../src/browser/drafts.ts");
  app.restores.push(async () => { navigate({ view: "chat" }); await browserDraft(JSON.stringify(["ada", ID])).save({ text: "", images: [] }); });
  const told = async (thread: string) => { revision += 1; await acting(async () => { app.socket().receive({ ...HISTORY, selected_thread: thread, revision }); await Bun.sleep(5); }); };
  const begin = async () => {
    await acting(async () => { const started = startThread("ada", { text: FIRST, images: [] }, []); await Bun.sleep(5); revision += 1; app.socket().receive({ ...HISTORY, selected_thread: ID, revision }); await started; });
    return app.socket().sent.length;
  };
  const end = async (since: number) => { for (const request of messages(since)) await acting(async () => { app.socket().receive({ type: "request_finished", rid: request["rid"], outcome: "completed" }); await Bun.sleep(5); }); };
  const box = async (over: Partial<ChromeSnapshot>) => <Composer state={await chrome({ thread: ID, threads: [HOME, FRESH], ...over })} character="ada" mobile={false} />;

  let since = await begin();
  const away = await mount(await box({ status: "reconnecting" }));
  await settle(20);
  expect(messages(since)).toEqual([]);
  await away.update(await box({}));
  await until(() => messages(since).length === 1, "the first message going out");
  expect(hasFirstMessage(JSON.stringify(["ada", ID])), "what is typed next doesn't go by itself").toBe(false);
  await end(since);
  await away.unmount();

  since = await begin();
  const snapshot = workspace.getSnapshot.bind(workspace);
  replace(app.restores, workspace, "getSnapshot", () => ({ ...snapshot(), opening: { character: "ada", thread: "side" } }));
  const view = await mount(await box({}));
  await settle(20);
  expect(messages(since)).toEqual([]);
  app.restores.pop()?.();
  await told(ID);
  await until(() => messages(since).length === 1, "the first message going out");
  await end(since);
  await view.unmount();
  await told("story");
});

const option = (id: string) => [...document.body.querySelectorAll<HTMLButtonElement>("[role=option]")].find((each) => each.textContent.includes(id));
const effortLevel = (level: string) => [...document.body.querySelectorAll<HTMLButtonElement>("[role=radiogroup][aria-label='Reasoning effort'] [role=radio]")].find((each) => each.textContent === level);
const chipOf = (host: HTMLElement) => [host.querySelector(".model-chip .mono")?.textContent, host.querySelector(".model-chip .chip-effort")?.textContent];

test("the new thread page offers the character's default model and its effort, not the open thread's, and what is chosen there is the new thread's, then forgotten for the next one", async () => {
  const { newThreadChoices } = await import("../../src/browser/chat/new_thread.ts");
  app.restores.push(() => { newThreadChoices.set("ada", {}); });
  app.answer((request) => {
    const args = request["args"] as Record<string, unknown>;
    if (request["name"] === "list_models") return MODELS;
    if (request["name"] === "model_settings") return settingsOf(String(args["name"]));
    if (request["name"] === "create_thread" || request["name"] === "thread_effort") return LISTING;
    if (request["name"] === "switch_thread") return { character: "ada", thread: ID, changed: true };
    return undefined;
  });
  const view = await page();
  await until(() => chipOf(view.host)[1] !== undefined, "the effort in the chip");
  expect(chipOf(view.host)).toEqual(["opus", "high"]);
  const choose = async (id: string, level?: string) => {
    await click(view.host.querySelector(".model-chip"));
    await settle();
    await click(id === "" ? document.body.querySelector(".picker-list .picker-item") : option(id));
    await settle();
    if (level !== undefined) await click(effortLevel(level));
    await click(button(document.body, "Choose"));
    await settle();
  };

  await click(view.host.querySelector(".model-chip"));
  const picker = () => document.body.querySelector("dialog");
  expect([picker()?.querySelector("h2")?.textContent, picker()?.querySelector("[role=option][aria-selected=true]")?.textContent]).toEqual(["Model for new thread", "Use ada’s defaultopus"]);
  await click(button(document.body, "Close"));
  await choose("anthropic:haiku");
  expect([chipOf(view.host), newThreadChoices.of("ada")]).toEqual([["haiku", "low"], { model: "anthropic:haiku", effort: "low" }]);
  await choose("");
  expect([chipOf(view.host), newThreadChoices.of("ada")]).toEqual([["opus", "high"], {}]);
  await choose("anthropic:haiku", "medium");
  expect([chipOf(view.host), newThreadChoices.of("ada")]).toEqual([["haiku", "medium"], { model: "anthropic:haiku", effort: "medium" }]);

  const since = app.socket().sent.length;
  await type(view.box(), FIRST);
  await click(view.send());
  await until(() => asked(since, "switch_thread").length === 1, "the new thread opening");
  expect([asked(since, "create_thread"), asked(since, "thread_effort")]).toEqual([[{ name: ID, auto_label: true, model: "anthropic:haiku", include_hidden: true }], [{ name: ID, effort: "medium" }]]);
  expect(newThreadChoices.of("ada")).toEqual({});
  await view.unmount();
});

test("the new thread page's chips: effort only where the model honours a choice of it, and a model picker with no scopes that closes once a model is picked", async () => {
  const { newThreadChoices } = await import("../../src/browser/chat/new_thread.ts");
  app.restores.push(() => { newThreadChoices.set("ada", {}); });
  let schema = (model: string) => settingsOf(model).setting_schema;
  app.answer((request) => {
    const args = request["args"] as Record<string, unknown>;
    if (request["name"] === "list_models") return MODELS;
    if (request["name"] === "model_settings") return { ...settingsOf(String(args["name"])), setting_schema: schema(String(args["name"])) };
    return undefined;
  });
  const garden = { id: "garden", name: "Garden", files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user" as const, history: [] };
  const view = await page("garden", { projects: [garden] });
  await until(() => chipOf(view.host)[1] === "high", "the effort in the chip");
  const { iconsIn } = await import("./icons.tsx");
  expect(await iconsIn(view.host.querySelector(".composer-bar") ?? view.host)).toEqual(["attach 18", "chevronUp 14", "send 18"]);
  expect(await iconsIn(view.host.querySelector(".project-choice") ?? view.host)).toEqual(["folder 16", "chevronDown 14"]);

  await click(view.host.querySelector(".model-chip"));
  await settle();
  const picker = () => document.body.querySelector("dialog");
  expect(picker()?.querySelector("[role=radiogroup][aria-label='Apply to']") === null).toBe(true);
  await click(option("anthropic:haiku"));
  await settle();
  await click(button(document.body, "Choose"));
  await until(() => picker() === null && chipOf(view.host)[1] === "low", "the chosen model's effort");

  for (const [what, offered] of [["one the model ignores", { ...setting("reasoning_effort", ["low"]), applicability: "ignored" }], ["one with no levels", setting("reasoning_effort", [])]] as const) {
    schema = () => [offered];
    await acting(() => { newThreadChoices.set("ada", { model: what === "one the model ignores" ? "anthropic:opus" : "anthropic:haiku" }); });
    await until(() => chipOf(view.host)[1] === undefined, `no effort for ${what}`);
  }
  await view.unmount();
});

test("a new thread in a project starts from the project's model and effort, an effort the model doesn't offer gives way to the model's own, and the picker goes back to the project's model", async () => {
  const { newThreadChoices } = await import("../../src/browser/chat/new_thread.ts");
  app.restores.push(() => { newThreadChoices.set("ada", {}); });
  app.answer((request) => {
    if (request["name"] === "list_models") return MODELS;
    if (request["name"] === "model_settings") return settingsOf(String((request["args"] as Record<string, unknown>)["name"]));
    return undefined;
  });
  const made = { files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user" as const, history: [] };
  const garden = { ...made, id: "garden", name: "Garden", chat_model: "anthropic:haiku", reasoning_effort: "medium" };
  const other = { ...made, id: "other", name: "Other", chat_model: "anthropic:haiku" };
  const threads = [{ ...HOME, project: "other" }];
  const back = async (host: HTMLElement) => {
    await click(host.querySelector(".model-chip"));
    await until(() => document.body.querySelector("[role=option]") !== null, "the models being listed");
    const first = document.body.querySelector(".picker-list .picker-item")?.textContent;
    await click(option("anthropic:opus"));
    await settle();
    await click(button(document.body, "Choose"));
    return first;
  };

  const view = await page("garden", { projects: [garden, other], threads });
  await until(() => chipOf(view.host)[1] !== undefined, "the effort in the chip");
  expect(chipOf(view.host)).toEqual(["haiku", "medium"]);
  expect(await back(view.host)).toBe("Use Garden’s modelhaiku");
  await until(() => chipOf(view.host)[1] === "high", "the chosen model's own effort");
  expect(chipOf(view.host)).toEqual(["opus", "high"]);
  await acting(() => { newThreadChoices.set("ada", { model: "anthropic:opus" }); });
  await settle(20);
  expect(chipOf(view.host), "the project's effort is not one of its").toEqual(["opus", "high"]);
  await acting(() => { newThreadChoices.set("ada", { effort: "low" }); });
  await until(() => chipOf(view.host)[1] === "low", "the effort chosen for the thread");
  expect(chipOf(view.host)).toEqual(["haiku", "low"]);
  await view.unmount();
  newThreadChoices.set("ada", {});

  const loose = await page(undefined, { projects: [garden, other], threads });
  await until(() => chipOf(loose.host)[1] !== undefined, "the effort in the chip");
  expect([chipOf(loose.host), await back(loose.host)], "nothing comes from the project of the thread that was open before").toEqual([["opus", "high"], "Use ada’s defaultopus"]);
  await loose.unmount();
});

test("a model asked for from elsewhere is chosen for the new thread, and the thread opened before is left alone", async () => {
  const { newThreadChoices } = await import("../../src/browser/chat/new_thread.ts");
  const { openConversationDialog } = await import("../../src/browser/app/intents.ts");
  app.restores.push(() => { newThreadChoices.set("ada", {}); });
  app.answer((request) => request["name"] === "list_models" ? MODELS : request["name"] === "model_settings" ? settingsOf(String((request["args"] as Record<string, unknown>)["name"])) : undefined);
  const view = await page();
  const since = app.socket().sent.length;
  await acting(() => { openConversationDialog("model"); });
  await settle();
  expect(document.body.querySelector("dialog h2")?.textContent).toBe("Model for new thread");
  await click(option("anthropic:haiku"));
  await settle();
  await click(button(document.body, "Choose"));
  await settle();
  expect([newThreadChoices.of("ada"), location.hash, view.toasts()]).toEqual([{ model: "anthropic:haiku", effort: "low" }, "#new", []]);
  expect(["thread_model", "switch_model", "thread_effort"].flatMap((name) => asked(since, name))).toEqual([]);
  await view.unmount();
});

const PROJECT = { files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user" as const, history: [] };
const GARDEN = { ...PROJECT, id: "garden", name: "Garden" };
const PROJECTS = [GARDEN, { ...PROJECT, id: "boat", name: "boat" }, { ...PROJECT, id: "attic", name: "Attic", archived: "2026-11-02T00:00:00Z" }];

test("a new thread in a project shows the project in its trail and on its project button, and is made in the project", async () => {
  const { parseRoute } = await import("../../src/browser/app/routing.ts");
  app.answer((request) => {
    if (request["name"] === "create_thread") return LISTING;
    if (request["name"] === "switch_thread") return { character: "ada", thread: ID, changed: true };
    return undefined;
  });
  const view = await page("garden", { projects: [GARDEN] });
  const chip = (host: HTMLElement) => [host.querySelector(".empty .project-choice")?.textContent, host.querySelector(".project-choice")?.getAttribute("aria-label"), host.querySelector(".project-choice")?.classList.contains("on")];
  expect(view.empty()).toEqual(["New thread with ada", "Send a message to start the thread and generate its title. Project instructions and pinned files will be included for ada."]);
  expect([view.host.querySelector(".topbar-crumb")?.textContent, chip(view.host)]).toEqual(["Garden", ["Garden", "Project: Garden. Choose a project", true]]);
  const since = app.socket().sent.length;
  await type(view.box(), FIRST);
  await click(view.send());
  await until(() => asked(since, "switch_thread").length === 1, "the new thread opening");
  expect(asked(since, "create_thread")).toEqual([{ name: ID, auto_label: true, project: "garden" }]);
  await view.unmount();

  const unknown = await page("ghost");
  expect([unknown.empty()[0], unknown.empty()[1], unknown.host.querySelector(".topbar-crumb")?.textContent, chip(unknown.host)]).toEqual(["New thread with ada", "Send a message to start the thread and generate its title.", "ghost", ["ghost", "Project: ghost. Choose a project", true]]);
  await click(unknown.host.querySelector(".topbar-crumb"));
  expect(parseRoute(location.hash)).toEqual({ view: "project", id: "ghost" });
  await unknown.unmount();

  const filed = await page("garden", { projects: [{ ...GARDEN, folder: "outside" }] });
  const crumbs = () => [...filed.host.querySelectorAll<HTMLElement>(".topbar-path .topbar-crumb")];
  expect([filed.host.querySelector(".topbar-title")?.textContent, crumbs().map((each) => each.textContent)]).toEqual(["ada/outside/Garden/New thread", ["outside", "Garden"]]);
  await click(crumbs()[0]);
  expect(parseRoute(location.hash)).toEqual({ view: "projects", folder: "outside" });
  await filed.unmount();

  const kept = await page("garden", { projects: [{ ...GARDEN, folder: "outside", archived: "2026-11-02T00:00:00Z" }] });
  expect(kept.host.querySelector(".topbar-path")?.textContent, "an archived project is in no folder on the Projects page").toBe("ada/Garden");
  await kept.unmount();
});

test("the new thread page's project button lists the live projects by name, marks the one chosen, and takes what was typed along to another or out of them all, in place of the page it was on", async () => {
  const { newThreadDraft } = await import("../../src/browser/chat/new_thread.ts");
  const view = await page(undefined, { projects: PROJECTS });
  const chip = () => view.host.querySelector<HTMLButtonElement>(".project-choice");
  const menu = async () => {
    if (chip()?.getAttribute("aria-expanded") !== "true") await click(chip());
    return [...document.body.querySelectorAll<HTMLButtonElement>("[role=menu][aria-label='Project'] [role=menuitem]")];
  };
  const choose = async (name: string) => {
    const item = (await menu()).find((each) => each.querySelector(".menu-label")?.textContent === name);
    await acting(async () => { item?.click(); await Bun.sleep(5); });
    await view.rerender({});
  };
  const drafts = async () => Promise.all([undefined, "garden", "boat"].map(async (project) => await view.draft(newThreadDraft("ada", project))));
  expect([chip()?.textContent, chip()?.classList.contains("on"), (await menu()).map((item) => [item.querySelector(".menu-label")?.textContent, item.getAttribute("aria-current")])]).toEqual(["Choose a project", false, [["No project", "true"], ["boat", null], ["Garden", null], ["New project…", null]]]);
  await type(view.box(), "Water the roses");
  await until(async () => (await drafts())[0] === "Water the roses", "the draft being kept");
  const entries = history.length;
  await choose("Garden");
  await until(() => view.box()?.value === "Water the roses", "the words following");
  expect([location.hash, history.length, chip()?.textContent, view.empty()[0], await drafts()]).toEqual(["#new/garden", entries, "Garden", "New thread with ada", ["", "Water the roses", ""]]);
  expect((await menu()).map((item) => item.getAttribute("aria-current"))).toEqual([null, null, "true", null]);
  await choose("Garden");
  expect([location.hash, await drafts()], "the one it is in changes nothing").toEqual(["#new/garden", ["", "Water the roses", ""]]);
  await choose("boat");
  await until(() => view.box()?.value === "Water the roses", "the words following again");
  await choose("No project");
  await until(() => view.box()?.value === "Water the roses", "the words coming back");
  expect([location.hash, chip()?.textContent, await drafts()]).toEqual(["#new", "Choose a project", ["Water the roses", "", ""]]);
  await view.unmount();
});

test("choosing a project keeps what was already half written there, under what is brought along, pictures too, and with nothing typed shows what is there", async () => {
  const { browserDraft } = await import("../../src/browser/drafts.ts");
  const { chooseProject, newThreadDraft } = await import("../../src/browser/chat/new_thread.ts");
  const { replaceRoute } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { replaceRoute({ view: "chat" }); });
  const [none, garden] = [undefined, "garden"].map((project) => browserDraft(newThreadDraft("ada", project)));
  if (none === undefined || garden === undefined) throw new Error("no drafts");
  const picture = (filename: string) => ({ filename, mime_type: "image/png", file: new Blob(["hi"]) });
  await none.save({ text: "Brought along", images: [picture("new.png")] });
  await garden.save({ text: "Already there", images: [picture("old.png")] });
  await chooseProject("ada", undefined, "garden");
  const held = async () => (await Promise.all([none.load(), garden.load()])).map(({ text, images }) => [text, images.map((image) => image.filename)]);
  expect([location.hash, await held()]).toEqual(["#new/garden", [["", []], ["Brought along\n\nAlready there", ["new.png", "old.png"]]]]);
  const saves = [spyOn(none, "save"), spyOn(garden, "save")];
  await chooseProject("ada", undefined, "garden");
  expect([await held(), saves.map((save) => save.mock.calls.length)], "nothing typed leaves both as they are, and saves neither").toEqual([[["", []], ["Brought along\n\nAlready there", ["new.png", "old.png"]]], [0, 0]]);
  for (const save of saves) save.mockRestore();
  await none.save({ text: "", images: [picture("only.png")] });
  await chooseProject("ada", undefined, "garden");
  expect((await held())[1], "a picture alone is brought too").toEqual(["Brought along\n\nAlready there", ["only.png", "new.png", "old.png"]]);
  const dozen = (kind: string) => Array.from({ length: 12 }, (_, index) => `${kind}${String(index)}.png`);
  await garden.save({ text: "", images: dozen("there").map(picture) });
  await none.save({ text: "", images: dozen("brought").map(picture) });
  await chooseProject("ada", undefined, "garden");
  expect((await garden.load()).images.map(({ filename }) => filename), "more pictures than one message can have are all kept").toEqual([...dozen("brought"), ...dozen("there")]);
  await garden.save({ text: "", images: [] });
});

test("words that can't be saved with the project they are brought to stay where they were typed", async () => {
  const { browserDraft } = await import("../../src/browser/drafts.ts");
  const { chooseProject, newThreadDraft } = await import("../../src/browser/chat/new_thread.ts");
  const { replaceRoute } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { replaceRoute({ view: "chat" }); });
  const [none, garden] = [browserDraft(newThreadDraft("ada")), browserDraft(newThreadDraft("ada", "garden"))];
  await none.save({ text: "Water the roses", images: [] });
  const full = spyOn(garden, "save").mockImplementation(async () => { await Promise.resolve(); throw new Error("Draft storage is full"); });
  expect(await outcomeOf(chooseProject("ada", undefined, "garden"))).toThrow("Draft storage is full");
  full.mockRestore();
  expect((await none.load()).text).toBe("Water the roses");
  await none.save({ text: "", images: [] });
});

test("with no project to choose the project button still makes one, and nothing can be chosen while the first message is going", async () => {
  app.answer((request) => request["name"] === "create_thread" ? HOLD : undefined);
  const view = await page(undefined, { projects: [{ ...GARDEN, archived: "2026-11-02T00:00:00Z" }] });
  const items = () => [...document.body.querySelectorAll<HTMLButtonElement>("[role=menu][aria-label='Project'] [role=menuitem]")];
  await click(view.host.querySelector(".project-choice"));
  expect(items().map((item) => [item.textContent, item.disabled])).toEqual([["No project", false], ["New project…", false]]);
  await click(items()[1]);
  expect(document.body.querySelector("dialog h2")?.textContent).toBe("New project");
  await click(button(document.body, "Cancel"));
  await view.rerender({ projects: PROJECTS });
  await type(view.box(), FIRST);
  await click(view.send());
  await click(view.host.querySelector(".project-choice"));
  expect(items().map((item) => item.disabled)).toEqual([true, true, true, true]);
  await view.unmount();
});

test("a thread that can't be made is said so, and the first message stays in the box with nothing sent", async () => {
  app.answer((request) => {
    if (request["name"] === "create_thread") throw new Error("a thread named lighthouse already exists");
    return undefined;
  });
  const view = await page();
  const since = app.socket().sent.length;
  await type(view.box(), "Lighthouse");
  await click(view.send());
  await until(() => view.toasts().length === 1, "the refusal");
  expect(view.toasts()).toEqual([["a thread named lighthouse already exists", "error"]]);
  expect([view.box()?.value, location.hash, asked(since, "switch_thread"), messages(since)]).toEqual(["Lighthouse", "#new", [], []]);
  await view.unmount();
});

test("a first message whose thread name turns out to be taken starts the thread under the next free name", async () => {
  app.answer((request) => {
    if (request["name"] === "list_threads") return { ...LISTING, threads: [HOME, { ...HOME, id: "lighthouse" }] };
    if (request["name"] !== "create_thread") return undefined;
    if ((request["args"] as { name: string }).name === "lighthouse") throw new Error("taken");
    return HOLD;
  });
  const view = await page();
  const since = app.socket().sent.length;
  await type(view.box(), "Lighthouse");
  await click(view.send());
  await until(() => asked(since, "create_thread").length === 2, "a second name being tried");
  expect([asked(since, "create_thread").map((args) => (args as { name: string }).name), view.toasts()]).toEqual([["lighthouse", "lighthouse-2"], []]);
  const held = app.sent(since).filter((request) => request["name"] === "create_thread").at(-1)?.["rid"];
  await acting(async () => { app.socket().receive({ type: "request_finished", rid: held, outcome: "failed", error: { code: "invalid_request", message: "enough" } }); await Bun.sleep(5); });
  await view.unmount();
});

test("the first message starts one thread however often it is sent, and none when it is empty, too big, or Shore is away; after a refusal it can be sent again", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  const { browserDraft } = await import("../../src/browser/drafts.ts");
  const { newThreadDraft } = await import("../../src/browser/chat/new_thread.ts");
  let refuse = true;
  app.answer((request) => {
    if (request["name"] === "create_thread") return refuse ? new Error("not now") : HOLD;
    return undefined;
  });
  const view = await page();
  const since = app.socket().sent.length;
  const enter = async () => { await acting(() => { view.box()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); }); await settle(); };
  await enter();
  expect(asked(since, "create_thread"), "an empty box starts nothing").toEqual([]);
  await acting(() => browserDraft(newThreadDraft("ada")).save({ text: "With a bad name", images: [{ filename: "x".repeat(300), mime_type: "image/png", file: new Blob(["hi"]) }] }));
  await acting(() => { navigate({ view: "chat" }); });
  await view.rerender({});
  await acting(() => { navigate({ view: "new" }); });
  await view.rerender({});
  await until(() => view.box()?.value === "With a bad name", "the saved draft");
  await enter();
  expect([asked(since, "create_thread"), view.toasts()]).toEqual([[], [["Attachment filename or media type is too long", "error"]]]);
  await acting(() => browserDraft(newThreadDraft("ada")).save({ text: "", images: [] }));
  await acting(() => { navigate({ view: "chat" }); });
  await view.rerender({});
  await acting(() => { navigate({ view: "new" }); });
  await view.rerender({});
  await type(view.box(), "Lighthouse");
  await view.rerender({ status: "reconnecting" });
  await enter();
  expect(asked(since, "create_thread"), "nothing while Shore is away").toEqual([]);
  await view.rerender({ status: "ready" });
  await enter();
  await until(() => view.toasts().length === 2, "the refusal");
  const sending = () => [view.send()?.getAttribute("aria-label"), view.send()?.disabled];
  expect(sending()).toEqual(["Send", false]);
  refuse = false;
  await enter();
  expect(sending()).toEqual(["Sending", true]);
  await enter();
  await settle(20);
  expect(asked(since, "create_thread")).toEqual([{ name: "lighthouse", auto_label: true }, { name: "lighthouse", auto_label: true }]);
  const held = app.sent(since).filter((request) => request["name"] === "create_thread").at(-1)?.["rid"];
  await acting(async () => { app.socket().receive({ type: "request_finished", rid: held, outcome: "cancelled" }); await Bun.sleep(5); });
  await until(() => view.toasts().length === 3, "the held thread's end being said");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  await acting(() => { for (const toast of toasts.getSnapshot()) toasts.dismiss(toast.id); });
  await view.unmount();
});

test("a thread that is made but can't be opened leaves the address as it was", async () => {
  app.answer((request) => {
    if (request["name"] === "create_thread") return LISTING;
    if (request["name"] === "switch_thread") throw new Error("the thread could not be opened");
    return undefined;
  });
  const view = await page();
  const [from, entries] = [location.pathname, history.length];
  const since = app.socket().sent.length;
  await type(view.box(), "Something that won't open");
  await click(view.send());
  await until(() => view.toasts().length === 1, "the refusal");
  expect([location.pathname, location.hash, history.length, messages(since)]).toEqual([from, "#new", entries, []]);
  const { takeFirstMessage } = await import("../../src/browser/chat/new_thread.ts");
  expect(takeFirstMessage(JSON.stringify(["ada", "something-that-won-t-open"])), "opening the thread later doesn't send the message by itself").toBe(false);
  await view.unmount();
});

test("on the new thread page the box's keys are only typing: Up doesn't edit a last message, and no key is held back", async () => {
  const view = await page();
  let edits = 0;
  const edit = () => { edits += 1; };
  addEventListener("shore:edit-last", edit);
  app.restores.push(() => { removeEventListener("shore:edit-last", edit); });
  const keys: boolean[] = [];
  await acting(() => {
    for (const key of ["ArrowUp", "Escape", "a"]) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      view.box()?.dispatchEvent(event);
      keys.push(event.defaultPrevented);
    }
  });
  expect([keys, edits]).toEqual([[false, false, false], 0]);
  await view.unmount();
});

test("what is chosen for a new thread is kept per character, an effort on its own included, and only those still listening hear of a change", async () => {
  const { newThreadChoices } = await import("../../src/browser/chat/new_thread.ts");
  app.restores.push(() => { newThreadChoices.set("ada", {}); newThreadChoices.set("bo", {}); });
  const heard: string[] = [];
  const leave = newThreadChoices.subscribe(() => { heard.push("first"); });
  newThreadChoices.subscribe(() => { heard.push("second"); });
  newThreadChoices.set("ada", { effort: "high" });
  leave();
  newThreadChoices.set("bo", { model: "anthropic:opus" });
  expect([newThreadChoices.of("ada"), newThreadChoices.of("bo"), heard]).toEqual([{ effort: "high" }, { model: "anthropic:opus" }, ["first", "second", "second"]]);
  const starting: boolean[] = [];
  const done = newThreadChoices.subscribe(() => { starting.push(newThreadChoices.starting); });
  await newThreadChoices.whileStarting(async () => { await Promise.resolve(); });
  done();
  expect(starting).toEqual([true, false]);
});

test("a message half written on the new thread page is still there when the page comes back, and is gone once it has started a thread", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  const { newThreadDraft } = await import("../../src/browser/chat/new_thread.ts");
  app.answer((request) => {
    if (request["name"] === "create_thread") return LISTING;
    if (request["name"] === "switch_thread") return { character: "ada", thread: ID, changed: true };
    return undefined;
  });
  const view = await page();
  await type(view.box(), "Half a thought");
  await until(async () => await view.draft(newThreadDraft("ada")) === "Half a thought", "the draft being kept");
  expect(await view.draft(newThreadDraft("bo")), "kept apart from another character's new thread page").toBe("");
  expect(await view.draft(JSON.stringify(["ada", "story"])), "and from the open thread's box").not.toBe("Half a thought");
  await acting(() => { navigate({ view: "chat" }); });
  await view.rerender({});
  expect(view.box()?.value).not.toBe("Half a thought");
  await acting(() => { navigate({ view: "new" }); });
  await view.rerender({});
  await until(() => view.box()?.value === "Half a thought", "the kept draft coming back");
  await click(view.send());
  await until(() => location.hash !== "#new", "the thread opening");
  await until(async () => await view.draft(newThreadDraft("ada")) === "", "the new page's draft being cleared");
  await view.unmount();
});

test("a new thread's id is its first five words made safe, or thread when there are none, and never one already taken", async () => {
  const { newThreadId } = await import("../../src/browser/chat/new_thread.ts");
  expect(newThreadId(FIRST, [])).toBe(ID);
  expect(newThreadId("  Hello   there ", ["hello-there"])).toBe("hello-there-2");
  expect(newThreadId("", [])).toBe("thread");
  expect(newThreadId("灯台", ["thread"])).toBe("thread-2");
});

test("a thread waiting for its name is shown as New thread, and the new thread page marks no thread in the sidebar", async () => {
  const { threadLabel } = await import("../../src/browser/sidebar/order.ts");
  expect([threadLabel(FRESH), threadLabel({ ...FRESH, label: "Lighthouse photos" }), threadLabel(HOME)]).toEqual(["New thread", "Lighthouse photos", "story"]);
  const woken = (note: string, label?: string) => threadLabel({ ...FRESH, ...(label === undefined ? {} : { label }), wake: { reminder: 1, note, at: "2026-11-09T00:00:00Z" } });
  expect([woken(" Trim the wick.\nThen fill the oil."), woken("Trim the wick.", "The lamp"), woken("x".repeat(60)), woken("x".repeat(61)), woken(" ")], "a wake with no name goes by what its reminder says").toEqual(["Trim the wick.", "The lamp", "x".repeat(60), `${"x".repeat(59)}…`, "New thread"]);
  const { parseRoute, routeHash } = await import("../../src/browser/app/routing.ts");
  expect([parseRoute("#new"), routeHash({ view: "new" })]).toEqual([{ view: "new" }, "#new"]);
});
