import { afterAll, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";

import type { ReminderView, ProjectView, ThreadView } from "../../src/protocol/operations.ts";
import type { Frame } from "../../src/browser/pages/Page.tsx";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";
import { iconsIn } from "./icons.tsx";

setSystemTime(new Date("2026-12-15T12:00:00.000Z"));
const app = useApp();
afterAll(() => { setSystemTime(); });
const answer = (more: (request: Record<string, unknown>) => unknown = () => undefined) => {
  app.answer((request) => request["name"] === "switch_thread" ? { character: "ada", thread: (request["args"] as { name: string }).name, changed: false } : more(request));
};
beforeEach(() => { answer(); });
const settle = async (ms = 5) => { await acting(() => Bun.sleep(ms)); };
const YEAR = 2026;
const AT = `${String(YEAR)}-03-04T15:30:00.000Z`;
const day = (at: string) => new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }).format(Date.parse(at));
const weekday = (at: string) => new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" }).format(Date.parse(at));
const clock = (at: string) => new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(Date.parse(at));
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const thread = (id: string, more: Partial<ThreadView> = {}): ThreadView => ({ id, created_at: AT, current: false, ...more });
const project = (id: string, name: string, more: Partial<ProjectView> = {}): ProjectView => ({ id, name, files: [], created_at: AT, created_by: "user", history: [], ...more });
const reminder = (id: number, more: Partial<ReminderView> = {}): ReminderView => ({ id, at: AT, note: `Note ${String(id)}`, created_at: AT, created_by: "character", ...more });

const MODELS = {
  models: { anthropic: [{ name: "fable", qualified_name: "anthropic:fable", sdk: "anthropic", model_id: "fable", source: "static", hidden: false, favorite: false }] },
  active: null, roles: [], include_hidden: false, favorites_only: false, favorite_count: 0, hidden_count: 0,
};

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "main", threads: [], projects: [], reminders: [], requests: [], opening: null, ...over };
}

async function render(page: "project" | "activity" | "archived" | "hidden", over: Partial<ChromeSnapshot> = {}, id = "garden") {
  const { ProjectPage } = await import("../../src/browser/pages/ProjectPage.tsx");
  const { ActivityPage } = await import("../../src/browser/pages/ActivityPage.tsx");
  const { ArchivedPage } = await import("../../src/browser/pages/ArchivedPage.tsx");
  const { HiddenPage } = await import("../../src/browser/pages/HiddenPage.tsx");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const { navigate, useRoute } = await import("../../src/browser/app/route.ts");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); navigate({ view: "chat" }); });
  const toggles: string[] = [];
  function Activity({ frame }: { frame: Frame }) {
    const route = useRoute();
    return route.view === "activity" ? <ActivityPage frame={frame} list={route.list} project={route.project} /> : <ActivityPage frame={frame} />;
  }
  const element = (state: ChromeSnapshot, sidebarOpen = true, mobile = false) => {
    const frame = { state, sidebarOpen, mobile, toggleSidebar: () => { toggles.push("toggle"); } };
    return page === "project" ? <ProjectPage frame={frame} id={id} /> : page === "activity" ? <Activity frame={frame} /> : page === "hidden" ? <HiddenPage frame={frame} /> : <ArchivedPage frame={frame} />;
  };
  const view = await mount(element(await chrome(over)));
  const text = (selector: string) => [...view.host.querySelectorAll(selector)].map((each) => each.textContent ?? "");
  return {
    ...view, toggles,
    text,
    rerender: async (more: Partial<ChromeSnapshot>, sidebarOpen = true, mobile = false) => { await view.update(element(await chrome({ ...over, ...more }), sidebarOpen, mobile)); },
    toasts: () => shown.mock.calls.map(([message, tone]) => tone === undefined ? message : [message, tone]),
    crumbs: () => text(".topbar-title > *"),
    rows: (label: string) => [...view.host.querySelectorAll(`ul[aria-label='${label}'] > li`)],
  };
}

const asked = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);

async function until(holds: () => boolean, what: string): Promise<void> {
  const deadline = performance.now() + 5_000;
  while (!holds()) {
    if (performance.now() > deadline) throw new Error(`${what} never happened`);
    await settle(2);
  }
}

async function visit(hash: string): Promise<void> {
  const { replaceRoute } = await import("../../src/browser/app/route.ts");
  const { parseRoute } = await import("../../src/browser/app/routing.ts");
  await acting(() => { replaceRoute(parseRoute(hash)); });
}

describe("the words for a project's history", () => {
  test("say who did what", async () => {
    const { changeWords } = await import("../../src/browser/pages/ProjectPage.tsx");
    const by = (more: object, who: "user" | "character" = "user") => changeWords({ at: AT, by: who, ...more }, "ada");
    expect([
      by({ made: true }), by({ made: true }, "character"), by({ renamed: "Lawn" }),
      by({ instructions: "set" }), by({ instructions: "changed" }, "character"), by({ instructions: "cleared" }),
      by({ archived: true }), by({ archived: false }),
      by({ added: ["a.md"] }), by({ added: ["a.md", "b.md"] }), by({ added: ["a.md", "b.md", "c.md"], removed: ["d.md"] }), by({ removed: ["d.md", "e.md"] }),
      by({ added: [], removed: [] }), by({}),
      by({ folder: "rp" }), by({ folder: "" }, "character"),
      by({ model: "anthropic:fable" }), by({ model: "" }, "character"),
      by({ effort: "high" }), by({ effort: "" }, "character"),
    ]).toEqual([
      "You created the project", "ada created the project", "You renamed it “Lawn”",
      "You added the instructions", "ada changed the instructions", "You cleared the instructions",
      "You archived it", "You unarchived it",
      "You added a.md", "You added a.md and b.md", "You added a.md, b.md and c.md and removed d.md", "You removed d.md and e.md",
      "You reordered the files", "You reordered the files",
      "You moved it to rp", "ada removed it from its folder",
      "You set the model to fable", "ada cleared the model",
      "You set the reasoning effort to high", "ada cleared the reasoning effort",
    ]);
  });
});

