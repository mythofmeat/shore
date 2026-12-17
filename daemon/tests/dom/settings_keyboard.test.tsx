import { expect, spyOn, test } from "bun:test";

import { useApp } from "./app.ts";
import { keptSettings } from "./daemon.ts";
import { acting, button, click, mount } from "./dom.ts";

const app = useApp();

async function page() {
  const { KeyboardPage } = await import("../../src/browser/settings/Keyboard.tsx");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); localStorage.clear(); });
  const view = await mount(<KeyboardPage state={app.state().workspace.getSnapshot()} />);
  const rows = () => [...view.host.querySelectorAll(".shortcut-row")];
  const row = (label: string) => rows().find((item) => item.querySelector(".setting-label")?.textContent === label);
  const keysOf = (item: Element | undefined) => {
    const chords = [...(item?.querySelectorAll(".chord") ?? [])].map((chord) => [chord.getAttribute("aria-label"), [...chord.querySelectorAll("kbd")].map((part) => part.textContent).join(" ")]);
    return chords.length === 0 ? item?.querySelector(".setting-control .setting-description")?.textContent : chords;
  };
  const recorder = () => view.host.querySelector<HTMLInputElement>("input.key-recorder");
  return {
    ...view,
    shown,
    toasts: () => shown.mock.calls.map(([text]) => text),
    row,
    keys: (label: string) => keysOf(row(label)),
    listed: () => rows().map((item) => [item.querySelector(".setting-label")?.textContent, item.querySelector(".setting-text .setting-description")?.textContent ?? null, keysOf(item), [...item.querySelectorAll("button")].map((each) => each.textContent)]),
    recorder,
    change: async (label: string) => { await click(button(view.host, `Change shortcut for ${label}`)); },
    press: async (key: string, init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      await acting(() => { recorder()?.dispatchEvent(event); });
      return event.defaultPrevented;
    },
    problem: (label: string) => row(label)?.querySelector("[role=alert]")?.textContent ?? null,
    kept: () => localStorage.getItem("shore.key-bindings"),
  };
}

test("the keyboard page lists every shortcut with its keys, which ones can't be changed and why, and keeps the switches", async () => {
  const view = await page();
  expect(view.host.querySelector(".settings-description")?.textContent).toBe("Shortcuts are active throughout the chat interface and sync across browsers via the daemon.");
  expect([...view.host.querySelectorAll("h2")].map((title) => title.textContent)).toEqual(["Composer", "Anywhere", "Message box", "Thread"]);
  expect(view.host.querySelector(".settings-section-head .settings-description") === null).toBe(true);
  expect(view.host.textContent).toContain("When disabled, Enter inserts a newline and Ctrl+Enter sends.");
  const change = ["Change"];
  expect(view.listed()).toEqual([
    ["Open the command palette", null, [["Ctrl+K", "Ctrl K"]], change],
    ["Focus the message box", null, [["Ctrl+/", "Ctrl /"]], change],
    ["New thread", null, [["Ctrl+Shift+O", "Ctrl Shift O"]], change],
    ["Previous thread", null, [["Alt+↑", "Alt ↑"]], change],
    ["Next thread", null, [["Alt+↓", "Alt ↓"]], change],
    ["Next thread with unread messages", null, [["Alt+Shift+↓", "Alt Shift ↓"]], change],
    ["Show or hide the sidebar", null, [["Ctrl+\\", "Ctrl \\"]], change],
    ["Open settings", null, [["Ctrl+,", "Ctrl ,"]], change],
    ["Show keyboard shortcuts", null, [["?", "?"]], change],
    ["Send (Shift+Enter for a newline)", "Controlled by Enter sends", [["Enter", "Enter"]], []],
    ["Edit last message (when input is empty)", null, [["↑", "↑"]], change],
    ["Previous response (when input is empty)", null, [["Alt+←", "Alt ←"]], change],
    ["Next response (when input is empty)", null, [["Alt+→", "Alt →"]], change],
    ["Stop response, or focus thread", null, [["Esc", "Esc"]], change],
    ["Scroll the thread", "Browser default scrolling", [["↑", "↑"], ["↓", "↓"], ["PgUp", "PgUp"], ["PgDn", "PgDn"], ["Home", "Home"], ["End", "End"]], []],
  ]);
  expect([...view.host.querySelectorAll(".settings-section-head button")]).toHaveLength(0);
  await click(view.host.querySelector("[aria-label='Enter sends']"));
  await click(view.host.querySelector("[aria-label='Vim mode']"));
  expect(view.listed().filter(([, fixed]) => fixed === "Controlled by Enter sends").map(([label, , keys]) => [label, keys])).toEqual([["Send from any mode (Enter inserts a newline in insert mode)", [["Ctrl+Enter", "Ctrl Enter"]]]]);
  expect(view.row("Stop response, or focus thread (in insert mode; Esc enters normal mode)") !== undefined).toBe(true);
  expect([localStorage.getItem("shore.enter-sends"), localStorage.getItem("shore.vim-mode")]).toEqual(["false", "true"]);
  expect(app.state().kept.keys.everywhere).toContain("shore.key-bindings");
});

