import { describe, expect, spyOn, test } from "bun:test";

import type { PushSnapshot } from "../../src/browser/web_push.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount } from "./dom.ts";

const app = useApp();

const settle = async () => { await acting(() => Bun.sleep(5)); };

const checked = (root: ParentNode, label: string) => root.querySelector(`[aria-label="${label}"]`)?.getAttribute("aria-checked");

describe("the appearance page", () => {
  test("chooses the theme and text size, showing which is on, and says when a choice could not be saved", async () => {
    const { AppearancePage } = await import("../../src/browser/settings/Appearance.tsx");
    const state = app.state();
    const view = await mount(<AppearancePage state={state.workspace.getSnapshot()} />);
    expect(view.host.querySelectorAll(":scope > .settings-description").length).toBe(1);
    expect(view.host.querySelector(".settings-description")?.textContent).toBe("The daemon keeps the theme, text size and thread display, so every browser and device shows the same. Notifications are chosen for each browser.");
    expect([...view.host.querySelectorAll(".settings-section-head")].map((head) => [head.querySelector("h2")?.textContent, head.querySelector(".settings-description")?.textContent])).toEqual([
      ["Theme", undefined],
      ["Text size", undefined],
      ["Thread display", undefined],
      ["Notifications", "A new browser starts with your latest choice."],
    ]);
    const themes = [...view.host.querySelectorAll("[aria-label=Theme] [role=radio]")];
    expect(themes.map((item) => [item.textContent?.startsWith(item.querySelector(".theme-name")?.textContent ?? "x"), item.getAttribute("aria-checked"), item.className, item.querySelector(".theme-swatch")?.getAttribute("data-theme")])).toEqual([
      [true, "true", "theme-card on", "default"], [true, "false", "theme-card ", "fog"],
    ]);
    await click(themes[1]);
    expect([state.themes.getSnapshot(), themes[1]?.getAttribute("aria-checked"), themes[1]?.className]).toEqual(["fog", "true", "theme-card on"]);
    const sizes = [...view.host.querySelectorAll("[aria-label='Text size'] [role=radio]")];
    expect(sizes.map((item) => item.textContent)).toEqual(["Small", "Default", "Large", "Larger"]);
    await click(sizes[3]);
    expect([state.fontSizes.getSnapshot(), sizes[3]?.getAttribute("aria-checked"), sizes[1]?.getAttribute("aria-checked")]).toEqual(["larger", "true", "false"]);
    expect(view.host.querySelectorAll("[role=alert]")).toHaveLength(0);
    const failing = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
    for (const store of [state.themes, state.fontSizes]) {
      const original = store.storage;
      Object.defineProperty(store, "storage", { configurable: true, value: failing });
      app.restores.push(() => { Object.defineProperty(store, "storage", { configurable: true, value: original }); store.select(store.getSnapshot() as never); });
    }
    await click(themes[0]);
    await click(sizes[1]);
    expect([...view.host.querySelectorAll("[role=alert]")].map((alert) => alert.textContent)).toEqual([state.themes.error, state.fontSizes.error]);
    expect(state.themes.error).toContain("will reset on reload");
    await view.unmount();
    localStorage.clear();
  });

  test("switches streaming and each part of a thread's display, and shows a display setting that could not be saved", async () => {
    const { AppearancePage } = await import("../../src/browser/settings/Appearance.tsx");
    const state = app.state();
    const view = await mount(<AppearancePage state={state.workspace.getSnapshot()} />);
    const labels = [...view.host.querySelectorAll("[role=switch]")].map((item) => item.getAttribute("aria-label"));
    expect(labels).toEqual(["Stream replies", "Timestamps", "Reasoning", "Tool calls and results", "Subagent activity", "Inline images", "Message metadata", "Notes for the model", "Notify when unfocused", "Push to this browser"]);
    expect([checked(view.host, "Stream replies"), checked(view.host, "Message metadata"), checked(view.host, "Timestamps")]).toEqual(["true", "false", "true"]);
    const push = view.host.querySelector<HTMLButtonElement>("[aria-label='Push to this browser']");
    expect([push?.disabled, checked(view.host, "Push to this browser")], "a page with no push support can't turn it on").toEqual([true, "false"]);
    expect(view.host.textContent).toContain("This browser can’t take pushes here: it needs HTTPS or localhost, and on an iPhone or iPad, Shore added to the Home Screen.");
    await click(view.host.querySelector("[aria-label='Stream replies']"));
    await click(view.host.querySelector("[aria-label='Message metadata']"));
    await click(view.host.querySelector("[aria-label='Timestamps']"));
    expect([localStorage.getItem(state.STREAM_KEY), state.display.getSnapshot().values.metadata, state.display.getSnapshot().values.timestamps]).toEqual(["false", "on", "off"]);
    expect([checked(view.host, "Stream replies"), checked(view.host, "Message metadata")]).toEqual(["false", "true"]);
    expect(view.host.querySelector(".settings-section:nth-of-type(3) [role=alert]")).toBeNull();
    const original = state.display.storage;
    Object.defineProperty(state.display, "storage", { configurable: true, value: { getItem: () => null, setItem: () => { throw new Error("quota"); } } });
    app.restores.push(() => { Object.defineProperty(state.display, "storage", { configurable: true, value: original }); state.display.save(); });
    await click(view.host.querySelector("[aria-label='Inline images']"));
    expect(view.host.querySelector("[role=alert]")?.textContent).toBe("Display preferences are not saved. Keep this tab open and retry saving.");
    await view.unmount();
    localStorage.clear();
  });

  test("turns notifications on and off, explaining what the browser allows", async () => {
    const { AppearancePage } = await import("../../src/browser/settings/Appearance.tsx");
    const state = app.state();
    const description = () => view.host.querySelector(".setting-row:has([aria-label='Notify when unfocused']) .setting-description")?.textContent ?? "";
    const base = "When this tab isn’t focused, show a desktop notification and a count in the tab title for new replies, messages sent from wakes, and errors.";
    const view = await mount(<AppearancePage state={state.workspace.getSnapshot()} />);
    expect(state.notifier.getSnapshot().permission, "no secure context in tests").toBe("unavailable");
    expect(description()).toBe(`${base} This browser only allows desktop notifications over HTTPS or localhost, so only the tab title count is shown.`);
    const enable = spyOn(state.notifier, "enable");
    const disable = spyOn(state.notifier, "disable");
    app.restores.push(() => { enable.mockRestore(); disable.mockRestore(); });
    await click(view.host.querySelector("[aria-label='Notify when unfocused']"));
    await acting(() => Bun.sleep(1));
    expect([enable.mock.calls.length, checked(view.host, "Notify when unfocused")]).toEqual([1, "true"]);
    await click(view.host.querySelector("[aria-label='Notify when unfocused']"));
    expect(disable.mock.calls.length).toBe(1);
    const permission = (value: string, enabled: boolean) => spyOn(state.notifier, "getSnapshot").mockReturnValue({ enabled, permission: value as never });
    for (const [value, enabled, note] of [
      ["denied", false, " Notifications are blocked for this site in the browser’s settings, so only the tab title count is shown."],
      ["default", true, " The browser hasn’t allowed desktop notifications for this site yet, so only the tab title count is shown. Turn this off and on again to be asked."],
      ["default", false, ""],
      ["granted", true, ""],
    ] as const) {
      const snapshot = permission(value, enabled);
      const page = await mount(<AppearancePage state={state.workspace.getSnapshot()} />);
      expect(page.host.querySelector(".setting-row:has([aria-label='Notify when unfocused']) .setting-description")?.textContent, `${value} ${String(enabled)}`).toBe(`${base}${note}`);
      await page.unmount();
      snapshot.mockRestore();
    }
    await view.unmount();
    localStorage.clear();
  });

  test("the push switch turns pushes to this browser on and off, and is held while one is in hand", async () => {
    const { AppearancePage } = await import("../../src/browser/settings/Appearance.tsx");
    const state = app.state();
    let snapshot: PushSnapshot = { status: "off", busy: false };
    const read = spyOn(state.browserPush, "getSnapshot").mockImplementation(() => snapshot);
    const enable = spyOn(state.browserPush, "enable").mockImplementation(async () => {});
    const disable = spyOn(state.browserPush, "disable").mockImplementation(async () => {});
    app.restores.push(() => { read.mockRestore(); enable.mockRestore(); disable.mockRestore(); });
    const description = (root: ParentNode) => root.querySelector(".setting-row:has([aria-label='Push to this browser']) .setting-description")?.textContent ?? "";
    const view = await mount(<AppearancePage state={state.workspace.getSnapshot()} />);
    const base = description(view.host);
    await click(view.host.querySelector("[aria-label='Push to this browser']"));
    await settle();
    expect([enable.mock.calls.length, disable.mock.calls.length]).toEqual([1, 0]);
    await view.unmount();

    snapshot = { status: "on", busy: false };
    const on = await mount(<AppearancePage state={state.workspace.getSnapshot()} />);
    expect(checked(on.host, "Push to this browser")).toBe("true");
    await click(on.host.querySelector("[aria-label='Push to this browser']"));
    await settle();
    expect([enable.mock.calls.length, disable.mock.calls.length]).toEqual([1, 1]);
    await on.unmount();

    snapshot = { status: "blocked", busy: true };
    const blocked = await mount(<AppearancePage state={state.workspace.getSnapshot()} />);
    expect(blocked.host.querySelector<HTMLButtonElement>("[aria-label='Push to this browser']")?.disabled).toBe(true);
    expect(description(blocked.host).startsWith(`${base} `)).toBe(true);
    await blocked.unmount();
  });
});

