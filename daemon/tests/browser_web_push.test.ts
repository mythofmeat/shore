import { describe, expect, test } from "bun:test";

import type { WebPushTarget } from "../src/protocol/web.ts";
import { openPushed, pushMessage, showPush, type PushClick, type WorkerScope, type WorkerWindow } from "../src/browser/push_worker.ts";
import type { ConnectionUpdate } from "../src/browser/connection.ts";
import { BrowserPush, browserPushPlatform, pushTarget, type PushDaemon, type PushManagerLike, type PushPlatform, type PushScope, type PushSubscriptionLike } from "../src/browser/web_push.ts";

type Grant = "default" | "granted" | "denied";

const KEY = Buffer.from(Uint8Array.from({ length: 65 }, (_, i) => (i === 0 ? 4 : i))).toString("base64url");

function subscription(endpoint: string, unsubscribed: string[]): PushSubscriptionLike {
  return {
    endpoint,
    getKey: (name) => Uint8Array.from({ length: name === "auth" ? 16 : 65 }, (_, i) => (name === "auth" ? 250 - i : i === 0 ? 4 : 255 - i)).buffer,
    unsubscribe: async () => { unsubscribed.push(endpoint); return true; },
  };
}

function platform(options: { grant?: Grant; answer?: Grant; existing?: string; shown?: string[] } = {}) {
  let grant = options.grant ?? "granted";
  const asked: string[] = [];
  const unsubscribed: string[] = [];
  const keysUsed: Uint8Array[] = [];
  const visible: boolean[] = [];
  const closed: string[] = [];
  let current: PushSubscriptionLike | null = options.existing === undefined ? null : subscription(options.existing, unsubscribed);
  let registered = options.existing !== undefined;
  const manager: PushManagerLike = {
    getSubscription: async () => current,
    subscribe: async ({ userVisibleOnly, applicationServerKey }) => {
      keysUsed.push(applicationServerKey);
      visible.push(userVisibleOnly);
      current = subscription("https://push.example/new", unsubscribed);
      return current;
    },
  };
  const api: PushPlatform = {
    registered: async () => (registered ? manager : undefined),
    register: async () => { asked.push("register"); registered = true; return manager; },
    permission: () => grant,
    requestPermission: async () => { asked.push("permission"); grant = options.answer ?? "granted"; return grant; },
    shown: async () => (options.shown ?? []).map((tag) => ({ tag, close: () => { closed.push(tag); } })),
    clicked: () => {},
  };
  return { api, asked, unsubscribed, keysUsed, visible, closed };
}

function daemon(failing = false) {
  let refusing = failing;
  const told: string[] = [];
  const subscribed: WebPushTarget[] = [];
  const listeners: ((update: ConnectionUpdate) => void)[] = [];
  const api: PushDaemon & { status: string } = {
    status: "connecting",
    subscribe: (listener) => { listeners.push(listener); return () => {}; },
    pushKey: async () => { told.push("key"); return KEY; },
    subscribePush: async (target) => { if (refusing) throw new Error("the daemon is gone"); told.push("subscribe"); subscribed.push(target); },
    unsubscribePush: async (endpoint) => { told.push(`unsubscribe ${endpoint}`); },
  };
  const become = (status: string): void => {
    api.status = status;
    for (const listener of listeners) listener({ kind: "status", status, detail: "" } as unknown as ConnectionUpdate);
  };
  const frame = (): void => { for (const listener of listeners) listener({ kind: "frame" } as unknown as ConnectionUpdate); };
  return { api, told, subscribed, become, frame, fail: (on: boolean) => { refusing = on; } };
}

