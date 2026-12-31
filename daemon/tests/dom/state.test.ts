import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { catalogue, connect, forgetKeptSettings, keptSettings, replace, type Answer } from "./daemon.ts";
import { acting, blockStorage, renderHook, useDom } from "./dom.ts";

useDom("http://shore.test:7340/workspace/ada/story");

type State = typeof import("../../src/browser/app/state.ts");

const restores: (() => void)[] = [];
const loaded: State[] = [];
beforeEach(forgetKeptSettings);
afterEach(() => {
  for (const state of loaded.splice(0)) state.workspace.connection.stop();
  for (const restore of restores.splice(0).reverse()) restore();
  localStorage.clear();
  forgetKeptSettings();
});

function swap(target: object, key: string, value: unknown): void { replace(restores, target, key, value); }

beforeAll(() => {
  Object.assign(globalThis, { SHORE_WEB_CONTRACT: "c1", SHORE_WEB_PROTOCOL: 2 });
});
afterAll(() => {
  for (const key of ["SHORE_WEB_CONTRACT", "SHORE_WEB_PROTOCOL"]) Reflect.deleteProperty(globalThis, key);
});

let loads = 0;
async function load(path = "/workspace/ada/story"): Promise<State> {
  history.replaceState(null, "", path);
  loads += 1;
  const { followStoredWrites } = await import("../../src/browser/stored.ts");
  restores.push(followStoredWrites(() => {}));
  const state = await import(`../../src/browser/app/state.ts?load=${String(loads)}`) as State;
  loaded.push(state);
  return state;
}

async function connected(state: State, answer?: Answer) {
  return await connect(state.workspace.connection, restores, answer);
}

interface Shown { title: string; closed: boolean; onclick: (() => void) | null }

function shownNotifications(): Shown[] {
  const shown: Shown[] = [];
  class ShownNotification implements Shown {
    static permission = "granted";
    static requestPermission = () => Promise.resolve("granted");
    onclick: (() => void) | null = null;
    closed = false;
    constructor(readonly title: string) { shown.push(this); }
    close(): void { this.closed = true; }
  }
  swap(globalThis, "isSecureContext", true);
  swap(globalThis, "Notification", ShownNotification);
  return shown;
}

async function notifying(state: State): Promise<void> {
  const { NOTIFY_KEY } = await import("../../src/browser/notifications.ts");
  localStorage.setItem(NOTIFY_KEY, "true");
  dispatchEvent(new Event("storage"));
  expect(state.notifier.getSnapshot().enabled).toBe(true);
}

function notificationOf(character: string, thread: string) {
  const path = `/workspace/${character}/${thread}`;
  return { type: "notification", title: `${thread} · ${character}`, body: "hello", path, tag: path };
}

