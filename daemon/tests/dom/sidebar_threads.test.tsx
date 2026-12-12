import { describe, expect, spyOn, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";

import type { ThreadView, WakesView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, click, mount } from "./dom.ts";
import { replace } from "./daemon.ts";

const app = useApp();
const present = (found: Element | null | undefined): boolean => found !== null && found !== undefined;
const visible = (node: Element): string => [...node.childNodes].map((part) => part.nodeType === Node.TEXT_NODE ? part.textContent : part instanceof Element && !part.classList.contains("sr-only") ? visible(part) : "").join("");

const settle = async () => { await acting(() => Bun.sleep(5)); };
const thread = (id: string, extra: Partial<ThreadView> = {}): ThreadView => ({ id, created_at: "2026-11-01T00:00:00Z", compaction: false, home: false, current: false, ...extra });
const daysAgo = (days: number) => { const at = new Date(); at.setHours(12, 0, 0, 0); at.setDate(at.getDate() - days); return at.toISOString(); };
const HOME = thread("story", { home: true, current: true, unread: 5 });

function serve(): void {
  app.answer((request) => {
    switch (request["name"]) {
      case "presence": return { statuses: [], history: [] };
      case "thread_favorite": case "thread_tags": return { character: "ada", threads: [HOME], home: "story", current: "story" };
      default: return undefined;
    }
  });
}

async function sidebar(over: Partial<ChromeSnapshot> = {}) {
  const { Sidebar } = await import("../../src/browser/sidebar/Sidebar.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const { openGroups, threadFilters } = app.state();
  app.restores.push(() => {
    for (const name of openGroups.of("ada")) openGroups.toggle("ada", name);
    threadFilters.choose("ada", { show: [], hide: [] });
  });
  serve();
  const make = async (next: Partial<ChromeSnapshot>): Promise<ChromeSnapshot> => ({ ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME], ...over, ...next });
  const element = async (next: Partial<ChromeSnapshot>) => <Sidebar state={await make(next)} mobile={false} close={() => {}} collapse={() => {}} newCharacter={() => {}} newThread={() => {}} openSwitcher={() => {}} openCharacters={() => {}} />;
  const view = await mount(await element({}));
  await settle();
  const list = () => view.host.querySelector(".sidebar-list");
  const rows = () => [...(list()?.querySelectorAll(".thread-row") ?? [])];
  const named = (name: string) => rows().find((row) => row.querySelector(".sidebar-name")?.textContent === name);
  return {
    ...view,
    rerender: async (next: Partial<ChromeSnapshot>) => { await view.update(await element(next)); await settle(); },
    names: () => rows().map((row) => row.querySelector(".sidebar-name")?.textContent),
    layout: () => [...(list()?.querySelectorAll(".thread-group-name, .thread-row, hr, button.system, .sidebar-empty") ?? [])].map((part) =>
      part.tagName === "HR" ? "—" : part.matches(".thread-group-name") ? `# ${part.textContent}` : part.matches(".sidebar-empty") ? `(${part.textContent})` : part.querySelector(".sidebar-name")?.textContent),
    named,
    tags: (name: string) => { const tags = named(name)?.querySelector(".sidebar-tags"); return tags === null || tags === undefined ? null : visible(tags); },
    unread: (name: string) => /^\((\d+) unread/.exec(named(name)?.querySelector(".sidebar-item.unread > .sr-only:last-child")?.textContent ?? "")?.[1] ?? null,
    filter: () => view.host.querySelector<HTMLButtonElement>(".sidebar-filter"),
    panel: () => view.host.querySelector<HTMLElement>("[role=dialog][aria-label='Filter threads']"),
    options: () => [...view.host.querySelectorAll(".filter-option")].map((option) => {
      const shown = option.querySelector(".filter-show")?.getAttribute("aria-pressed") === "true";
      const hidden = option.querySelector(".filter-hide")?.getAttribute("aria-pressed") === "true";
      const marked = [option.classList.contains("shown"), option.classList.contains("hidden"), option.querySelector(".filter-box svg")?.getAttribute("width") ?? "none", option.querySelector(".filter-hide svg")?.getAttribute("width")];
      if (marked.join() !== [shown, hidden, shown ? "12" : "none", "14"].join()) throw new Error(`a filter option is drawn ${marked.join()}`);
      return `${shown ? "+" : ""}${hidden ? "-" : ""}${option.querySelector(".filter-label")?.textContent ?? ""}${present(option.querySelector(".filter-dot")) ? "•" : ""} ${option.querySelector(".filter-count")?.textContent ?? ""}`;
    }),
    option: (label: string) => [...view.host.querySelectorAll(".filter-option")].find((option) => option.querySelector(".filter-label")?.textContent === label),
    pills: () => [...view.host.querySelectorAll(".filter-pill")].map((pill) => {
      const hiding = pill.classList.contains("hiding");
      const label = visible(pill);
      const said = [pill.getAttribute("aria-label"), pill.getAttribute("title"), [...pill.querySelectorAll("svg")].map((icon) => icon.getAttribute("width")).join(" ")];
      const meant = hiding ? [`Stop hiding ${label}`, `Hiding ${label}`, "12 12"] : [`Stop showing only ${label}`, `Showing only ${label}`, "12"];
      if (said.join() !== meant.join()) throw new Error(`a pill says ${said.join()}`);
      return `${hiding ? "-" : "+"}${label}`;
    }),
    pill: (label: string) => [...view.host.querySelectorAll<HTMLButtonElement>(".filter-pill")].find((pill) => visible(pill) === label),
    menu: async (label: string) => {
      await click(view.host.querySelector(`[aria-label='${label}']`));
      return [...document.body.querySelectorAll<HTMLButtonElement>(`[role=menu][aria-label='${label}'] [role=menuitem]`)];
    },
  };
}

const sent = (since: number, name: string) => app.sent(since).filter((request) => request["name"] === name).map((request) => request["args"]);

test("home comes first, then the favorites in the order they were made, then the rest by last message under Today, This week and Earlier; the open thread counts no unread messages", async () => {
  const view = await sidebar({
    threads: [
      HOME,
      thread("old", { created_at: daysAgo(30) }),
      thread("side", { unread: 2, last_active: daysAgo(0) }),
      thread("pinned", { favorite: "2026-11-05T00:00:00Z", unread: 3 }),
      thread("first", { favorite: "2026-11-02T00:00:00Z" }),
      thread("week", { last_active: daysAgo(3) }),
    ],
  });
  expect(view.layout()).toEqual(["story", "first", "pinned", "# Today", "side", "# This week", "week", "# Earlier", "old"]);
  const labelled = [...view.host.querySelectorAll(".sidebar-list [role=group][aria-labelledby]")].map((group) => document.getElementById(group.getAttribute("aria-labelledby") ?? "")?.textContent);
  expect([labelled, view.host.querySelector(".sidebar-list [role=group]")?.getAttribute("aria-label")], "each group is named by its heading, and the favorites have a name of their own").toEqual([["Today", "This week", "Earlier"], "Favorites"]);
  expect([view.unread("story"), view.unread("side"), view.unread("pinned"), view.unread("old")]).toEqual([null, "2", "3", null]);
  expect(view.host.querySelector(".thread-row .sidebar-unread"), "a thread's own row shows no count: its dot does").toBeNull();
  expect([view.named("first")?.querySelector(".sidebar-item")?.getAttribute("aria-description"), view.named("story")?.querySelector(".sidebar-item")?.getAttribute("aria-description")]).toEqual(["a favorite", "home"]);
  expect(present(view.named("story")?.querySelector(".sidebar-item.on"))).toBe(true);
  expect(view.filter(), "with no tags and nothing on hold there is nothing to filter by").toBeNull();
  await view.rerender({ thread: "side" });
  expect([view.unread("story"), view.unread("side")], "once another thread is open, home's own count shows").toEqual(["5", null]);
});

test("the open thread shows its unread count while the window is in the background", async () => {
  let focused = true;
  replace(app.restores, document, "hasFocus", () => focused);
  const view = await sidebar({ threads: [HOME, thread("side", { unread: 1 })] });
  expect([view.unread("story"), view.unread("side")]).toEqual([null, "1"]);
  focused = false;
  await acting(() => { dispatchEvent(new Event("blur")); });
  expect([view.unread("story"), view.unread("side")]).toEqual(["5", "1"]);
  focused = true;
  await acting(() => { dispatchEvent(new Event("focus")); });
  expect([view.unread("story"), view.unread("side")]).toEqual([null, "1"]);
});

async function toggle(view: Awaited<ReturnType<typeof sidebar>>, label: string, side: "show" | "hide"): Promise<void> {
  if (view.panel() === null) await click(view.filter());
  const option = view.option(label);
  await click(side === "show" ? option?.querySelector(".filter-show") : option?.querySelector(".filter-hide"));
}

test("with nothing chosen every thread shows, on hold too; the filter shows only the tags ticked, any of them, hides the ones struck out, keeps the choice for the character, and Clear shows everything again", async () => {
  const threads = [
    HOME,
    thread("star", { favorite: "2026-11-02T00:00:00Z", tags: ["Fiction"] }),
    thread("draft", { tags: ["fiction", "work"], last_active: daysAgo(0) }),
    thread("report", { tags: ["work"], unread: 1, last_active: daysAgo(1) }),
    thread("paused", { tags: ["Fiction"], on_hold: true, created_at: daysAgo(20) }),
    thread("loose", { created_at: daysAgo(20) }),
    thread("wakes", { wakes: true }),
    thread("gone", { archived: "2026-11-02T00:00:00Z", tags: ["old"] }),
  ];
  const view = await sidebar({ threads });
  const { threadFilters } = app.state();
  expect([view.layout(), view.tags("draft"), view.tags("star"), view.pills(), view.panel(), view.filter()?.classList.contains("on")]).toEqual([
    ["story", "star", "# Today", "draft", "# This week", "report", "# Earlier", "paused", "loose", "—", "Archived"], "fiction · work", "Fiction", [], null, false,
  ]);
  expect(view.named("paused")?.querySelector(".sidebar-item")?.classList.contains("held"), "a thread on hold is drawn dimmer").toBe(true);
  await click(view.filter());
  expect(view.options(), "most used first, an archived thread's tags left out, and On hold last, each with the threads it has").toEqual(["Fiction 3", "work• 2", "On hold 1"]);
  expect([...view.host.querySelectorAll(".filter-show")].map((each) => [each.querySelector(":scope > svg")?.getAttribute("width") ?? null, each.querySelector(".sr-only:last-child")?.textContent]), "On hold alone has an icon").toEqual([[null, "(3 threads)"], [null, "(2 threads)"], ["13", "(1 thread)"]]);
  await toggle(view, "Fiction", "show");
  expect([view.layout(), view.pills(), view.options()[0], view.filter()?.classList.contains("on")]).toEqual([["story", "star", "# Today", "draft", "# Earlier", "paused", "—", "Archived"], ["+Fiction"], "+Fiction 3", true]);
  expect([view.tags("draft"), view.tags("star")], "a tag shown alone isn't repeated on its rows").toEqual(["work", null]);
  await toggle(view, "work", "show");
  expect([view.layout().slice(1, 7), view.tags("draft"), threadFilters.of("ada")], "either tag").toEqual([["star", "# Today", "draft", "# This week", "report", "# Earlier"], "fiction · work", { show: ["Fiction", "work"], hide: [] }]);
  await toggle(view, "On hold", "hide");
  expect([view.layout(), view.pills()]).toEqual([["story", "star", "# Today", "draft", "# This week", "report", "—", "Archived"], ["+Fiction", "+work", "-On hold"]]);
  await toggle(view, "Fiction", "hide");
  expect([view.layout(), view.pills(), view.options()], "struck out, it is no longer ticked, and a favorite with it goes too").toEqual([
    ["story", "# This week", "report", "—", "Archived"], ["+work", "-Fiction", "-On hold"], ["-Fiction 3", "+work• 2", "-On hold 1"],
  ]);
  await view.rerender({ threads: [...threads] });
  expect(view.pills(), "the choice is kept").toEqual(["+work", "-Fiction", "-On hold"]);
  await click(view.pill("Fiction"));
  await click(view.pill("work"));
  expect([view.pills(), view.layout().slice(0, 4)], "a pill's × undoes it").toEqual([["-On hold"], ["story", "star", "# Today", "draft"]]);
  await toggle(view, "On hold", "hide");
  expect([view.pills(), view.host.querySelector(".filter-pills"), threadFilters.of("ada")], "undone, there is nothing to show").toEqual([[], null, { show: [], hide: [] }]);
  await toggle(view, "On hold", "show");
  expect(view.layout()).toEqual(["story", "star", "# Earlier", "paused", "—", "Archived"]);
  await toggle(view, "work", "hide");
  await click(view.host.querySelector(".filter-pills-clear"));
  expect([view.pills(), view.layout().length, threadFilters.of("ada")]).toEqual([[], 11, { show: [], hide: [] }]);
  await toggle(view, "work", "show");
  await toggle(view, "On hold", "hide");
  const clear = view.panel()?.querySelector<HTMLButtonElement>(".filter-clear");
  expect(clear?.disabled).toBe(false);
  await click(clear);
  expect([view.pills(), clear?.disabled], "Clear filters in the panel does the same").toEqual([[], true]);
  await toggle(view, "work", "show");
  await view.rerender({ threads: threads.map(({ tags: _tags, ...each }) => each) });
  expect([view.options(), view.pills(), view.layout().slice(0, 4)], "a chosen tag that is gone is dropped").toEqual([["On hold 1"], [], ["story", "star", "# Today", "draft"]]);
});

test("the open thread stays in view whatever is chosen, and a choice with nothing in it says so unless a favorite is left", async () => {
  const { threadFilters } = app.state();
  const { ON_HOLD } = await import("../../src/browser/sidebar/order.ts");
  const threads = [HOME, thread("side", { tags: ["work"] }), thread("star", { favorite: "2026-11-02T00:00:00Z", tags: ["notes"] }), thread("paused", { on_hold: true }), thread("wakes", { wakes: true, tags: ["solo"] })];
  const view = await sidebar({ threads, thread: "paused" });
  const choose = async (show: string[], hide: string[] = []) => { await acting(() => { threadFilters.choose("ada", { show, hide }); }); };
  await choose([], [ON_HOLD]);
  expect(view.layout(), "the open thread on hold stays").toEqual(["story", "star", "# Earlier", "side", "paused"]);
  await choose(["work"]);
  expect(view.layout()).toEqual(["story", "star", "# Earlier", "side", "paused"]);
  await view.rerender({ threads, thread: "story" });
  expect(view.layout()).toEqual(["story", "star", "# Earlier", "side"]);
  await choose(["notes"]);
  expect(view.layout(), "the favorite has it, so nothing is missing").toEqual(["story", "star"]);
  await choose(["solo"]);
  expect(view.layout(), "a tag only the wakes thread has").toEqual(["story", "star", "(No threads match these filters.)"]);
  await choose([], ["notes"]);
  expect(view.layout(), "struck out, the favorite goes").toEqual(["story", "# Earlier", "side", "paused"]);
  await view.rerender({ threads, thread: "star" });
  expect(view.layout(), "unless it is open").toEqual(["story", "star", "# Earlier", "side", "paused"]);
  await choose([ON_HOLD]);
  await view.rerender({ threads: [HOME, thread("wakes", { wakes: true, tags: ["solo"] })], thread: "story" });
  expect([view.pills(), view.layout()], "nothing on hold any more, so nothing chosen").toEqual([[], ["story", "(No other threads yet.)"]]);
});

test("the filter opens a panel by its button, moves through it with the arrows, and shuts on Escape, a click outside or the button again", async () => {
  const [adds, removes] = [spyOn(document, "addEventListener"), spyOn(document, "removeEventListener")];
  app.restores.push(() => { adds.mockRestore(); removes.mockRestore(); });
  const presses = (spy: typeof adds) => spy.mock.calls.filter(([type]) => type === "pointerdown").map(([, listener]) => listener);
  const threads = [HOME, thread("side", { tags: ["work"] }), thread("other", { tags: ["play"] }), thread("paused", { on_hold: true })];
  const view = await sidebar({ threads });
  expect(presses(adds), "shut, it listens for no presses").toEqual([]);
  const button = view.filter();
  expect([button?.getAttribute("aria-label"), button?.getAttribute("aria-haspopup"), button?.getAttribute("aria-expanded"), button?.getAttribute("aria-controls"), button?.querySelector("svg")?.getAttribute("width")]).toEqual(["Filter threads", "dialog", "false", null, "16"]);
  await click(button);
  const panel = view.panel();
  const focused = () => document.activeElement?.closest(".filter-option")?.querySelector(".filter-label")?.textContent ?? document.activeElement?.textContent;
  expect([button?.getAttribute("aria-expanded"), button?.getAttribute("aria-controls") === panel?.id, focused()], "the first tag takes the focus").toEqual(["true", true, "play"]);
  expect([...(panel?.querySelectorAll("ul") ?? [])].map((list) => list.getAttribute("aria-label")), "tags apart from On hold").toEqual(["Tags", "On hold"]);
  expect(view.option("work")?.querySelector(".filter-show")?.textContent, "a screen reader hears how many threads").toBe("work1(1 thread)");
  expect([...(view.option("work")?.querySelectorAll("button") ?? [])].map((each) => [each.getAttribute("aria-pressed"), each.getAttribute("aria-label")])).toEqual([["false", null], ["false", "Hide work"]]);
  const heard: string[] = [];
  const listen = (event: KeyboardEvent) => { heard.push(event.key); };
  document.addEventListener("keydown", listen);
  app.restores.push(() => { document.removeEventListener("keydown", listen); });
  const press = async (key: string) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    await acting(() => { document.activeElement?.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  expect([await press("ArrowDown"), await press("ArrowDown")], "the arrows don't scroll the page").toEqual([true, true]);
  expect(focused()).toBe("On hold");
  await acting(() => { view.option("On hold")?.querySelector<HTMLButtonElement>(".filter-hide")?.focus(); });
  await press("ArrowDown");
  expect(focused(), "from the ⊘, on to the next row; Clear filters is skipped while there is nothing to clear").toBe("play");
  await press("ArrowUp");
  expect(focused(), "and round").toBe("On hold");
  await click(view.option("work")?.querySelector(".filter-show"));
  await press("ArrowDown");
  expect(focused(), "something chosen, Clear filters takes its turn").toBe("Clear filters");
  await press("ArrowDown");
  expect(focused()).toBe("play");
  expect([await press("Tab"), view.panel() !== null, heard], "other keys do nothing").toEqual([false, true, ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "ArrowDown", "ArrowDown", "Tab"]]);
  expect([await press("Escape"), heard.at(-1)], "Escape stops at the panel").toEqual([true, "Tab"]);
  expect([view.panel(), document.activeElement === view.filter(), view.pills()], "Escape shuts it and goes back to the button").toEqual([null, true, ["+work"]]);
  expect([await press("ArrowDown"), view.panel()], "shut, the arrows do nothing").toEqual([false, null]);
  await click(view.filter());
  await acting(() => { view.filter()?.focus(); });
  await press("ArrowDown");
  expect(focused(), "from the button, down goes to the first row").toBe("play");
  await acting(() => { view.filter()?.focus(); });
  await press("ArrowUp");
  expect(focused(), "and up to the last").toBe("Clear filters");
  await click(view.filter());
  await click(view.filter());
  await acting(() => { view.host.querySelector(".sidebar-list")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); });
  expect(view.panel(), "a click outside shuts it").toBeNull();
  await click(view.filter());
  await acting(() => { view.option("play")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); });
  expect(view.panel(), "a click inside doesn't").not.toBeNull();
  await click(view.filter());
  expect(view.panel(), "the button again shuts it").toBeNull();
  await click(view.filter());
  const blur = async (from: Element | null | undefined, to: Element | null) => { await acting(() => { from?.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: to })); }); };
  await blur(view.option("play")?.querySelector(".filter-show"), view.option("work")?.querySelector(".filter-hide") ?? null);
  await blur(view.option("play")?.querySelector(".filter-show"), null);
  expect(view.panel(), "the focus moving inside it, or out of the window, keeps it").not.toBeNull();
  await blur(view.option("play")?.querySelector(".filter-show"), view.host.querySelector(".sidebar-search"));
  expect(view.panel(), "the focus leaving it shuts it").toBeNull();
  await click(view.filter());
  await view.unmount();
  expect(presses(removes), "each listener it added is gone").toEqual(presses(adds));
});