describe("pushes to this browser", () => {
  test("a browser without service workers, push or a secure page can't take them, and the switch does nothing", async () => {
    const shore = daemon();
    const push = new BrowserPush(null, shore.api);
    await push.load();
    await push.enable();
    expect(push.getSnapshot()).toEqual({ status: "unavailable", busy: false });
    expect(shore.told).toEqual([]);
  });

  test("on a page that loads, a subscription the browser already has is given to the daemon again, and none means off", async () => {
    const without = new BrowserPush(platform().api, daemon().api);
    await without.load();
    expect(without.getSnapshot()).toEqual({ status: "off", busy: false });

    const shore = daemon();
    const browser = platform({ existing: "https://push.example/old" });
    const push = new BrowserPush(browser.api, shore.api);
    await push.load();
    expect(push.getSnapshot()).toEqual({ status: "on", busy: false });
    expect(shore.subscribed.map((target) => target.endpoint)).toEqual(["https://push.example/old"]);
    expect(browser.asked, "loading never registers the worker or asks for permission").toEqual([]);

    const blocked = new BrowserPush(platform({ grant: "denied", existing: "https://push.example/old" }).api, daemon().api);
    expect(blocked.getSnapshot().status).toBe("blocked");
    await blocked.load();
    expect(blocked.getSnapshot().status).toBe("blocked");
  });

  test("turning them on asks for permission if the browser hasn't decided, subscribes with the daemon's key in place of any older subscription, and gives the daemon the result", async () => {
    const shore = daemon();
    const browser = platform({ grant: "default", existing: "https://push.example/old" });
    const push = new BrowserPush(browser.api, shore.api);
    const seen: boolean[] = [];
    push.subscribe(() => { seen.push(push.getSnapshot().busy); });

    await push.enable();

    expect(browser.asked).toEqual(["permission", "register"]);
    expect(browser.unsubscribed).toEqual(["https://push.example/old"]);
    expect(Buffer.from(browser.keysUsed[0] ?? []).toString("base64url")).toBe(KEY);
    expect(shore.told).toEqual(["key", "subscribe"]);
    expect(shore.subscribed).toEqual([pushTarget(subscription("https://push.example/new", []))]);
    expect(push.getSnapshot()).toEqual({ status: "on", busy: false });
    expect(seen).toEqual([true, false]);
    expect(browser.visible, "every push it takes will be shown").toEqual([true]);
  });

  test("the page gives the daemon its subscription the first time the connection is ready, and again after a try that failed", async () => {
    const shore = daemon(true);
    const push = new BrowserPush(platform({ existing: "https://push.example/old" }).api, shore.api);
    const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
    shore.become("ready");
    await settle();
    expect(push.getSnapshot().status, "the try failed, so it is still off").toBe("off");
    shore.fail(false);
    shore.frame();
    shore.become("reconnecting");
    await settle();
    expect(shore.subscribed, "nothing tries again until the connection is ready").toEqual([]);
    shore.become("ready");
    await settle();
    shore.become("ready");
    await settle();
    expect(shore.subscribed.map((target) => target.endpoint)).toEqual(["https://push.example/old"]);
    expect(push.getSnapshot()).toEqual({ status: "on", busy: false });
  });

  test("turning them off with nothing subscribed only says off, and a listener that left hears nothing more", async () => {
    const shore = daemon();
    const push = new BrowserPush(platform().api, shore.api);
    let heard = 0;
    const leave = push.subscribe(() => { heard += 1; });
    await push.disable();
    leave();
    await push.disable();
    expect([heard, shore.told, push.getSnapshot()]).toEqual([2, [], { status: "off", busy: false }]);
  });

  test("a browser that says no to notifications gets no subscription, and is shown as blocked or still off", async () => {
    for (const [answer, status] of [["denied", "blocked"], ["default", "off"]] as const) {
      const shore = daemon();
      const browser = platform({ grant: "default", answer });
      const push = new BrowserPush(browser.api, shore.api);
      await push.enable();
      expect(push.getSnapshot(), answer).toEqual({ status, busy: false });
      expect([browser.asked, shore.told], answer).toEqual([["permission"], []]);
    }
  });

  test("turning them off tells the daemon first and then drops the browser's subscription", async () => {
    const shore = daemon();
    const browser = platform({ existing: "https://push.example/old" });
    const push = new BrowserPush(browser.api, shore.api);
    await push.load();
    await push.disable();
    expect(shore.told).toEqual(["subscribe", "unsubscribe https://push.example/old"]);
    expect(browser.unsubscribed).toEqual(["https://push.example/old"]);
    expect(push.getSnapshot()).toEqual({ status: "off", busy: false });
  });

  test("a daemon that can't take the subscription leaves the switch where it was, no longer busy, and says why", async () => {
    const push = new BrowserPush(platform().api, daemon(true).api);
    let said = "";
    await push.enable().catch((error: unknown) => { said = String(error); });
    expect(said).toBe("Error: the daemon is gone");
    expect(push.getSnapshot()).toEqual({ status: "off", busy: false });
  });

  test("a push goes once what it is about was seen, and the others stay", async () => {
    const browser = platform({ shown: ["/workspace/ada/garden", "/workspace/ada/roof", "Shore usage warning"] });
    await new BrowserPush(browser.api, daemon().api).close((tag) => tag === "/workspace/ada/roof");
    expect(browser.closed).toEqual(["/workspace/ada/roof"]);
    await new BrowserPush(null, daemon().api).close(() => true);
  });

  test("the subscription's keys go to the daemon as unpadded base64url", () => {
    const target = pushTarget(subscription("https://push.example/x", []));
    expect(target.keys.auth).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(Buffer.from(target.keys.p256dh, "base64url")).toHaveLength(65);
    expect(() => pushTarget({ ...subscription("https://push.example/x", []), getKey: () => null })).toThrow("Browser push subscription is missing encryption keys");
  });
});

