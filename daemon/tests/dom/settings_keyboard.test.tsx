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
    change: async (label: string) => { await click(button(view.host, `Change the keys for ${label}`)); },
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
  expect(view.host.querySelector(".settings-description")?.textContent).toBe("Shortcuts work everywhere in the chat. Change any of them here; the daemon keeps them, so every browser and device has the same ones.");
  expect([...view.host.querySelectorAll("h2")].map((title) => title.textContent)).toEqual(["Writing messages", "Anywhere", "Message box", "Thread"]);
  expect(view.host.querySelector(".settings-section-head .settings-description")?.textContent).toBe("Kept by the daemon, so every browser and device shows the same.");
  expect(view.host.textContent).toContain("When off, Enter adds a new line and Ctrl+Enter sends.");
  const change = ["Change"];
  expect(view.listed()).toEqual([
    ["Open the command palette", null, [["Ctrl+K", "Ctrl K"]], change],
    ["Focus the message box", null, [["Ctrl+/", "Ctrl /"]], change],
    ["New thread", null, [["Ctrl+Shift+O", "Ctrl Shift O"]], change],
    ["Previous thread", null, [["Alt+↑", "Alt ↑"]], change],
    ["Next thread", null, [["Alt+↓", "Alt ↓"]], change],
    ["Next thread with unread messages", null, [["Alt+Shift+↓", "Alt Shift ↓"]], change],
    ["Mark the open thread for later, or clear its mark", null, [["Ctrl+Shift+L", "Ctrl Shift L"]], change],
    ["Show or hide the sidebar", null, [["Ctrl+\\", "Ctrl \\"]], change],
    ["Open settings", null, [["Ctrl+,", "Ctrl ,"]], change],
    ["Show keyboard shortcuts", null, [["?", "?"]], change],
    ["Send (Shift+Enter for a new line)", "Set by Enter sends", [["Enter", "Enter"]], []],
    ["Edit your last message when the box is empty", null, [["↑", "↑"]], change],
    ["Previous response when the box is empty", null, [["←", "←"]], change],
    ["Next response when the box is empty, or a new one after the last", null, [["→", "→"]], change],
    ["Stop a response, or move focus to the thread", null, [["Esc", "Esc"]], change],
    ["Scroll the thread", "Your browser’s own scrolling keys", [["↑", "↑"], ["↓", "↓"], ["PgUp", "PgUp"], ["PgDn", "PgDn"], ["Home", "Home"], ["End", "End"]], []],
  ]);
  expect([...view.host.querySelectorAll(".settings-section-head button")]).toEqual([]);
  await click(view.host.querySelector("[aria-label='Enter sends']"));
  await click(view.host.querySelector("[aria-label='Vim mode']"));
  expect(view.listed().filter(([, fixed]) => fixed === "Set by Enter sends").map(([label, , keys]) => [label, keys])).toEqual([["Send from any mode (Enter adds a new line in insert mode)", [["Ctrl+Enter", "Ctrl Enter"]]]]);
  expect(view.row("Stop a response, or move focus to the thread, in insert mode (Esc itself switches to normal mode)")).toBeDefined();
  expect([localStorage.getItem("shore.enter-sends"), localStorage.getItem("shore.vim-mode")]).toEqual(["false", "true"]);
  expect(app.state().kept.keys.everywhere).toContain("shore.key-bindings");
});

test("changing a shortcut waits for a key, takes the first one pressed with its modifiers, and keeps it for every browser", async () => {
  const view = await page();
  await view.change("Open the command palette");
  const row = view.row("Open the command palette");
  expect([view.recorder()?.getAttribute("aria-label"), view.recorder()?.placeholder, view.recorder()?.readOnly, document.activeElement === view.recorder()]).toEqual(["New keys for Open the command palette", "Press the new keys", true, true]);
  expect([...(row?.querySelectorAll("button") ?? [])].map((each) => each.textContent)).toEqual(["No key", "Cancel"]);
  expect([await view.press("Control", { ctrlKey: true }), await view.press("Tab"), view.recorder() === null], "a modifier alone, or Tab, goes on as usual").toEqual([false, false, false]);
  expect(await view.press("p", { ctrlKey: true })).toBe(true);
  expect([view.recorder(), view.keys("Open the command palette"), view.kept()]).toEqual([null, [["Ctrl+P", "Ctrl P"]], JSON.stringify({ palette: ["Mod+P"] })]);
  await acting(() => Bun.sleep(10));
  expect(keptSettings.values["shore.key-bindings"], "the daemon keeps it for other browsers").toBe(JSON.stringify({ palette: ["Mod+P"] }));
  expect(view.toasts(), "it took the key from nothing").toEqual([]);
  expect([...(view.row("Open the command palette")?.querySelectorAll("button") ?? [])].map((each) => [each.textContent, each.getAttribute("aria-label")])).toEqual([["Change", "Change the keys for Open the command palette"], ["Reset", "Put back Ctrl+K for Open the command palette"]]);
  expect([...view.host.querySelectorAll(".settings-section-head button")].map((each) => each.textContent)).toEqual(["Reset all"]);

  await view.change("Focus the message box");
  await view.press("p", { ctrlKey: true });
  expect([view.keys("Focus the message box"), view.keys("Open the command palette"), view.toasts()]).toEqual([[["Ctrl+P", "Ctrl P"]], "No key", ["Ctrl+P moved here from “Open the command palette”"]]);
  await click(button(view.host, "Put back Ctrl+K for Open the command palette"));
  expect([view.keys("Open the command palette"), view.kept()]).toEqual([[["Ctrl+K", "Ctrl K"]], JSON.stringify({ focus: ["Mod+P"] })]);
  await click(button(view.host, "Put back Ctrl+/ for Focus the message box"));
  expect([view.kept(), view.toasts().length, [...view.host.querySelectorAll(".settings-section-head button")]]).toEqual(["", 1, []]);
});

