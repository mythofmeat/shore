import { describe, expect, test } from "bun:test";

import type { WebPushTarget } from "../src/protocol/web.ts";
import { openShore, pushMessage, showPush, type WorkerScope, type WorkerWindow } from "../src/browser/push_worker.ts";
import { BrowserPush, pushTarget, type PushDaemon, type PushManagerLike, type PushPlatform, type PushSubscriptionLike } from "../src/browser/web_push.ts";

type Grant = "default" | "granted" | "denied";

const KEY = Buffer.from(Uint8Array.from({ length: 65 }, (_, i) => (i === 0 ? 4 : i))).toString("base64url");

function subscription(endpoint: string, unsubscribed: string[]): PushSubscriptionLike {
  return {
    endpoint,
    getKey: (name) => Uint8Array.from({ length: name === "auth" ? 16 : 65 }, (_, i) => (name === "auth" ? 250 - i : i === 0 ? 4 : 255 - i)).buffer,
    unsubscribe: async () => { unsubscribed.push(endpoint); return true; },
  };
}

function platform(options: { grant?: Grant; answer?: Grant; existing?: string } = {}) {
  let grant = options.grant ?? "granted";
  const asked: string[] = [];
  const unsubscribed: string[] = [];
  const keysUsed: Uint8Array[] = [];
  let current: PushSubscriptionLike | null = options.existing === undefined ? null : subscription(options.existing, unsubscribed);
  let registered = options.existing !== undefined;
  const manager: PushManagerLike = {
    getSubscription: async () => current,
    subscribe: async ({ applicationServerKey }) => {
      keysUsed.push(applicationServerKey);
      current = subscription("https://push.example/new", unsubscribed);
      return current;
    },
  };
  const api: PushPlatform = {
    registered: async () => (registered ? manager : undefined),
    register: async () => { asked.push("register"); registered = true; return manager; },
    permission: () => grant,
    requestPermission: async () => { asked.push("permission"); grant = options.answer ?? "granted"; return grant; },
  };
  return { api, asked, unsubscribed, keysUsed };
}

function daemon(failing = false) {
  const told: string[] = [];
  const subscribed: WebPushTarget[] = [];
  const api: PushDaemon = {
    pushKey: async () => { told.push("key"); return KEY; },
    subscribePush: async (target) => { if (failing) throw new Error("the daemon is gone"); told.push("subscribe"); subscribed.push(target); },
    unsubscribePush: async (endpoint) => { told.push(`unsubscribe ${endpoint}`); },
  };
  return { api, told, subscribed };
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
    expect(push.pushing()).toBe(true);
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

  test("the subscription's keys go to the daemon as unpadded base64url", () => {
    const target = pushTarget(subscription("https://push.example/x", []));
    expect(target.keys.auth).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(Buffer.from(target.keys.p256dh, "base64url")).toHaveLength(65);
    expect(() => pushTarget({ ...subscription("https://push.example/x", []), getKey: () => null })).toThrow("The browser’s push subscription has no keys");
  });
});

function worker(windows: WorkerWindow[]) {
  const shown: [string, unknown][] = [];
  const opened: string[] = [];
  const scope: WorkerScope = {
    registration: { showNotification: async (title, options) => { shown.push([title, options]); } },
    clients: { matchAll: async () => windows, openWindow: async (url) => { opened.push(url); return null; } },
  };
  return { scope, shown, opened };
}

describe("the service worker", () => {
  test("shows a push as a notification with Shore's icon, one per title, unless a Shore window has focus", async () => {
    const away = worker([{ focused: false }]);
    await showPush(away.scope, JSON.stringify({ title: "Shore - ada", body: "Good morning" }), "/assets/icon.png");
    expect(away.shown).toEqual([["Shore - ada", { body: "Good morning", icon: "/assets/icon.png", badge: "/assets/icon.png", tag: "Shore - ada", renotify: true }]]);

    const here = worker([{ focused: false }, { focused: true }]);
    await showPush(here.scope, JSON.stringify({ title: "Shore - ada", body: "Good morning" }), "/assets/icon.png");
    expect(here.shown).toEqual([]);
  });

  test("a push it can't read still shows something, so the browser never has to make up a notice of its own", () => {
    expect([pushMessage("not json"), pushMessage("null"), pushMessage('{"title":"","body":3}'), pushMessage('{"title":"T","body":"B"}')]).toEqual([
      { title: "Shore", body: "" }, { title: "Shore", body: "" }, { title: "Shore", body: "" }, { title: "T", body: "B" },
    ]);
  });

  test("a click on a notification brings an open Shore window forward, or opens one", async () => {
    let focused = 0;
    const open = worker([{ focused: false, focus: async () => { focused += 1; } }]);
    await openShore(open.scope);
    expect([focused, open.opened]).toEqual([1, []]);

    const none = worker([]);
    await openShore(none.scope);
    expect(none.opened).toEqual(["/workspace"]);
  });
});
