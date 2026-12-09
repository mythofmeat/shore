import { expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";

import type { ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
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
    threadFilters.choose("ada", null);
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
    chips: () => [...view.host.querySelectorAll<HTMLButtonElement>(".chips:not(.ruler) button.chip")].map((chip) => `${visible(chip)}${chip.getAttribute("aria-pressed") === "true" ? "*" : ""}${present(chip.querySelector(".chip-dot")) ? "•" : ""}`),
    chip: (label: string) => [...view.host.querySelectorAll<HTMLButtonElement>(".chips:not(.ruler) button.chip")].find((chip) => visible(chip) === label),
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
  expect(view.chips(), "with no tags and nothing on hold there are no chips").toEqual([]);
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

test("the chips narrow the list to a tag, held threads included, or to the threads on hold, keep the choice for the character, and the chosen chip again goes back to All", async () => {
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
  expect(view.chips(), "most used first, an archived thread's tags left out, and On hold last").toEqual(["All*", "Fiction", "work•", "On hold"]);
  expect([view.layout(), view.tags("draft"), view.tags("star")]).toEqual([["story", "star", "# Today", "draft", "# This week", "report", "# Earlier", "loose", "—", "wakes", "Archived"], "fiction · work", "Fiction"]);
  await click(view.chip("Fiction"));
  expect([view.chips(), view.layout()]).toEqual([["All•", "Fiction*", "work•", "On hold"], ["story", "star", "# Today", "draft", "# Earlier", "paused", "—", "wakes", "Archived"]]);
  expect([view.tags("draft"), view.tags("star"), view.named("paused")?.querySelector(".sidebar-item")?.classList.contains("held")], "the chosen tag isn't repeated on its rows").toEqual(["work", null, true]);
  expect(app.state().threadFilters.of("ada")).toBe("Fiction");
  await view.rerender({ threads: [...threads] });
  expect(view.chips()[1], "the choice is kept").toBe("Fiction*");
  await click(view.chip("On hold"));
  expect(view.layout()).toEqual(["story", "star", "# Earlier", "paused", "—", "wakes", "Archived"]);
  await click(view.chip("On hold"));
  expect([view.chips()[0], app.state().threadFilters.of("ada")]).toEqual(["All*", null]);
  await click(view.chip("work"));
  await view.rerender({ threads: threads.map(({ tags: _tags, ...each }) => each) });
  expect([view.chips(), view.layout().slice(0, 4)], "a chosen tag that is gone falls back to All").toEqual([["All*", "On hold"], ["story", "star", "# Today", "draft"]]);
});

test("the open thread stays in view whatever is chosen, and a choice with nothing in it says so unless a favorite has it", async () => {
  const { threadFilters } = app.state();
  const { ON_HOLD } = await import("../../src/browser/sidebar/order.ts");
  const threads = [HOME, thread("side", { tags: ["work"] }), thread("star", { favorite: "2026-11-02T00:00:00Z", tags: ["notes"] }), thread("paused", { on_hold: true }), thread("wakes", { wakes: true, tags: ["solo"] })];
  const view = await sidebar({ threads, thread: "paused" });
  expect(view.layout(), "the open thread on hold shows under All").toEqual(["story", "star", "# Earlier", "side", "paused", "—", "wakes"]);
  await acting(() => { threadFilters.choose("ada", "work"); });
  expect(view.layout()).toEqual(["story", "star", "# Earlier", "side", "paused", "—", "wakes"]);
  await view.rerender({ threads, thread: "story" });
  expect(view.layout()).toEqual(["story", "star", "# Earlier", "side", "—", "wakes"]);
  await acting(() => { threadFilters.choose("ada", "notes"); });
  expect(view.layout(), "the favorite has it, so nothing is missing").toEqual(["story", "star", "—", "wakes"]);
  await acting(() => { threadFilters.choose("ada", "solo"); });
  expect(view.layout(), "a tag only the wakes thread has").toEqual(["story", "star", "(No threads tagged solo.)", "—", "wakes"]);
  await acting(() => { threadFilters.choose("ada", ON_HOLD); });
  expect(view.layout()).toEqual(["story", "star", "# Earlier", "paused", "—", "wakes"]);
  await view.rerender({ threads: [HOME, thread("wakes", { wakes: true, tags: ["solo"] })], thread: "story" });
  expect([view.chips(), view.layout()], "nothing on hold any more, so All").toEqual([["All*", "solo"], ["story", "(No other threads yet.)", "—", "wakes"]]);
});

test("the chips that don't fit wait behind a +N chip that counts them and shows their unread, which opens them all until Fewer, and the chosen chip always stays in view", async () => {
  const { chipsShown } = await import("../../src/browser/sidebar/TagChips.tsx");
  expect(chipsShown([30, 40, 50, 60], 0, 30, 0), "unmeasured, every chip shows").toEqual([0, 1, 2, 3]);
  expect(chipsShown([30, 40, 50, 60], 198, 30, 0), "all fit").toEqual([0, 1, 2, 3]);
  expect(chipsShown([30, 40, 50, 60], 197, 30, 0), "room for the +N chip after the ones that fit").toEqual([0, 1, 2]);
  expect(chipsShown([30, 40, 50, 60], 167, 30, 0)).toEqual([0, 1]);
  expect(chipsShown([30, 40, 50, 60], 197, 30, 3), "the chosen one takes the last place").toEqual([0, 1, 3]);
  expect(chipsShown([30, 40, 50, 60], 197, 30, 1)).toEqual([0, 1, 2]);
  expect(chipsShown([30, 40, 50, 60], 20, 30, 2), "at least one, and the chosen one").toEqual([0, 2]);
  expect(chipsShown([30, 40, 50, 60], 20, 30, 0)).toEqual([0]);
  expect(chipsShown([30, 40], 1, 30, 0), "any room at all is measured").toEqual([0]);
  expect([chipsShown([30, 40], 76, 30, 0), chipsShown([30, 40], 75, 30, 0)], "all fit to the pixel").toEqual([[0, 1], [0]]);
  expect([chipsShown([30, 40, 50], 112, 30, 0), chipsShown([30, 40, 50], 111, 30, 0)], "the +N chip fits to the pixel").toEqual([[0, 1], [0]]);
  expect(chipsShown([30, 40, 50, 60], 167, 30, 3), "the chosen one takes the place of the last that fit").toEqual([0, 3]);

  let room = 242;
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
  const roomOf = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  const drawn = (node: HTMLElement) => {
    const label = node.querySelector(".chip-label")?.textContent ?? node.firstChild?.textContent ?? "";
    const icons = [...node.querySelectorAll("svg")].reduce((total, svg) => total + Number(svg.getAttribute("width")), 0);
    return 20 + 8 * label.length + icons + 12 * node.querySelectorAll(".chip-dot").length;
  };
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get(this: HTMLElement) { return this.hasAttribute("data-chip") || this.hasAttribute("data-more") ? drawn(this) : 0; } });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get(this: HTMLElement) { return this.classList.contains("ruler") ? room : 0; } });
  app.restores.push(() => {
    if (width !== undefined) Object.defineProperty(HTMLElement.prototype, "offsetWidth", width);
    if (roomOf === undefined) Reflect.deleteProperty(HTMLElement.prototype, "clientWidth"); else Object.defineProperty(HTMLElement.prototype, "clientWidth", roomOf);
  });
  const observers: { measure: () => void; watched: Element[]; stopped: boolean }[] = [];
  replace(app.restores, globalThis, "ResizeObserver", class {
    readonly seen: { measure: () => void; watched: Element[]; stopped: boolean };
    constructor(measure: () => void) { this.seen = { measure, watched: [], stopped: false }; observers.push(this.seen); }
    observe(node: Element) { this.seen.watched.push(node); }
    disconnect() { this.seen.stopped = true; }
  });
  const resize = async (next: number) => { room = next; await acting(() => { for (const each of observers) if (!each.stopped) each.measure(); }); };
  const threads = [HOME, ...["alpha", "beta", "gamma", "delta"].map((tag, at) => thread(tag, { tags: [tag], unread: tag === "delta" ? 1 : 0, created_at: `2026-11-0${String(at + 1)}T00:00:00Z` })), thread("paused", { on_hold: true })];
  const view = await sidebar({ threads, thread: "story" });
  const ruler = view.host.querySelector(".chips.ruler");
  expect([ruler !== null && observers.filter((each) => !each.stopped).flatMap((each) => each.watched).at(-1) === ruler, view.chips()], "measured with every chip's label, icon and unread dot, and the +N chip's widest").toEqual([true, ["All*", "alpha", "beta", "+3•"]]);
  const more = view.host.querySelector<HTMLButtonElement>(".chips:not(.ruler) button.chip.more");
  expect([more?.getAttribute("aria-expanded"), more?.getAttribute("title"), more?.querySelector(".sr-only:last-child")?.textContent]).toEqual(["false", "delta, gamma, On hold", " more tags"]);
  await resize(300);
  expect(view.chips()).toEqual(["All*", "alpha", "beta", "+3•"]);
  await resize(330);
  expect(view.chips(), "the unread one in view, the hidden ones read").toEqual(["All*", "alpha", "beta", "delta•", "+2"]);
  await resize(390);
  expect([view.chips(), view.host.querySelector(".chips:not(.ruler) button.chip.more .sr-only:last-child")?.textContent]).toEqual([["All*", "alpha", "beta", "delta•", "gamma", "+1"], " more tag"]);
  await resize(418);
  expect(view.chips(), "everything fits to the pixel").toEqual(["All*", "alpha", "beta", "delta•", "gamma", "On hold"]);
  expect(view.chip("On hold")?.querySelector("svg")?.getAttribute("width"), "On hold alone has an icon").toBe("12");
  expect([...view.host.querySelectorAll(".chips:not(.ruler) button.chip svg")]).toHaveLength(1);
  await resize(242);
  await click(view.host.querySelector(".chips:not(.ruler) button.chip.more"));
  expect([view.chips(), app.state().openGroups.of("ada").has("chips"), view.host.querySelector(".chips:not(.ruler)")?.classList.contains("expanded")]).toEqual([["All*", "alpha", "beta", "delta•", "gamma", "On hold", "Fewer"], true, true]);
  await click(view.chip("gamma"));
  expect(view.chip("gamma")?.classList.contains("on")).toBe(true);
  await click(view.chip("Fewer"));
  expect([view.chips(), view.host.querySelector(".chips:not(.ruler)")?.classList.contains("expanded")], "the chosen chip stays in view").toEqual([["All•", "alpha", "gamma*", "+3•"], false]);
  await click(view.host.querySelector(".chips:not(.ruler) button.chip.more"));
  await resize(500);
  expect(view.chips(), "opened, with everything fitting there is nothing to fold").toEqual(["All•", "alpha", "beta", "delta•", "gamma*", "On hold"]);
  await view.unmount();
  expect(observers.every((each) => each.stopped), "gone, it stops watching").toBe(true);
  replace(app.restores, globalThis, "ResizeObserver", undefined);
  app.state().openGroups.toggle("ada", "chips");
  room = 242;
  const plain = await sidebar({ threads, thread: "story" });
  expect(plain.chips(), "with no way to watch for resizing it measures once").toEqual(["All•", "alpha", "gamma*", "+3•"]);
});