test("a tag's own menu in the panel renames it or takes it off every thread and shuts the panel, and On hold has none", async () => {
  const { TAG_DIALOG_EVENT } = await import("../../src/browser/app/intents.ts");
  const asked: unknown[] = [];
  const listen = (event: Event) => { asked.push((event as CustomEvent).detail); };
  addEventListener(TAG_DIALOG_EVENT, listen);
  app.restores.push(() => { removeEventListener(TAG_DIALOG_EVENT, listen); });
  const view = await sidebar({ threads: [HOME, thread("side", { tags: ["work"] }), thread("paused", { on_hold: true })] });
  const menu = () => [...document.body.querySelectorAll<HTMLButtonElement>("[role=menu] [role=menuitem]")];
  const rightClick = async (label: string) => { await acting(() => { view.option(label)?.querySelector(".filter-show")?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); }); };
  await click(view.filter());
  await rightClick("On hold");
  expect(menu()).toEqual([]);
  await rightClick("work");
  expect([document.body.querySelector("[role=menu]")?.getAttribute("aria-label"), menu().map((item) => [item.textContent, item.className])]).toEqual(["Options for the tag work", [["Rename tag…", ""], ["Remove from every thread…", "danger"]]]);
  await acting(() => { menu()[0]?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); });
  await acting(() => { view.option("work")?.querySelector(".filter-show")?.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: menu()[0] ?? null })); });
  expect(view.panel(), "pressing the menu, or the focus going to it, keeps the panel").not.toBeNull();
  await click(menu()[0]);
  expect(view.panel(), "choosing shuts it").toBeNull();
  await click(view.filter());
  await rightClick("work");
  await click(menu()[1]);
  expect([asked, view.pills()], "the right-click chose nothing").toEqual([[{ kind: "rename", tag: "work" }, { kind: "delete", tag: "work" }], []]);
});