describe("the app's state", () => {
  test("asks for the conversation the address names", async () => {
    const cases: [string, string | null, string | null][] = [
      ["/workspace/ada/story", "ada", "story"],
      ["/workspace/a%20b/c%2Fd", "a b", "c/d"],
      ["/workspace/ada", "ada", null],
      ["/workspace/", null, null],
      ["/elsewhere/ada/story", null, null],
    ];
    for (const [path, character, thread] of cases) {
      const state = await load(path);
      expect(state.workspace.connection.selection, path).toMatchObject({ character, thread });
    }
  });

  test("shows each streamed piece on the next animation frame", async () => {
    const frames: (() => void)[] = [];
    swap(globalThis, "requestAnimationFrame", (callback: () => void) => { frames.push(callback); return frames.length; });
    const state = await load();
    const socket = await connected(state);
    let heard = 0;
    state.workspace.subscribe(() => { heard += 1; });
    socket.receive({ type: "stream_chunk", rid: "r_1", text: "hel", content_type: "text" });
    socket.receive({ type: "stream_chunk", rid: "r_1", text: "lo", content_type: "text" });
    expect(heard).toBe(0);
    expect(frames).toHaveLength(1);
    frames.shift()?.();
    expect(heard).toBe(1);
    expect(state.workspace.getSnapshot().streams.at(-1)?.text).toBe("hello");

  });

  test("shows what the daemon notifies of, unless its thread is in front, and takes it away once the thread is read on any device", async () => {
    const shown = shownNotifications();
    const state = await load();
    await notifying(state);
    let focused = true;
    swap(document, "hasFocus", () => focused);
    const socket = await connected(state);
    const left = () => shown.filter((item) => !item.closed).map((item) => item.title);

    socket.receive(notificationOf("ada", "story"));
    expect(left(), "the user has it in front").toEqual([]);
    focused = false;
    for (const thread of ["story", "garden", "roof"]) socket.receive(notificationOf("ada", thread));
    socket.receive({ type: "notification", title: "Shore usage warning", body: "90% used", path: "/workspace", tag: "Shore usage warning" });
    const all = ["story · ada", "garden · ada", "roof · ada", "Shore usage warning"];
    expect(left()).toEqual(all);

    socket.receive({ type: "thread_unread", character: "ada", thread: "garden", unread: 1 });
    expect(left(), "nothing was read").toEqual(all);
    socket.receive({ type: "thread_unread", character: "ada", thread: "garden", unread: 0 });
    expect(left()).toEqual(["story · ada", "roof · ada", "Shore usage warning"]);
    socket.receive({ type: "command_output", rid: "r_all", name: "all_threads", data: { characters: [{ character: "ada", threads: [{ id: "story", created_at: "2026-11-01T00:00:00Z", current: true }, { id: "roof", created_at: "2026-11-01T00:00:00Z", current: false, unread: 2 }] }] } });
    expect(left()).toEqual(["roof · ada", "Shore usage warning"]);
  });

  test("a permission changed in the browser's settings counts from when the page has the focus again", async () => {
    shownNotifications();
    const state = await load();
    await notifying(state);
    const permission = () => state.notifier.getSnapshot().permission;
    swap(Notification, "permission", "denied");
    expect(permission()).toBe("granted");
    dispatchEvent(new Event("focus"));
    expect(permission()).toBe("denied");
  });

  test("clicking a notification from another thread shows the chat and opens that thread, and one from another character opens it there", async () => {
    const shown = shownNotifications();
    const state = await load();
    await notifying(state);
    const { navigate } = await import("../../src/browser/app/route.ts");
    const socket = await connected(state);
    navigate({ view: "settings", page: "usage" });
    const asked = () => socket.sent.filter((request) => String(request["name"]).startsWith("switch_")).map((request) => [request["name"], request["args"]]);
    socket.receive(notificationOf("ada", "garden"));
    swap(document, "hasFocus", () => true);
    expect(state.presence.here()).toBe(false);
    shown.at(-1)?.onclick?.();
    await acting(() => Bun.sleep(5));
    expect([asked(), location.hash]).toEqual([[["switch_thread", { name: "garden", resync: true }]], ""]);
    expect(state.presence.here(), "a click is a sign of somebody there, so the thread is marked read").toBe(true);
    socket.receive(notificationOf("bo", "notes"));
    shown.at(-1)?.onclick?.();
    await acting(() => Bun.sleep(5));
    expect(asked().slice(1)).toEqual([["switch_character", { name: "bo", thread: "notes" }]]);
  });

  test("a browser that can take pushes shows none of its own and takes away those whose thread was read, also while Shore was closed there, and the desktop app shows its own", async () => {
    const shown = shownNotifications();
    const pushed = ["/workspace/ada/attic", "/workspace/ada/garden", "/workspace/ada/roof"].map((tag) => ({ tag, closed: false, close() { this.closed = true; } }));
    swap(globalThis, "PushManager", class {});
    swap(navigator, "serviceWorker", { getRegistration: async () => await Promise.resolve({ getNotifications: async () => await Promise.resolve(pushed) }), addEventListener: () => {} });
    const browser = await load();
    await notifying(browser);
    expect([browser.browserPush.getSnapshot().status, browser.notifier.getSnapshot().permission]).toEqual(["off", "unavailable"]);
    const listed = (id: string, unread: number) => ({ id, created_at: "2026-11-01T00:00:00Z", current: id === "story", unread });
    const socket = await connected(browser, (request) => request["name"] === "all_threads" ? { characters: [{ character: "ada", threads: [listed("story", 0), listed("attic", 0), listed("garden", 1), listed("roof", 1)] }] } : catalogue(request));
    expect(pushed.map(({ closed }) => closed), "the attic was read elsewhere").toEqual([true, false, false]);
    socket.receive(notificationOf("ada", "garden"));
    expect(shown).toEqual([]);
    socket.receive({ type: "thread_unread", character: "ada", thread: "garden", unread: 0 });
    await Bun.sleep(1);
    expect(pushed.map(({ closed }) => closed)).toEqual([true, true, false]);

    swap(globalThis, "__shoreDesktop", true);
    const app = await load();
    expect([app.browserPush.getSnapshot().status, app.notifier.getSnapshot().permission]).toEqual(["unavailable", "granted"]);
  });

  test("a click on a push shows the chat and opens its thread, one about no thread changes nothing, and a page that isn't connected loads the push's address", async () => {
    const listeners: ((event: { data: { open: string } }) => void)[] = [];
    swap(globalThis, "isSecureContext", true);
    swap(globalThis, "PushManager", class {});
    swap(globalThis, "Notification", { permission: "granted" });
    swap(navigator, "serviceWorker", { getRegistration: async () => await Promise.resolve(undefined), addEventListener: (_type: string, listener: (event: { data: { open: string } }) => void) => { listeners.push(listener); } });
    const visited: string[] = [];
    swap(location, "assign", (url: string) => { visited.push(url); });
    const state = await load();
    const { navigate } = await import("../../src/browser/app/route.ts");
    const click = async (open: string) => {
      for (const listener of listeners) listener({ data: { open } });
      await acting(() => Bun.sleep(5));
    };
    await click("http://shore.test:7340/workspace/ada/garden");
    expect(visited).toEqual(["http://shore.test:7340/workspace/ada/garden"]);

    const socket = await connected(state);
    const asked = () => socket.sent.filter((request) => String(request["name"]).startsWith("switch_")).map((request) => [request["name"], request["args"]]);
    navigate({ view: "settings", page: "usage" });
    await click("http://shore.test:7340/workspace");
    expect([asked(), location.hash]).toEqual([[], "#settings/usage"]);
    await click("http://shore.test:7340/workspace/ada/garden");
    expect([asked(), location.hash]).toEqual([[["switch_thread", { name: "garden", resync: true }]], ""]);
    await click("/workspace/bo/a%20note");
    expect(asked().slice(1), "an address without its host is one of Shore's").toEqual([["switch_character", { name: "bo", thread: "a note" }]]);
    expect(visited).toHaveLength(1);
  });

  test("a thread is in front while it is the one shown, on a page that is visible and has the focus, or that is only visible on a touch screen", async () => {
    const state = await load();
    const { navigate } = await import("../../src/browser/app/route.ts");
    const socket = await connected(state);
    let id = 0;
    const looking = (thread = "story", character = "ada") => {
      id += 1;
      socket.receive({ type: "attention_check", id, character, thread });
      const answer = socket.sent.at(-1);
      expect([answer?.["type"], answer?.["id"]]).toEqual(["attention", id]);
      return answer?.["looking"];
    };
    for (const [visibility, focus, touch, expected] of [["visible", true, false, true], ["visible", false, false, false], ["visible", false, true, true], ["hidden", true, true, false]] as const) {
      swap(document, "visibilityState", visibility);
      swap(document, "hasFocus", () => focus);
      swap(globalThis, "matchMedia", (query: string) => ({ matches: touch && query === "(hover: none)" }));
      expect(looking(), `${visibility}, focus ${String(focus)}, touch ${String(touch)}`).toBe(expected);
    }
    swap(document, "visibilityState", "visible");
    expect([looking(), looking("garden"), looking("story", "bo")], "only the thread that is shown").toEqual([true, false, false]);
    navigate({ view: "settings", page: "usage" });
    expect(looking(), "not from another page").toBe(false);
    navigate({ view: "chat" });
    expect(looking()).toBe(true);
  });

  test("a message that was not saved comes back with a notice naming its character", async () => {
    const state = await load();
    const { toasts } = await import("../../src/browser/ui/toast.tsx");
    const shown = spyOn(toasts, "show");
    restores.push(() => { shown.mockRestore(); });
    state.unsent.restored({ rid: "r_1", conversation: JSON.stringify(["ada", "story"]), tab: null, text: "hi", sent: 0 });
    state.unsent.restored({ rid: "r_2", conversation: "not json", tab: null, text: "hi", sent: 0 });
    expect(shown.mock.calls).toEqual([
      ["Your previous message to ada was not saved and has been restored to the draft.", "error"],
      ["Your previous message was not saved and has been restored to the draft.", "error"],
    ]);
  });

  test("another tab changing the stored settings is picked up", async () => {
    const state = await load();
    const { THEME_STORAGE_KEY } = await import("../../src/browser/theme.ts");
    const { FONT_SIZE_STORAGE_KEY } = await import("../../src/browser/font_size.ts");
    localStorage.setItem(THEME_STORAGE_KEY, "fog");
    localStorage.setItem(FONT_SIZE_STORAGE_KEY, "large");
    const { PREFERENCE_STORAGE_KEY } = await import("../../src/browser/preferences.ts");
    const { NOTIFY_KEY } = await import("../../src/browser/notifications.ts");
    expect(state.display.getSnapshot().values.metadata).toBe("off");
    localStorage.setItem(`${PREFERENCE_STORAGE_KEY}.metadata`, "on");
    localStorage.setItem(NOTIFY_KEY, "true");
    const { useStoredFlag } = await import("../../src/browser/ui/hooks.ts");
    const vim = await renderHook(() => useStoredFlag(state.VIM_MODE_KEY, false), undefined);
    localStorage.setItem(state.VIM_MODE_KEY, "true");
    await acting(() => { dispatchEvent(new Event("storage")); });
    expect(vim.current()[0]).toBe(true);
    await vim.unmount();
    expect([state.themes.getSnapshot(), state.fontSizes.getSnapshot()]).toEqual(["fog", "large"]);
    expect(state.display.getSnapshot().values.metadata).toBe("on");
    expect(state.notifier.getSnapshot().enabled).toBe(true);
  });

  test("streaming and Enter-to-send are on unless turned off, and on when storage is blocked", async () => {
    const state = await load();
    expect([state.streamReplies(), state.enterSends()]).toEqual([true, true]);
    localStorage.setItem(state.STREAM_KEY, "false");
    localStorage.setItem(state.ENTER_SENDS_KEY, "false");
    expect([state.streamReplies(), state.enterSends()]).toEqual([false, false]);
    localStorage.setItem(state.STREAM_KEY, "no");
    expect(state.streamReplies()).toBe(true);
    restores.push(blockStorage());
    expect([state.streamReplies(), state.enterSends()]).toEqual([true, true]);
  });

  test("an error reads as its message, and work done in the background reports its failure", async () => {
    const state = await load();
    expect(state.errorText(new Error("broke"))).toBe("broke");
    expect(state.errorText("plain")).toBe("plain");
    state.perform(async () => { await Promise.resolve(); throw new Error("background broke"); });
    state.perform(async () => await Promise.resolve("fine"));
    await Bun.sleep(1);
    expect(state.workspace.getSnapshot().error).toBe("background broke");
  });
});