test("a key that can't be a shortcut there is refused with the reason, and the page keeps waiting for another", async () => {
  const view = await page();
  await view.change("Edit your last message when the box is empty");
  expect(await view.press("Enter")).toBe(true);
  expect([view.problem("Edit your last message when the box is empty"), view.recorder() !== null]).toEqual(["Enter can’t be a shortcut: Enter sends messages, starts new lines and presses buttons.", true]);
  expect(await view.press("e")).toBe(true);
  expect(view.problem("Edit your last message when the box is empty")).toBe("E types text in the message box, so it can’t be a shortcut there.");
  await view.press("e", { altKey: true });
  expect([view.problem("Edit your last message when the box is empty"), view.keys("Edit your last message when the box is empty"), view.kept()]).toEqual([null, [["Alt+E", "Alt E"]], JSON.stringify({ "edit-last": ["Alt+E"] })]);

  await view.change("Show keyboard shortcuts");
  await view.press("h");
  expect(view.keys("Show keyboard shortcuts"), "a plain key anywhere only works while not typing").toEqual([["H", "H"]]);
});

test("a shortcut can be left with no key, a change can be called off, and Reset all puts back every first key", async () => {
  const view = await page();
  await view.change("Stop a response, or move focus to the thread");
  await click(button(view.host, "No key"));
  expect([view.recorder(), view.keys("Stop a response, or move focus to the thread"), view.kept()]).toEqual([null, "No key", JSON.stringify({ stop: [] })]);

  await view.change("Open settings");
  await view.press("Enter");
  await click(button(view.host, "Cancel"));
  expect([view.recorder(), view.problem("Open settings"), view.keys("Open settings")]).toEqual([null, null, [["Ctrl+,", "Ctrl ,"]]]);
  await view.change("Open settings");
  expect(view.problem("Open settings"), "the refusal went with the change it was for").toBeNull();
  await click(button(view.host, "Cancel"));

  await click(button(view.host, "Reset all"));
  expect([view.keys("Stop a response, or move focus to the thread"), view.kept(), view.toasts()]).toEqual([[["Esc", "Esc"]], "", ["Every shortcut has its first keys again"]]);
});

test("a change made in another browser shows here once the daemon's settings arrive", async () => {
  const view = await page();
  const { storedChanged } = await import("../../src/browser/stored.ts");
  localStorage.setItem("shore.key-bindings", JSON.stringify({ sidebar: ["Mod+B"] }));
  await acting(() => { storedChanged(); });
  expect(view.keys("Show or hide the sidebar")).toEqual([["Ctrl+B", "Ctrl B"]]);
});

test("a key changed here shows at once wherever else the app names it, such as the sidebar's search", async () => {
  app.answer((request) => request["name"] === "presence" ? { statuses: [], history: [] } : undefined);
  app.restores.push(() => { localStorage.clear(); });
  const { KeyboardPage } = await import("../../src/browser/settings/Keyboard.tsx");
  const { Sidebar } = await import("../../src/browser/sidebar/Sidebar.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const snapshot = app.state().workspace.getSnapshot();
  const view = await mount(<><KeyboardPage state={snapshot} /><Sidebar state={chromeOf(undefined, snapshot)} mobile={false} close={() => {}} collapse={() => {}} newCharacter={() => {}} newThread={() => {}} openSwitcher={() => {}} openCharacters={() => {}} /></>);
  const hint = () => view.host.querySelector("button.sidebar-search kbd")?.textContent ?? null;
  expect(hint()).toBe("Ctrl K");
  await click(button(view.host, "Change the keys for Open the command palette"));
  await acting(() => { view.host.querySelector("input.key-recorder")?.dispatchEvent(new KeyboardEvent("keydown", { key: "p", ctrlKey: true, bubbles: true, cancelable: true })); });
  expect(hint()).toBe("Ctrl P");
});