test("a tag's dot counts only the threads it would bring into view, and the filter's own dot the threads it keeps out of view", async () => {
  const quiet = [HOME, thread("side", { tags: ["work"] }), thread("wakes", { wakes: true, tags: ["work"], unread: 2 }), thread("gone", { archived: "2026-11-02T00:00:00Z", tags: ["work"], unread: 4 }), thread("paused", { on_hold: true })];
  const view = await sidebar({ threads: quiet, thread: "side" });
  const dot = () => [present(view.filter()?.querySelector(".unread-dot")), view.filter()?.querySelector(".sr-only")?.textContent ?? null];
  await toggle(view, "work", "show");
  expect([view.unread("story"), view.options(), dot()], "home's unread show on its own row").toEqual(["5", ["+work 1", "On hold 1"], [false, null]]);
  await view.rerender({ threads: [...quiet.slice(0, 4), thread("paused", { on_hold: true, unread: 1 })], thread: "side" });
  expect([view.options(), dot()]).toEqual([["+work 1", "On hold• 1"], [true, "(unread in threads the filter hides)"]]);
  expect(view.option("On hold")?.querySelector(".filter-show")?.textContent, "a screen reader hears the dot").toBe("On hold(unread)1(1 thread)");
  await view.rerender({ threads: [HOME, thread("side", { tags: ["work"], unread: 1 }), thread("loose", { unread: 1 })], thread: "loose" });
  expect([view.options(), dot()], "the open thread is in view and counts nothing").toEqual([["+work• 1"], [false, null]]);
  await view.rerender({ threads: [HOME, thread("side", { tags: ["work"] }), thread("loose", { unread: 1 }), thread("star", { favorite: "2026-11-02T00:00:00Z", unread: 1 })], thread: "story" });
  expect(dot(), "a thread with no tags is kept out too; a favorite is not").toEqual([true, "(unread in threads the filter hides)"]);
});