const EVERYWHERE = {
  "shore.theme": "fog", "shore.font-size": "large", "shore.stream": "false", "shore.enter-sends": "false", "shore.vim-mode": "true",
  "shore.characters.pinned": JSON.stringify(["bo"]), "shore.projects.pinned": JSON.stringify({ ada: ["rp"] }), "shore.folders.pinned": JSON.stringify({ ada: ["making"] }), "shore.projects.sort": "name ascending", "shore.projects.collapsed": JSON.stringify({ ada: ["stories"] }), "shore.sidebar.by-project": "true", "shore.sidebar.recent-collapsed": "true",
  "shore.view.v1.timestamps": "off", "shore.view.v1.thinking": "off", "shore.view.v1.tools": "off",
  "shore.view.v1.images": "off", "shore.view.v1.metadata": "on", "shore.view.v1.usage": "always", "shore.view.v1.budget": "pace", "shore.view.v1.notes": "off",
};
const PER_BROWSER = { "shore.notify": "true", "shore.sidebar": "false", "shore.sidebar-width": "320", "shore.settings-page": "usage" };

describe("the projects marked for each character", () => {
  const KEY = "shore.projects.pinned";
  const marked = async (raw: string | null) => {
    const { NamesByCharacter } = await load();
    const values = new Map<string, string>(raw === null ? [] : [[KEY, raw]]);
    const projects = new NamesByCharacter({ getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } }, KEY);
    return { values, projects };
  };

  test("are read from storage when made, kept per character, and written back, with a character that has none left out", async () => {
    const { values, projects } = await marked(JSON.stringify({ ada: ["rowing"], bo: ["baking"] }));
    expect([projects.of("ada"), projects.of("bo"), projects.of("cy")]).toEqual([["rowing"], ["baking"], []]);
    projects.set("ada", "sailing", true);
    projects.set("bo", "baking", false);
    expect(values.get(KEY)).toBe(JSON.stringify({ ada: ["rowing", "sailing"] }));
  });

  test("keep their place when renamed, once if the new name is there already, and only under that character", async () => {
    const { values, projects } = await marked(JSON.stringify({ ada: ["rowing", "sailing", "knots"], bo: ["rowing"] }));
    let told = 0;
    projects.subscribe(() => { told += 1; });
    projects.rename("ada", "rowing", "oars");
    expect([projects.of("ada"), projects.of("bo"), told]).toEqual([["oars", "sailing", "knots"], ["rowing"], 1]);
    projects.rename("ada", "knots", "oars");
    expect(values.get(KEY)).toBe(JSON.stringify({ bo: ["rowing"], ada: ["oars", "sailing"] }));
    projects.rename("ada", "nothing", "else");
    projects.rename("ada", "oars", "oars");
    expect([projects.of("ada"), told], "nothing to rename").toEqual([["oars", "sailing"], 2]);
  });

  test("are read again only when storage changed, telling each listener until it stops listening", async () => {
    const { values, projects } = await marked(null);
    let told = 0;
    const stop = projects.subscribe(() => { told += 1; });
    projects.reload();
    expect(told, "nothing changed").toBe(0);
    values.set(KEY, JSON.stringify({ ada: ["rowing"] }));
    projects.reload();
    projects.reload();
    expect([told, projects.of("ada")]).toEqual([1, ["rowing"]]);
    stop();
    values.set(KEY, JSON.stringify({ ada: [] }));
    projects.reload();
    expect([told, projects.of("ada")]).toEqual([1, []]);
  });

  test("leave out what isn't a list of ids under a character, and anything unreadable marks nothing", async () => {
    const read = async (raw: string) => {
      const { values, projects } = await marked(raw);
      projects.set("cy", "x", true);
      return values.get(KEY);
    };
    const only = JSON.stringify({ cy: ["x"] });
    expect([await read(JSON.stringify({ ada: ["rowing", 3, null], bo: "baking" })), await read(JSON.stringify(["rowing"])), await read(JSON.stringify("rowing")), await read("null"), await read("{")]).toEqual([
      JSON.stringify({ ada: ["rowing"], bo: [], cy: ["x"] }), only, only, only, only,
    ]);
    const { values, projects } = await marked(JSON.stringify({ ada: ["rowing"] }));
    values.set(KEY, "{");
    projects.reload();
    expect(projects.of("ada"), "storage that can no longer be read marks nothing").toEqual([]);
  });

  test("threads are listed by project only once that is chosen", async () => {
    const state = await load();
    expect(state.groupsByProject()).toBe(false);
    localStorage.setItem(state.GROUP_BY_PROJECT_KEY, "true");
    expect(state.groupsByProject()).toBe(true);
  });
});

