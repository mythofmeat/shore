import { expect, test } from "bun:test";

import type { ThreadView } from "../../src/protocol/ThreadView.ts";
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
  return {
    ...view, steps,
    names: () => [...view.host.querySelectorAll(".sidebar-list .sidebar-item.character .sidebar-name")].map((name) => name.textContent),
    more: () => view.host.querySelector<HTMLButtonElement>(".sidebar-item.character-more"),
  };
}

async function picker(state: ChromeSnapshot, closed: () => void = () => {}) {
  const { CharacterPicker } = await import("../../src/browser/sidebar/CharacterPicker.tsx");
  const view = await mount(<CharacterPicker state={state} close={closed} />);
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
    press: async (key: string) => { await acting(() => { search()?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); }); },
  };
}

test("with nothing pinned the sidebar lists everyone as before, and the picker says so and offers them all, most recent first, with their unread", async () => {
  pinning();
  const state = await chrome();
  const side = await sidebar(state);
  expect(side.names()).toEqual(NAMES);
  expect(side.more()).toBeNull();
  await click(button(side.host, "All characters"));
  expect(side.steps).toEqual(["characters"]);
  await side.unmount();

  const view = await picker(state);
  expect(view.note()).toBe("Nothing is pinned, so the sidebar shows everyone. Pin the ones to keep there.");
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
  expect(side.names()).toEqual(["ada", "bo", "cy"]);
  expect([side.more()?.querySelector(".sidebar-name")?.textContent, side.more()?.querySelector(".character-more-count")?.textContent, side.more()?.querySelector(".sr-only")?.textContent]).toEqual(["All characters", "2 more", "(4 unread messages)"]);
  await click(side.more());
  expect(side.steps, "on a phone the drawer closes first").toEqual(["close", "characters"]);
  await side.unmount();

  const elsewhere = await sidebar({ ...state, character: "eli" });
  expect(elsewhere.names(), "the open character shows where it sorts, pinned or not").toEqual(["bo", "cy", "eli"]);
  expect(elsewhere.more()?.querySelector(".character-more-count")?.textContent).toBe("2 more");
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
  expect((await sidebar(state)).names()).toEqual(NAMES);
});

test("the picker finds a character by name, moves with the arrow keys, and opens the one picked with Enter, closing first", async () => {
  pinning();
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
  const view = await mount(<Palette state={await chrome()} close={() => steps.push("closed")} newThread={() => {}} newCharacter={() => {}} openCharacters={() => steps.push("characters")} />);
  await type(view.host.querySelector("input[type=search]"), "all characters");
  await click([...view.host.querySelectorAll("[role=option]")].find((item) => item.querySelector(".palette-label")?.textContent === "All characters"));
  expect(steps).toEqual(["closed", "characters"]);
});
