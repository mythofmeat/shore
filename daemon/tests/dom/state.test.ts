import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { connect, forgetKeptSettings, keptSettings, replace, type Answer } from "./daemon.ts";
import { acting, blockStorage, renderHook, useDom } from "./dom.ts";

useDom("http://shore.test:7340/workspace/ada/story");

type State = typeof import("../../src/browser/app/state.ts");

const restores: (() => void)[] = [];
const loaded: State[] = [];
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

  test("notifies about replies while connected, and closes the notifications when the page gets focus", async () => {
    const shown: { body: string; closed: number }[] = [];
    class Shown {
      static permission = "granted";
      static requestPermission = () => Promise.resolve("granted");
      onclick: (() => void) | null = null;
      closed = 0;
      body: string;
      constructor(_title: string, options: { body: string }) { this.body = options.body; shown.push(this); }
      close(): void { this.closed += 1; }
    }
    swap(globalThis, "isSecureContext", true);
    swap(globalThis, "Notification", Shown);
    const state = await load();
    const { NOTIFY_KEY } = await import("../../src/browser/notifications.ts");
    swap(document, "hasFocus", () => false);
    localStorage.setItem(NOTIFY_KEY, "true");
    dispatchEvent(new Event("storage"));
    const socket = await connected(state);
    expect(state.notifier.getSnapshot().enabled).toBe(true);
    socket.receive({ type: "new_message", revision: 2, character: "ada", thread: "story", msg_id: "m_1", role: "assistant", content: "hello", images: [], content_blocks: [], timestamp: "2026-11-10T00:00:00Z" });
    expect(shown.map((item) => [item.body, item.closed])).toEqual([["hello", 0]]);
    dispatchEvent(new Event("focus"));
    expect(shown.map((item) => item.closed)).toEqual([1]);
  });

  test("clicking a notification from another thread shows the chat and opens that thread, and one from another character opens it there", async () => {
    const opened: unknown[] = [];
    class Shown {
      static permission = "granted";
      static requestPermission = () => Promise.resolve("granted");
      onclick: (() => void) | null = null;
      constructor() { opened.push(this); }
      close(): void {}
    }
    swap(globalThis, "isSecureContext", true);
    swap(globalThis, "Notification", Shown);
    const state = await load();
    const { NOTIFY_KEY } = await import("../../src/browser/notifications.ts");
    const { navigate } = await import("../../src/browser/app/route.ts");
    swap(document, "hasFocus", () => false);
    localStorage.setItem(NOTIFY_KEY, "true");
    dispatchEvent(new Event("storage"));
    const socket = await connected(state);
    navigate({ view: "settings", page: "usage" });
    const asked = () => socket.sent.filter((request) => String(request["name"]).startsWith("switch_")).map((request) => [request["name"], request["args"]]);
    socket.receive({ type: "thread_unread", character: "ada", thread: "garden", unread: 1, reply: "the beans are up" });
    (opened.at(-1) as Shown | undefined)?.onclick?.();
    await acting(() => Bun.sleep(5));
    expect([asked(), location.hash]).toEqual([[["switch_thread", { name: "garden", resync: true }]], ""]);
    socket.receive({ type: "thread_unread", character: "bo", thread: "notes", unread: 1, reply: "hello from bo" });
    (opened.at(-1) as Shown | undefined)?.onclick?.();
    await acting(() => Bun.sleep(5));
    expect(asked().slice(1)).toEqual([["switch_character", { name: "bo", thread: "notes" }]]);
  });

  test("a message that was not saved comes back with a notice naming its character and any pictures left out", async () => {
    const state = await load();
    const { toasts } = await import("../../src/browser/ui/toast.tsx");
    const shown = spyOn(toasts, "show");
    restores.push(() => { shown.mockRestore(); });
    state.unsent.restored({ rid: "r_1", conversation: JSON.stringify(["ada", "story"]), tab: null, text: "hi", images: [], sent: 0 }, 0);
    state.unsent.restored({ rid: "r_2", conversation: "not json", tab: null, text: "hi", images: [], sent: 0 }, 2);
    expect(shown.mock.calls).toEqual([
      ["Your earlier message to ada wasn’t saved, so it’s back in its message box.", "error"],
      ["Your earlier message wasn’t saved, so it’s back in its message box. 2 images attached while it was sending didn’t fit and were removed.", "error"],
    ]);
  });

  test("another tab changing the stored settings is picked up", async () => {
    const state = await load();
    const { THEME_STORAGE_KEY } = await import("../../src/browser/theme.ts");
    const { FONT_SIZE_STORAGE_KEY } = await import("../../src/browser/font_size.ts");
    localStorage.setItem(THEME_STORAGE_KEY, "fog");
    localStorage.setItem(FONT_SIZE_STORAGE_KEY, "large");
    localStorage.setItem("shore.threads.open", JSON.stringify({ ada: ["archived"] }));
    localStorage.setItem("shore.threads.filter", JSON.stringify({ ada: { show: ["work"], hide: [] } }));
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
    expect([[...state.openGroups.of("ada")], state.threadFilters.of("ada")]).toEqual([["archived"], { show: ["work"], hide: [] }]);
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
  "shore.threads.open": JSON.stringify({ ada: ["archived"] }), "shore.characters.pinned": JSON.stringify(["bo"]),
  "shore.view.v1.timestamps": "off", "shore.view.v1.thinking": "off", "shore.view.v1.tools": "off",
  "shore.view.v1.images": "off", "shore.view.v1.metadata": "on", "shore.view.v1.usage": "always", "shore.view.v1.budget": "pace", "shore.view.v1.notes": "off",
};
const PER_BROWSER = { "shore.notify": "true", "shore.sidebar": "false", "shore.settings-page": "usage", "shore.threads.filter": JSON.stringify({ ada: { show: ["work"], hide: [] } }) };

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
    expect([state.streamReplies(), state.enterSends(), state.notifier.getSnapshot().enabled, [...state.openGroups.of("ada")], state.threadFilters.of("ada"), state.pinnedCharacters.names()]).toEqual([false, false, true, ["archived"], { show: ["work"], hide: [] }, ["bo"]]);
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
    state.openGroups.toggle("ada", "archived");
    state.threadFilters.choose("ada", { show: ["work"], hide: [] });
    state.notifier.disable();
    writeStored(state.SIDEBAR_KEY, "false");
    writeStored("shore.device-address", "box:7340");
    await Bun.sleep(5);
    expect(keptSettings.values).toEqual({ "shore.theme": "fog", "shore.font-size": "small", "shore.view.v1.metadata": "on", "shore.threads.open": JSON.stringify({ ada: ["archived"] }), "shore.threads.filter": JSON.stringify({ ada: { show: ["work"], hide: [] } }), "shore.notify": "false", "shore.sidebar": "false" });
    socket.receive({ type: "stream_chunk", rid: "r_1", text: "hi", content_type: "text" });
    await Bun.sleep(5);
    expect(keptSettings.lists, "replies arriving don't ask again").toBe(1);
  });

  test("coming back to the page picks up what another device changed, but keeps this browser's own notification choice", async () => {
    const state = await load();
    await connected(state);
    state.notifier.disable();
    await Bun.sleep(5);
    Object.assign(keptSettings.values, { "shore.theme": "fog", "shore.notify": "true" });
    dispatchEvent(new Event("focus"));
    await Bun.sleep(5);
    expect([keptSettings.lists, state.themes.getSnapshot(), state.notifier.getSnapshot().enabled]).toEqual([2, "fog", false]);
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

describe("open groups", () => {
  test("start from what was stored before the page loaded", async () => {
    localStorage.setItem("shore.threads.open", JSON.stringify({ ada: ["archived"] }));
    const { openGroups } = await load();
    expect([...openGroups.of("ada")]).toEqual(["archived"]);
  });

  test("are kept per character, toggled, stored, and told to subscribers until they leave", async () => {
    const { openGroups } = await load();
    let heard = 0;
    const leave = openGroups.subscribe(() => { heard += 1; });
    expect([...openGroups.of("ada")]).toEqual([]);
    expect(openGroups.of("ada")).toBe(openGroups.of("ada"));
    openGroups.toggle("ada", "archived");
    openGroups.toggle("ada", "chips");
    expect([...openGroups.of("ada")]).toEqual(["archived", "chips"]);
    openGroups.toggle("ada", "archived");
    expect([...openGroups.of("ada")]).toEqual(["chips"]);
    expect(JSON.parse(localStorage.getItem("shore.threads.open") ?? "null")).toEqual({ ada: ["chips"] });
    expect(heard).toBe(3);
    leave();
    openGroups.toggle("bo", "x");
    expect(heard).toBe(3);
    expect([...openGroups.of(null)]).toEqual([]);
  });

  test("are read again only when what is stored changed, and anything unreadable counts as none", async () => {
    const { openGroups } = await load();
    let heard = 0;
    openGroups.subscribe(() => { heard += 1; });
    openGroups.reload();
    expect(heard).toBe(0);
    localStorage.setItem("shore.threads.open", JSON.stringify({ ada: ["a"], "": ["none"], bo: "not a list" }));
    openGroups.reload();
    expect(heard).toBe(1);
    expect([[...openGroups.of("ada")], [...openGroups.of(null)], [...openGroups.of("bo")]]).toEqual([["a"], ["none"], []]);
    const kept = openGroups.of("ada");
    openGroups.reload();
    expect(openGroups.of("ada")).toBe(kept);
    for (const raw of ["not json", "5", "null"]) {
      localStorage.setItem("shore.threads.open", raw);
      openGroups.reload();
      expect([...openGroups.of("ada")], raw).toEqual([]);
    }
  });

  test("still toggle when storage refuses to keep them, cannot be read, or is blocked from the start", async () => {
    let written = 0;
    swap(globalThis, "localStorage", { getItem: () => null, setItem: () => { written += 1; throw new Error("quota"); } });
    const full = await load();
    full.openGroups.toggle("ada", "archived");
    expect([...full.openGroups.of("ada")]).toEqual(["archived"]);
    expect(written).toBe(1);
    restores.pop()?.();

    swap(globalThis, "localStorage", { getItem: () => { throw new Error("denied"); }, setItem: () => { written += 1; } });
    const unreadable = await load();
    unreadable.openGroups.toggle("ada", "archived");
    expect([...unreadable.openGroups.of("ada")]).toEqual(["archived"]);
    expect(written, "it kept them in memory instead").toBe(1);
    restores.pop()?.();

    restores.push(blockStorage());
    const blocked = await load();
    blocked.openGroups.toggle("ada", "archived");
    blocked.openGroups.reload();
    expect([...blocked.openGroups.of("ada")], "kept in memory across a reload").toEqual(["archived"]);
  });
});

describe("thread filters", () => {
  const work = { show: ["work"], hide: [] };
  const play = { show: [], hide: ["play"] };
  const none = { show: [], hide: [] };

  test("are chosen per character, stored, cleared by choosing none, and told to subscribers until they leave", async () => {
    localStorage.setItem("shore.threads.filter", JSON.stringify({ ada: { show: ["kept"], hide: ["out"] } }));
    const { threadFilters } = await load();
    let heard = 0;
    const leave = threadFilters.subscribe(() => { heard += 1; });
    expect([threadFilters.of("ada"), threadFilters.of("bo"), threadFilters.of(null)]).toEqual([{ show: ["kept"], hide: ["out"] }, none, none]);
    expect(threadFilters.of("ada"), "the same until it changes").toBe(threadFilters.of("ada"));
    threadFilters.choose("ada", work);
    threadFilters.choose("bo", play);
    expect([JSON.parse(localStorage.getItem("shore.threads.filter") ?? "null"), threadFilters.of("ada")]).toEqual([{ ada: work, bo: play }, work]);
    threadFilters.choose("ada", none);
    expect([threadFilters.of("ada"), threadFilters.of("bo"), JSON.parse(localStorage.getItem("shore.threads.filter") ?? "null"), heard]).toEqual([none, play, { bo: play }, 3]);
    leave();
    threadFilters.choose("bo", none);
    expect(heard).toBe(3);
  });

  test("are read again only when what is stored changed, and anything unreadable counts as none", async () => {
    const { threadFilters } = await load();
    let heard = 0;
    threadFilters.subscribe(() => { heard += 1; });
    threadFilters.reload();
    expect([heard, threadFilters.of("ada")]).toEqual([0, none]);
    localStorage.setItem("shore.threads.filter", JSON.stringify({ ada: { show: ["a", 5], hide: "b" }, "": { hide: ["c"] }, bo: "work", cy: { show: [5] }, dee: null }));
    threadFilters.reload();
    threadFilters.reload();
    expect([heard, threadFilters.of("ada"), threadFilters.of(null), threadFilters.of("bo"), threadFilters.of("cy"), threadFilters.of("dee"), threadFilters.of("eve")]).toEqual([1, { show: ["a"], hide: [] }, { show: [], hide: ["c"] }, none, none, none, none]);
    expect([threadFilters.of("constructor"), threadFilters.of("__proto__")], "only what was stored for the character").toEqual([none, none]);
    for (const raw of ["not json", "5", "null"]) {
      localStorage.setItem("shore.threads.filter", raw);
      threadFilters.reload();
      expect(threadFilters.of("ada"), raw).toEqual(none);
    }
  });

  test("still choose when storage refuses to keep them", async () => {
    swap(globalThis, "localStorage", { getItem: () => null, setItem: () => { throw new Error("quota"); } });
    const { threadFilters } = await load();
    threadFilters.choose("ada", work);
    expect(threadFilters.of("ada")).toEqual(work);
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
      active: state.useActiveRequests(), busy: state.useConversationActive({ character: "ada", thread: "story" }), groups: state.useOpenGroups("ada"), filter: state.useThreadFilter("ada"),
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
    await acting(() => { state.openGroups.toggle("ada", "archived"); state.threadFilters.choose("ada", { show: ["work"], hide: [] }); });
    expect([[...hook.current().groups], hook.current().filter]).toEqual([["archived"], { show: ["work"], hide: [] }]);
    expect(hook.current().chrome, "an unrelated change keeps the same chrome").toBe(steady);
    await hook.unmount();
  });
});