describe("settings the daemon keeps", () => {
  test("a browser at a new address starts with them once it is signed in, and shows them without a reload", async () => {
    Object.assign(keptSettings.values, EVERYWHERE, PER_BROWSER);
    const state = await load();
    const { useStoredFlag } = await import("../../src/browser/ui/hooks.ts");
    const vim = await renderHook(() => useStoredFlag(state.VIM_MODE_KEY, false), undefined);
    expect([state.themes.getSnapshot(), vim.current()[0], keptSettings.lists]).toEqual(["default", false, 0]);
    dispatchEvent(new Event("focus"));
    await Bun.sleep(5);
    expect(keptSettings.lists, "nothing is asked before the page is connected").toBe(0);
    await acting(async () => { await connected(state); });
    expect(keptSettings.lists).toBe(1);
    expect(Object.fromEntries(Object.keys({ ...EVERYWHERE, ...PER_BROWSER }).map((key) => [key, localStorage.getItem(key)]))).toEqual({ ...EVERYWHERE, ...PER_BROWSER });
    expect([state.themes.getSnapshot(), document.documentElement.dataset["theme"], state.fontSizes.getSnapshot(), vim.current()[0]]).toEqual(["fog", "fog", "large", true]);
    expect(state.display.getSnapshot().values).toEqual({ timestamps: "off", thinking: "off", tools: "off", images: "off", metadata: "on", usage: "always", budget: "pace", notes: "off" });
    expect([state.streamReplies(), state.enterSends(), state.notifier.getSnapshot().enabled, state.pinnedCharacters.names(), state.pinnedProjects.of("ada"), state.pinnedFolders.of("ada"), state.collapsedProjects.of("ada"), state.groupsByProject()]).toEqual([false, false, true, ["bo"], ["rp"], ["making"], ["stories"], true]);
    expect(keptSettings.saves).toEqual([]);
    await vim.unmount();
  });

  test("a browser that already has settings hands them to a daemon that has none", async () => {
    for (const [key, value] of Object.entries({ ...EVERYWHERE, ...PER_BROWSER, "shore.device-address": "box:7340", "shore.draft.v1.x": "words", "shore.reasoning": "false" })) localStorage.setItem(key, value);
    const state = await load();
    await connected(state);
    expect(keptSettings.saves).toEqual([{ ...EVERYWHERE, ...PER_BROWSER }]);
  });

  test("each setting changed on the page is sent as it is changed, and the ones tied to an address stay here", async () => {
    const state = await load();
    const socket = await connected(state);
    const { writeStored } = await import("../../src/browser/stored.ts");
    expect([keptSettings.lists, keptSettings.saves]).toEqual([1, []]);
    state.themes.select("fog");
    state.fontSizes.select("small");
    state.display.change("metadata", "on");
    state.notifier.disable();
    writeStored(state.SIDEBAR_KEY, "false");
    writeStored("shore.device-address", "box:7340");
    await Bun.sleep(5);
    expect(keptSettings.values).toEqual({ "shore.theme": "fog", "shore.font-size": "small", "shore.view.v1.metadata": "on", "shore.notify": "false", "shore.sidebar": "false" });
    socket.receive({ type: "stream_chunk", rid: "r_1", text: "hi", content_type: "text" });
    await Bun.sleep(5);
    expect(keptSettings.lists, "replies arriving don't ask again").toBe(1);
  });

  test("coming back to the page picks up what another device changed, but keeps this browser's own choices", async () => {
    const state = await load();
    await connected(state);
    const { writeStored } = await import("../../src/browser/stored.ts");
    const here = { [state.SIDEBAR_KEY]: "false", "shore.sidebar-width": "320", "shore.settings-page": "usage" };
    for (const [key, value] of Object.entries(here)) writeStored(key, value);
    state.notifier.disable();
    await Bun.sleep(5);
    Object.assign(keptSettings.values, { "shore.theme": "fog", "shore.notify": "true", [state.SIDEBAR_KEY]: "true", "shore.sidebar-width": "400", "shore.settings-page": "models" });
    dispatchEvent(new Event("focus"));
    await Bun.sleep(5);
    expect([keptSettings.lists, state.themes.getSnapshot(), state.notifier.getSnapshot().enabled]).toEqual([2, "fog", false]);
    expect(Object.fromEntries(Object.keys(here).map((key) => [key, localStorage.getItem(key)]))).toEqual(here);
    state.workspace.connection.stop();
    dispatchEvent(new Event("focus"));
    await Bun.sleep(5);
    expect(keptSettings.lists, "a page that isn't connected doesn't ask").toBe(2);
  });

  test("a daemon that can't be asked leaves the page working with what this browser has", async () => {
    localStorage.setItem("shore.theme", "fog");
    const state = await load();
    await connected(state);
    const failures: unknown[] = [];
    const heard = (event: PromiseRejectionEvent | { reason: unknown }) => { failures.push(event.reason); };
    process.on("unhandledRejection", heard as never);
    restores.push(() => { process.off("unhandledRejection", heard as never); });
    swap(globalThis, "fetch", async () => await Promise.resolve(new Response("", { status: 503 })));
    dispatchEvent(new Event("focus"));
    state.themes.select("default");
    await Bun.sleep(5);
    expect([state.themes.getSnapshot(), state.themes.error, failures]).toEqual(["default", "", []]);
  });
});