test("the wakes thread and the scheduled conversations have no rows in the list, an archived scheduled one stays with the archived, and the line shows only above the archived group", async () => {
  const feed = (id: string, extra: Partial<ThreadView> = {}) => thread(id, { feed: true, last_active: daysAgo(0), ...extra });
  const threads = [HOME, thread("side"), thread("wakes", { wakes: true, tags: ["work"], favorite: "2026-11-02T00:00:00Z", last_active: daysAgo(0) }), feed("one-offs", { label: "One-offs" }), feed("lamp", { label: "Lamp", schedule: "lamp", favorite: "2026-11-03T00:00:00Z" })];
  const view = await sidebar({ threads });
  expect([view.layout(), view.named("wakes"), view.named("Lamp")]).toEqual([["story", "# Earlier", "side"], undefined, undefined]);
  await view.rerender({ threads: [...threads, feed("bell", { schedule: "bell", archived: "2026-11-02T00:00:00Z" })], thread: "bell" });
  expect(view.layout()).toEqual(["story", "# Earlier", "side", "—", "Archived", "bell"]);
  await view.rerender({ threads: [HOME] });
  expect(view.layout()).toEqual(["story", "(No other threads yet.)"]);
});

test("archived threads sit last in a group that starts shut and counts them, shut still shows the open one, and opened lists them latest first", async () => {
  const threads = [HOME, thread("side"), thread("gone", { archived: "2026-11-02T00:00:00Z" }), thread("long-gone", { archived: "2026-11-01T00:00:00Z" })];
  const view = await sidebar({ threads });
  const group = () => view.host.querySelector<HTMLButtonElement>(".sidebar-list button.system");
  expect([view.layout(), group()?.getAttribute("aria-expanded"), group()?.textContent, group()?.querySelector("svg")?.getAttribute("width")]).toEqual([["story", "# Earlier", "side", "—", "Archived"], "false", "Archived2(2 threads)", "14"]);
  await click(group());
  expect([view.layout(), group()?.getAttribute("aria-expanded"), app.state().openGroups.of("ada").has("archived")]).toEqual([["story", "# Earlier", "side", "—", "Archived", "gone", "long-gone"], "true", true]);
  await click(group());
  await view.rerender({ thread: "long-gone" });
  expect(view.layout().slice(-2)).toEqual(["Archived", "long-gone"]);
  await view.rerender({ thread: "long-gone", threads: threads.filter((each) => each.id !== "gone") });
  expect(group()?.textContent).toBe("Archived1(1 thread)");
  const offered = (await view.menu("Options for long-gone")).map((item) => item.textContent);
  expect(offered).toEqual(["Unarchive"]);
  const since = app.socket().sent.length;
  await click([...document.body.querySelectorAll<HTMLButtonElement>("[role=menu] [role=menuitem]")].find((item) => item.textContent === "Unarchive"));
  await settle();
  expect(sent(since, "unarchive_thread")).toEqual([{ name: "long-gone" }]);
  await view.rerender({ threads: [HOME, thread("side")] });
  expect([group(), view.layout()], "no archived threads, no group and no line").toEqual([null, ["story", "# Earlier", "side"]]);
});

