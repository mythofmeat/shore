import { expect, test } from "bun:test";

import type { ThreadView } from "../../src/protocol/operations.ts";
import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();

const settle = async () => { await acting(() => Bun.sleep(5)); };

const thread = (id: string, over: Partial<ThreadView> = {}): ThreadView => ({ id, created_at: "2026-11-01T00:00:00Z", compaction: true, home: id === "main", current: false, ...over });
const NAMES = ["ada", "bo", "cy", "dee", "eli"];

async function chrome(): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return {
    ...chromeOf(undefined, app.state().workspace.getSnapshot()),
    status: "ready", character: "ada", thread: "main", opening: null,
    characters: NAMES.map((name) => ({ name })),
    threads: [thread("main", { last_active: "2026-11-20T00:00:00Z" })],
    allThreads: [
      { character: "bo", threads: [thread("main", { last_active: "2026-11-28T00:00:00Z", unread: 2 })] },
      { character: "cy", threads: [thread("main", { last_active: "2026-11-10T00:00:00Z" }), thread("garden", { last_active: "2026-11-29T00:00:00Z", unread: 1 })] },
      { character: "dee", threads: [thread("main", { unread: 4 })] },
      { character: "eli", threads: [thread("main", { last_active: "2026-11-01T00:00:00Z" })] },
    ],
  };
}

function pinning(): typeof import("../../src/browser/app/state.ts")["pinnedCharacters"] {
  const { pinnedCharacters } = app.state();
  app.restores.push(() => { for (const name of pinnedCharacters.names() ?? []) pinnedCharacters.toggle(name); });
  return pinnedCharacters;
}

async function sidebar(state: ChromeSnapshot, mobile = false) {
  app.answer((request) => request["name"] === "presence" ? { statuses: [], history: [] } : undefined);
  const { Sidebar } = await import("../../src/browser/sidebar/Sidebar.tsx");
  const steps: string[] = [];
  const view = await mount(<Sidebar state={state} mobile={mobile} close={() => steps.push("close")} collapse={() => {}} newCharacter={() => {}} newThread={() => {}} openSwitcher={() => {}} openCharacters={() => steps.push("characters")} />);
  await settle();
  const items = async () => {
    const header = view.host.querySelector<HTMLButtonElement>(".sidebar-character");
    if (header?.getAttribute("aria-expanded") !== "true") await click(header);
    return [...document.body.querySelectorAll<HTMLButtonElement>("[role=menu][aria-label='Characters'] [role=menuitem]")];
  };
  const label = (item: Element) => item.querySelector(".menu-label")?.textContent;
  return {
    ...view, steps,
    names: async () => (await items()).map(label).filter((name) => name !== "All characters…" && name !== "New character…"),
    more: async () => (await items()).find((item) => label(item) === "All characters…"),
  };
}

async function picker(state: ChromeSnapshot, closed: () => void = () => {}) {
  const { CharacterPicker } = await import("../../src/browser/sidebar/CharacterPicker.tsx");
  const view = await mount(<CharacterPicker state={state} close={closed} />);
  const rows = () => [...view.host.querySelectorAll<HTMLElement>(".character-pick")];
  const sections = () => [...view.host.querySelectorAll(".character-picker-section")].map((section) => [
    section.querySelector("h3")?.textContent,
    [...section.querySelectorAll(".character-pick")].map((row) => [row.querySelector(".palette-label")?.textContent, row.querySelector(".sr-only")?.textContent ?? null, row.querySelector(".palette-detail")?.textContent ?? null]),
  ]);
  const search = () => view.host.querySelector("input[type=search]");
  return {
    ...view, sections,
    note: () => view.host.querySelector(".character-picker-note")?.textContent ?? null,
    lit: () => [...view.host.querySelectorAll(".character-pick.on .palette-label")].map((label) => label.textContent),
    pin: async (name: string) => { await click(button(view.host, `Pin ${name}`)); },
    unpin: async (name: string) => { await click(button(view.host, `Unpin ${name}`)); },
    search: async (query: string) => { await type(search(), query); },
    press: async (key: string) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      await acting(() => { search()?.dispatchEvent(event); });
      return event.defaultPrevented;
    },
    rows,
    rerender: async (next: ChromeSnapshot) => { await view.update(<CharacterPicker state={next} close={closed} />); },
  };
}