describe("a project's page", () => {
  test("shows its live threads newest first with their age, turns and unread, its reminders, what it adds to every thread, and its latest history", async () => {
    const history = [
      { at: AT, by: "user" as const, made: true },
      ...["a", "b", "c", "d", "e"].map((name) => ({ at: AT, by: "character" as const, added: [`${name}.md`] })),
      { at: AT, by: "user" as const, renamed: "Garden" },
    ];
    const view = await render("project", {
      threads: [
        thread("old", { project: "garden", label: "Old one", last_active: ago(3 * DAY), turns: 1 }),
        thread("new", { project: "garden", auto_label: true, last_active: ago(2 * HOUR), turns: 12, unread: 2 }),
        thread("fresh", { project: "garden", created_at: ago(DAY) }),
        thread("started", { project: "garden", last_active: ago(4 * DAY), turns: 0 }),
        thread("gone", { project: "garden", archived: AT }),
        thread("elsewhere"),
      ],
      projects: [project("garden", "Garden", { instructions: "Water often.", files: ["notes/plan.md", "!date"], created_by: "character", history })],
      reminders: [reminder(1, { project: "garden", every: "1d" }), reminder(2)],
    });
    expect(view.crumbs()).toEqual(["ada", "/", "Projects", "/", "Garden"]);
    expect(view.text(".pg-title")).toEqual(["Garden"]);
    expect(view.text(".pg-sub")).toEqual([`Created ${day(AT)} by ada.`]);
    expect(view.text(".pg-actions")).toEqual(["New thread in Garden"]);
    expect([view.text(".pg-title-row .button"), view.text(".pg-h2")], "the project is edited from beside its name, not from beside what it adds").toEqual([["Edit project"], ["Threads4", "Reminders", "Project context"]]);
    expect(view.rows("Threads").map((row) => [row.querySelector(".pg-name")?.textContent, row.querySelector(".pg-facts")?.textContent, row.querySelector(".unread-dot") !== null])).toEqual([
      ["New thread", "2h · 12 turns", true],
      ["fresh", "No messages yet", false],
      ["Old one", "3d · 1 turn", false],
      ["started", "4d", false],
    ]);
    expect(view.rows("Reminders").map((row) => row.getAttribute("data-reminder"))).toEqual(["1"]);
    expect(view.text(".pg-instructions")).toEqual(["InstructionsWater often."]);
    expect(view.text(".pg-file")).toEqual(["notes/plan.md", "!date"]);
    expect([...view.host.querySelectorAll(".pg-file svg")].length).toBe(2);
    expect(view.text(".pg-history > div")).toEqual([
      `You renamed it “Garden” · ${day(AT)}`, ...["e", "d", "c", "b", "a"].map((name) => `ada added ${name}.md · ${day(AT)}`),
    ]);
    expect(view.text(".pg-aside")).toEqual(["Archive project…"]);
    expect(view.rows("Threads").map((row) => row.querySelector(".pg-open")?.getAttribute("title")?.startsWith("Last message ")), "pointing at one says when it last spoke").toEqual([true, false, true, true]);
  });

  test("opens a thread, starts one in the project, and leads back to all projects or to those in its folder", async () => {
    const { parseRoute } = await import("../../src/browser/app/routing.ts");
    const route = () => parseRoute(location.hash);
    const view = await render("project", { threads: [thread("one", { project: "garden" })], projects: [project("garden", "Garden", { folder: "Beds" })] });
    expect(view.text(".pg-sub")).toEqual([`In Beds. Created ${day(AT)}.`]);
    await click(button(view.host, "New thread in Garden"));
    expect(route()).toEqual({ view: "new", project: "garden" });
    await click(button(view.host, "Beds"));
    expect(route()).toEqual({ view: "projects", folder: "Beds" });
    await click(button(view.host, "Projects"));
    expect(route()).toEqual({ view: "projects" });
    const since = app.socket().sent.length;
    await click(view.rows("Threads")[0]?.querySelector(".pg-open"));
    expect(route()).toEqual({ view: "chat" });
    await until(() => asked(since, "switch_thread").length === 1, "the thread opening");
    expect(asked(since, "switch_thread")).toEqual([{ name: "one", resync: true }]);
  });

  test("pins the project to the sidebar and unpins it, with or without Shore", async () => {
    const { pinnedProjects } = app.state();
    app.restores.push(() => { pinnedProjects.set("ada", "garden", false); });
    const view = await render("project", { projects: [project("garden", "Garden")], status: "connecting" });
    const pin = () => view.host.querySelector<HTMLButtonElement>(".pg-title-actions .icon-button");
    expect([pin()?.getAttribute("aria-label"), pin()?.getAttribute("aria-pressed")]).toEqual(["Pin Garden to the sidebar", "false"]);
    await click(pin());
    expect([pin()?.getAttribute("aria-label"), pin()?.getAttribute("aria-pressed"), pinnedProjects.of("ada")]).toEqual(["Unpin Garden", "true", ["garden"]]);
    await click(pin());
    expect([pin()?.getAttribute("aria-pressed"), pinnedProjects.of("ada")]).toEqual(["false", []]);
  });

  test("once archived, says so, shows the threads archived with it, can't be edited, pinned or given threads, and can be unarchived", async () => {
    const { parseRoute } = await import("../../src/browser/app/routing.ts");
    answer((request) => request["name"] === "edit_project" ? { character: "ada", projects: [project("garden", "Garden")] } : undefined);
    const view = await render("project", { threads: [thread("gone", { project: "garden", archived: AT, last_active: ago(2 * DAY) })], projects: [project("garden", "Garden", { archived: AT, folder: "Beds" })] });
    expect([view.crumbs(), view.text(".pg-sub"), view.text(".pg-actions"), view.text(".pg-title-row"), view.text(".pg-h2"), view.text(".pg-empty")]).toEqual([
      ["ada", "/", "Archived", "/", "Garden"], [`In Beds. Created ${day(AT)}. Archived ${day(AT)}.`], [], [], ["Threads1", "Reminders", "Project context"],
      ["No reminders scheduled for this project.", "No instructions."],
    ]);
    expect([view.rows("Threads").map((row) => [row.querySelector(".pg-name")?.textContent, row.querySelector(".pg-facts")?.textContent]), await iconsIn(view.rows("Threads")[0] ?? document)]).toEqual([[["gone", "2d"]], ["archive 16", "more 16"]]);
    expect(view.host.querySelector("[aria-label='Select threads']") === null, "they are archived already").toBe(true);
    const since = app.socket().sent.length;
    await click(button(view.host, "Unarchive project"));
    await until(() => view.toasts().length === 1, "the unarchive");
    expect([asked(since, "edit_project"), view.toasts()]).toEqual([[{ id: "garden", archived: false }], ["Unarchived Garden"]]);
    await click(button(view.host, "Archived"));
    expect(parseRoute(location.hash)).toEqual({ view: "archived" });
    await click(view.rows("Threads")[0]?.querySelector(".pg-open"));
    await until(() => asked(since, "switch_thread").length === 1, "the thread opening");
    expect([asked(since, "switch_thread"), parseRoute(location.hash)]).toEqual([[{ name: "gone", resync: true }], { view: "chat" }]);
  });

  test("that failed to unarchive says why, and nothing can be changed while Shore is away", async () => {
    answer((request) => request["name"] === "edit_project" ? new Error("no") : undefined);
    const view = await render("project", { projects: [project("garden", "Garden", { archived: AT })] });
    await click(button(view.host, "Unarchive project"));
    await until(() => view.toasts().length === 1, "the refusal");
    expect(view.toasts()).toEqual([[expect.any(String), "error"]]);
    await view.rerender({ status: "connecting" });
    expect(button(view.host, "Unarchive project").disabled).toBe(true);
    await view.rerender({ status: "connecting", projects: [project("garden", "Garden")] });
    expect([button(view.host, "New thread in Garden").disabled, button(view.host, "Edit project").disabled, button(view.host, "Archive project…").disabled]).toEqual([true, true, true]);
  });

  test("marks a thread with unread messages, unless it is the one being read, and one that a reply is being written in", async () => {
    const work = { kind: "message" as const, character: "ada", thread: "busy", started_at: AT, running_secs: 1 };
    const view = await render("project", {
      thread: "open", running: [work],
      threads: [thread("told", { project: "garden", last_active: ago(HOUR) }), thread("open", { project: "garden", unread: 2, last_active: ago(2 * HOUR) }), thread("busy", { project: "garden", last_active: ago(3 * HOUR) })],
      projects: [project("garden", "Garden")],
    });
    const marks = () => view.rows("Threads").map((row) => [row.querySelector(".unread-dot") !== null, row.querySelector(".sidebar-replying .sr-only")?.textContent ?? null]);
    expect(marks(), "the open thread is being read").toEqual([[false, null], [false, null], [false, "(replying)"]]);
    await view.rerender({ thread: "told" });
    expect(marks()[1]).toEqual([true, null]);
  });

  test("has no row for a quiet wake, only a line with how many there are that leads to them on Activity", async () => {
    const quiet = (id: string, more: Partial<ThreadView> = {}) => thread(id, { project: "garden", quiet: true, wake: { reminder: 1, note: "n", at: ago(HOUR) }, ...more });
    const { parseRoute } = await import("../../src/browser/app/routing.ts");
    const threads = [quiet("one"), quiet("two"), quiet("shelved", { archived: AT }), quiet("elsewhere", { project: "pond" }), quiet("running"), quiet("again"), thread("told", { project: "garden", wake: { reminder: 1, note: "n", at: AT } })];
    const view = await render("project", {
      threads, projects: [project("garden", "Garden")],
      running: [{ kind: "wake", character: "ada", thread: "running", started_at: AT, running_secs: 1 }], reminders: [reminder(1, { wake_failed: { at: AT, text: "no", thread: "again" } })],
    });
    expect([view.rows("Threads").map((row) => row.getAttribute("data-thread")), view.text(".pg-h2"), view.text(".pg-aside")], "one still running, or being tried again, is not quiet yet").toEqual([["told"], ["Threads1", "Reminders", "Project context"], ["3 quiet wakes", "Archive project…"]]);
    await click(button(view.host, "3 quiet wakes"));
    expect(parseRoute(location.hash)).toEqual({ view: "activity", list: "quiet", project: "garden" });
    await view.rerender({ threads: [quiet("one")] });
    expect([view.text(".pg-empty"), view.text(".pg-aside")]).toEqual([["No threads.", "No reminders scheduled for this project.", "No instructions."], ["1 quiet wake", "Archive project…"]]);
    await view.rerender({ threads: [] });
    expect(view.text(".pg-aside")).toEqual(["Archive project…"]);
    await view.rerender({ threads: [quiet("one", { archived: AT })], projects: [project("garden", "Garden", { archived: AT })] });
    expect(view.text(".pg-aside"), "nor are they lost with the project").toEqual(["1 quiet wake", "Unarchive project"]);
  });

  test("marks a thread with even one unread message", async () => {
    const view = await render("project", { threads: [thread("one", { project: "garden", unread: 1 }), thread("none", { project: "garden", unread: 0 })], projects: [project("garden", "Garden")] });
    expect(view.rows("Threads").map((row) => [row.querySelector(".pg-name")?.textContent, row.querySelector(".unread-dot") !== null])).toEqual([["one", true], ["none", false]]);
  });

  test("is edited in a dialog that sends the name, instructions and files, and clears instructions left empty", async () => {
    const garden = project("garden", "Garden", { folder: "Beds", instructions: "Water.", files: ["a.md"] });
    answer((request) => request["name"] === "edit_project" ? { character: "ada", projects: [{ ...garden, name: "Lawn" }] } : undefined);
    const view = await render("project", { projects: [garden, project("roses", "Roses", { folder: "Flowers" })] });
    const dialog = () => document.querySelector("dialog");
    expect(dialog() === null).toBe(true);
    await click(button(view.host, "Edit project"));
    expect(dialog()?.querySelector("h2")?.textContent).toBe("Edit Garden");
    const [name, folder, instructions, files] = [...(dialog()?.querySelectorAll("input, textarea") ?? [])];
    expect([(name as HTMLInputElement).value, (folder as HTMLInputElement).value, (instructions as HTMLTextAreaElement).value, (files as HTMLTextAreaElement).value]).toEqual(["Garden", "Beds", "Water.", "a.md"]);
    expect([...(dialog()?.querySelectorAll("datalist option") ?? [])].map((option) => option.getAttribute("value")), "the folder field offers the folders there are").toEqual(["Beds", "Flowers"]);
    expect([instructions?.getAttribute("rows"), files?.getAttribute("rows")]).toEqual(["4", "3"]);
    await type(name, "  Lawn ");
    await type(folder, "  ");
    await type(instructions, "   ");
    await type(files, " a.md \n\n !date ");
    const since = app.socket().sent.length;
    await click(button(dialog() ?? document, "Save"));
    await until(() => dialog() === null, "the dialog closing");
    expect(asked(since, "edit_project")).toEqual([{ id: "garden", name: "Lawn", folder: null, instructions: null, files: ["a.md", "!date"] }]);
    expect(app.state().workspace.getSnapshot().projects.map((each) => each.name)).toEqual(["Lawn"]);
  });

  test("says which model its threads use, and its dialog sends a model only when it changes, null to go back to the character's", async () => {
    const garden = project("garden", "Garden", { chat_model: "anthropic:fable" });
    answer((request) => request["name"] === "list_models" ? MODELS : request["name"] === "edit_project" ? { character: "ada", projects: [garden] } : undefined);
    const view = await render("project", { projects: [garden] });
    expect(view.text(".pg-sub")).toEqual([`Created ${day(AT)}. Default model: fable.`]);
    const dialog = () => document.querySelector("dialog");
    const save = async () => {
      const since = app.socket().sent.length;
      await click(button(dialog() ?? document, "Save"));
      await until(() => dialog() === null, "the dialog closing");
      return asked(since, "edit_project");
    };
    await click(button(view.host, "Edit project"));
    expect(await save()).toEqual([{ id: "garden", name: "Garden", folder: null, instructions: null, files: [] }]);
    await click(button(view.host, "Edit project"));
    await click(button(dialog() ?? document, "Model: anthropic:fable. Change model"));
    await until(() => document.querySelector("[role='option']") !== null, "the models being listed");
    await click(document.querySelector(".picker-list .picker-item"));
    await click(button(document, "Choose"));
    await until(() => document.querySelectorAll("dialog").length === 1, "the picker closing");
    expect(button(dialog() ?? document, "Model: ada’s default. Change model").textContent).toBe("ada’s default");
    expect(await save()).toEqual([{ id: "garden", name: "Garden", folder: null, instructions: null, files: [], model: null, include_hidden: true }]);
  });

  test("says which model and effort its threads use, and its dialog has one button for both, which sends each only when it changes", async () => {
    const EFFORT_MODELS = { ...MODELS, character_default: "anthropic:opus", models: { anthropic: ["fable", "opus", "plain"].map((id) => ({ name: id, qualified_name: `anthropic:${id}`, sdk: "anthropic", model_id: id, source: "static", hidden: false, favorite: false })) } };
    const LEVELS: Record<string, string[]> = { "anthropic:fable": ["low", "high"], "anthropic:opus": ["low", "max"], "anthropic:plain": [] };
    const settings = (model: string) => ({
      model, provider: "anthropic", model_id: model.slice(10), effective_sampler: model === "anthropic:opus" ? { reasoning_effort: "max" } : {}, saved_global: null, saved_character: null, scopes: {},
      setting_schema: [{ key: "reasoning_effort", kind: "string", applicability: "honored", suggestions: LEVELS[model] ?? [], allow_custom: false }],
    });
    const garden = project("garden", "Garden", { chat_model: "anthropic:fable", reasoning_effort: "high" });
    answer((request) => request["name"] === "list_models" ? EFFORT_MODELS : request["name"] === "model_settings" ? settings((request["args"] as { name: string }).name) : request["name"] === "edit_project" ? { character: "ada", projects: [garden] } : undefined);
    const view = await render("project", { projects: [garden] });
    expect(view.text(".pg-sub")).toEqual([`Created ${day(AT)}. Default model: fable · high.`]);
    const levels = () => [...document.querySelectorAll<HTMLButtonElement>("[role=radiogroup][aria-label='Reasoning effort'] [role=radio]")];
    const change = async (from: string, model: string | undefined, level: string | undefined, to: string) => {
      await click(button(view.host, "Edit project"));
      await click(button(document, `Model: ${from}. Change model`));
      await until(() => levels().length > 0, "the levels being known");
      if (model !== undefined) await click([...document.querySelectorAll<HTMLButtonElement>(".picker-item")].find((item) => item.textContent.startsWith(model)));
      if (level !== undefined) await click(levels().find((item) => item.textContent === level));
      await click(button(document, "Choose"));
      await until(() => document.querySelectorAll("dialog").length === 1, "the picker closing");
      expect(document.querySelector("dialog .thread-model")?.textContent).toBe(to);
      const since = app.socket().sent.length;
      await click(button(document, "Save"));
      await until(() => document.querySelector("dialog") === null, "the dialog closing");
      return asked(since, "edit_project");
    };
    const sent = { id: "garden", name: "Garden", folder: null, instructions: null, files: [] };
    expect(await change("anthropic:fable · high", undefined, "low", "fable · low")).toEqual([{ ...sent, effort: "low" }]);
    expect(await change("anthropic:fable · high", "anthropic:opus", undefined, "opus · max")).toEqual([{ ...sent, model: "anthropic:opus", include_hidden: true, effort: "max" }]);
    expect(await change("anthropic:fable · high", "anthropic:plain", undefined, "plain"), "a model without levels takes none").toEqual([{ ...sent, model: "anthropic:plain", include_hidden: true, effort: null }]);
    expect(await change("anthropic:fable · high", "Use ada’s default", undefined, "ada’s default")).toEqual([{ ...sent, model: null, include_hidden: true, effort: null }]);
    await view.rerender({ projects: [project("garden", "Garden", { reasoning_effort: "low" })] });
    expect(view.text(".pg-sub"), "an effort can be all it has").toEqual([`Created ${day(AT)}. Default reasoning effort: low.`]);
    expect(await change("ada’s default · low", undefined, "max", "ada’s default · max")).toEqual([{ ...sent, effort: "max" }]);
  });

  test("that isn't there says so, or that the projects are still loading", async () => {
    const view = await render("project", {}, "nothing");
    expect([view.crumbs(), view.text(".pg-none")]).toEqual([["ada", "/", "Projects", "/", "Project"], ["Loading…"]]);
    await view.rerender({ projects: [project("garden", "Garden")] });
    expect(view.text(".pg-none")).toEqual(["Project not found."]);
  });
});

