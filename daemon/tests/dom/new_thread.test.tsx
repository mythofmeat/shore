import { expect, spyOn, test } from "bun:test";

import type { ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { HISTORY, LISTING } from "./daemon.ts";
import { acting, click, mount, type } from "./dom.ts";

const app = useApp();
const settle = async (ms = 5) => { await acting(() => Bun.sleep(ms)); };
const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", compaction: true, home: true, current: true };
const ID = "lighthouse-photos-from-yesterday-please";
const FIRST = "Lighthouse photos from yesterday, please sort them";
const FRESH: ThreadView = { id: ID, auto_label: true, created_at: "2026-12-13T00:00:00Z", compaction: false, home: false, current: true };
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

async function page() {
  const { navigate } = await import("../../src/browser/app/route.ts");
  const { Chat } = await import("../../src/browser/chat/Chat.tsx");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const { browserDraft } = await import("../../src/browser/drafts.ts");
  const { newThreadDraft } = await import("../../src/browser/chat/new_thread.ts");
  const shown = spyOn(toasts, "show");
  const clear = async () => { for (const key of [newThreadDraft("ada"), JSON.stringify(["ada", ID])]) await browserDraft(key).save({ text: "", images: [] }); };
  await clear();
  app.restores.push(() => { shown.mockRestore(); navigate({ view: "chat" }); });
  await acting(() => { navigate({ view: "new" }); });
  const element = (state: ChromeSnapshot) => <Chat state={state} sidebarOpen toggleSidebar={() => {}} mobile={false} fresh={location.hash === "#new"} />;
  const view = await mount(element(await chrome()));
  const attach = () => view.host.querySelector<HTMLButtonElement>("[aria-label='Attach files']");
  await until(() => attach()?.disabled === false, "the draft loading");
  return {
    ...view,
    unmount: async () => { await view.unmount(); await acting(clear); },
    rerender: async (over: Partial<ChromeSnapshot>) => { await view.update(element(await chrome(over))); await settle(); },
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
  expect(view.empty()).toEqual(["New thread with ada", "Your first message starts it and gives it its name."]);
  expect(view.box()?.placeholder).toBe("Message ada");

  const since = app.socket().sent.length;
  await type(view.box(), FIRST);
  await click(view.send());
  await until(() => asked(since, "switch_thread").length === 1, "the new thread opening");
  expect(asked(since, "create_thread")).toEqual([{ name: ID, auto_label: true }]);
  expect(messages(since), "nothing is sent before the thread is open").toEqual([]);
  revision += 1;
  await acting(async () => { app.socket().receive({ ...HISTORY, selected_thread: ID, revision }); await Bun.sleep(5); });
  await until(() => location.hash === "", "the chat showing");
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
  const chips = () => [view.host.querySelector(".model-chip")?.textContent, view.host.querySelector(".effort-chip")?.textContent];
  await until(() => chips()[1] !== undefined, "the effort chip");
  expect(chips()).toEqual(["opus", "Effort high"]);

  await click(view.host.querySelector(".model-chip"));
  const picker = () => document.body.querySelector("dialog");
  expect([picker()?.querySelector("h2")?.textContent, picker()?.querySelector(".form-text")?.textContent]).toEqual(["Model for the new thread", "Currently using anthropic:opus."]);
  await click([...document.body.querySelectorAll<HTMLButtonElement>("[role=option]")].find((option) => option.textContent.includes("anthropic:haiku")));
  await until(() => chips()[1] === "Effort low", "the chosen model's effort");
  expect(chips()).toEqual(["haiku", "Effort low"]);
  const effort = async (level: string) => {
    await click(view.host.querySelector(".effort-chip"));
    await click([...document.body.querySelectorAll<HTMLElement>("[role=menuitem]")].find((item) => item.textContent.startsWith(level)));
  };
  await effort("medium");
  expect([chips(), newThreadChoices.of("ada")]).toEqual([["haiku", "Effort medium"], { model: "anthropic:haiku", effort: "medium" }]);
  await effort("Reset to default");
  expect([chips(), newThreadChoices.of("ada")]).toEqual([["haiku", "Effort low"], { model: "anthropic:haiku" }]);
  await effort("medium");

  const since = app.socket().sent.length;
  await type(view.box(), FIRST);
  await click(view.send());
  await until(() => asked(since, "switch_thread").length === 1, "the new thread opening");
  expect([asked(since, "create_thread"), asked(since, "thread_effort")]).toEqual([[{ name: ID, auto_label: true, model: "anthropic:haiku" }], [{ name: ID, effort: "medium" }]]);
  expect(newThreadChoices.of("ada")).toEqual({});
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

test("a new thread's id is its first five words made safe, or thread when there are none, and never one already taken", async () => {
  const { newThreadId } = await import("../../src/browser/chat/new_thread.ts");
  expect(newThreadId(FIRST, [])).toBe(ID);
  expect(newThreadId("  Hello   there ", ["hello-there"])).toBe("hello-there-2");
  expect(newThreadId("", [])).toBe("thread");
  expect(newThreadId("灯台", ["thread"])).toBe("thread-2");
});

test("a thread waiting for its name is shown as New thread, and the new thread page marks no thread in the sidebar", async () => {
  const { threadLabel } = await import("../../src/browser/sidebar/Sidebar.tsx");
  expect([threadLabel(FRESH), threadLabel({ ...FRESH, label: "Lighthouse photos" }), threadLabel(HOME)]).toEqual(["New thread", "Lighthouse photos", "story"]);
  const { parseRoute, routeHash } = await import("../../src/browser/app/routing.ts");
  expect([parseRoute("#new"), routeHash({ view: "new" })]).toEqual([{ view: "new" }, "#new"]);
});
