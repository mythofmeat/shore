import { expect, test } from "bun:test";

import { useApp } from "./app.ts";
import { acting, click, mount } from "./dom.ts";

const app = useApp();

const settle = async () => { await acting(() => Bun.sleep(5)); };

test("the sidebar heads the open character's threads with its name, and under them come the user's status, settings and the connection", async () => {
  app.answer((request) => request["name"] === "presence" ? { statuses: [{ status: "busy", set_at: "2026-10-30T12:00:00.000Z" }], history: ["asleep", "busy"] } : undefined);
  const { Sidebar } = await import("../../src/browser/sidebar/Sidebar.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const state = chromeOf(undefined, app.state().workspace.getSnapshot());
  expect(state.status).toBe("ready");
  const since = app.socket().sent.length;
  const view = await mount(<Sidebar state={state} mobile={false} close={() => {}} collapse={() => {}} newCharacter={() => {}} newThread={() => {}} openSwitcher={() => {}} openCharacters={() => {}} />);
  await settle();

  const sidebar = view.host.querySelector("aside.sidebar");
  expect(sidebar?.getAttribute("aria-label")).toBe("Characters and threads");
  expect([sidebar?.querySelector(".sidebar-character-name")?.textContent, sidebar?.querySelector(".sidebar-character > .sr-only")?.textContent, sidebar?.querySelector(".sidebar-character")?.getAttribute("aria-haspopup")]).toEqual(["ada", " (switch character)", "menu"]);
  expect([...(sidebar?.querySelector(".sidebar-footer")?.children ?? [])].map((part) => part.textContent)).toEqual(["busy", "Settings", "Connected"]);
  expect(app.sent(since).filter((request) => request["name"] === "presence").map((request) => request["args"])).toEqual([{}]);
});

test("a status the daemon refuses is shown to the user as an error", async () => {
  app.answer((request) => {
    if (request["name"] !== "presence") return undefined;
    const asked = (request["args"] as { on?: string[] }).on;
    if (asked !== undefined) throw new Error("\"busy\" can't be a status");
    return { statuses: [], history: ["asleep", "busy"] };
  });
  const { Sidebar } = await import("../../src/browser/sidebar/Sidebar.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const { toasts, Toasts } = await import("../../src/browser/ui/toast.tsx");
  const view = await mount(<div><Sidebar state={chromeOf(undefined, app.state().workspace.getSnapshot())} mobile={false} close={() => {}} collapse={() => {}} newCharacter={() => {}} newThread={() => {}} openSwitcher={() => {}} openCharacters={() => {}} /><Toasts /></div>);
  await settle();
  const row = [...view.host.querySelectorAll("button")].find((button) => button.getAttribute("aria-label") === "Set status");
  expect(row?.textContent).toBe("Set status");
  await acting(() => { row?.click(); });
  const busy = [...view.host.querySelectorAll<HTMLButtonElement>(".status-pick")].find((item) => item.textContent === "busy");
  await acting(() => { busy?.click(); });
  await settle();
  const refusals = [...view.host.querySelectorAll(".toast.error")].filter((toast) => toast.textContent.includes("can't be a status"));
  expect(refusals.map((toast) => toast.getAttribute("role"))).toEqual(["alert"]);
  expect(row?.textContent).toBe("Set status");
  await acting(() => { for (const shown of toasts.getSnapshot()) toasts.dismiss(shown.id); });
});

test("Settings in the sidebar reopens the settings page last looked at, and on a phone it closes the drawer as well", async () => {
  app.answer((request) => request["name"] === "presence" ? { statuses: [], history: [] } : undefined);
  const { Sidebar } = await import("../../src/browser/sidebar/Sidebar.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const { navigate } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { navigate({ view: "chat" }); });
  const state = chromeOf(undefined, app.state().workspace.getSnapshot());
  const closed: string[] = [];
  const settings = (root: ParentNode) => [...root.querySelectorAll("button")].find((button) => button.textContent === "Settings");
  navigate({ view: "settings", page: "usage" });
  navigate({ view: "chat" });
  expect(location.hash).toBe("");

  const desk = await mount(<Sidebar state={state} mobile={false} close={() => { closed.push("desk"); }} collapse={() => {}} newCharacter={() => {}} newThread={() => {}} openSwitcher={() => {}} openCharacters={() => {}} />);
  await acting(() => { settings(desk.host)?.click(); });
  expect(location.hash).toBe("#settings/usage");
  expect(closed).toEqual([]);
  await desk.unmount();

  await acting(() => { navigate({ view: "chat" }); });
  expect(location.hash).toBe("");
  const phone = await mount(<Sidebar state={state} mobile close={() => { closed.push("phone"); }} collapse={() => {}} newCharacter={() => {}} newThread={() => {}} openSwitcher={() => {}} openCharacters={() => {}} />);
  await acting(() => { settings(phone.host)?.click(); });
  expect(location.hash).toBe("#settings/usage");
  expect(closed).toEqual(["phone"]);
});

async function sideBar(over: Record<string, unknown>, mobile = false, close: () => void = () => {}) {
  app.answer((request) => {
    const name = (request["args"] as { name?: string } | undefined)?.name ?? "";
    switch (request["name"]) {
      case "presence": return { statuses: [], history: [] };
      case "switch_character": return { character: name, changed: true };
      case "switch_thread": return { character: "ada", thread: name, changed: true };
      default: return undefined;
    }
  });
  const { Sidebar } = await import("../../src/browser/sidebar/Sidebar.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const threads = [{ id: "story", created_at: "2026-11-01T00:00:00Z", compaction: true, home: true, current: true }, { id: "side", created_at: "2026-11-02T00:00:00Z", compaction: false, home: false, current: false }];
  const state = { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads, characters: [{ name: "ada" }, { name: "bo" }], ...over };
  const called: string[] = [];
  const view = await mount(<Sidebar state={state} mobile={mobile} close={close} collapse={() => called.push("collapse")} newCharacter={() => called.push("new character")} newThread={() => called.push("new thread")} openSwitcher={() => {}} openCharacters={() => called.push("characters")} />);
  await settle();
  const header = () => view.host.querySelector<HTMLButtonElement>(".sidebar-character");
  const items = () => [...document.body.querySelectorAll<HTMLButtonElement>("[role=menu][aria-label='Characters'] [role=menuitem]")];
  const opened = async () => { if (header()?.getAttribute("aria-expanded") !== "true") await acting(() => { header()?.click(); }); return items(); };
  const character = async (name: string) => (await opened()).find((item) => item.querySelector(".menu-label")?.textContent === name);
  const thread = (name: string) => [...view.host.querySelectorAll<HTMLElement>(".sidebar-item.thread")].find((item) => item.querySelector(".sidebar-name")?.textContent === name);
  const shown = async () => (await opened()).map((item) => [item.querySelector(".menu-label")?.textContent, item.querySelector(".menu-detail")?.textContent ?? null, item.getAttribute("aria-current"), item.disabled]);
  return { ...view, header, character, thread, shown, called };
}

test("choosing a character or thread shows the chat, closes the phone drawer, and opens it only when it isn't the one shown", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { navigate({ view: "chat" }); });
  const asked = (since: number) => app.sent(since).filter((request) => String(request["name"]).startsWith("switch_")).map((request) => [request["name"], request["args"]]);
  const closed: string[] = [];
  for (const mobile of [false, true]) {
    const view = await sideBar({}, mobile, () => closed.push(mobile ? "phone" : "desk"));
    await acting(() => { navigate({ view: "settings", page: "usage" }); });
    let since = app.socket().sent.length;
    const bo = await view.character("bo");
    await acting(() => { bo?.click(); });
    expect([location.hash, asked(since)]).toEqual(["", [["switch_character", { name: "bo" }]]]);
    await acting(() => { navigate({ view: "settings", page: "usage" }); });
    since = app.socket().sent.length;
    await acting(() => { view.thread("side")?.click(); });
    expect([location.hash, asked(since)]).toEqual(["", [["switch_thread", { name: "side", resync: true }]]]);
    since = app.socket().sent.length;
    const ada = await view.character("ada");
    await acting(() => { ada?.click(); view.thread("story")?.click(); });
    expect(asked(since), "the one already shown").toEqual([]);
    await view.unmount();
  }
  expect(closed).toEqual(["phone", "phone", "phone", "phone"]);
});

test("the header names the shown character, or the one being opened with a spinner, its menu marks it, the search shows a small icon, and only a ready daemon with no characters says there are none", async () => {
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const icon = await mount(<Icon name="search" size={16} />);
  const drawn = icon.host.innerHTML;
  await icon.unmount();
  const opening = await sideBar({ opening: { character: "bo", thread: null } });
  expect([opening.header()?.querySelector(".sidebar-character-name")?.textContent, opening.header()?.querySelector(".sidebar-replying .sr-only")?.textContent, opening.header()?.querySelector<HTMLElement>(".avatar")?.style.width]).toEqual(["bo", "(opening)", "28px"]);
  expect(await opening.shown()).toEqual([["ada", null, null, false], ["bo", null, "true", false], ["All characters…", null, null, false], ["New character…", null, null, false]]);
  expect(opening.host.querySelector("button.sidebar-search svg")?.outerHTML).toBe(drawn);
  await opening.unmount();
  const pictured = await sideBar({ characters: [{ name: "ada", avatar: { mime_type: "image/png", data: "QURB" } }, { name: "bo", avatar: { mime_type: "image/png", data: "Qk8=" } }] });
  expect([pictured.header()?.querySelector("img.avatar")?.getAttribute("src"), pictured.header()?.querySelector(".sidebar-character-chevron svg")?.getAttribute("width")]).toEqual(["data:image/png;base64,QURB", "14"]);
  await pictured.shown();
  expect([...document.body.querySelectorAll<HTMLElement>("[role=menu][aria-label='Characters'] > *")].map((item) => item.getAttribute("role") === "separator" ? "—" : `${String(item.querySelector(".menu-label")?.textContent)} ${item.querySelector<HTMLElement>(".avatar")?.style.width ?? ""}`), "each character with its picture, then a line").toEqual(["ada 22px", "bo 22px", "—", "All characters… ", "New character… "]);
  await pictured.unmount();
  const settled = await sideBar({ opening: { character: "ada", thread: "side" } });
  expect([settled.header()?.querySelector(".sidebar-character-name")?.textContent, settled.header()?.querySelector(".sidebar-replying")], "the open character opening another thread isn't busy").toEqual(["ada", null]);
  await settled.unmount();
  const empty = (over: Record<string, unknown>) => sideBar(over).then(async (view) => {
    const button = [...view.host.querySelectorAll<HTMLButtonElement>(".sidebar-list button")].find((each) => each.textContent === "New character");
    await acting(() => { button?.click(); });
    const text = [view.host.querySelector(".sidebar-empty")?.textContent ?? null, view.header()?.textContent ?? null, view.called];
    await view.unmount();
    return text;
  });
  expect(await empty({ characters: [], character: null })).toEqual(["No characters yet.", "Shore (choose a character)", ["new character"]]);
  const nobody = await sideBar({ characters: [], character: null });
  expect([nobody.header()?.querySelector(".character-more-icon svg")?.getAttribute("width"), (await nobody.shown()).map((item) => item[0]), document.body.querySelector("[role=menu] [role=separator]")], "no characters, no line").toEqual(["18", ["All characters…", "New character…"], null]);
  await nobody.unmount();
  expect(await empty({ characters: [], character: null, status: "reconnecting" })).toEqual([null, "Shore (choose a character)", []]);
  expect((await empty({}))[0]).toBeNull();
});

test("a reply starting elsewhere shows on its thread without the sidebar being drawn again", async () => {
  const { conversation } = app.state();
  const view = await sideBar({ thread: "side" });
  expect(view.thread("story")?.querySelector(".sidebar-replying")).toBeNull();
  await acting(() => { void conversation.submit("message", { text: "hello" }).catch(() => undefined); });
  await settle();
  expect(view.thread("story")?.querySelector(".sidebar-replying .sr-only")?.textContent).toBe("(replying)");
});

test("another character's unread replies show in the switcher and as a dot on its chevron, the open character's are left to its threads, and those of characters not pinned count on All characters", async () => {
  const { pinnedCharacters } = app.state();
  const thread = (id: string, over: Record<string, unknown> = {}) => ({ id, created_at: "2026-11-01T00:00:00Z", compaction: false, home: false, current: false, ...over });
  const allThreads = [
    { character: "ada", threads: [thread("story", { unread: 9 })] },
    { character: "bo", threads: [thread("main", { unread: 2 }), thread("rowing", { unread: 1 })] },
    { character: "cy", threads: [thread("main")] },
    { character: "dee", threads: [thread("main", { unread: 1 })] },
  ];
  const dot = (view: Awaited<ReturnType<typeof sideBar>>) => view.header()?.querySelector(".sidebar-character-chevron .sr-only")?.textContent ?? null;
  const view = await sideBar({ characters: [{ name: "ada" }, { name: "bo" }, { name: "cy" }, { name: "dee" }], threads: [thread("story", { home: true, unread: 5 })], allThreads });
  expect([dot(view), (await view.shown()).slice(0, 4)]).toEqual(["(unread messages from other characters)", [["ada", null, "true", false], ["bo", "3 unread", null, false], ["cy", null, null, false], ["dee", "1 unread", null, false]]]);
  await view.unmount();
  await acting(() => { pinnedCharacters.toggle("ada"); pinnedCharacters.toggle("cy"); });
  app.restores.push(() => { pinnedCharacters.toggle("ada"); pinnedCharacters.toggle("cy"); });
  const pinned = await sideBar({ characters: [{ name: "ada" }, { name: "bo" }, { name: "cy" }, { name: "dee" }], allThreads });
  expect((await pinned.shown()).map((item) => [item[0], item[1]])).toEqual([["ada", null], ["cy", null], ["All characters…", "4 unread"], ["New character…", null]]);
  await pinned.unmount();
  const one = await sideBar({ allThreads: [{ character: "bo", threads: [thread("main", { unread: 1 })] }] });
  expect(dot(one), "one unread message is enough").toBe("(unread messages from other characters)");
  await one.unmount();
  const quiet = await sideBar({ allThreads: [{ character: "bo", threads: [thread("main")] }] });
  expect(dot(quiet)).toBeNull();
});

test("the header starts a thread with its +, collapses the sidebar or closes the drawer, and its menu opens every character or makes a new one, none of it working while the daemon is away", async () => {
  const closed: string[] = [];
  const view = await sideBar({}, false);
  const newThread = view.host.querySelector<HTMLButtonElement>(".sidebar-header [aria-label='New thread']");
  await acting(() => { newThread?.click(); view.host.querySelector<HTMLButtonElement>(".sidebar-header [aria-label='Collapse sidebar']")?.click(); });
  await click(await view.character("All characters…"));
  await click(await view.character("New character…"));
  expect(view.called).toEqual(["new thread", "collapse", "characters", "new character"]);
  await view.unmount();
  const phone = await sideBar({}, true, () => closed.push("close"));
  await acting(() => { phone.host.querySelector<HTMLButtonElement>(".sidebar-header [aria-label='Close sidebar']")?.click(); });
  await click(await phone.character("All characters…"));
  expect([closed, phone.called, phone.host.querySelector(".sidebar-header [aria-label='Collapse sidebar']")]).toEqual([["close", "close"], ["characters"], null]);
  await phone.unmount();
  const offline = await sideBar({ status: "reconnecting" });
  expect([offline.host.querySelector<HTMLButtonElement>(".sidebar-header [aria-label='New thread']")?.disabled, (await offline.shown()).map((item) => item[3])]).toEqual([true, [true, true, true, true]]);
  await offline.unmount();
  const none = await sideBar({ character: null, characters: [] });
  expect([none.host.querySelector(".sidebar-header [aria-label='New thread']"), none.header()?.textContent]).toEqual([null, "Shore (choose a character)"]);
});

test("the sidebar's search names the palette's keys as they are now, and none once it has none", async () => {
  app.answer((request) => request["name"] === "presence" ? { statuses: [], history: [] } : undefined);
  app.restores.push(() => { localStorage.clear(); });
  const { Sidebar } = await import("../../src/browser/sidebar/Sidebar.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const { storedChanged } = await import("../../src/browser/stored.ts");
  const view = await mount(<Sidebar state={chromeOf(undefined, app.state().workspace.getSnapshot())} mobile={false} close={() => {}} collapse={() => {}} newCharacter={() => {}} newThread={() => {}} openSwitcher={() => {}} openCharacters={() => {}} />);
  const hint = () => view.host.querySelector("button.sidebar-search kbd")?.textContent ?? null;
  expect(hint()).toBe("Ctrl K");
  await acting(() => { localStorage.setItem("shore.key-bindings", JSON.stringify({ palette: ["Alt+Shift+P", "Mod+K"] })); storedChanged(); });
  expect(hint()).toBe("Alt Shift P");
  await acting(() => { localStorage.setItem("shore.key-bindings", JSON.stringify({ palette: [] })); storedChanged(); });
  expect(hint()).toBeNull();
});

test("the search at the top of the sidebar opens the switcher, closing the phone drawer first", async () => {
  app.answer((request) => request["name"] === "presence" ? { statuses: [], history: [] } : undefined);
  const { Sidebar } = await import("../../src/browser/sidebar/Sidebar.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const state = { ...chromeOf(undefined, app.state().workspace.getSnapshot()), characters: [{ name: "ada" }, { name: "bo" }] };
  const steps: string[] = [];
  const open = async (mobile: boolean) => {
    const view = await mount(<Sidebar state={state} mobile={mobile} close={() => steps.push("close")} collapse={() => {}} newCharacter={() => {}} newThread={() => {}} openSwitcher={() => steps.push("switcher")} openCharacters={() => steps.push("characters")} />);
    const search = view.host.querySelector<HTMLButtonElement>("button.sidebar-search");
    const shown = [search?.querySelector(".sidebar-search-text")?.textContent, search?.querySelector("kbd")?.textContent ?? null];
    await acting(() => { search?.click(); });
    await view.unmount();
    return shown;
  };
  expect(await open(false)).toEqual(["Find a thread or command", "Ctrl K"]);
  expect(steps).toEqual(["switcher"]);
  steps.length = 0;
  expect(await open(true)).toEqual(["Find a thread or command", null]);
  expect(steps).toEqual(["close", "switcher"]);
});

test("the connection at the foot of the sidebar says whether it is connected, offline, waiting on an update or reconnecting", async () => {
  app.answer((request) => request["name"] === "presence" ? { statuses: [], history: [] } : undefined);
  const { Sidebar } = await import("../../src/browser/sidebar/Sidebar.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const seen: unknown[] = [];
  for (const status of ["ready", "error", "reload_required", "reconnecting"] as const) {
    const view = await mount(<Sidebar state={{ ...chromeOf(undefined, app.state().workspace.getSnapshot()), status }} mobile={false} close={() => {}} collapse={() => {}} newCharacter={() => {}} newThread={() => {}} openSwitcher={() => {}} openCharacters={() => {}} />);
    await settle();
    const connection = view.host.querySelector(".connection");
    seen.push([connection?.textContent, connection?.getAttribute("data-tone"), connection?.getAttribute("title")]);
    await view.unmount();
  }
  expect(seen).toEqual([["Connected", "ok", "Connected"], ["Offline", "bad", "Offline"], ["Update ready", "bad", "Update ready"], ["Reconnecting…", "wait", "Reconnecting…"]]);
});