test("a thread's menu makes it a favorite or not and opens its tags, and a thread on hold offers to resume", async () => {
  const { THREAD_DIALOG_EVENT } = await import("../../src/browser/app/intents.ts");
  const asked: unknown[] = [];
  const listen = (event: Event) => { asked.push((event as CustomEvent).detail); };
  addEventListener(THREAD_DIALOG_EVENT, listen);
  app.restores.push(() => { removeEventListener(THREAD_DIALOG_EVENT, listen); });
  const view = await sidebar({ threads: [HOME, thread("side"), thread("star", { favorite: "2026-11-02T00:00:00Z" }), thread("paused", { on_hold: true })] });
  const labels = async (name: string) => (await view.menu(`Options for ${name}`)).map((item) => item.textContent);
  expect(await labels("side")).toEqual(["Thread settings…", "Fork…", "Mark as read", "Add to favorites", "Tags…", "Put on hold", "Make home", "Archive…"]);
  const since = app.socket().sent.length;
  await click([...document.body.querySelectorAll<HTMLButtonElement>("[role=menu] [role=menuitem]")].find((item) => item.textContent === "Add to favorites"));
  await settle();
  expect(await labels("star")).toContain("Remove from favorites");
  await click([...document.body.querySelectorAll<HTMLButtonElement>("[role=menu] [role=menuitem]")].find((item) => item.textContent === "Remove from favorites"));
  await settle();
  expect(sent(since, "thread_favorite")).toEqual([{ name: "side", favorite: true }, { name: "star", favorite: false }]);
  await view.rerender({ thread: "paused" });
  expect(await labels("paused")).toEqual(["Thread settings…", "Fork…", "Mark as read", "Add to favorites", "Tags…", "Resume", "Make home", "Archive…"]);
  await click([...document.body.querySelectorAll<HTMLButtonElement>("[role=menu] [role=menuitem]")].find((item) => item.textContent === "Tags…"));
  expect(asked).toEqual([{ kind: "tags", thread: "paused" }]);
  expect(await labels("story"), "home is always at the top and in every view").toEqual(["Thread settings…", "Fork…", "Mark as read", "Archive…"]);
});