describe("choosing a project's threads to archive", () => {
  const GARDEN = {
    projects: [project("garden", "Garden"), project("pond", "Pond")],
    threads: [...["beans", "peas", "slugs"].map((id, at) => thread(id, { project: "garden", label: id.toUpperCase(), last_active: ago((at + 1) * HOUR + 1000) })), thread("frogs", { project: "pond" })],
  };
  const garden = async (over: Partial<ChromeSnapshot> = {}) => {
    const { stopSelecting } = await import("../../src/browser/app/selection.ts");
    const { THREAD_DIALOG_EVENT } = await import("../../src/browser/app/intents.ts");
    const dialogs: unknown[] = [];
    const hear = (event: Event) => { dialogs.push((event as CustomEvent).detail); };
    addEventListener(THREAD_DIALOG_EVENT, hear);
    app.restores.push(() => { removeEventListener(THREAD_DIALOG_EVENT, hear); stopSelecting(); });
    const view = await render("project", { ...GARDEN, ...over });
    const boxes = () => [...view.host.querySelectorAll<HTMLButtonElement>("[role=checkbox]")];
    return {
      ...view, dialogs, boxes,
      ticks: () => boxes().map((box) => box.getAttribute("aria-checked")),
      every: () => [boxes()[0]?.textContent, boxes()[0]?.getAttribute("aria-label")],
      tick: async (label: string) => { await click(boxes().find((box) => box.querySelector(".pg-name")?.textContent === label)); },
      archive: () => { const found = view.host.querySelector<HTMLButtonElement>(".pg-selection .primary"); return [found?.textContent, found?.disabled]; },
    };
  };

  test("starts with Select, which puts a tick box in place of each thread's icon, and stops with the Cancel that takes its place", async () => {
    const view = await garden();
    const icons = async () => await iconsIn(view.rows("Threads")[0] ?? document);
    expect([view.boxes().length, await icons()]).toEqual([0, ["chat 16", "more 16"]]);
    const select = button(view.host, "Select threads");
    await acting(() => { select.focus(); });
    await click(select);
    expect([select.getAttribute("aria-label"), select.textContent, document.activeElement === select], "the same button, so the focus stays").toEqual(["Cancel selecting", "Cancel", true]);
    expect([view.ticks(), view.every(), view.archive(), await icons(), await iconsIn(view.boxes()[0] ?? document)]).toEqual([["false", "false", "false", "false"], ["Select all", null], ["Archive", true], [], []]);
    expect(view.rows("Threads").map((row) => [row.textContent, row.querySelector(".pg-open + button")?.getAttribute("aria-label")]), "each can still be opened to see what is in it").toEqual([["BEANS1hOpen", "Open BEANS"], ["PEAS2hOpen", "Open PEAS"], ["SLUGS3hOpen", "Open SLUGS"]]);
    await click(select);
    expect([select.getAttribute("aria-label"), select.textContent, view.boxes().length]).toEqual(["Select threads", "Select", 0]);
  });

  test("ticks and unticks threads one by one or all at once, says how many are ticked, and asks to archive those, in the order they are listed", async () => {
    const view = await garden();
    await click(button(view.host, "Select threads"));
    await view.tick("SLUGS");
    expect([view.ticks(), view.every(), view.archive(), await iconsIn(view.host.querySelector(".pg-selection") ?? document)]).toEqual([["mixed", "false", "false", "true"], ["1 selected", "1 selected. Select every thread"], ["Archive 1 thread", false], ["some 12", "archive 14"]]);
    expect(await iconsIn(view.rows("Threads")[2] ?? document)).toEqual(["check 12"]);
    await view.tick("BEANS");
    await click(view.host.querySelector(".pg-selection .primary"));
    expect([view.archive(), view.dialogs]).toEqual([["Archive 2 threads", false], [{ kind: "archive", threads: ["beans", "slugs"] }]]);
    await view.tick("SLUGS");
    expect([view.ticks(), view.archive()]).toEqual([["mixed", "true", "false", "false"], ["Archive 1 thread", false]]);
    await click(view.boxes()[0]);
    expect([view.ticks(), view.every(), view.archive(), await iconsIn(view.boxes()[0] ?? document)]).toEqual([["true", "true", "true", "true"], ["3 selected", "3 selected. Select every thread"], ["Archive 3 threads", false], ["check 12"]]);
    await click(view.boxes()[0]);
    expect([view.ticks(), view.every()]).toEqual([["false", "false", "false", "false"], ["Select all", null]]);
  });

  test("keeps what is ticked while a thread is opened to look at, and in no other project, and forgets that it was choosing when nothing is", async () => {
    const { selectedIn } = await import("../../src/browser/app/selection.ts");
    const chosen = () => [selectedIn("ada", "garden"), selectedIn("ada", "pond"), selectedIn("bo", "garden")];
    const view = await garden();
    await click(button(view.host, "Select threads"));
    await view.tick("PEAS");
    const since = app.socket().sent.length;
    await click(button(view.host, "Open BEANS"));
    await until(() => asked(since, "switch_thread").length === 1, "the thread opening");
    expect(asked(since, "switch_thread")).toEqual([{ name: "beans", resync: true }]);
    await view.unmount();
    expect(chosen()).toEqual([["peas"], undefined, undefined]);
    const pond = await render("project", GARDEN, "pond");
    expect([pond.host.querySelectorAll("[role=checkbox]").length, button(pond.host, "Select threads").textContent]).toEqual([0, "Select"]);
    await pond.unmount();
    const back = await garden();
    expect([back.ticks(), back.archive()]).toEqual([["mixed", "false", "true", "false"], ["Archive 1 thread", false]]);
    await back.tick("PEAS");
    expect([chosen(), back.ticks()], "with nothing ticked it goes on until the page is left").toEqual([[[], undefined, undefined], ["false", "false", "false", "false"]]);
    await back.unmount();
    expect(chosen()).toEqual([undefined, undefined, undefined]);
  });

  test("counts only the threads that are still there, and is over once those ticked are archived", async () => {
    const { unselect } = await import("../../src/browser/app/selection.ts");
    const view = await garden();
    await click(button(view.host, "Select threads"));
    await click(view.boxes()[0]);
    await view.rerender({ threads: GARDEN.threads.filter(({ id }) => id !== "peas") });
    expect([view.ticks(), view.archive()]).toEqual([["true", "true", "true"], ["Archive 2 threads", false]]);
    await acting(() => { unselect(["beans", "peas"]); });
    expect(view.ticks()).toEqual(["mixed", "false", "true"]);
    await acting(() => { unselect(["frogs"]); });
    expect(view.ticks(), "another thread going changes nothing").toEqual(["mixed", "false", "true"]);
    await acting(() => { unselect(["slugs"]); });
    expect([view.boxes().length, button(view.host, "Select threads").textContent]).toEqual([0, "Select"]);
    await acting(() => { unselect(["slugs"]); });
    expect(view.boxes().length).toBe(0);
    await click(button(view.host, "Select threads"));
    await acting(() => { unselect(["slugs"]); });
    expect(view.ticks(), "nor does one going end it before anything is ticked").toEqual(["false", "false", "false"]);
  });

  test("is told to whoever watches what is ticked, until they stop", async () => {
    const { selectIn, stopSelecting, subscribeSelection } = await import("../../src/browser/app/selection.ts");
    let told = 0;
    const stop = subscribeSelection(() => { told += 1; });
    selectIn("ada", "garden", ["beans"]);
    stopSelecting();
    stop();
    selectIn("ada", "garden", ["peas"]);
    stopSelecting();
    expect(told).toBe(2);
  });

  test("is not offered where there is nothing to archive, and while Shore is away only Cancel can be pressed", async () => {
    const view = await garden({ threads: [] });
    expect(view.host.querySelector("[aria-label='Select threads']") === null).toBe(true);
    await view.rerender({ threads: GARDEN.threads, status: "connecting" });
    expect(button(view.host, "Select threads").disabled).toBe(true);
    await view.rerender({ threads: GARDEN.threads });
    await click(button(view.host, "Select threads"));
    await view.tick("PEAS");
    await view.rerender({ threads: GARDEN.threads, status: "connecting" });
    expect([view.archive(), button(view.host, "Cancel selecting").disabled]).toEqual([["Archive 1 thread", true], false]);
  });

  test("leaves each row the menu its thread has in the sidebar, by its button or a right click, but not while choosing", async () => {
    const { threadMenuItems } = await import("../../src/browser/sidebar/ThreadRow.tsx");
    const view = await garden();
    const same = GARDEN.threads.slice(0, 1).flatMap((beans) => threadMenuItems(beans, true)).flatMap((item) => typeof item === "object" ? [item.label] : []);
    const opened = () => [...document.querySelectorAll<HTMLElement>("[role=menu][aria-label='Options for BEANS'] [role=menuitem]")];
    const items = () => opened().map((item) => same.find((label) => item.textContent.startsWith(label)));
    const row = () => view.rows("Threads")[0];
    const rightClick = async () => { await acting(() => { row()?.querySelector(".pg-open")?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })); }); };
    const more = button(view.host, "Options for BEANS");
    expect([more.getAttribute("aria-expanded"), row()?.classList.contains("menu-open"), same.length]).toEqual(["false", false, 6]);
    await click(more);
    expect([items(), row()?.classList.contains("menu-open"), more.getAttribute("aria-expanded")]).toEqual([same, true, "true"]);
    await click(opened().at(-1));
    expect([view.dialogs, items(), row()?.classList.contains("menu-open")]).toEqual([[{ kind: "archive", threads: ["beans"] }], [], false]);
    await rightClick();
    expect(items()).toEqual(same);
    await acting(() => { document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(items()).toEqual([]);
    await click(button(view.host, "Select threads"));
    await rightClick();
    expect([items(), view.host.querySelector("[aria-label='Options for BEANS']") === null]).toEqual([[], true]);
  });
});