describe("pinned characters", () => {
  test("start from what was stored before the page loaded", async () => {
    localStorage.setItem("shore.characters.pinned", JSON.stringify(["ada", "bo"]));
    const { pinnedCharacters } = await load();
    expect(pinnedCharacters.names()).toEqual(["ada", "bo"]);
  });

  test("are toggled in the order pinned, stored, and told to subscribers until they leave", async () => {
    const { pinnedCharacters } = await load();
    let heard = 0;
    const leave = pinnedCharacters.subscribe(() => { heard += 1; });
    expect(pinnedCharacters.names()).toBeNull();
    pinnedCharacters.toggle("bo");
    pinnedCharacters.toggle("ada");
    expect([pinnedCharacters.names(), localStorage.getItem("shore.characters.pinned")]).toEqual([["bo", "ada"], JSON.stringify(["bo", "ada"])]);
    pinnedCharacters.toggle("bo");
    pinnedCharacters.toggle("ada");
    expect([pinnedCharacters.names(), localStorage.getItem("shore.characters.pinned")]).toEqual([null, "[]"]);
    expect(heard).toBe(4);
    pinnedCharacters.reload();
    expect(heard, "what it stored itself is not read again").toBe(4);
    leave();
    pinnedCharacters.toggle("cy");
    expect(heard).toBe(4);
  });

  test("are read again only when what is stored changed, keeping only names, and anything unreadable or empty counts as none", async () => {
    const { pinnedCharacters } = await load();
    let heard = 0;
    pinnedCharacters.subscribe(() => { heard += 1; });
    pinnedCharacters.reload();
    expect(heard).toBe(0);
    localStorage.setItem("shore.characters.pinned", JSON.stringify(["ada", 3, null, "bo"]));
    pinnedCharacters.reload();
    pinnedCharacters.reload();
    expect([pinnedCharacters.names(), heard]).toEqual([["ada", "bo"], 1]);
    for (const [raw, names] of [["not json", null], [JSON.stringify(["cy"]), ["cy"]], [JSON.stringify({ ada: true }), null], [JSON.stringify(["dee"]), ["dee"]], [JSON.stringify("ada"), null], [JSON.stringify(["eli"]), ["eli"]], ["[]", null]] as const) {
      localStorage.setItem("shore.characters.pinned", raw);
      pinnedCharacters.reload();
      expect(pinnedCharacters.names(), raw).toEqual(names);
    }
    expect(heard).toBe(8);
  });
});