test("the thread opening is marked busy, unless it is already the one shown", async () => {
  const view = await sidebar({ threads: [HOME, thread("side")], opening: { character: "ada", thread: "side" } });
  expect([view.named("side")?.querySelector(".sidebar-item")?.getAttribute("aria-busy"), view.named("story")?.querySelector(".sidebar-item")?.getAttribute("aria-busy")]).toEqual(["true", "false"]);
  expect(present(view.named("side")?.querySelector(".sidebar-item.on")), "the thread opening is shown as the open one").toBe(true);
  await view.rerender({ threads: [HOME, thread("side")], thread: "side", opening: { character: "ada", thread: "side" } });
  expect(view.named("side")?.querySelector(".sidebar-item")?.getAttribute("aria-busy")).toBe("false");
});

test("a thread with a reply on the way shows it, unless it is the open thread", async () => {
  const { conversation } = app.state();
  const quiet = await sidebar({ threads: [HOME, thread("side")] });
  expect(quiet.host.querySelectorAll(".sidebar-replying")).toHaveLength(0);
  await quiet.unmount();
  await acting(() => { void conversation.submit("message", { text: "hello" }).catch(() => undefined); });
  const view = await sidebar({ threads: [HOME, thread("side")] });
  expect(present(view.named("story")?.querySelector(".sidebar-replying")), "the reply is in the open thread").toBe(false);
  await view.rerender({ thread: "side" });
  expect([view.named("story")?.querySelector(".sidebar-replying .sr-only")?.textContent, present(view.named("side")?.querySelector(".sidebar-replying"))]).toEqual(["(replying)", false]);
});