describe("the settings screen", () => {
  test("the words Shore uses are explained at the top of the list, once, in a dialog that closes", async () => {
    const { Settings } = await import("../../src/browser/settings/Settings.tsx");
    const view = await mount(<Settings state={app.state().workspace.getSnapshot()} page="models" sidebarOpen toggleSidebar={() => {}} />);
    const nav = [...view.host.querySelectorAll(".settings-nav > button")].map((item) => item.textContent);
    expect(nav).toEqual(["Back to chat", "What the words mean"]);
    expect(document.querySelector("dialog")).toBeNull();
    await click(button(view.host, "What the words mean"));
    const dialog = document.querySelector("dialog");
    expect(dialog?.querySelector("h2")?.textContent).toBe("What the words mean");
    expect([...dialog?.querySelectorAll(".kv-row") ?? []].map((row) => [row.querySelector("dt")?.textContent, row.querySelector("dd")?.textContent])).toEqual([
      ["Compact, segment", "Compacting moves a thread’s older turns out of the model’s context into a segment. You can still open a segment, and the character can still search it."],
      ["Wake", "A turn the character takes on its own, without a message from you. Its triggers decide when."],
      ["Dormant", "Not waking on its own. After a run of wakes without you, a character goes dormant until you write again."],
      ["Prompt files", "Files, and the output of commands, kept in a thread’s prompt."],
      ["Subagent", "A separate model the character can hand a task to."],
    ]);
    await click(button(dialog ?? document.body, "Close"));
    expect(document.querySelector("dialog")).toBeNull();
  });

  test("lists every page by group, marks the open one, and moves between them and back to the chat", async () => {
    const { Settings } = await import("../../src/browser/settings/Settings.tsx");
    const state = app.state();
    const view = await mount(<Settings state={state.workspace.getSnapshot()} page="keyboard" sidebarOpen toggleSidebar={() => {}} />);
    const groups = [...view.host.querySelectorAll(".settings-nav-group")];
    expect(groups.map((group) => [group.getAttribute("aria-label"), [...group.querySelectorAll("button")].map((item) => item.textContent)])).toEqual([
      ["Chat", ["Models", "Characters", "Appearance", "Keyboard shortcuts"]],
      ["Daemon", ["Providers", "Usage & budgets", "Configuration", "Devices"]],
      ["Advanced", ["Segments", "Diagnostics", "Traces & call log", "Tool runner", "Texts for the model", "Export and import", "Debug"]],
    ]);
    const current = button(view.host, "Keyboard shortcuts");
    expect([current.className, current.getAttribute("aria-current"), button(view.host, "Models").hasAttribute("aria-current")]).toEqual(["settings-nav-item on", "page", false]);
    expect([view.host.querySelector("h1")?.textContent, view.host.querySelector("main")?.getAttribute("aria-label"), view.host.querySelector(".settings-topbar")]).toEqual(["Keyboard shortcuts", "Keyboard shortcuts", null]);
    await click(button(view.host, "Debug"));
    expect(location.hash).toBe("#settings/debug");
    await click(view.host.querySelector(".settings-nav-item.back"));
    expect(location.hash).toBe("");
    const logout = spyOn(state.workspace.connection, "signOut").mockRejectedValueOnce(new Error("the daemon went away")).mockResolvedValue();
    app.restores.push(() => { logout.mockRestore(); });
    const asked = () => document.querySelector("dialog");
    expect([asked(), view.host.querySelector(".settings-nav-item.back svg")?.getAttribute("width")]).toEqual([null, "16"]);
    const dialog = (): HTMLDialogElement => { const open = asked(); if (open === null) throw new Error("no dialog is open"); return open; };
    await click(button(view.host, "Sign out"));
    expect([asked()?.querySelector("h2")?.textContent, logout.mock.calls.length]).toEqual(["Sign out of this browser?", 0]);
    expect(asked()?.textContent).toContain("you'll need a sign-in code from a device that is still signed in (Settings › Devices), or shore devices link on the daemon's machine");
    await click(button(dialog(), "Cancel"));
    expect([asked(), logout.mock.calls.length]).toEqual([null, 0]);
    await click(button(view.host, "Sign out"));
    await click(asked()?.querySelector("button[type='submit']"));
    expect([asked()?.querySelector("[role='alert']")?.textContent, logout.mock.calls.length]).toEqual(["the daemon went away", 1]);
    await click(asked()?.querySelector("button[type='submit']"));
    expect([asked(), logout.mock.calls.length]).toEqual([null, 2]);
    await view.unmount();
  });

  test("Stop everything sits above Sign out, stops Shore at once, and while it is stopped the same place resumes it", async () => {
    const since = "2026-12-03T14:02:00.000Z";
    app.answer((request) => {
      if (request["name"] !== "halt") return undefined;
      const on = (request["args"] as { on?: boolean }).on;
      return on === true ? { halted: true, since } : { halted: false };
    });
    const { Settings } = await import("../../src/browser/settings/Settings.tsx");
    const workspace = app.state().workspace;
    const settings = (state = workspace.getSnapshot()) => <Settings state={state} page="keyboard" sidebarOpen toggleSidebar={() => {}} />;
    expect(workspace.getSnapshot().halt).toEqual({ halted: false });
    const view = await mount(settings());
    await settle();
    expect([...view.host.querySelectorAll(".settings-nav-footer > button")].map((item) => item.textContent)).toEqual(["Stop everything", "Sign out"]);
    const toggle = () => view.host.querySelector<HTMLButtonElement>(".settings-nav-item.halt");
    expect([toggle()?.textContent, toggle()?.hasAttribute("aria-pressed")]).toEqual(["Stop everything", false]);

    const asked = app.socket().sent.length;
    await acting(() => { toggle()?.click(); });
    await settle();
    expect(workspace.getSnapshot().halt).toEqual({ halted: true, since });
    await view.update(settings());
    expect([toggle()?.textContent, toggle()?.hasAttribute("aria-pressed"), toggle()?.classList.contains("halted")]).toEqual(["Resume", false, true]);

    await acting(() => { toggle()?.click(); });
    await settle();
    expect(workspace.getSnapshot().halt).toEqual({ halted: false });
    expect(app.sent(asked).filter((request) => request["name"] === "halt").map((request) => request["args"])).toEqual([{ on: true }, { on: false }]);

    await view.update(settings({ ...workspace.getSnapshot(), halt: null }));
    expect([toggle(), [...view.host.querySelectorAll(".settings-nav-footer > button")].map((item) => item.textContent)]).toEqual([null, ["Sign out"]]);
    await view.unmount();
  });

  test("the stop in settings says what it will do, can't be pressed while offline or while its answer is awaited, and a refusal is shown", async () => {
    let answer: () => unknown = () => HOLD;
    app.answer((request) => request["name"] === "halt" && request["args"] !== undefined && Object.keys(request["args"] as object).length > 0 ? answer() : undefined);
    const { Settings } = await import("../../src/browser/settings/Settings.tsx");
    const { toasts, Toasts } = await import("../../src/browser/ui/toast.tsx");
    const base = app.state().workspace.getSnapshot();
    const settings = (over: Partial<typeof base>) => <div><Settings state={{ ...base, ...over }} page="keyboard" sidebarOpen toggleSidebar={() => {}} /><Toasts /></div>;
    const view = await mount(settings({ halt: { halted: false } }));
    await settle();
    const toggle = () => view.host.querySelector<HTMLButtonElement>(".settings-nav-item.halt");
    const look = () => [toggle()?.title, toggle()?.disabled];
    expect(look()).toEqual(["Cut off every model call now, and start no reply, wake or trigger check until you resume", false]);
    await view.update(settings({ halt: { halted: true, since: "2026-12-03T14:02:00.000Z" } }));
    expect(look()).toEqual(["Let Shore call models and start wakes and trigger checks again", false]);
    await view.update(settings({ halt: { halted: true }, status: "reconnecting" }));
    expect(toggle()?.disabled).toBe(true);

    await view.update(settings({ halt: { halted: false } }));
    await acting(() => { toggle()?.click(); });
    await settle();
    expect(toggle()?.disabled).toBe(true);
    answer = () => { throw new Error("the daemon couldn't stop"); };
    app.socket().cancelUnfinished();
    await settle();
    expect(toggle()?.disabled).toBe(false);
    await acting(() => { toggle()?.click(); });
    await settle();
    expect([...view.host.querySelectorAll(".toast.error")].map((toast) => toast.textContent).filter((text) => text.includes("couldn't stop"))).toHaveLength(1);
    expect(toggle()?.disabled).toBe(false);
    await acting(() => { for (const shown of toasts.getSnapshot()) toasts.dismiss(shown.id); });
    await view.unmount();
  });

  test("shows a top bar to bring the sidebar back, and on a narrow screen folds the pages into a menu under the page's name", async () => {
    const { Settings } = await import("../../src/browser/settings/Settings.tsx");
    const state = app.state();
    let toggled = 0;
    const view = await mount(<Settings state={state.workspace.getSnapshot()} page="keyboard" sidebarOpen={false} toggleSidebar={() => { toggled += 1; }} />);
    expect(view.host.querySelector(".topbar-title")?.textContent).toBe("Settings");
    const { Icon } = await import("../../src/browser/ui/icons.tsx");
    const panel = await mount(<Icon name="panel" />);
    expect(button(view.host, "Expand sidebar").querySelector("svg")?.outerHTML).toBe(panel.host.innerHTML);
    await click(button(view.host, "Expand sidebar"));
    expect(toggled).toBe(1);
    const original = globalThis.matchMedia;
    globalThis.matchMedia = ((query: string) => ({ matches: query === "(max-width: 700px)", addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof matchMedia;
    app.restores.push(() => { globalThis.matchMedia = original; });
    const narrow = await mount(<Settings state={state.workspace.getSnapshot()} page="keyboard" sidebarOpen toggleSidebar={() => { toggled += 1; }} />);
    expect([narrow.host.querySelector(".topbar-title")?.textContent, narrow.host.querySelector(".settings-nav-mobile summary")?.textContent]).toEqual(["Settings/Keyboard shortcuts", "Keyboard shortcuts"]);
    expect(narrow.host.querySelector(".settings-nav-mobile summary svg")?.getAttribute("width")).toBe("14");
    expect(narrow.host.querySelector("[aria-label='Open sidebar']"), "the sidebar is open").toBeNull();
    const closed = await mount(<Settings state={state.workspace.getSnapshot()} page="keyboard" sidebarOpen={false} toggleSidebar={() => { toggled += 1; }} />);
    await click(button(closed.host, "Open sidebar"));
    expect(toggled).toBe(2);
    const offline = await mount(<Settings state={{ ...state.workspace.getSnapshot(), status: "reconnecting" }} page="keyboard" sidebarOpen toggleSidebar={() => {}} />);
    expect(offline.host.querySelector(".banner")?.textContent).toContain("Reconnecting…");
  });
});