describe("a new project", () => {
  test("is made from the dialog, needs a name, and opens once made", async () => {
    const { ProjectDialog } = await import("../../src/browser/pages/ProjectPage.tsx");
    const { parseRoute } = await import("../../src/browser/app/routing.ts");
    const route = () => parseRoute(location.hash);
    answer((request) => request["name"] === "create_project" ? { character: "ada", projects: [project("old", "Old"), project("lawn-club", "Lawn club")] } : undefined);
    const closed: string[] = [];
    await mount(<ProjectDialog state={await chrome()} close={() => { closed.push("closed"); }} />);
    const dialog = () => document.querySelector("dialog");
    expect(dialog()?.querySelector("h2")?.textContent).toBe("New project");
    expect(button(dialog() ?? document, "Create").disabled).toBe(true);
    const [name, folder, instructions, files] = [...(dialog()?.querySelectorAll("input, textarea") ?? [])];
    expect([name?.getAttribute("data-autofocus"), folder?.getAttribute("data-autofocus") ?? null], "the name has the focus, not the folder").toEqual(["true", null]);
    await type(name, "   ");
    expect(button(dialog() ?? document, "Create").disabled).toBe(true);
    await type(name, " Lawn club ");
    await type(folder, " Clubs ");
    await type(instructions, "  Mow.  ");
    await type(files, "notes.md");
    const since = app.socket().sent.length;
    await click(button(dialog() ?? document, "Create"));
    await until(() => closed.length === 1, "the dialog closing");
    expect(asked(since, "create_project")).toEqual([{ name: "Lawn club", folder: "Clubs", instructions: "Mow.", files: ["notes.md"] }]);
    expect(route()).toEqual({ view: "project", id: "lawn-club" });
  });

  test("is given a model from the picker, which the dialog sends only when it is one", async () => {
    const { ProjectDialog } = await import("../../src/browser/pages/ProjectPage.tsx");
    answer((request) => request["name"] === "list_models" ? MODELS : request["name"] === "create_project" ? { character: "ada", projects: [project("lawn", "Lawn")] }
      : request["name"] === "model_settings" ? { model: "anthropic:fable", provider: "anthropic", model_id: "fable", effective_sampler: {}, saved_global: null, saved_character: null, scopes: {}, setting_schema: [] } : undefined);
    const closed: string[] = [];
    await mount(<ProjectDialog state={await chrome()} close={() => { closed.push("closed"); }} />);
    const dialogs = () => [...document.querySelectorAll("dialog")];
    await type(document.querySelector("dialog input"), "Lawn");
    expect(dialogs().length, "the picker waits to be asked for").toBe(1);
    await click(button(document, "Model: ada’s default. Change model"));
    await until(() => document.querySelector("[role='option']") !== null, "the models being listed");
    expect([dialogs().map((each) => each.querySelector("h2")?.textContent), document.querySelector("[aria-label='Apply to']") === null], "the model is the project's alone, so there is nothing else to choose it for").toEqual([["New project", "Project model"], true]);
    await click([...document.querySelectorAll("[role='option']")].find((item) => item.textContent.startsWith("anthropic:fable")));
    await until(() => !button(document, "Choose").disabled, "the model being chosen");
    await click(button(document, "Choose"));
    await until(() => dialogs().length === 1, "the picker closing");
    expect(button(document, "Model: anthropic:fable. Change model").textContent).toBe("fable");
    const since = app.socket().sent.length;
    await click(button(document, "Create"));
    await until(() => closed.length === 1, "the dialog closing");
    expect(asked(since, "create_project")).toEqual([{ name: "Lawn", instructions: "", files: [], model: "anthropic:fable", include_hidden: true }]);
  });

  test("is given an effort, which is sent with it", async () => {
    const { ProjectDialog } = await import("../../src/browser/pages/ProjectPage.tsx");
    answer((request) => request["name"] === "list_models" ? { ...MODELS, character_default: "anthropic:fable" } : request["name"] === "create_project" ? { character: "ada", projects: [project("lawn", "Lawn")] }
      : request["name"] === "model_settings" ? { model: "anthropic:fable", provider: "anthropic", model_id: "fable", effective_sampler: {}, saved_global: null, saved_character: null, scopes: {}, setting_schema: [{ key: "reasoning_effort", kind: "string", applicability: "honored", suggestions: ["low", "high"], allow_custom: false }] } : undefined);
    const closed: string[] = [];
    await mount(<ProjectDialog state={await chrome()} close={() => { closed.push("closed"); }} />);
    await type(document.querySelector("dialog input"), "Lawn");
    await click(button(document, "Model: ada’s default. Change model"));
    const low = () => [...document.querySelectorAll("[role=radio]")].find((item) => item.textContent === "low") ?? null;
    await until(() => low() !== null, "the levels being known");
    await click(low());
    await click(button(document, "Choose"));
    await until(() => document.querySelectorAll("dialog").length === 1, "the picker closing");
    const since = app.socket().sent.length;
    await click(button(document, "Create"));
    await until(() => closed.length === 1, "the dialog closing");
    expect(asked(since, "create_project")).toEqual([{ name: "Lawn", instructions: "", files: [], effort: "low" }]);
  });

  test("that is refused says why and stays open", async () => {
    const { ProjectDialog } = await import("../../src/browser/pages/ProjectPage.tsx");
    answer((request) => request["name"] === "create_project" ? new Error("taken") : undefined);
    const closed: string[] = [];
    await mount(<ProjectDialog state={await chrome()} close={() => { closed.push("closed"); }} />);
    await type(document.querySelector("dialog input"), "Lawn");
    await click(button(document, "Create"));
    await until(() => document.querySelector("dialog [role='alert']") !== null, "the refusal");
    expect(closed).toEqual([]);
  });
});