describe("the app's hooks", () => {
  test("a conversation's busy flag follows its own requests", async () => {
    const state = await load();
    const socket = await connected(state);
    const hook = await renderHook(() => state.useConversationActive({ character: "ada", thread: "story" }), undefined);
    expect(hook.current()).toBe(false);
    let finished: Promise<unknown> = Promise.resolve();
    await acting(() => { finished = state.conversation.submit("message", { text: "hi", stream: true, images: [] }); });
    expect(hook.current()).toBe(true);
    const rid = socket.sent.at(-1)?.["rid"];
    await acting(async () => { socket.receive({ type: "request_finished", rid, outcome: "completed" }); await finished; });
    expect(hook.current()).toBe(false);
    await hook.unmount();
  });

  test("follow the workspace, its chrome, a chosen value and the settings stores", async () => {
    const state = await load();
    const hook = await renderHook(() => ({
      workspace: state.useWorkspace(), chrome: state.useChrome(), status: state.useWorkspaceValue((snapshot) => snapshot.status),
      theme: state.useTheme(), size: state.useFontSize(), notifications: state.useNotifications(), display: state.useDisplay(),
      active: state.useActiveRequests(), busy: state.useConversationActive({ character: "ada", thread: "story" }),
    }), undefined);
    expect(hook.current()).toMatchObject({ status: "idle", theme: "default", size: "default", notifications: { enabled: false }, busy: false });
    expect(hook.current().workspace).toBe(state.workspace.getSnapshot());
    expect(hook.current().display).toBe(state.display.getSnapshot().values);
    expect(hook.current().active).toBe(state.conversation.getSnapshot());
    const chrome = hook.current().chrome;
    await acting(() => { state.workspace.report("visible"); });
    expect(hook.current().chrome).not.toBe(chrome);
    expect(hook.current().chrome.error).toBe("visible");
    const steady = hook.current().chrome;
    await acting(() => { state.pinnedCharacters.toggle("bo"); });
    expect(hook.current().chrome, "an unrelated change keeps the same chrome").toBe(steady);
    await hook.unmount();
  });
});
