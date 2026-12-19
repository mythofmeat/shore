import { beforeEach, describe, expect, spyOn, test } from "bun:test";

import type { ReminderView, ProjectView, ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";
import { iconsIn } from "./icons.tsx";

const app = useApp();
const answer = (more: (request: Record<string, unknown>) => unknown = () => undefined) => {
  app.answer((request) => request["name"] === "switch_thread" ? { character: "ada", thread: (request["args"] as { name: string }).name, changed: false } : more(request));
};
beforeEach(() => { answer(); });
const settle = async (ms = 5) => { await acting(() => Bun.sleep(ms)); };
const YEAR = new Date().getFullYear();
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
  const { navigate } = await import("../../src/browser/app/route.ts");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); navigate({ view: "chat" }); });
  const toggles: string[] = [];
  const element = (state: ChromeSnapshot, sidebarOpen = true, mobile = false) => {
    const frame = { state, sidebarOpen, mobile, toggleSidebar: () => { toggles.push("toggle"); } };
    return page === "project" ? <ProjectPage frame={frame} id={id} /> : page === "activity" ? <ActivityPage frame={frame} /> : page === "hidden" ? <HiddenPage frame={frame} /> : <ArchivedPage frame={frame} />;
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
    expect(view.rows("Threads").map((row) => [row.querySelector(".pg-row-name")?.textContent, row.querySelector(".pg-row-meta")?.textContent, row.querySelector(".unread-dot") !== null])).toEqual([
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
    await click(view.host.querySelector(".pg-row"));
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
    expect([view.rows("Threads").map((row) => [row.querySelector(".pg-row-name")?.textContent, row.querySelector(".pg-row-meta")?.textContent]), await iconsIn(view.rows("Threads")[0] ?? document)]).toEqual([[["gone", "2d"]], ["archive 16"]]);
    const since = app.socket().sent.length;
    await click(button(view.host, "Unarchive project"));
    await until(() => view.toasts().length === 1, "the unarchive");
    expect([asked(since, "edit_project"), view.toasts()]).toEqual([[{ id: "garden", archived: false }], ["Unarchived Garden"]]);
    await click(button(view.host, "Archived"));
    expect(parseRoute(location.hash)).toEqual({ view: "archived" });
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

  test("marks a thread that waits for the user, that was read while the window was away, or that a reply is being written in", async () => {
    const work = { kind: "message" as const, character: "ada", thread: "busy", started_at: AT, running_secs: 1 };
    const view = await render("project", {
      thread: "open", running: [work],
      threads: [thread("told", { project: "garden", waiting: true, last_active: ago(HOUR) }), thread("open", { project: "garden", unread: 2, last_active: ago(2 * HOUR) }), thread("busy", { project: "garden", last_active: ago(3 * HOUR) })],
      projects: [project("garden", "Garden")],
    });
    const marks = () => view.rows("Threads").map((row) => [row.querySelector(".waiting-ring") !== null, row.querySelector(".unread-dot") !== null, row.querySelector(".sidebar-replying .sr-only")?.textContent ?? null]);
    expect(marks(), "the open thread is being read").toEqual([[true, false, null], [false, false, null], [false, false, "(replying)"]]);
    await view.rerender({ thread: "told" });
    expect(marks()[1]).toEqual([false, true, null]);
  });

  test("keeps the wakes that wrote nothing apart, folded away, newest ten first and the rest once asked for", async () => {
    const quiet = (id: string, hours: number) => thread(id, { label: `Wake ${id}`, project: "garden", quiet: true, last_active: ago(hours * HOUR + 30_000) });
    const view = await render("project", { threads: Array.from({ length: 12 }, (_, at) => quiet(String(at + 1), at + 1)), projects: [project("garden", "Garden")] });
    const wakes = () => view.rows("Quiet wakes").map((row) => row.textContent);
    expect([view.text(".pg-h2"), view.text(".pg-empty")[0], view.text(".pg-quiet summary"), view.host.querySelector<HTMLDetailsElement>(".pg-quiet")?.open]).toEqual([["Threads0", "Quiet wakes12", "Reminders", "Project context"], "Nothing to open yet.", ["ada worked here 12 times without writing to you, the last 1h ago"], false]);
    expect([wakes().length, wakes()[0], wakes()[9], wakes()[10]]).toEqual([11, "Wake 11h", "Wake 1010h", "Show all 12"]);
    await click(button(view.host, "Show all 12"));
    expect([wakes().length, wakes().at(-1)]).toEqual([12, "Wake 1212h"]);
    const since = app.socket().sent.length;
    await click(view.rows("Quiet wakes")[11]?.querySelector("button"));
    await until(() => asked(since, "switch_thread").length === 1, "the wake opening");
    expect(asked(since, "switch_thread")).toEqual([{ name: "12", resync: true }]);
    const says = async (threads: ThreadView[]) => { await view.rerender({ threads }); return [view.text(".pg-quiet summary")[0], wakes().length]; };
    expect(await says([quiet("only", 48)])).toEqual(["ada worked here once without writing to you, 2d ago", 1]);
    expect(await says([quiet("now", 0)])).toEqual(["ada worked here once without writing to you, just now", 1]);
    const { shortDay } = await import("../../src/browser/pages/Page.tsx");
    const [long, longer] = [quiet("long", 24 * 60), quiet("longer", 24 * 61)];
    expect(await says([longer, long]), "long ago is a day").toEqual([`ada worked here 2 times without writing to you, the last on ${shortDay(long.last_active ?? "", Date.now())}`, 2]);
    expect(await says([thread("never", { project: "garden", quiet: true })]), "nor is one that never spoke given a time").toEqual(["ada worked here once without writing to you", 1]);
    expect(await says(Array.from({ length: 10 }, (_, at) => quiet(String(at), at + 1))), "ten are all shown").toEqual(["ada worked here 10 times without writing to you, the last 1h ago", 10]);
  });

  test("has nothing more to ask for with exactly ten quiet wakes, and says there are no threads when there are no wakes either", async () => {
    const view = await render("project", { threads: Array.from({ length: 10 }, (_, at) => thread(String(at), { project: "garden", quiet: true })), projects: [project("garden", "Garden")] });
    expect([view.rows("Quiet wakes").length, view.text(".pg-more"), view.text(".pg-empty")[0]]).toEqual([10, [], "Nothing to open yet."]);
    await view.rerender({ threads: [thread("one", { project: "garden", quiet: true })] });
    expect(view.text(".pg-empty")[0]).toBe("Nothing to open yet.");
    await view.rerender({ threads: [] });
    expect([view.text(".pg-empty")[0], view.text(".pg-h2")]).toEqual(["No threads yet.", ["Threads0", "Reminders", "Project context"]]);
  });

  test("marks a thread with even one unread message", async () => {
    const view = await render("project", { threads: [thread("one", { project: "garden", unread: 1 }), thread("none", { project: "garden", unread: 0 })], projects: [project("garden", "Garden")] });
    expect(view.rows("Threads").map((row) => [row.querySelector(".pg-row-name")?.textContent, row.querySelector(".unread-dot") !== null])).toEqual([["one", true], ["none", false]]);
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
    await click(button(document, "Use ada’s default"));
    expect(button(dialog() ?? document, "Model: ada’s default. Change model").textContent).toBe("ada’s default");
    expect(await save()).toEqual([{ id: "garden", name: "Garden", folder: null, instructions: null, files: [], model: null }]);
  });

  test("says which effort its threads use, and its dialog offers the levels of the project's model, drops one the model doesn't have, and sends an effort only when it changes", async () => {
    const EFFORT_MODELS = { ...MODELS, character_default: "anthropic:opus", models: { anthropic: ["fable", "opus", "plain"].map((id) => ({ name: id, qualified_name: `anthropic:${id}`, sdk: "anthropic", model_id: id, source: "static", hidden: false, favorite: false })) } };
    const LEVELS: Record<string, string[]> = { "anthropic:fable": ["low", "high"], "anthropic:opus": ["low", "max"], "anthropic:plain": [] };
    const settings = (model: string, custom = false) => ({
      model, provider: "anthropic", model_id: model.slice(10), effective_sampler: model === "anthropic:opus" ? { reasoning_effort: "max" } : {}, saved_global: null, saved_character: null, scopes: {},
      setting_schema: [{ key: "reasoning_effort", kind: "string", applicability: "honored", suggestions: LEVELS[model] ?? [], allow_custom: custom }],
    });
    let custom = false;
    const garden = project("garden", "Garden", { chat_model: "anthropic:fable", reasoning_effort: "high" });
    answer((request) => request["name"] === "list_models" ? EFFORT_MODELS : request["name"] === "model_settings" ? settings((request["args"] as { name: string }).name, custom) : request["name"] === "edit_project" ? { character: "ada", projects: [garden] } : undefined);
    const view = await render("project", { projects: [garden] });
    expect(view.text(".pg-sub")).toEqual([`Created ${day(AT)}. Default model: fable. Default reasoning effort: high.`]);
    const dialog = () => document.querySelector("dialog");
    const select = () => dialog()?.querySelector("select") ?? null;
    const offered = () => [select()?.disabled, select()?.value, [...(select()?.options ?? [])].map((option) => option.textContent)];
    const open = async () => { await click(button(view.host, "Edit project")); await until(() => select()?.disabled === false, "the levels being known"); };
    const choose = async (level: string) => { await acting(() => { const field = select(); if (field !== null) { field.value = level; field.dispatchEvent(new Event("change", { bubbles: true })); } }); };
    const pick = async (from: string, option: string, until_: () => boolean) => {
      await click(button(dialog() ?? document, `Model: ${from}. Change model`));
      await until(() => document.querySelector("[role='option']") !== null, "the models being listed");
      await click([...document.querySelectorAll<HTMLButtonElement>(".picker-item")].find((item) => item.textContent.includes(option)));
      await until(until_, `the levels of ${option}`);
    };
    const save = async () => {
      const since = app.socket().sent.length;
      await click(button(dialog() ?? document, "Save"));
      await until(() => dialog() === null, "the dialog closing");
      return asked(since, "edit_project");
    };
    const sent = { id: "garden", name: "Garden", folder: null, instructions: null, files: [] };

    await open();
    expect([select()?.closest("label")?.querySelector("span")?.textContent, offered()]).toEqual(["Reasoning effort", [false, "high", ["ada’s default", "low", "high"]]]);
    expect(await save(), "an effort that stays is not sent").toEqual([sent]);
    await open();
    await choose("low");
    expect(await save()).toEqual([{ ...sent, effort: "low" }]);
    await open();
    await choose("");
    expect(await save()).toEqual([{ ...sent, effort: null }]);

    await open();
    await pick("anthropic:fable", "Use ada’s default", () => offered()[1] === "");
    expect(offered(), "the character's model has no high, and says what its default is").toEqual([false, "", ["ada’s default (max)", "low", "max"]]);
    expect(await save()).toEqual([{ ...sent, model: null, effort: null }]);

    await open();
    const hint = () => dialog()?.querySelector(".form-hint:last-of-type")?.textContent;
    const says = "Default model and reasoning effort for all threads and wakes in this project, unless a thread overrides them.";
    expect(hint()).toBe(says);
    await pick("anthropic:fable", "anthropic:plain", () => select()?.value === "");
    expect([offered(), hint()]).toEqual([[true, "", ["ada’s default"]], `This model does not support reasoning effort. ${says}`]);
    await pick("anthropic:plain", "anthropic:fable", () => select()?.disabled === false);
    expect(offered(), "the effort is back with the model that has it").toEqual([false, "high", ["ada’s default", "low", "high"]]);
    expect(await save()).toEqual([sent]);

    custom = true;
    await open();
    await pick("anthropic:fable", "anthropic:opus", () => select()?.options.length === 4);
    expect(offered(), "a model that takes any level keeps the one there is").toEqual([false, "high", ["ada’s default (max)", "low", "max", "high"]]);
    expect(await save()).toEqual([{ ...sent, model: "anthropic:opus" }]);
  });

  test("that isn't there says so, or that the projects are still loading", async () => {
    const view = await render("project", {}, "nothing");
    expect([view.crumbs(), view.text(".pg-none")]).toEqual([["ada", "/", "Projects", "/", "Project"], ["Loading…"]]);
    await view.rerender({ projects: [project("garden", "Garden")] });
    expect(view.text(".pg-none")).toEqual(["Project not found."]);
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
    answer((request) => request["name"] === "list_models" ? MODELS : request["name"] === "create_project" ? { character: "ada", projects: [project("lawn", "Lawn")] } : undefined);
    const closed: string[] = [];
    await mount(<ProjectDialog state={await chrome()} close={() => { closed.push("closed"); }} />);
    const dialogs = () => [...document.querySelectorAll("dialog")];
    await type(document.querySelector("dialog input"), "Lawn");
    expect(dialogs().length, "the picker waits to be asked for").toBe(1);
    await click(button(document, "Model: ada’s default. Change model"));
    await until(() => document.querySelector("[role='option']") !== null, "the models being listed");
    expect([dialogs().map((each) => each.querySelector("h2")?.textContent), document.querySelector("[role=radiogroup]") === null], "the model is the project's alone, so there is nothing else to choose it for").toEqual([["New project", "Project model"], true]);
    await click(document.querySelector("[role='option']"));
    expect([dialogs().length, button(document, "Model: anthropic:fable. Change model").textContent]).toEqual([1, "fable"]);
    const since = app.socket().sent.length;
    await click(button(document, "Create"));
    await until(() => closed.length === 1, "the dialog closing");
    expect(asked(since, "create_project")).toEqual([{ name: "Lawn", instructions: "", files: [], model: "anthropic:fable" }]);
  });

  test("is given an effort, which is sent with it", async () => {
    const { ProjectDialog } = await import("../../src/browser/pages/ProjectPage.tsx");
    answer((request) => request["name"] === "list_models" ? { ...MODELS, character_default: "anthropic:fable" } : request["name"] === "create_project" ? { character: "ada", projects: [project("lawn", "Lawn")] }
      : request["name"] === "model_settings" ? { model: "anthropic:fable", provider: "anthropic", model_id: "fable", effective_sampler: {}, saved_global: null, saved_character: null, scopes: {}, setting_schema: [{ key: "reasoning_effort", kind: "string", applicability: "honored", suggestions: ["low", "high"], allow_custom: false }] } : undefined);
    const closed: string[] = [];
    await mount(<ProjectDialog state={await chrome()} close={() => { closed.push("closed"); }} />);
    await type(document.querySelector("dialog input"), "Lawn");
    const select = () => document.querySelector<HTMLSelectElement>("dialog select");
    await until(() => select()?.disabled === false, "the levels being known");
    await acting(() => { const field = select(); if (field !== null) { field.value = "low"; field.dispatchEvent(new Event("change", { bubbles: true })); } });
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
  test("lists the reminders coming up, with when, how often, where, where they were set, their check and how it last failed", async () => {
    const view = await render("activity", {
      threads: [thread("lamp", { label: "The lamp" })],
      projects: [project("garden", "Garden")],
      reminders: [
        reminder(1, { every: "1d", project: "garden", created_in: "lamp", check: "test -f dry", failed: { at: AT, text: "exit 1\nmore" } }),
        reminder(2, { every: "2h", project: "ghost", created_in: "gone" }),
        reminder(3, { every: "1w" }),
        reminder(4, { every: "1h" }),
        reminder(5, { every: "1m" }),
        reminder(6, { every: "3w" }),
        reminder(7, { every: "fortnightly" }),
      ],
    });
    expect([view.crumbs(), view.text(".pg-title"), view.text(".pg-sub")]).toEqual([["ada", "/", "Activity"], ["Activity"], ["Autonomous activity for ada, including quiet wakes."]]);
    expect(view.text(".pg-h2")).toEqual(["Scheduled7 reminders", "Last 7 days0 wakes"]);
    const rows = view.rows("Reminders");
    expect(rows.map((row) => row.querySelector(".act-when")?.textContent)).toEqual([
      "daily", "every 2 hours", "weekly", "hourly", "every minute", "every 3 weeks", "every fortnightly",
    ].map((every) => `${weekday(AT)}${clock(AT)} · ${every}`));
    expect(rows.map((row) => [row.querySelector(".act-where")?.textContent, row.querySelector(".act-note")?.textContent])).toEqual([
      ["Garden", "“Note 1”"], ["ghost", "“Note 2”"], ["No project", "“Note 3”"], ["No project", "“Note 4”"], ["No project", "“Note 5”"], ["No project", "“Note 6”"], ["No project", "“Note 7”"],
    ]);
    expect([...(rows[0]?.querySelectorAll(".act-out > span") ?? [])].map((span) => span.textContent)).toEqual([
      `Set ${day(AT)} in The lamp`, "Checks test -f dry", `Check failed ${day(AT)}: exit 1`,
    ]);
    expect([...(rows[1]?.querySelectorAll(".act-out > span") ?? [])].map((span) => span.textContent)).toEqual([`Set ${day(AT)} in gone`]);
    expect([...(rows[2]?.querySelectorAll(".act-out > span") ?? [])].map((span) => span.textContent)).toEqual([`Set ${day(AT)}`]);
    expect(view.text(".pg-empty")).toEqual(["No wakes this week."]);
  });

  test("cancels a reminder and lists them again, or says why it couldn't", async () => {
    let listed: ReminderView[] = [reminder(1), reminder(2)];
    let refuse = false;
    answer((request) => {
      if (request["name"] === "cancel_reminder") { if (refuse) return new Error("gone"); listed = listed.filter((each) => each.id !== (request["args"] as { id: number }).id); return { character: "ada", reminders: listed }; }
      if (request["name"] === "list_reminders") return { character: "ada", reminders: listed };
      return undefined;
    });
    const view = await render("activity", { reminders: listed });
    const since = app.socket().sent.length;
    await click(button(view.rows("Reminders")[0] ?? view.host, "Cancel"));
    await until(() => view.toasts().length === 1, "the cancel");
    expect([asked(since, "cancel_reminder"), asked(since, "list_reminders").length, view.toasts(), app.state().workspace.getSnapshot().reminders.map((each) => each.id)]).toEqual([[{ id: 1 }], 1, ["Reminder cancelled"], [2]]);
    refuse = true;
    await click(button(view.rows("Reminders")[1] ?? view.host, "Cancel"));
    await until(() => view.toasts().length === 2, "the refusal");
    expect(view.toasts()[1]).toEqual([expect.any(String), "error"]);
  });

  test("edits a reminder in a dialog that sends only what changed, null to make it come due once, and says who changed it", async () => {
    const set = reminder(1, { every: "1d", check: "./dry", cwd: "garden" });
    let listed: ReminderView[] = [set];
    answer((request) => {
      if (request["name"] === "edit_reminder") { listed = [{ ...set, note: "Water the roses", changed_at: AT, changed_by: "user" }]; return { character: "ada", reminders: listed }; }
      if (request["name"] === "list_reminders") return { character: "ada", reminders: listed };
      return undefined;
    });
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
    expect(view.rows("Wakes").map((row) => row.querySelector(".act-thread")?.textContent)).toEqual(["Sky"]);
    const since = app.socket().sent.length;
    await click(view.rows("Reminders")[0]?.querySelector(".act-out .link-button") ?? null);
    await until(() => asked(since, "switch_thread").length > 0, "the thread opening");
    expect(asked(since, "switch_thread")).toEqual([{ name: "water", resync: true }]);
  });

  test("opens the thread a reminder was set in", async () => {
    const view = await render("activity", { threads: [thread("lamp", { label: "The lamp" })], reminders: [reminder(1, { created_in: "lamp" })] });
    const since = app.socket().sent.length;
    await click(button(view.host, "The lamp"));
    await until(() => asked(since, "switch_thread").length === 1, "the thread opening");
    expect(asked(since, "switch_thread")).toEqual([{ name: "lamp", resync: true }]);
  });

  test("lists the last week's wakes newest first, whether each messaged you or kept quiet, and opens one", async () => {
    const wake = (at: string) => ({ reminder: 1, note: `Woke ${at}`, at, set: AT });
    const recent = ago(DAY);
    const newest = ago(60_000);
    const edge = ago(7 * DAY - 60_000);
    const view = await render("activity", {
      projects: [project("garden", "Garden")],
      threads: [
        thread("one", { label: "One", wake: wake(recent), project: "garden" }),
        thread("two", { auto_label: true, wake: wake(newest), quiet: true }),
        thread("old", { wake: wake(ago(8 * DAY)) }),
        thread("edge", { wake: wake(edge) }),
        thread("plain"),
      ],
    });
    expect(view.text(".pg-h2")).toEqual(["Scheduled0 reminders", "Last 7 days3 wakes"]);
    const rows = view.rows("Wakes");
    expect(rows.map((row) => [row.querySelector(".pill")?.textContent, row.querySelector(".act-thread")?.textContent, row.querySelector(".act-where")?.textContent, row.querySelector(".act-note")?.textContent])).toEqual([
      ["Quiet", "New thread", "No project", `“Woke ${newest}”`],
      ["Sent message", "One", "Garden", `“Woke ${recent}”`],
      ["Sent message", "edge", "No project", `“Woke ${edge}”`],
    ]);
    expect(rows[0]?.querySelector(".act-when")?.textContent).toBe(`${weekday(newest)}${clock(newest)}`);
    const underway = await render("activity", { threads: [thread("two", { wake: wake(newest), quiet: true })], running: [{ kind: "wake", character: "ada", thread: "two", started_at: newest, running_secs: 1 }] });
    expect(underway.rows("Wakes").map((row) => row.querySelector(".pill")?.textContent), "a wake still running isn't called quiet yet").toEqual(["Running"]);
    await underway.unmount();
    const later = await render("activity", { threads: [thread("two", { wake: wake(newest) })], running: [{ kind: "compaction", character: "ada", thread: "two", started_at: newest, running_secs: 1 }, { kind: "message", character: "ada", thread: "two", started_at: newest, running_secs: 1 }] });
    expect(later.rows("Wakes").map((row) => row.querySelector(".pill")?.textContent), "a reply or a compaction in the thread later isn't the wake running").toEqual(["Sent message"]);
    await later.unmount();
    expect(view.text(".pg-empty")).toEqual(["No reminders scheduled."]);
    const since = app.socket().sent.length;
    await click(button(rows[1] ?? document, "Open"));
    await until(() => asked(since, "switch_thread").length === 1, "the thread opening");
    expect(asked(since, "switch_thread")).toEqual([{ name: "one", resync: true }]);
  });

  test("counts one reminder and one wake as one", async () => {
    const view = await render("activity", { reminders: [reminder(1)], threads: [thread("one", { wake: { reminder: 1, note: "n", at: ago(1000), set: AT } })] });
    expect(view.text(".pg-h2")).toEqual(["Scheduled1 reminder", "Last 7 days1 wake"]);
  });
});

describe("the hidden page", () => {
  const HIDDEN = { hidden: AT };
  test("lists the hidden threads, latest message first, with their project, age and what is new in them, opens one, and puts one back in the sidebar", async () => {
    answer((request) => request["name"] === "thread_hide" ? { character: "ada", threads: [thread("main")], current: "main" } : undefined);
    const view = await render("hidden", {
      projects: [project("garden", "Garden")], running: [{ kind: "message", character: "ada", thread: "roses", started_at: AT, running_secs: 0 }],
      threads: [thread("main"), thread("tap", { ...HIDDEN, label: "The tap", last_active: ago(3 * DAY + HOUR), waiting: true }), thread("roses", { ...HIDDEN, project: "garden", unread: 2, last_active: ago(2 * HOUR + 1000) }), thread("gone", { ...HIDDEN, archived: AT })],
    });
    expect([view.crumbs(), view.text(".pg-title")]).toEqual([["ada", "/", "Hidden"], ["Hidden"]]);
    expect(view.rows("Hidden threads").map((row) => [row.querySelector(".pg-row-name")?.textContent, row.querySelector(".pg-row-meta")?.textContent, [...row.querySelectorAll(".sr-only")].map((each) => each.textContent)])).toEqual([
      ["roses", "Garden · 2h", ["(replying)", "(2 unread messages)"]], ["The tap", "3d", ["(waiting for you)"]],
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
    expect(view.rows("Threads").map((row) => row.querySelector(".pg-row-meta")?.textContent)).toEqual(["No messages yet · Hidden", "No messages yet"]);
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
    expect([view.crumbs(), view.text(".pg-sub")]).toEqual([["ada", "/", "Archived"], ["Archived threads are out of the sidebar and excluded from ada’s context overview, but remain searchable in chat history. A project’s threads are archived with it, and come back with it."]]);
    expect(view.text(".pg-h2")).toEqual(["Projects3", "Threads3"]);
    const shown = (list: string) => view.rows(list).map((row) => [row.querySelector(".pg-row-name")?.textContent, row.querySelector(".pg-row-meta")?.textContent]);
    expect(shown("Archived projects")).toEqual([["Garden", `1 thread and 2 quiet wakes · ${day(AT)}`], ["Pond", `1 thread · ${day(FEBRUARY)}`], ["Shed", day(JANUARY)]]);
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
  test("no reminder can be cancelled and nothing archived can be unarchived", async () => {
    const activity = await render("activity", { status: "connecting", reminders: [reminder(1)] });
    expect(button(activity.host, "Cancel").disabled).toBe(true);
    const archived = await render("archived", { status: "connecting", projects: [project("garden", "Garden", { archived: AT })], threads: [thread("b", { archived: AT })] });
    expect([...archived.host.querySelectorAll<HTMLButtonElement>("button")].filter((each) => each.textContent === "Unarchive").map((each) => each.disabled)).toEqual([true, true]);
  });
});

describe("the last week's wakes", () => {
  test("go back exactly seven days", async () => {
    const { recentWakes } = await import("../../src/browser/pages/ActivityPage.tsx");
    const now = Date.parse(AT);
    const at = (ms: number) => thread(String(ms), { wake: { reminder: 1, note: "n", at: new Date(now - ms).toISOString() } });
    expect(recentWakes([at(7 * DAY + 1), at(7 * DAY), at(0)], now).map((each) => each.id)).toEqual(["0", String(7 * DAY)]);
  });
});

describe("every page's icons", () => {
  test("are the ones each line is about, at their sizes", async () => {
    const garden = await render("project", {
      threads: [thread("new", { project: "garden", last_active: AT, turns: 12, unread: 2 }), thread("lamp", { project: "garden", quiet: true })],
      projects: [project("garden", "Garden", { instructions: "Water often.", files: ["notes/plan.md", "!date"] })],
      reminders: [reminder(1, { project: "garden" })],
    });
    expect(await iconsIn(garden.host)).toEqual(["plus 15", "folder 22", "pin 16", "edit 14", "chat 16", "quiet 16", "chevronDown 14", "chat 13", "info 14", "edit 14", "terminal 14"]);
    const activity = await render("activity", {
      threads: [thread("lamp", { label: "The lamp" }), thread("one", { wake: { reminder: 1, note: "n", at: ago(1000), set: AT } }), thread("two", { quiet: true, wake: { reminder: 1, note: "n", at: ago(2000), set: AT } })],
      reminders: [reminder(1, { created_in: "lamp", check: "test -f dry", failed: { at: AT, text: "exit 1" } })],
    });
    expect(await iconsIn(activity.host)).toEqual(["activity 22", "reminder 15", "chat 13", "terminal 13", "alert 13", "chat 13", "quiet 13"]);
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
    expect([view.text(".topbar-name"), view.text(".pg-none"), view.host.querySelector(".avatar") === null]).toEqual([["Shore"], ["Select a character in the sidebar first."], true]);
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
    const { shortDay } = await import("../../src/browser/pages/Page.tsx");
    const now = Date.parse(AT);
    expect([shortDay(AT, now).includes(String(YEAR)), shortDay(`${String(YEAR - 1)}-03-04T15:30:00.000Z`, now).includes(String(YEAR - 1))]).toEqual([false, true]);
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
  await acting(() => { names()[1]?.focus(); });
  await view.rerender({ threads: [gone("a"), gone("b"), gone("c")].filter((each) => each.id !== before[1]) });
  expect([names().length, document.activeElement?.textContent]).toEqual([2, before[2]]);
});