function worker(windows: WorkerWindow[], uncontrolled: WorkerWindow[] = []) {
  const shown: [string, unknown][] = [];
  const opened: string[] = [];
  const scope: WorkerScope = {
    registration: { showNotification: async (title, options) => { shown.push([title, options]); } },
    clients: { matchAll: async ({ includeUncontrolled }) => (includeUncontrolled ? [...windows, ...uncontrolled] : windows), openWindow: async (url) => { opened.push(url); return null; } },
  };
  return { scope, shown, opened };
}

function shoreWindow(url: string) {
  const steps: (PushClick | "focus")[] = [];
  const client: WorkerWindow = { url, focus: async () => { steps.push("focus"); }, postMessage: (click) => { steps.push(click); } };
  return { client, steps };
}

const ROOF = "https://shore.example/workspace/ada/roof";
const ROOF_TAG = "/workspace/ada/roof";

describe("the service worker", () => {
  test("shows every push as a notification with Shore's icon, in place of the one before it about the same, also while Shore is open", async () => {
    const { scope, shown } = worker([shoreWindow("https://shore.example/workspace/ada/garden").client]);
    await showPush(scope, JSON.stringify({ web_push: 8030, notification: { title: "Roof · ada", body: "Good morning", navigate: ROOF, tag: ROOF_TAG } }), "/assets/icon.png");
    expect(shown).toEqual([["Roof · ada", { body: "Good morning", icon: "/assets/icon.png", badge: "/assets/icon.png", tag: ROOF_TAG, renotify: true, data: ROOF }]]);
  });

  test("a push it can't read still shows something, so the browser never has to make up a notice of its own", () => {
    for (const text of ["not json", "null", "{}", '{"notification":null}', '{"notification":{"title":"","body":3,"navigate":4,"tag":5}}', '{"notification":{"tag":""}}']) {
      expect(pushMessage(text), text).toEqual({ title: "Shore", body: "", navigate: "/workspace", tag: "/workspace" });
    }
    expect(pushMessage(JSON.stringify({ notification: { title: "T", body: "B", navigate: ROOF } }))).toEqual({ title: "T", body: "B", navigate: ROOF, tag: ROOF });
    expect(pushMessage(JSON.stringify({ notification: { title: "T", body: "B", navigate: ROOF, tag: ROOF_TAG } })).tag).toBe(ROOF_TAG);
  });

  test("a click on a push tells an open Shore window what to open and brings it forward, or opens a new window there", async () => {
    const picture = shoreWindow("https://shore.example/api/pictures/cat.png");
    const shore = shoreWindow("https://shore.example/workspace/ada/garden");
    const open = worker([picture.client], [shore.client]);
    await openPushed(open.scope, ROOF);
    expect([shore.steps, open.opened], "a window opened before the worker took over counts too").toEqual([[{ open: ROOF }, "focus"], []]);

    const none = worker([picture.client]);
    await openPushed(none.scope, ROOF);
    expect([none.opened, picture.steps], "a picture in its own tab isn't Shore").toEqual([[ROOF], []]);
  });
});