test("a tag chip's own menu renames it or takes it off every thread, and All and On hold have none", async () => {
  const { TAG_DIALOG_EVENT } = await import("../../src/browser/app/intents.ts");
  const asked: unknown[] = [];
  const listen = (event: Event) => { asked.push((event as CustomEvent).detail); };
  addEventListener(TAG_DIALOG_EVENT, listen);
  app.restores.push(() => { removeEventListener(TAG_DIALOG_EVENT, listen); });
  const view = await sidebar({ threads: [HOME, thread("side", { tags: ["work"] }), thread("paused", { on_hold: true })] });
  const menu = () => [...document.body.querySelectorAll<HTMLButtonElement>("[role=menu] [role=menuitem]")];
  for (const plain of ["All", "On hold"]) {
    await acting(() => { view.chip(plain)?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    expect(menu(), plain).toEqual([]);
  }
  await acting(() => { view.chip("work")?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  expect([document.body.querySelector("[role=menu]")?.getAttribute("aria-label"), menu().map((item) => [item.textContent, item.className])]).toEqual(["Options for the tag work", [["Rename tag…", ""], ["Remove from every thread…", "danger"]]]);
  await click(menu()[0]);
  await acting(() => { view.chip("work")?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  await click(menu()[1]);
  expect(asked).toEqual([{ kind: "rename", tag: "work" }, { kind: "delete", tag: "work" }]);
  expect(view.chips()[0], "the right-click chose nothing").toBe("All*");
});

test("a chip's dot counts only the threads it would bring into view: not home, the wakes thread or archived threads", async () => {
  const quiet = [HOME, thread("side", { tags: ["work"] }), thread("wakes", { wakes: true, tags: ["work"], unread: 2 }), thread("gone", { archived: "2026-11-02T00:00:00Z", tags: ["work"], unread: 4 }), thread("paused", { on_hold: true })];
  const view = await sidebar({ threads: quiet, thread: "side" });
  await click(view.chip("work"));
  expect([view.unread("story"), view.chips()], "home's unread show on its own row").toEqual(["5", ["All", "work*", "On hold"]]);
  await view.rerender({ threads: [...quiet.slice(0, 4), thread("paused", { on_hold: true, unread: 1 })], thread: "side" });
  expect(view.chips()).toEqual(["All", "work*", "On hold•"]);
  expect([view.chip("On hold")?.textContent, view.chip("All")?.textContent], "a screen reader hears the dot").toEqual(["On hold(unread)", "All"]);
  await view.rerender({ threads: [HOME, thread("side", { tags: ["work"], unread: 1 }), quiet[2] ?? HOME], thread: "story" });
  expect(view.chips()).toEqual(["All•", "work*"]);
});

test("the wakes thread sits below the line, ahead of the archived group, whatever its tags and however lately it was active", async () => {
  const threads = [HOME, thread("side"), thread("wakes", { wakes: true, tags: ["work"], favorite: "2026-11-02T00:00:00Z", last_active: daysAgo(0) })];
  const view = await sidebar({ threads });
  expect(view.layout()).toEqual(["story", "# Earlier", "side", "—", "wakes"]);
  await view.rerender({ threads: [...threads, thread("gone", { archived: "2026-11-02T00:00:00Z" })] });
  expect(view.layout().slice(-3)).toEqual(["—", "wakes", "Archived"]);
  const offered = (await view.menu("Options for wakes")).map((each) => each.textContent);
  expect(offered, "it can't be a favorite, tagged or put on hold").toEqual(["Thread settings…", "Fork…", "Mark as read", "Archive…"]);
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
  expect([group(), view.host.querySelector("hr")], "no archived threads and no wakes thread, no group and no line").toEqual([null, null]);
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