test("a thread with an unsent message in this tab shows it, unless it is the open thread, and the mark follows the draft", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
  app.restores.push(() => { if (original === undefined) Reflect.deleteProperty(globalThis, "indexedDB"); else Object.defineProperty(globalThis, "indexedDB", original); });
  const { browserDraft } = await import("../../src/browser/drafts.ts");
  await browserDraft(JSON.stringify(["ada", "side"])).save({ text: "half a thought", images: [] });
  await browserDraft(JSON.stringify(["ada", "story"])).save({ text: "and one here", images: [] });
  await browserDraft(JSON.stringify(["ada", "settings"])).save({ text: "", images: [], options: { stream: false } });
  const view = await sidebar({ threads: [HOME, thread("side"), thread("quiet"), thread("settings")] });
  const marked = () => view.names().filter((name) => present(view.named(name ?? "")?.querySelector(".sidebar-draft")));
  expect(marked(), "the open thread's draft is in its message box").toEqual(["side"]);
  await acting(() => browserDraft(JSON.stringify(["ada", "quiet"])).save({ text: "", images: [{ filename: "a.png", mime_type: "image/png", data: "AAAA" }] }));
  await settle();
  expect(marked()).toEqual(["side", "quiet"]);
  await acting(() => browserDraft(JSON.stringify(["ada", "side"])).save({ text: "", images: [] }));
  await settle();
  expect(marked()).toEqual(["quiet"]);
  await view.rerender({ thread: "quiet" });
  expect(marked()).toEqual(["story"]);
  sessionStorage.clear();
  await acting(() => browserDraft(JSON.stringify(["ada", "other"])).save({ text: "x", images: [] }));
  await settle();
  expect(marked(), "another tab's drafts aren't shown").toEqual([]);
});