function watchScrolling(): unknown[][] {
  const scrolled: unknown[][] = [];
  const had = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value(this: HTMLElement, options?: ScrollIntoViewOptions) { scrolled.push([this.querySelector(".palette-label")?.textContent, options]); },
  });
  app.restores.push(() => { if (had === undefined) Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView"); else Object.defineProperty(HTMLElement.prototype, "scrollIntoView", had); });
  return scrolled;
}

test("with nothing pinned the sidebar lists everyone as before, and the picker says so and offers them all, most recent first, with their unread", async () => {
  pinning();
  const state = await chrome();
  const side = await sidebar(state);
  expect(await side.names()).toEqual(NAMES);
  const more = await side.more();
  expect(more?.querySelector(".menu-detail")).toBeNull();
  await click(more);
  expect(side.steps).toEqual(["characters"]);
  await side.unmount();

  const view = await picker(state);
  expect(view.note()).toBe("Nothing is pinned, so the character menu in the sidebar lists everyone. Pin the ones to keep there.");
  expect(view.sections().map(([title, rows]) => [title, (rows as string[][]).map(([name]) => name)])).toEqual([["Recent", ["cy", "bo", "ada", "eli", "dee"]]]);
  expect((view.sections()[0]?.[1] as (string | null)[][] | undefined)?.map(([name, unread]) => [name, unread])).toEqual([["cy", "(1 unread message)"], ["bo", "(2 unread messages)"], ["ada", null], ["eli", null], ["dee", "(4 unread messages)"]]);
  expect(view.lit()).toEqual(["cy"]);
});

test("pinning keeps the pinned and the open character in the sidebar, and the rest are one row away with their unread added up", async () => {
  const pins = pinning();
  const state = await chrome();
  const view = await picker(state);
  await view.pin("cy");
  await view.pin("bo");
  expect(view.note()).toBeNull();
  expect(view.sections().map(([title, rows]) => [title, (rows as string[][]).map(([name]) => name)])).toEqual([["Pinned", ["bo", "cy"]], ["Recent", ["ada", "eli", "dee"]]]);
  expect(pins.names()).toEqual(["cy", "bo"]);
  await view.unmount();

  const side = await sidebar(state, true);
  expect(await side.names()).toEqual(["ada", "bo", "cy"]);
  const more = await side.more();
  expect(more?.querySelector(".menu-detail")?.textContent, "the unread of everyone left out").toBe("4 unread");
  await click(more);
  expect(side.steps, "on a phone the drawer closes first").toEqual(["close", "characters"]);
  await side.unmount();

  const elsewhere = await sidebar({ ...state, character: "eli" });
  expect(await elsewhere.names(), "the open character shows where it sorts, pinned or not").toEqual(["bo", "cy", "eli"]);
  expect((await elsewhere.more())?.querySelector(".menu-detail")?.textContent).toBe("4 unread");
});

test("unpinning the last pinned character, or pinning only ones that are gone, shows everyone again", async () => {
  const pins = pinning();
  const state = await chrome();
  const view = await picker(state);
  await view.pin("eli");
  expect(view.sections().map(([title]) => title)).toEqual(["Pinned", "Recent"]);
  await view.unpin("eli");
  expect(pins.names()).toBeNull();
  expect(view.note()).not.toBeNull();
  pins.toggle("zed");
  await settle();
  expect(view.sections().map(([title]) => title)).toEqual(["Recent"]);
  await view.unmount();
  expect(await (await sidebar(state)).names()).toEqual(NAMES);
});

test("the picker finds a character by name, moves with the arrow keys, and opens the one picked with Enter, closing first", async () => {
  pinning();
  app.answer((request) => request["name"] === "switch_character" ? { character: "dee", changed: true } : undefined);
  const state = await chrome();
  const closed: string[] = [];
  const view = await picker(state, () => closed.push("closed"));
  await view.search("E");
  expect(view.sections().map(([, rows]) => (rows as string[][]).map(([name]) => name))).toEqual([["eli", "dee"]]);
  await view.press("ArrowDown");
  expect(view.lit()).toEqual(["dee"]);
  const since = app.socket().sent.length;
  await view.press("Enter");
  await settle();
  expect(closed).toEqual(["closed"]);
  expect(app.sent(since).filter((request) => request["name"] === "switch_character").map((request) => request["args"])).toEqual([{ name: "dee" }]);
  await view.search("zzz");
  expect([view.sections(), view.host.querySelector(".picker-empty")?.textContent]).toEqual([[], "Nothing matches."]);
});

test("choosing the character already open only closes the picker", async () => {
  pinning();
  const closed: string[] = [];
  const view = await picker(await chrome(), () => closed.push("closed"));
  const since = app.socket().sent.length;
  await click([...view.host.querySelectorAll<HTMLButtonElement>(".character-pick-open")].find((open) => open.getAttribute("aria-current") === "true"));
  await settle();
  expect(closed).toEqual(["closed"]);
  expect(app.sent(since).filter((request) => request["name"] === "switch_character")).toEqual([]);
});

test("the palette offers all characters, and choosing it closes the palette and opens the picker", async () => {
  const { Palette } = await import("../../src/browser/app/Palette.tsx");
  const steps: string[] = [];
  const view = await mount(<Palette state={await chrome()} close={() => steps.push("closed")} newThread={() => {}} newThreadWithSettings={() => {}} newCharacter={() => {}} openCharacters={() => steps.push("characters")} />);
  await type(view.host.querySelector("input[type=search]"), "all characters");
  await click([...view.host.querySelectorAll("[role=option]")].find((item) => item.querySelector(".palette-label")?.textContent === "All characters"));
  expect(steps).toEqual(["closed", "characters"]);
});

test("a character's last activity is its latest thread's, the first listed among equally recent ones, and threads with none are passed over", async () => {
  const { lastActive } = await import("../../src/browser/sidebar/characters.ts");
  expect(lastActive([thread("a", { last_active: "2026-11-28T00:00:00Z" }), thread("b"), thread("c", { last_active: "2026-11-28T00:00:00.000Z" })])).toBe("2026-11-28T00:00:00Z");
  expect(lastActive([thread("a"), thread("b", { last_active: "2026-11-02T00:00:00Z" }), thread("c", { last_active: "2026-11-01T00:00:00Z" })])).toBe("2026-11-02T00:00:00Z");
  expect(lastActive([thread("a")])).toBeUndefined();
});

test("each row shows the character's avatar, how long ago it was last active when it ever was, and a pin lit only when pinned, at the palette's sizes", async () => {
  pinning();
  const view = await picker(await chrome());
  await view.pin("bo");
  expect(view.rows().map((row) => [
    row.querySelector(".palette-label")?.textContent,
    row.querySelector(".palette-detail")?.getAttribute("title")?.startsWith("Last message ") ?? null,
    row.querySelector(".character-pin")?.classList.contains("on"),
    row.querySelector(".character-pin svg")?.getAttribute("width"),
    row.querySelector<HTMLElement>(".avatar")?.style.width,
  ])).toEqual([
    ["bo", true, true, "16", "26px"],
    ["cy", true, false, "16", "26px"],
    ["ada", true, false, "16", "26px"],
    ["eli", true, false, "16", "26px"],
    ["dee", null, false, "16", "26px"],
  ]);
  expect(view.host.querySelector(".picker-search svg")?.getAttribute("width")).toBe("16");
});

test("the arrow keys move one row at a time and stop at either end, the row picked is scrolled into view, and typing starts again from the top", async () => {
  pinning();
  const scrolled = watchScrolling();
  const view = await picker(await chrome());
  const moves: unknown[] = [];
  const press = async (key: string) => { moves.push([key, await view.press(key), view.lit()[0]]); };
  await press("ArrowUp");
  await press("ArrowDown");
  await press("ArrowDown");
  await press("ArrowUp");
  for (const _ of [1, 2, 3, 4]) await press("ArrowDown");
  expect(moves).toEqual([
    ["ArrowUp", true, "cy"],
    ["ArrowDown", true, "bo"],
    ["ArrowDown", true, "ada"],
    ["ArrowUp", true, "bo"],
    ["ArrowDown", true, "ada"],
    ["ArrowDown", true, "eli"],
    ["ArrowDown", true, "dee"],
    ["ArrowDown", true, "dee"],
  ]);
  expect(scrolled).toEqual(["cy", "bo", "ada", "bo", "ada", "eli", "dee"].map((name) => [name, { block: "nearest" }]));
  await view.search("e");
  expect(view.lit()).toEqual(["eli"]);
});

test("the row picked stays put when a character is added below it, and moves up to the last row left when the list gets shorter", async () => {
  pinning();
  const state = await chrome();
  const view = await picker(state);
  for (const _ of [1, 2, 3, 4, 5]) await view.press("ArrowDown");
  expect(view.lit()).toEqual(["dee"]);
  await view.rerender({ ...state, characters: [...state.characters, { name: "fay" }] });
  expect(view.lit()).toEqual(["dee"]);
  await view.rerender({ ...state, characters: state.characters.filter((character) => character.name !== "dee") });
  expect(view.lit()).toEqual(["eli"]);
  await view.rerender({ ...state, characters: [{ name: "ada" }] });
  expect(view.lit()).toEqual(["ada"]);
});

test("the picker starts on the first pinned character, and Enter opens it in the chat from wherever the page was", async () => {
  pinning();
  app.answer((request) => request["name"] === "switch_character" ? { character: "eli", changed: true } : undefined);
  const { navigate } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { navigate({ view: "chat" }); });
  navigate({ view: "settings", page: "models" });
  expect(location.hash).toBe("#settings/models");
  const view = await picker(await chrome());
  await view.pin("eli");
  expect(view.lit()).toEqual(["eli"]);
  const since = app.socket().sent.length;
  expect(await view.press("Enter")).toBe(true);
  await settle();
  expect(location.hash).toBe("");
  expect(app.sent(since).filter((request) => request["name"] === "switch_character").map((request) => request["args"])).toEqual([{ name: "eli" }]);
});

test("the character menu's All characters shows the people icon, and the unread of everyone left out only when there is some", async () => {
  const pins = pinning();
  const state = await chrome();
  pins.toggle("bo");
  pins.toggle("dee");
  const some = await sidebar(state);
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const people = await mount(<Icon name="people" size={16} />);
  const drawn = people.host.innerHTML;
  await people.unmount();
  const more = await some.more();
  expect([more?.querySelector("svg")?.outerHTML, more?.querySelector(".menu-detail")?.textContent]).toEqual([drawn, "1 unread"]);
  await some.unmount();
  pins.toggle("cy");
  const none = await sidebar(state);
  expect((await none.more())?.querySelector(".menu-detail") ?? null).toBeNull();
});