describe("the activity page", () => {
  const chips = (host: HTMLElement) => [...host.querySelectorAll(".act-lists .pj-chip")].map((chip) => [chip.textContent, chip.getAttribute("aria-pressed")]);
  const choose = async (host: HTMLElement, name: string) => { await click([...host.querySelectorAll<HTMLElement>(".act-lists .pj-chip")].find((chip) => chip.textContent.startsWith(name))); };
  const woken = (id: string, at: string, more: Partial<ThreadView> = {}): ThreadView => thread(id, { auto_label: true, wake: { reminder: 1, note: `Woke for ${id}`, at, set: AT }, ...more });
  const which = (rows: Element[]) => rows.map((row) => row.getAttribute("data-thread"));

  test("lists the reminders coming up, with when, how often, where, and where they were set", async () => {
    const view = await render("activity", {
      threads: [thread("lamp", { label: "The lamp" })],
      projects: [project("garden", "Garden")],
      reminders: [
        reminder(1, { every: "1d", project: "garden", created_in: "lamp" }),
        reminder(2, { every: "2h", project: "ghost", created_in: "gone" }),
        reminder(3, { every: "1w" }),
        reminder(4, { every: "1h" }),
        reminder(5, { every: "1m" }),
        reminder(6, { every: "3w" }),
        reminder(7, { every: "fortnightly" }),
      ],
    });
    expect([view.crumbs(), view.text(".pg-title"), view.text(".pg-sub")]).toEqual([["ada", "/", "Activity"], ["Activity"], ["ada wakes when a reminder comes due or its trigger goes off. A wake where it didn’t write to you is quiet, and stays out of the sidebar."]]);
    expect([chips(view.host), [...view.host.querySelectorAll(".act-lists option")].map((option) => option.textContent)]).toEqual([[["Scheduled 7", "true"], ["On trigger 0", "false"], ["All wakes 0", "false"], ["Quiet wakes 0", "false"], ["Wrote to you 0", "false"]], ["All projects", "Garden", "ghost", "No project"]]);
    const rows = view.rows("Reminders");
    expect(rows.map((row) => row.querySelector(".act-when")?.textContent)).toEqual([
      "daily", "every 2 hours", "weekly", "hourly", "every minute", "every 3 weeks", "every fortnightly",
    ].map((every) => `${weekday(AT)}${clock(AT)} · ${every}`));
    expect(rows.map((row) => [row.querySelector(".act-where")?.textContent, row.querySelector(".act-note")?.textContent])).toEqual([
      ["Garden", "“Note 1”"], ["ghost", "“Note 2”"], ["No project", "“Note 3”"], ["No project", "“Note 4”"], ["No project", "“Note 5”"], ["No project", "“Note 6”"], ["No project", "“Note 7”"],
    ]);
    expect([...(rows[0]?.querySelectorAll(".act-out > span") ?? [])].map((span) => span.textContent)).toEqual([
      `Set ${day(AT)} in The lamp`,
    ]);
    expect([...(rows[1]?.querySelectorAll(".act-out > span") ?? [])].map((span) => span.textContent)).toEqual([`Set ${day(AT)} in gone`]);
    expect([...(rows[2]?.querySelectorAll(".act-out > span") ?? [])].map((span) => span.textContent)).toEqual([`Set ${day(AT)}`]);
    expect(view.text(".pg-empty")).toEqual([]);
  });

  test("lists the reminders that wait on a trigger apart from the scheduled ones, with how often it has woken the character, how often it is checked, its check, how that last failed and the wake it last caused, and never a time it isn't due at", async () => {
    const { dayAndTime } = await import("../../src/browser/pages/Page.tsx");
    const [older, newer] = [ago(DAY), ago(HOUR)];
    const view = await render("activity", {
      threads: [thread("lamp", { label: "The lamp" }), woken("late", newer), woken("early", older), woken("other", ago(60_000), { wake: { reminder: 9, note: "Other", at: ago(60_000) } })],
      projects: [project("garden", "Garden")],
      reminders: [reminder(4, { check: "./once" }), reminder(3, { every: "10m", check: "./mail" }), reminder(1, { every: "1d", project: "garden", created_in: "lamp", check: "test -f dry", failed: { at: AT, text: "exit 1\nmore" } }), reminder(2, { every: "1w" })],
    });
    expect(view.rows("Reminders").map((row) => row.getAttribute("data-reminder")), "a check that is made once is due at a time").toEqual(["4", "2"]);
    await choose(view.host, "On trigger");
    expect([location.hash, chips(view.host).slice(0, 2)]).toEqual(["#activity/triggers", [["Scheduled 2", "false"], ["On trigger 2", "true"]]]);
    const rows = view.rows("Reminders");
    const last = dayAndTime(newer, Date.now());
    expect(rows.map((row) => [row.querySelector(".act-when")?.textContent, ...[...row.querySelectorAll(".act-out > span")].map((span) => span.textContent)])).toEqual([
      [`About 2 wakes a weekchecked daily at ${dayAndTime(AT, Date.now()).time}`, `Last woke ada ${last.day}, ${last.time}`, `Set ${day(AT)} in The lamp`, "Checks test -f dry", `Check failed ${day(AT)}: exit 1`],
      ["No wakes yetchecked every 10 minutes", `Set ${day(AT)}`, "Checks ./mail"],
    ]);
    const since = app.socket().sent.length;
    await click(button(view.host, `${last.day}, ${last.time}`));
    await until(() => asked(since, "switch_thread").length === 1, "the wake opening");
    expect(asked(since, "switch_thread")).toEqual([{ name: "late", resync: true }]);
    await view.unmount();
    await visit("#activity/triggers");
    expect((await render("activity", {})).text(".pg-empty")).toEqual(["No reminders on a trigger."]);
  });

  test("a reminder's project is a way to it only when it is a project there is, and each word of its check can wrap on its own", async () => {
    const view = await render("activity", { projects: [project("garden", "Garden")], reminders: [reminder(1, { project: "garden", check: "test  -f dry" }), reminder(2, { project: "ghost" }), reminder(3)] });
    expect(view.rows("Reminders").map((row) => row.querySelector(".act-where button")?.textContent ?? null)).toEqual(["Garden", null, null]);
    expect(view.rows("Reminders")[0]?.querySelector("code")?.innerHTML).toBe("<span>test</span>  <span>-f</span> <span>dry</span>");
    await click(button(view.host, "Garden"));
    expect(location.hash).toBe("#project/garden");
  });

  test("asks before deleting a reminder, then lists them again, or says why it couldn't", async () => {
    let listed: ReminderView[] = [reminder(1), reminder(2)];
    let refuse = false;
    answer((request) => {
      if (request["name"] === "cancel_reminder") { if (refuse) throw new Error("gone"); listed = listed.filter((each) => each.id !== (request["args"] as { id: number }).id); return { character: "ada", reminders: listed }; }
      if (request["name"] === "list_reminders") return { character: "ada", reminders: listed };
      return undefined;
    });
    const view = await render("activity", { reminders: listed });
    const since = app.socket().sent.length;
    const dialog = () => document.querySelector("dialog") ?? document.body;
    await click(button(view.rows("Reminders")[0] ?? view.host, "Delete"));
    expect([dialog().querySelector("h2")?.textContent, dialog().querySelector(".form-text")?.textContent, asked(since, "cancel_reminder")]).toEqual(["Delete this reminder?", `“${listed[0]?.note ?? ""}”`, []]);
    await click(button(dialog(), "Delete"));
    await until(() => view.toasts().length === 1, "the delete");
    expect([asked(since, "cancel_reminder"), asked(since, "list_reminders").length, view.toasts(), app.state().workspace.getSnapshot().reminders.map((each) => each.id)]).toEqual([[{ id: 1 }], 1, ["Reminder deleted"], [2]]);
    refuse = true;
    await click(button(view.rows("Reminders")[1] ?? view.host, "Delete"));
    await click(button(dialog(), "Delete"));
    await until(() => dialog().querySelector("[role=alert]") instanceof Element, "the refusal");
    expect([dialog().querySelector("[role=alert]")?.textContent, view.toasts().length]).toEqual(["gone", 1]);
  });

  test("edits a reminder in a dialog that sends only what changed, null to make it come due once, and says who changed it", async () => {
    const set = reminder(1, { every: "1d", check: "./dry", cwd: "garden" });
    let listed: ReminderView[] = [set];
    answer((request) => {
      if (request["name"] === "edit_reminder") { listed = [{ ...set, note: "Water the roses", changed_at: AT, changed_by: "user" }]; return { character: "ada", reminders: listed }; }
      if (request["name"] === "list_reminders") return { character: "ada", reminders: listed };
      return undefined;
    });
    await visit("#activity/triggers");
    const view = await render("activity", { reminders: listed });
    const dialog = () => document.querySelector("dialog");
    await click(button(view.rows("Reminders")[0] ?? view.host, "Edit"));
    expect(dialog()?.querySelector("h2")?.textContent).toBe("Edit reminder #1");
    const fields = () => [...(dialog()?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea") ?? [])];
    const [note, when, every] = fields();
    expect(fields().map((field) => field.value).filter((_, at) => at !== 1)).toEqual(["Note 1", "1d", "./dry", "garden"]);
    expect(new Date(when?.value ?? "").toISOString(), "the time shown is the reminder's, in local time").toBe(AT);
    let since = app.socket().sent.length;
    await click(button(dialog() ?? document, "Save"));
    await until(() => dialog() === null, "the dialog closing unchanged");
    expect(asked(since, "edit_reminder"), "nothing changed sends nothing").toEqual([]);
    await click(button(view.rows("Reminders")[0] ?? view.host, "Edit"));
    const [again, , often] = fields();
    await type(again, "  Water the roses ");
    await type(often, " ");
    expect(note !== again).toBe(true);
    expect(every !== often).toBe(true);
    since = app.socket().sent.length;
    await click(button(dialog() ?? document, "Save"));
    await until(() => dialog() === null, "the dialog closing");
    expect([asked(since, "edit_reminder"), asked(since, "list_reminders").length, view.toasts()]).toEqual([[{ id: 1, note: "Water the roses", every: null }], 1, ["Reminder saved"]]);
    expect(app.state().workspace.getSnapshot().reminders.map((each) => [each.note, each.changed_by])).toEqual([["Water the roses", "user"]]);
  });

  test("says when a reminder was changed, and by whom", async () => {
    const view = await render("activity", { reminders: [reminder(1, { changed_at: AT, changed_by: "user" }), reminder(2, { changed_at: AT, changed_by: "character" })] });
    expect(view.rows("Reminders").map((row) => [...row.querySelectorAll(".act-out > span")].map((span) => span.textContent))).toEqual([
      [`Set ${day(AT)}`, `Changed ${day(AT)} by you`],
      [`Set ${day(AT)}`, `Changed ${day(AT)} by ada`],
    ]);
  });

  test("sends a new time as an instant and a check taken away as null, hides the check's folder once there's no check, and stays open with why it was refused", async () => {
    let refuse = false;
    answer((request) => {
      if (request["name"] === "edit_reminder") { if (refuse) throw new Error("That time is past"); return { character: "ada", reminders: [reminder(1)] }; }
      if (request["name"] === "list_reminders") return { character: "ada", reminders: [reminder(1)] };
      return undefined;
    });
    const view = await render("activity", { reminders: [reminder(1, { check: "./dry", cwd: "garden" })] });
    const dialog = () => document.querySelector("dialog");
    const fields = () => [...(dialog()?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea") ?? [])];
    await click(button(view.rows("Reminders")[0] ?? view.host, "Edit"));
    const [, when, , check] = fields();
    await type(when, "2030-05-06T07:08");
    await type(check, "  ");
    expect(fields().length, "no folder field without a check").toBe(4);
    const since = app.socket().sent.length;
    await click(button(dialog() ?? document, "Save"));
    await until(() => dialog() === null, "the dialog closing");
    expect(asked(since, "edit_reminder")).toEqual([{ id: 1, when: new Date("2030-05-06T07:08").toISOString(), check: null }]);
    refuse = true;
    await click(button(view.rows("Reminders")[0] ?? view.host, "Edit"));
    await type(fields()[1], "2030-05-06T07:09");
    await click(button(dialog() ?? document, "Save"));
    await until(() => (dialog()?.querySelector(".form-error") ?? null) !== null, "the refusal");
    expect(dialog()?.querySelector(".form-error")?.textContent).toContain("That time is past");
  });

  test("shows a reminder that is being tried again with why its wake failed and the thread it is tried in, which isn't listed as a wake it kept quiet", async () => {
    const wake = { reminder: 1, note: "Note 1", at: new Date().toISOString() };
    const view = await render("activity", {
      threads: [thread("water", { label: "Watering", wake, quiet: true }), thread("sky", { label: "Sky", wake: { ...wake, reminder: 2 }, quiet: true })],
      reminders: [reminder(1, { wake_failed: { at: AT, text: "no internet\nat all", thread: "water" } }), reminder(3, { wake_failed: { at: AT, text: "no", thread: "gone" } })],
    });
    const facts = view.rows("Reminders").map((row) => [...row.querySelectorAll(".act-out > span")].map((span) => span.textContent));
    expect(facts).toEqual([
      [`Set ${day(AT)}`, `Waking failed ${day(AT)}, trying again: no internet`, "In Watering"],
      [`Set ${day(AT)}`, `Waking failed ${day(AT)}, trying again: no`, "In gone"],
    ]);
    expect(chips(view.host).map(([text]) => text)).toEqual(["Scheduled 2", "On trigger 0", "All wakes 1", "Quiet wakes 1", "Wrote to you 0"]);
    const since = app.socket().sent.length;
    await click(view.rows("Reminders")[0]?.querySelector(".act-out .link-button") ?? null);
    await until(() => asked(since, "switch_thread").length > 0, "the thread opening");
    expect(asked(since, "switch_thread")).toEqual([{ name: "water", resync: true }]);
  });

  test("shows why a reminder that came due waits, and that alone while its wake hasn't been tried", async () => {
    const why = "Claude 5-hour limit is at 100% (limit 100%, background work paused); resets 3:00 PM";
    const view = await render("activity", {
      threads: [thread("water", { label: "Watering", wake: { reminder: 2, note: "n", at: AT }, quiet: true })],
      reminders: [reminder(1, { every: "1d", wake_paused: why }), reminder(2, { wake_paused: why, wake_failed: { at: AT, text: "no internet", thread: "water" } })],
    });
    expect(view.rows("Reminders").map((row) => [...row.querySelectorAll(".act-out > span")].map((span) => [span.textContent, span.className]))).toEqual([
      [[`Set ${day(AT)}`, ""], [`Paused: ${why}`, ""]],
      [[`Set ${day(AT)}`, ""], [`Paused: ${why}`, ""], [`Waking failed ${day(AT)}, trying again: no internet`, "act-failed"], ["In Watering", ""]],
    ]);
    await click(button(view.host, "Paused"));
    expect(location.hash, "where the limits are, and how much of them wakes may use").toBe("#settings/usage");
  });

  test("opens the thread a reminder was set in", async () => {
    const view = await render("activity", { threads: [thread("lamp", { label: "The lamp" })], reminders: [reminder(1, { created_in: "lamp" })] });
    const since = app.socket().sent.length;
    await click(button(view.host, "The lamp"));
    await until(() => asked(since, "switch_thread").length === 1, "the thread opening");
    expect(asked(since, "switch_thread")).toEqual([{ name: "lamp", resync: true }]);
  });

  test("lists every wake there was newest first, with when, whether it wrote to you, its name if it has one, where, and what its reminder says, and opens one", async () => {
    const { dayAndTime } = await import("../../src/browser/pages/Page.tsx");
    const [newest, recent] = [ago(60_000), ago(DAY)];
    const before = `${String(YEAR - 1)}-12-30T09:00:00.000Z`;
    const view = await render("activity", {
      projects: [project("garden", "Garden")],
      threads: [woken("one", recent, { label: "One", project: "garden" }), woken("two", newest, { quiet: true }), woken("old", before, { project: "garden", quiet: true, archived: AT }), thread("plain")],
    });
    expect([view.rows("Wakes").length, view.text(".pg-empty")], "the reminders come first").toEqual([0, ["No reminders scheduled."]]);
    await choose(view.host, "All wakes");
    expect([location.hash, chips(view.host)]).toEqual(["#activity/wakes", [["Scheduled 0", "false"], ["On trigger 0", "false"], ["All wakes 3", "true"], ["Quiet wakes 2", "false"], ["Wrote to you 1", "false"]]]);
    const rows = () => view.rows("Wakes");
    expect(rows().map((row) => [".pill", ".act-thread", ".act-where", ".act-note"].map((part) => row.querySelector(part)?.textContent))).toEqual([
      ["Quiet", undefined, "No project", "“Woke for two”"],
      ["Wrote to you", "One", "Garden", "“Woke for one”"],
      ["Quiet", undefined, "Garden · Archived", "“Woke for old”"],
    ]);
    expect(rows().map((row) => row.querySelector(".act-when")?.textContent)).toEqual([newest, recent, before].map((at) => { const when = dayAndTime(at, Date.now()); return `${when.day}${when.time}`; }));
    expect(rows().map((row) => row.querySelector("button[aria-label]")?.getAttribute("aria-label"))).toEqual(["Open Woke for two", "Open One", "Open Woke for old"]);
    const since = app.socket().sent.length;
    await click(button(view.host, "Open One"));
    await until(() => asked(since, "switch_thread").length === 1, "the thread opening");
    expect([asked(since, "switch_thread"), location.hash]).toEqual([[{ name: "one", resync: true }], ""]);
  });

  test("lists the quiet wakes and those that wrote to you apart, where no row needs to say which it is", async () => {
    await visit("#activity/quiet");
    const view = await render("activity", { projects: [project("garden", "Garden")], threads: [woken("one", ago(HOUR), { label: "One", project: "garden" }), woken("two", ago(2 * HOUR), { quiet: true }), woken("three", ago(3 * HOUR), { quiet: true, label: "Three", project: "garden" })] });
    expect([chips(view.host)[3], which(view.rows("Wakes")), view.text(".pill"), view.text(".act-head")]).toEqual([["Quiet wakes 2", "true"], ["two", "three"], [], ["No project", "ThreeGarden"]]);
    await choose(view.host, "Wrote to you");
    expect([location.hash, chips(view.host)[4], which(view.rows("Wakes")), view.text(".pill")]).toEqual(["#activity/wrote", ["Wrote to you 1", "true"], ["one"], []]);
    await choose(view.host, "Scheduled");
    expect([location.hash, view.rows("Wakes").length]).toEqual(["#activity", 0]);
  });

  test("says which wake is still running, which is neither quiet nor one that wrote yet", async () => {
    await visit("#activity/wakes");
    const work = (kind: "wake" | "message" | "compaction", character = "ada") => ({ kind, character, thread: "two", started_at: AT, running_secs: 1 });
    const view = await render("activity", { threads: [woken("two", ago(1000), { quiet: true })], running: [work("wake")] });
    const says = () => [view.text(".pill"), view.text(".pj-chip .sr-only"), view.text(".pj-count").join(" ")];
    expect(says()).toEqual([["Running"], ["(a wake is running)"], "0 0 1 0 0"]);
    await view.rerender({ running: [work("message"), work("compaction"), work("wake", "bo")] });
    expect(says(), "a reply or a compaction in the thread later, or another character's wake, isn't the wake running").toEqual([["Quiet"], [], "0 0 1 1 0"]);
  });

  test("can be narrowed to one project, or to what is in none, which goes for every list, its counts and its address", async () => {
    const view = await render("activity", {
      projects: [project("pond", "Pond"), project("garden", "Garden", { archived: AT }), project("idle", "Idle")],
      threads: [woken("one", ago(HOUR), { project: "garden", quiet: true }), woken("two", ago(2 * HOUR), { quiet: true }), woken("three", ago(3 * HOUR), { project: "garden", label: "Three" })],
      reminders: [reminder(1, { project: "pond" }), reminder(2), reminder(3, { project: "pond" })],
    });
    const select = () => view.host.querySelector<HTMLSelectElement>("select[aria-label='Project']");
    const narrow = async (name: string) => { await type(select(), [...(select()?.options ?? [])].find((option) => option.textContent === name)?.value ?? "?"); };
    const counts = () => view.text(".pj-count").join(" ");
    const chosen = () => [...(select()?.options ?? [])].find((option) => option.selected)?.textContent;
    expect([[...(select()?.options ?? [])].map((option) => option.textContent), chosen(), counts()], "only projects with something to show").toEqual([["All projects", "Garden", "Pond", "No project"], "All projects", "3 0 3 2 1"]);
    await narrow("Pond");
    expect([location.hash, counts(), view.rows("Reminders").map((row) => [row.getAttribute("data-reminder"), row.querySelector(".act-where") === null])]).toEqual(["#activity/scheduled/pond", "2 0 0 0 0", [["1", true], ["3", true]]]);
    await choose(view.host, "All wakes");
    expect([location.hash, view.text(".pg-empty")]).toEqual(["#activity/wakes/pond", ["No wakes yet in Pond."]]);
    await narrow("Garden");
    expect([location.hash, counts(), view.rows("Wakes").map((row) => [row.getAttribute("data-thread"), row.querySelector(".act-where") === null])]).toEqual(["#activity/wakes/garden", "0 0 2 1 1", [["one", true], ["three", true]]]);
    await choose(view.host, "Quiet wakes");
    expect([which(view.rows("Wakes")), view.text(".act-head")], "with nothing to say over the note there is no line for it").toEqual([["one"], []]);
    await narrow("No project");
    expect([location.hash, chosen(), counts(), which(view.rows("Wakes"))]).toEqual(["#activity/quiet/", "No project", "1 0 1 1 0", ["two"]]);
    await choose(view.host, "Wrote to you");
    expect(view.text(".pg-empty")).toEqual(["No wakes with a message to you outside a project."]);
    await narrow("All projects");
    expect([location.hash, counts()]).toEqual(["#activity/wrote", "3 0 3 2 1"]);
  });

  test("has no projects to choose from when everything is in one place, but says which it was narrowed to from elsewhere", async () => {
    const view = await render("activity", { threads: [woken("one", ago(HOUR), { project: "garden", quiet: true })], projects: [project("garden", "Garden")] });
    const offered = () => [...view.host.querySelectorAll<HTMLOptionElement>("select option")].map((option) => [option.textContent, option.selected]);
    expect(offered()).toEqual([]);
    await visit("#activity/quiet/garden");
    expect(offered()).toEqual([["All projects", false], ["Garden", true]]);
    await visit("#activity/quiet/idle");
    expect([offered(), view.text(".pg-empty")]).toEqual([[["All projects", false], ["Garden", false], ["idle", true]], ["No quiet wakes in idle."]]);
    await view.rerender({ threads: [], projects: [] });
    expect(offered()).toEqual([["All projects", false], ["idle", true]]);
    await visit("#activity/quiet");
    await view.rerender({ threads: [woken("one", ago(HOUR), { project: "garden", quiet: true }), woken("two", ago(2 * HOUR), { quiet: true })], projects: [project("garden", "Garden")] });
    expect(offered(), "two places are enough to choose between").toEqual([["All projects", true], ["Garden", false], ["No project", false]]);
  });

  test("shows thirty wakes at first and thirty more each time Show older is pressed, which leaves the focus on the first of those, and starts over for another list", async () => {
    await visit("#activity/wakes");
    const threads = Array.from({ length: 61 }, (_, at) => woken(`w${String(at)}`, ago((at + 1) * HOUR), { quiet: true }));
    const view = await render("activity", { threads });
    const more = () => [...view.host.querySelectorAll("button")].find((each) => each.textContent === "Show older");
    const shown = () => [view.host.querySelectorAll("li[data-thread]").length, more() !== undefined];
    expect(shown()).toEqual([30, true]);
    await acting(() => { more()?.focus(); });
    await click(more());
    expect([shown(), document.activeElement?.closest("li")?.getAttribute("data-thread")]).toEqual([[60, true], "w30"]);
    await click(more());
    expect(shown()).toEqual([61, false]);
    await choose(view.host, "Quiet wakes");
    expect(shown()).toEqual([30, true]);
    await view.rerender({ threads: threads.slice(0, 30) });
    expect(shown(), "thirty is all of them").toEqual([30, false]);
  });

  test("starts a new reminder in the project it is narrowed to, if that one is live", async () => {
    const projects = [project("garden", "Garden"), project("shed", "Shed", { archived: AT })];
    const chosen = () => [...document.querySelectorAll<HTMLOptionElement>("dialog option")].filter((option) => option.selected).map((option) => option.textContent);
    for (const [hash, name] of [["#activity", "No project"], ["#activity/quiet/garden", "Garden"], ["#activity/quiet/shed", "No project"], ["#activity/quiet/", "No project"]] as const) {
      await visit(hash);
      const view = await render("activity", { projects });
      await click(button(view.host, "New reminder"));
      expect(chosen(), hash).toEqual([name]);
      await acting(() => { document.querySelector("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true })); });
      expect(document.querySelector("dialog") === null, "it goes away when cancelled").toBe(true);
      await view.unmount();
    }
  });
});

describe("changing a reminder", () => {
  const field = (name: string) => [...document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("dialog .field")].find((each) => each.querySelector("span")?.textContent.startsWith(name))?.querySelector<HTMLInputElement | HTMLSelectElement>("input, select");
  const pick = async (name: string, value: string) => {
    const select = field(name) as HTMLSelectElement;
    await acting(() => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
  };
  const submit = async () => { await click(document.querySelector("dialog button[type=submit]")); await settle(10); };

  test("moves it to another project or out of one, and names the archived one it is in", async () => {
    const projects = [project("garden", "Garden"), project("boat", "Boat"), project("shed", "Shed", { archived: AT })];
    const reminders = [reminder(1, { project: "garden" }), reminder(2, { project: "shed" })];
    answer((request) => request["name"] === "edit_reminder" || request["name"] === "list_reminders" ? { character: "ada", reminders } : undefined);
    const view = await render("activity", { projects, reminders });
    const since = app.socket().sent.length;
    for (const [row, to] of [[0, "boat"], [0, ""], [1, "garden"]] as const) {
      await click(button(view.rows("Reminders")[row] ?? view.host, "Edit"));
      if (row === 1) expect([...document.querySelectorAll("dialog option")].map((option) => option.textContent)).toEqual(["No project", "Shed", "Boat", "Garden"]);
      await pick("Project", to);
      await submit();
    }
    expect(asked(since, "edit_reminder")).toEqual([{ id: 1, project: "boat" }, { id: 1, project: null }, { id: 2, project: "garden" }]);
  });

  test("names no project twice, and has none to choose when there are none", async () => {
    const projects = [project("garden", "Garden"), project("boat", "Boat")];
    const options = () => [...document.querySelectorAll("dialog option")].map((option) => option.textContent);
    const reminders = [reminder(1, { project: "garden" }), reminder(2), reminder(3, { project: "gone" })];
    const view = await render("activity", { projects, reminders });
    const seen: string[][] = [];
    for (const row of view.rows("Reminders")) {
      await click(button(row, "Edit"));
      seen.push(options());
      await acting(() => { document.querySelector("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true })); });
    }
    expect(seen).toEqual([["No project", "Boat", "Garden"], ["No project", "Boat", "Garden"], ["No project", "gone", "Boat", "Garden"]]);
    await view.unmount();
    const bare = await render("activity", { reminders: [reminder(2), reminder(3, { project: "gone" })] });
    await click(button(bare.rows("Reminders")[0] ?? bare.host, "Edit"));
    expect([field("Project") === undefined, document.querySelector("dialog textarea")?.getAttribute("rows"), document.querySelector("dialog .form-hint")?.textContent]).toEqual([true, "6", "What ada is told when the reminder comes due. When it wakes, ada also sees that you changed it."]);
    await acting(() => { document.querySelector("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true })); });
    await click(button(bare.rows("Reminders")[1] ?? bare.host, "Edit"));
    expect(options()).toEqual(["No project", "gone"]);
  });

  test("a new one starts an hour from now, needs a note and a time, sends a folder only with a check, and says it is scheduled", async () => {
    answer((request) => request["name"] === "add_reminder" || request["name"] === "list_reminders" ? { character: "ada", reminders: [] } : undefined);
    const now = Date.parse(AT) + 59_000;
    const clocked = spyOn(Date, "now").mockReturnValue(now);
    app.restores.push(() => { clocked.mockRestore(); });
    const view = await render("activity");
    const save = () => document.querySelector<HTMLButtonElement>("dialog button[type=submit]")?.disabled;
    const text = () => document.querySelector("dialog textarea");
    const sent = [];
    for (const [check, folder] of [["", undefined], ["./mail", ""], ["./mail", " inbox "]] as const) {
      const since = app.socket().sent.length;
      await click(button(view.host, "New reminder"));
      expect([new Date(field("When")?.value ?? "").getTime() - now, text()?.getAttribute("rows"), document.querySelector("dialog .form-hint")?.textContent, save()]).toEqual([HOUR - 59_000, "4", "What ada is told when the reminder comes due.", true]);
      await type(text(), "Look");
      expect(save()).toBe(false);
      await type(field("When"), "");
      expect(save(), "it has to have a time").toBe(true);
      await type(field("When"), "2030-05-06T07:08");
      if (folder !== undefined) {
        await type(field("Check"), check);
        await type(field("Check folder"), folder);
      }
      await submit();
      sent.push(asked(since, "add_reminder"));
      expect([asked(since, "list_reminders").length, view.toasts().at(-1)]).toEqual([1, "Reminder scheduled"]);
    }
    const when = new Date("2030-05-06T07:08").toISOString();
    expect(sent).toEqual([[{ when, note: "Look" }], [{ when, note: "Look", check: "./mail" }], [{ when, note: "Look", check: "./mail", cwd: "inbox" }]]);
  });

  test("a check's folder is sent when it changes, and not once there is no check", async () => {
    const { reminderChanges } = await import("../../src/browser/pages/ReminderDialog.tsx");
    const set = reminder(1, { check: "./dry", cwd: "garden" });
    const two = (value: number) => String(value).padStart(2, "0");
    const at = new Date(AT);
    const form = { when: `${String(at.getFullYear())}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`, note: set.note, every: "", project: "", check: "./dry", cwd: "shed" };
    expect([reminderChanges(set, form), reminderChanges(set, { ...form, cwd: "" }), reminderChanges(set, { ...form, check: " " })]).toEqual([{ cwd: "shed" }, { cwd: null }, { check: null }]);
  });

  test("says when it is next checked rather than when it comes due once it runs on a trigger", async () => {
    const view = await render("activity", { reminders: [reminder(1, { every: "10m" })] });
    await click(button(view.host, "Edit"));
    expect([field("When") !== undefined, field("Next check") === undefined]).toEqual([true, true]);
    await type(field("Check"), "./mail");
    expect([field("When") === undefined, field("Next check") !== undefined]).toEqual([true, true]);
  });

  test("a new one is shown in the list it went to, in the project it was made in when only that one is shown", async () => {
    answer((request) => request["name"] === "add_reminder" || request["name"] === "list_reminders" ? { character: "ada", reminders: [] } : undefined);
    for (const [from, project_, every, to] of [["#activity", "", "", "#activity"], ["#activity/quiet", "garden", "10m", "#activity/triggers"], ["#activity/triggers/garden", "boat", "", "#activity/scheduled/boat"]] as const) {
      await visit(from);
      const view = await render("activity", { projects: [project("garden", "Garden"), project("boat", "Boat")], reminders: [] });
      await click(button(view.host, "New reminder"));
      await type(document.querySelector("dialog textarea"), "Look");
      await pick("Project", project_);
      await type(field("Repeats every"), every);
      await type(field("Check"), every === "" ? "" : "./mail");
      await submit();
      expect(location.hash, from).toBe(to);
      await view.unmount();
    }
  });

  test("a project's page lists those on a trigger after the scheduled ones", async () => {
    const view = await render("project", { projects: [project("garden", "Garden")], reminders: [reminder(1, { project: "garden", every: "1d", check: "./dry" }), reminder(2, { project: "garden" }), reminder(3, { project: "garden", every: "1h", check: "./wet" })] });
    expect(view.rows("Reminders").map((row) => row.getAttribute("data-reminder"))).toEqual(["2", "1", "3"]);
  });

  test("a project's page makes one in that project, unless it is archived", async () => {
    answer((request) => request["name"] === "add_reminder" || request["name"] === "list_reminders" ? { character: "ada", reminders: [] } : undefined);
    const view = await render("project", { projects: [project("garden", "Garden")] });
    await click(button(view.host, "New reminder"));
    await type(document.querySelector("dialog textarea"), "Look");
    const since = app.socket().sent.length;
    await submit();
    expect(asked(since, "add_reminder")).toEqual([{ when: expect.any(String) as string, note: "Look", project: "garden" }]);
    await view.rerender({ projects: [project("garden", "Garden", { archived: AT })] });
    expect([...view.host.querySelectorAll("button")].some((each) => each.textContent === "New reminder")).toBe(false);
  });
});

describe("how often a trigger wakes the character", () => {
  test("counts the last seven days, over as many days as the trigger has been there", async () => {
    const { wakeRate, wakesOf } = await import("../../src/browser/pages/wakes.ts");
    const now = Date.parse(AT);
    const rate = (age: number, ...before: number[]) => wakeRate([reminder(1, { created_at: new Date(now - age).toISOString() })], wakesOf({
      threads: before.map((ms) => thread(String(ms), { wake: { reminder: 1, note: "n", at: new Date(now - ms).toISOString() } })), reminders: [], running: [], character: "ada",
    }), now);
    expect([rate(DAY), rate(9 * DAY, 7 * DAY), rate(9 * DAY, 7 * DAY - 1), rate(9 * DAY, 1, 2, 3, 4), rate(DAY / 2, 1, 2, 3), rate(2 * DAY, 1, 2, 3, 4)]).toEqual([
      "no wakes yet", "no wakes in the last week", "about 1 wake a week", "about 4 wakes a week", "about 3 wakes a day", "about 2 wakes a day",
    ]);
  });
});

describe("the hidden page", () => {
  const HIDDEN = { hidden: AT };
  test("lists the hidden threads, latest message first, with their project, age and what is new in them, opens one, and puts one back in the sidebar", async () => {
    answer((request) => request["name"] === "thread_hide" ? { character: "ada", threads: [thread("main")], current: "main" } : undefined);
    const view = await render("hidden", {
      projects: [project("garden", "Garden")], running: [{ kind: "message", character: "ada", thread: "roses", started_at: AT, running_secs: 0 }],
      threads: [thread("main"), thread("tap", { ...HIDDEN, label: "The tap", last_active: ago(3 * DAY + HOUR) }), thread("roses", { ...HIDDEN, project: "garden", unread: 2, last_active: ago(2 * HOUR + 1000) }), thread("gone", { ...HIDDEN, archived: AT })],
    });
    expect([view.crumbs(), view.text(".pg-title")]).toEqual([["ada", "/", "Hidden"], ["Hidden"]]);
    expect(view.rows("Hidden threads").map((row) => [row.querySelector(".pg-row-name")?.textContent, row.querySelector(".pg-row-meta")?.textContent, [...row.querySelectorAll(".sr-only")].map((each) => each.textContent)])).toEqual([
      ["roses", "Garden · 2h", ["(replying)", "(2 unread messages)"]], ["The tap", "3d", []],
    ]);
    const since = app.socket().sent.length;
    await click(button(view.host, "Show The tap in the sidebar"));
    await until(() => asked(since, "thread_hide").length === 1, "the thread showing");
    await click(button(view.host, "roses"));
    await until(() => asked(since, "switch_thread").length === 1, "the thread opening");
    expect([asked(since, "thread_hide"), asked(since, "switch_thread"), location.hash]).toEqual([[{ name: "tap", hidden: false }], [{ name: "roses", resync: true }], ""]);
    await view.rerender({ status: "connecting" });
    expect(view.host.querySelector("[aria-label='Show The tap in the sidebar']")?.hasAttribute("disabled")).toBe(true);
    await view.rerender({ threads: [thread("main")] });
    expect(view.text(".pg-empty")).toEqual(["No hidden threads. To hide one, right-click it in the sidebar."]);
  });

  test("a project's page still lists its hidden threads, and says so", async () => {
    const view = await render("project", { projects: [project("garden", "Garden")], threads: [thread("roses", { ...HIDDEN, project: "garden" }), thread("weeds", { project: "garden" })] });
    expect(view.rows("Threads").map((row) => row.querySelector(".pg-facts")?.textContent)).toEqual(["No messages yet · Hidden", "No messages yet"]);
  });
});

describe("the archived page", () => {
  test("lists archived projects with what went with them and the threads archived on their own, newest archived first, and finds any archived thread by name, id or project", async () => {
    const JANUARY = `${String(YEAR)}-01-01T00:00:00.000Z`;
    const FEBRUARY = `${String(YEAR)}-02-01T00:00:00.000Z`;
    const view = await render("archived", {
      projects: [project("shed", "Shed", { archived: JANUARY }), project("garden", "Garden", { archived: AT }), project("pond", "Pond", { archived: FEBRUARY }), project("live", "Live")],
      threads: [
        thread("a", { label: "Apples", archived: JANUARY, project: "live" }),
        thread("b", { auto_label: true, archived: AT }),
        thread("c", { label: "Carrots", archived: FEBRUARY, project: "gone" }),
        thread("d", { label: "Here" }),
        thread("e", { label: "Roses", archived: AT, project: "garden" }),
        thread("f", { label: "Weeds", archived: AT, project: "garden", quiet: true }),
        thread("g", { label: "Moss", archived: AT, project: "garden", quiet: true }),
        thread("h", { label: "Frogs", archived: FEBRUARY, project: "pond" }),
      ],
    });
    expect([view.crumbs(), view.text(".pg-sub")]).toEqual([["ada", "/", "Archived"], ["Archived threads are out of the sidebar, but remain searchable in chat history. A project’s threads are archived with it, and come back with it."]]);
    expect(view.text(".pg-h2")).toEqual(["Projects3", "Threads3"]);
    const shown = (list: string) => view.rows(list).map((row) => [row.querySelector(".pg-row-name")?.textContent, row.querySelector(".pg-row-meta")?.textContent]);
    expect(shown("Archived projects")).toEqual([["Garden", `1 thread · ${day(AT)}`], ["Pond", `1 thread · ${day(FEBRUARY)}`], ["Shed", day(JANUARY)]]);
    const apart = [["New thread", day(AT)], ["Carrots", day(FEBRUARY)], ["Apples", `Live · ${day(JANUARY)}`]];
    expect(shown("Archived threads"), "a thread that went with its project is listed with it").toEqual(apart);
    const search = view.host.querySelector<HTMLInputElement>("input[type='search']");
    const found = async (query: string) => { await type(search, query); return shown("Archived threads").map(([name]) => name); };
    expect([search?.placeholder, await found("  LIVE "), await found("b"), await found("garden"), await found("frog")]).toEqual(["Search 7 archived threads", ["Apples"], ["New thread"], ["Roses", "Weeds", "Moss"], ["Frogs"]]);
    expect([await found("zzz"), view.text(".pg-empty")]).toEqual([[], ["No archived threads match."]]);
    expect([await found("  "), view.text(".pg-empty")]).toEqual([apart.map(([name]) => name), []]);
  });

  test("with nothing archived, or only projects, says so, and shows no projects section when there are none", async () => {
    const view = await render("archived", { projects: [project("live", "Live")], threads: [thread("d")] });
    expect([view.text(".pg-h2"), view.text(".pg-empty"), view.text(".pg-sub")[0]?.includes("A project’s threads")]).toEqual([["Threads0"], ["No archived threads outside archived projects."], false]);
    await view.rerender({ projects: [project("garden", "Garden", { archived: AT })], threads: [thread("e", { archived: AT, project: "garden" })] });
    expect([view.text(".pg-h2"), view.text(".pg-empty")]).toEqual([["Projects1", "Threads0"], ["No archived threads outside archived projects."]]);
  });

  test("unarchives a project or a thread, and opens either", async () => {
    const { parseRoute } = await import("../../src/browser/app/routing.ts");
    const route = () => parseRoute(location.hash);
    answer((request) => {
      if (request["name"] === "edit_project") return { character: "ada", projects: [project("garden", "Garden")] };
      if (request["name"] === "unarchive_thread") return { character: "ada", threads: [thread("a")], current: "main" };
      return undefined;
    });
    const view = await render("archived", { projects: [project("garden", "Garden", { archived: AT })], threads: [thread("a", { archived: AT })] });
    let since = app.socket().sent.length;
    await click(button(view.host, "Unarchive Garden"));
    await until(() => view.toasts().length === 1, "the project unarchiving");
    expect([asked(since, "edit_project"), view.toasts()]).toEqual([[{ id: "garden", archived: false }], ["Unarchived Garden"]]);
    since = app.socket().sent.length;
    await click(button(view.host, "Unarchive a"));
    await until(() => asked(since, "unarchive_thread").length === 1, "the thread unarchiving");
    expect(asked(since, "unarchive_thread")).toEqual([{ name: "a" }]);
    await click(button(view.host, "Garden"));
    expect(route()).toEqual({ view: "project", id: "garden" });
    since = app.socket().sent.length;
    await click(button(view.host, "a"));
    await until(() => asked(since, "switch_thread").length === 1, "the thread opening");
  });
});

describe("while Shore is away", () => {
  test("no reminder can be deleted and nothing archived can be unarchived", async () => {
    const activity = await render("activity", { status: "connecting", reminders: [reminder(1)] });
    expect(button(activity.host, "Delete").disabled).toBe(true);
    const archived = await render("archived", { status: "connecting", projects: [project("garden", "Garden", { archived: AT })], threads: [thread("b", { archived: AT })] });
    expect([...archived.host.querySelectorAll<HTMLButtonElement>("button")].filter((each) => each.textContent === "Unarchive").map((each) => each.disabled)).toEqual([true, true]);
  });
});

describe("every page's icons", () => {
  test("are the ones each line is about, at their sizes", async () => {
    const garden = await render("project", {
      threads: [thread("new", { project: "garden", last_active: AT, turns: 12, unread: 2 }), thread("lamp", { project: "garden", quiet: true })],
      projects: [project("garden", "Garden", { instructions: "Water often.", files: ["notes/plan.md", "!date"] })],
      reminders: [reminder(1, { project: "garden" })],
    });
    expect(await iconsIn(garden.host)).toEqual(["plus 15", "folder 22", "pin 16", "edit 14", "chat 16", "more 16", "chat 13", "info 14", "edit 14", "terminal 14"]);
    const activity = await render("activity", {
      threads: [thread("lamp", { label: "The lamp" }), thread("one", { wake: { reminder: 1, note: "n", at: ago(1000), set: AT } }), thread("two", { quiet: true, wake: { reminder: 1, note: "n", at: ago(2000), set: AT } })],
      reminders: [reminder(1, { created_in: "lamp", check: "test -f dry", failed: { at: AT, text: "exit 1" } })],
    });
    expect(await iconsIn(activity.host)).toEqual(["activity 22", "reminder 15", "chat 13", "terminal 13", "alert 13"]);
    await visit("#activity/wakes");
    expect(await iconsIn(activity.host)).toEqual(["activity 22", "chat 13", "quiet 13"]);
    await visit("#activity/triggers");
    const triggers = await render("activity", {
      threads: [thread("one", { wake: { reminder: 1, note: "n", at: ago(1000), set: AT } })],
      reminders: [reminder(1, { every: "10m", check: "./mail", changed_at: AT, changed_by: "user", wake_paused: "the plan is full", wake_failed: { at: AT, text: "no", thread: "gone" } })],
    });
    expect(await iconsIn(triggers.host)).toEqual(["activity 22", "trigger 15", "clock 13", "chat 13", "person 13", "terminal 13", "pause 13", "alert 13", "chat 13"]);
    const archived = await render("archived", { projects: [project("garden", "Garden", { archived: AT })], threads: [thread("b", { archived: AT })] });
    expect(await iconsIn(archived.host)).toEqual(["archive 22", "folder 16", "unarchive 14", "search 15", "chat 16", "unarchive 14"]);
    await archived.rerender({}, false, true);
    expect((await iconsIn(archived.host))[0]).toBe("menu 18");
    await archived.rerender({}, false, false);
    expect((await iconsIn(archived.host))[0]).toBe("panel 18");
    const hidden = await render("hidden", { threads: [thread("tucked", { hidden: AT })] });
    expect(await iconsIn(hidden.host)).toEqual(["hide 22", "chat 16", "show 14"]);
  });
});

describe("every page", () => {
  test("opens the sidebar from its top bar when it's closed, asks for a character first, and shows the trail back", async () => {
    const view = await render("activity", { character: null });
    expect([view.text(".topbar-name"), view.text(".pg-none"), view.host.querySelector(".avatar") === null]).toEqual([["Shore"], ["Choose a character"], false]);
    expect(view.host.querySelectorAll(".character-choices button").length).toBe((await chrome()).characters.length);
    expect(view.host.querySelector("[aria-label='Expand sidebar']") === null).toBe(true);
    await view.rerender({}, false);
    await click(button(view.host, "Expand sidebar"));
    await view.rerender({}, false, true);
    await click(button(view.host, "Open sidebar"));
    expect(view.toggles).toEqual(["toggle", "toggle"]);
  });

  test("shows the character's own picture beside its name", async () => {
    const view = await render("activity", { characters: [{ name: "bo", avatar: { mime_type: "image/png", data: "Ym8=" } }, { name: "ada", avatar: { mime_type: "image/png", data: "YWRh" } }] });
    const picture = view.host.querySelector<HTMLImageElement>("img.avatar");
    expect([picture?.getAttribute("src"), picture?.style.width]).toEqual(["data:image/png;base64,YWRh", "30px"]);
  });

  test("puts the year on a day only when it isn't this year", async () => {
    const { dayAndTime, shortDay } = await import("../../src/browser/pages/Page.tsx");
    const now = Date.parse(AT);
    const before = `${String(YEAR - 1)}-03-04T15:30:00.000Z`;
    expect([shortDay(AT, now).includes(String(YEAR)), shortDay(before, now).includes(String(YEAR - 1))]).toEqual([false, true]);
    const inYear = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
    expect([dayAndTime(AT, now), dayAndTime(before, now)]).toEqual([{ day: weekday(AT), time: clock(AT) }, { day: inYear.format(Date.parse(before)), time: clock(before) }]);
  });

  test("opens a thread at its own address, or at the one it is on while no character is chosen", async () => {
    const { openThreadNamed } = await import("../../src/browser/pages/Page.tsx");
    const { workspace } = app.state();
    const opened = spyOn(workspace, "openThread").mockImplementation(async () => { await Promise.resolve(); });
    app.restores.push(() => { opened.mockRestore(); });
    const { threadPath } = await import("../../src/util/thread_address.ts");
    await acting(() => { openThreadNamed("lamp"); });
    const path = threadPath("ada", "lamp");
    expect([location.pathname, opened.mock.calls]).toEqual([path, [["lamp"]]]);
    const known = workspace.getSnapshot();
    const seen = spyOn(workspace, "getSnapshot").mockReturnValue({ ...known, character: null });
    app.restores.push(() => { seen.mockRestore(); });
    await acting(() => { openThreadNamed("sky"); });
    expect(location.pathname).toBe(path);
  });

  test("whose trail has a step before the last goes back to it", async () => {
    const { Page } = await import("../../src/browser/pages/Page.tsx");
    const { parseRoute } = await import("../../src/browser/app/routing.ts");
    const route = () => parseRoute(location.hash);
    const frame = { state: await chrome(), sidebarOpen: true, mobile: false, toggleSidebar: () => {} };
    const view = await mount(<Page frame={frame} label="Deep" crumbs={[{ label: "Activity", route: { view: "activity" } }, { label: "Between" }, { label: "Here", route: { view: "archived" } }, { label: "Last", route: { view: "activity" } }]}><p>inside</p></Page>);
    expect([...view.host.querySelectorAll(".topbar-crumb")].map((each) => each.textContent)).toEqual(["Activity", "Here"]);
    expect([...view.host.querySelectorAll(".topbar-thread")].map((each) => each.textContent)).toEqual(["Between", "Last"]);
    await click(button(view.host, "Here"));
    expect(route()).toEqual({ view: "archived" });
    await click(button(view.host, "Activity"));
    expect(route()).toEqual({ view: "activity" });
    expect(view.host.querySelector("main")?.getAttribute("aria-label")).toBe("Deep");
  });
});

test("a row on a page that goes gives the focus to the one in its place, and the page itself can be focused without being a stop for Tab", async () => {
  const gone = (id: string) => thread(id, { archived: AT });
  const view = await render("archived", { threads: [gone("a"), gone("b"), gone("c")] });
  const names = () => [...view.host.querySelectorAll<HTMLElement>("[data-row]")];
  const before = names().map((row) => row.textContent);
  expect([before.length, view.host.querySelector(".pg-scroll")?.getAttribute("tabindex")]).toEqual([3, "-1"]);
  await acting(() => { names()[0]?.focus(); });
  await acting(() => { names()[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })); });
  expect(document.activeElement?.textContent, "the arrow keys go through the rows").toBe(before[1]);
  await view.rerender({ threads: [gone("a"), gone("b"), gone("c")].filter((each) => each.id !== before[1]) });
  expect([names().length, document.activeElement?.textContent]).toEqual([2, before[2]]);
});