describe("the sidebar's Scheduled entry", () => {
  const VIEW: WakesView = { character: "ada", home: "story", wakes_on: true, stopped: false, dormant: false, wakes_left: 3, folders: "ada's workspace", attention: false, running: null, schedules: [], problems: [], asked: [], recent: [] };
  const RUNNING = { since: "2026-11-18T11:20:00.000Z", stopping: false, sealed: false, thread: "lamp", set_off: { schedules: ["lamp"], by_hand: false } };
  const feed = (id: string, extra: Partial<ThreadView> = {}) => thread(id, { feed: true, schedule: id, last_active: daysAgo(0), ...extra });

  async function entry(view: WakesView | undefined, over: Partial<ChromeSnapshot> = {}, mobile = false) {
    const { forgetWakes } = await import("../../src/browser/wakes/store.ts");
    forgetWakes();
    app.restores.push(forgetWakes);
    const { navigate } = await import("../../src/browser/app/route.ts");
    app.restores.push(() => { navigate({ view: "chat" }); });
    const asked: string[] = [];
    app.answer((request) => {
      const name = String(request["name"]);
      if (name === "presence") return { statuses: [], history: [] };
      if (name !== "wakes") return undefined;
      asked.push(name);
      return view ?? HOLD;
    });
    const { Sidebar, WAKES_DOT_EVERY_MS } = await import("../../src/browser/sidebar/Sidebar.tsx");
    const { chromeOf } = await import("../../src/browser/chrome.ts");
    const closed: string[] = [];
    const element = (next: Partial<ChromeSnapshot>) => <Sidebar state={{ ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME], ...over, ...next }} mobile={mobile} close={() => { closed.push("closed"); }} collapse={() => {}} newCharacter={() => {}} newThread={() => {}} openSwitcher={() => {}} openCharacters={() => {}} />;
    const shown = await mount(element({}));
    await settle();
    const item = () => shown.host.querySelector<HTMLButtonElement>(".sidebar-nav .sidebar-nav-item");
    const current = () => [item()?.classList.contains("on"), item()?.getAttribute("aria-current") ?? null];
    return { ...shown, asked, closed, item, current, every: WAKES_DOT_EVERY_MS, rerender: async (next: Partial<ChromeSnapshot>) => { await shown.update(element(next)); await settle(); } };
  }

  test("it sits above the threads and opens the Scheduled page, where it is the current place, as it is on a schedule's page and in a scheduled conversation, and it closes the drawer on a phone", async () => {
    const { navigate } = await import("../../src/browser/app/route.ts");
    const view = await entry(VIEW, { threads: [HOME, thread("side"), feed("lamp"), thread("wakes", { wakes: true })] });
    const nav = view.host.querySelector(".sidebar-nav");
    expect([view.every, view.asked, nav?.getAttribute("aria-label"), nav?.nextElementSibling?.className, view.item()?.textContent, view.item()?.getAttribute("title"), view.item()?.querySelector("svg")?.getAttribute("width"), view.current()]).toEqual([
      60_000, ["wakes"], "Sections", "sidebar-list", "Scheduled", "Schedules, and what each run did", "16", [false, null],
    ]);
    const shownThreads = () => [...view.host.querySelectorAll(".sidebar-item.thread.on .sidebar-name")].map((each) => each.textContent);
    expect(shownThreads()).toEqual(["story"]);
    await click(view.item());
    expect([location.hash, view.current(), view.closed, shownThreads()], "no thread is on screen there, so none is marked as shown").toEqual(["#scheduled", [true, "page"], [], []]);
    await acting(() => { navigate({ view: "schedule", name: "lamp" }); });
    expect(view.current()).toEqual([true, "page"]);
    await acting(() => { navigate({ view: "settings", page: "usage" }); });
    expect([view.current(), shownThreads()], "not while a settings page is open, which leaves the thread marked as it always has").toEqual([[false, null], ["story"]]);
    await acting(() => { navigate({ view: "chat" }); });
    await view.rerender({ thread: "lamp" });
    expect(view.current(), "a scheduled conversation is part of Scheduled").toEqual([true, "page"]);
    await view.rerender({ thread: "wakes" });
    expect(view.current(), "and so is the thread where the working of wakes is kept").toEqual([true, "page"]);
    await view.rerender({ thread: "side" });
    expect([view.current(), shownThreads()]).toEqual([[false, null], ["side"]]);
    await view.unmount();
    const phone = await entry(VIEW, {}, true);
    await click(phone.item());
    expect([location.hash, phone.closed]).toEqual(["#scheduled", ["closed"]]);
  });

  test("it counts the unread runs of the scheduled conversations, not an archived one's, and carries a dot when something there needs a look and a spinner while a wake runs, each said to a screen reader", async () => {
    const counted = await entry(VIEW, { threads: [HOME, feed("lamp", { unread: 2 }), feed("oil", { unread: 1 }), feed("bell", { unread: 4, archived: "2026-11-02T00:00:00Z" }), thread("side", { unread: 5 })] });
    expect([counted.item()?.querySelector(".sidebar-unread")?.textContent, counted.item()?.textContent]).toEqual(["3(3 unread messages)", "Scheduled3(3 unread messages)"]);
    await counted.rerender({ thread: "lamp" });
    expect(counted.item()?.querySelector(".sidebar-unread")?.textContent, "the open conversation's runs are being read").toBe("1(1 unread message)");
    await counted.rerender({ threads: [HOME, feed("lamp")] });
    expect(counted.item()?.querySelector(".sidebar-unread")).toBeNull();
    await counted.unmount();
    const marks = async (view: WakesView | undefined) => {
      const shown = await entry(view);
      const item = shown.item();
      const made = [item?.querySelector(".wk-side-dot") !== null, item?.querySelector(".spinner.wk-side-spinner") !== null, [...(item?.querySelectorAll(".sr-only") ?? [])].map((each) => each.textContent), item?.getAttribute("title")];
      await shown.unmount();
      return made;
    };
    expect([await marks(VIEW), await marks({ ...VIEW, attention: true }), await marks({ ...VIEW, running: RUNNING }), await marks({ ...VIEW, attention: true, running: RUNNING }), await marks(undefined)]).toEqual([
      [false, false, [], "Schedules, and what each run did"],
      [true, false, ["(something there needs a look)"], "Something under Scheduled needs a look"],
      [false, true, ["(a wake is running)"], "Schedules, and what each run did"],
      [true, true, ["(a wake is running)", "(something there needs a look)"], "Something under Scheduled needs a look"],
      [false, false, [], "Schedules, and what each run did"],
    ]);
  });

  test("with no character there is no Scheduled entry and nothing is asked", async () => {
    const view = await entry(VIEW, { character: null, thread: null, threads: [] });
    expect([view.item(), view.host.querySelector(".sidebar-nav"), view.asked]).toEqual([null, null, []]);
  });
});