describe("the browser's own push support", () => {
  function scope(overrides: Partial<Record<keyof PushScope, unknown>> = {}) {
    const calls: string[] = [];
    const heard: ((event: { data: PushClick }) => void)[] = [];
    const manager = { getSubscription: async () => null, subscribe: async () => { throw new Error("unused"); } };
    const registration = { pushManager: manager, getNotifications: async () => [{ tag: ROOF_TAG, close: () => { calls.push("close"); } }] };
    const full: PushScope = {
      isSecureContext: true,
      PushManager: class {},
      Notification: { permission: "default", requestPermission: async () => { calls.push("asked"); return "granted"; } },
      navigator: { serviceWorker: {
        ready: Promise.resolve(registration),
        getRegistration: async (path: string) => { calls.push(`registration ${path}`); return path === "/" && calls.includes("register /sw.js") ? registration : undefined; },
        register: async (url: string) => { calls.push(`register ${url}`); return null; },
        addEventListener: (type, listener) => { calls.push(`listen for ${type}`); heard.push(listener); },
      } },
    };
    return { scope: { ...full, ...overrides } as PushScope, calls, heard, manager };
  }

  test("is there only on a secure page with service workers, PushManager and notifications", () => {
    expect(browserPushPlatform(scope().scope)).not.toBeNull();
    for (const missing of [{ isSecureContext: false }, { isSecureContext: undefined }, { navigator: {} }, { navigator: undefined }, { PushManager: undefined }, { Notification: undefined }]) {
      expect(browserPushPlatform(scope(missing).scope), JSON.stringify(missing)).toBeNull();
    }
    expect(browserPushPlatform({})).toBeNull();
  });

  test("finds the worker only once it is registered at /sw.js, and passes the browser's permission through", async () => {
    const { scope: page, calls, manager } = scope();
    const api = browserPushPlatform(page);
    expect(await api?.registered()).toBeUndefined();
    expect(await api?.register()).toBe(manager);
    expect(await api?.registered()).toBe(manager);
    expect([api?.permission(), await api?.requestPermission()]).toEqual(["default", "granted"]);
    expect(calls).toEqual(["registration /", "register /sw.js", "registration /", "asked"]);
  });

  test("has the pushes that are showing from the worker, and none before it is registered", async () => {
    const { scope: page, calls } = scope();
    const api = browserPushPlatform(page);
    expect(await api?.shown()).toEqual([]);
    await api?.register();
    for (const shown of await api?.shown() ?? []) shown.close();
    expect(calls).toEqual(["registration /", "register /sw.js", "registration /", "close"]);
  });

  test("passes on what a click on a push should open", () => {
    const { scope: page, calls, heard } = scope();
    const opened: string[] = [];
    browserPushPlatform(page)?.clicked((url) => { opened.push(url); });
    for (const listener of heard) listener({ data: { open: ROOF } });
    expect([calls, opened]).toEqual([["listen for message"], [ROOF]]);
  });
});