test("changing a shortcut waits for a key, takes the first one pressed with its modifiers, and keeps it for every browser", async () => {
  const view = await page();
  await view.change("Open the command palette");
  const row = view.row("Open the command palette");
  expect([view.recorder()?.getAttribute("aria-label"), view.recorder()?.placeholder, view.recorder()?.readOnly, document.activeElement === view.recorder()]).toEqual(["New shortcut for Open the command palette", "Press keys", true, true]);
  expect([...(row?.querySelectorAll("button") ?? [])].map((each) => each.textContent)).toEqual(["Clear", "Cancel"]);
  expect([await view.press("Control", { ctrlKey: true }), await view.press("Tab"), view.recorder() === null], "a modifier alone, or Tab, goes on as usual").toEqual([false, false, false]);
  expect(await view.press("p", { ctrlKey: true })).toBe(true);
  expect([view.recorder() === null, view.keys("Open the command palette"), view.kept()]).toEqual([true, [["Ctrl+P", "Ctrl P"]], JSON.stringify({ palette: ["Mod+P"] })]);
  await acting(() => Bun.sleep(10));
  expect(keptSettings.values["shore.key-bindings"], "the daemon keeps it for other browsers").toBe(JSON.stringify({ palette: ["Mod+P"] }));
  expect(view.toasts(), "it took the key from nothing").toEqual([]);
  expect([...(view.row("Open the command palette")?.querySelectorAll("button") ?? [])].map((each) => [each.textContent, each.getAttribute("aria-label")])).toEqual([["Change", "Change shortcut for Open the command palette"], ["Reset", "Reset shortcut for Open the command palette to Ctrl+K"]]);
  expect([...view.host.querySelectorAll(".settings-section-head button")].map((each) => each.textContent)).toEqual(["Reset all"]);

  await view.change("Focus the message box");
  await view.press("p", { ctrlKey: true });
  expect([view.keys("Focus the message box"), view.keys("Open the command palette"), view.toasts()]).toEqual([[["Ctrl+P", "Ctrl P"]], "Unassigned", ["Reassigned Ctrl+P from “Open the command palette”"]]);
  await click(button(view.host, "Reset shortcut for Open the command palette to Ctrl+K"));
  expect([view.keys("Open the command palette"), view.kept()]).toEqual([[["Ctrl+K", "Ctrl K"]], JSON.stringify({ focus: ["Mod+P"] })]);
  await click(button(view.host, "Reset shortcut for Focus the message box to Ctrl+/"));
  expect([view.kept(), view.toasts().length, [...view.host.querySelectorAll(".settings-section-head button")].length]).toEqual(["", 1, 0]);
});

test("a key that can't be a shortcut there is refused with the reason, and the page keeps waiting for another", async () => {
  const view = await page();
  await view.change("Edit last message (when input is empty)");
  expect(await view.press("Enter")).toBe(true);
  expect([view.problem("Edit last message (when input is empty)"), view.recorder() !== null]).toEqual(["Enter cannot be bound: Enter is reserved for sending messages, inserting newlines, and activating buttons.", true]);
  expect(await view.press("e")).toBe(true);
  expect(view.problem("Edit last message (when input is empty)")).toBe("E inserts text in the message input and cannot be bound there.");
  await view.press("e", { altKey: true });
  expect([view.problem("Edit last message (when input is empty)"), view.keys("Edit last message (when input is empty)"), view.kept()]).toEqual([null, [["Alt+E", "Alt E"]], JSON.stringify({ "edit-last": ["Alt+E"] })]);

  await view.change("Show keyboard shortcuts");
  await view.press("h");
  expect(view.keys("Show keyboard shortcuts"), "a plain key anywhere only works while not typing").toEqual([["H", "H"]]);
});

test("a shortcut can be left with no key, a change can be called off, and Reset all puts back every first key", async () => {
  const view = await page();
  await view.change("Stop response, or focus thread");
  await click(button(view.host, "Clear"));
  expect([view.recorder() === null, view.keys("Stop response, or focus thread"), view.kept()]).toEqual([true, "Unassigned", JSON.stringify({ stop: [] })]);

  await view.change("Open settings");
  await view.press("Enter");
  await click(button(view.host, "Cancel"));
  expect([view.recorder() === null, view.problem("Open settings"), view.keys("Open settings")]).toEqual([true, null, [["Ctrl+,", "Ctrl ,"]]]);
  await view.change("Open settings");
  expect(view.problem("Open settings"), "the refusal went with the change it was for").toBeNull();
  await click(button(view.host, "Cancel"));

  await click(button(view.host, "Reset all"));
  expect([view.keys("Stop response, or focus thread"), view.kept(), view.toasts()]).toEqual([[["Esc", "Esc"]], "", ["All shortcuts reset to defaults"]]);
});

test("a change made in another browser shows here once the daemon's settings arrive", async () => {
  const view = await page();
  const { storedChanged } = await import("../../src/browser/stored.ts");
  localStorage.setItem("shore.key-bindings", JSON.stringify({ sidebar: ["Mod+B"] }));
  await acting(() => { storedChanged(); });
  expect(view.keys("Show or hide the sidebar")).toEqual([["Ctrl+B", "Ctrl B"]]);
});

test("a key changed here shows at once wherever else the app names it, such as the sidebar's search", async () => {
  app.restores.push(() => { localStorage.clear(); });
  const { KeyboardPage } = await import("../../src/browser/settings/Keyboard.tsx");
  const { Sidebar } = await import("../../src/browser/sidebar/Sidebar.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const snapshot = app.state().workspace.getSnapshot();
  const view = await mount(<><KeyboardPage state={snapshot} /><Sidebar newProject={() => {}} state={chromeOf(undefined, snapshot)} mobile={false} close={() => {}} collapse={() => {}} newCharacter={() => {}} newThread={() => {}} openSwitcher={() => {}} openCharacters={() => {}} /></>);
  const hint = () => view.host.querySelector("button.sidebar-search kbd")?.textContent ?? null;
  expect(hint()).toBe("Ctrl K");
  await click(button(view.host, "Change shortcut for Open the command palette"));
  await acting(() => { view.host.querySelector("input.key-recorder")?.dispatchEvent(new KeyboardEvent("keydown", { key: "p", ctrlKey: true, bubbles: true, cancelable: true })); });
  expect(hint()).toBe("Ctrl P");
});
