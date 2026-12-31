import { describe, expect, test } from "bun:test";

import type { ConnectionUpdate } from "../src/browser/connection.ts";
import { NOTIFY_KEY, Notifier, seenIn, type NotificationApi } from "../src/browser/notifications.ts";
import type { WebNotification } from "../src/protocol/web.ts";

interface Shown { title: string; options: { body: string; tag: string; renotify: boolean; icon?: string; image?: string }; closed: number; onclick: (() => void) | null; close(): void }

function notifications(permission: "default" | "granted" | "denied" = "granted", answer: "default" | "granted" | "denied" = "granted") {
  const shown: Shown[] = [];
  let requests = 0;
  let failing = false;
  const api = class {
    static permission: "default" | "granted" | "denied" = permission;
    static async requestPermission(): Promise<"default" | "granted" | "denied"> { requests += 1; api.permission = answer; return answer; }
    onclick: (() => void) | null = null;
    closed = 0;
    constructor(readonly title: string, readonly options: Shown["options"]) {
      if (failing) throw new Error("the browser refused");
      shown.push(this);
    }
    close(): void { this.closed += 1; }
  };
  return { api: api as unknown as NotificationApi, shown, requests: () => requests, fail: () => { failing = true; }, setPermission: (value: typeof permission) => { api.permission = value; } };
}

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  let broken = false;
  return {
    values,
    break: () => { broken = true; },
    getItem: (key: string) => { if (broken) throw new Error("quota"); return values.get(key) ?? null; },
    setItem: (key: string, value: string) => { if (broken) throw new Error("quota"); values.set(key, value); },
  };
}

const GARDEN = "/workspace/ada/garden";
const ROOF = "/workspace/ada/roof";
const USAGE: WebNotification = { type: "notification", title: "Shore usage warning", body: "90% used", path: "/workspace", tag: "Shore usage warning" };

function about(path: string, body = "news from there"): WebNotification {
  return { type: "notification", title: "Garden · ada", body, path, tag: path };
}

function turnedOn(browser: ReturnType<typeof notifications>, options: ConstructorParameters<typeof Notifier>[0] = {}): Notifier {
  return new Notifier({ storage: storage({ [NOTIFY_KEY]: "true" }), api: browser.api, focusWindow: () => {}, ...options });
}

describe("turning notifications on and off", () => {
  test("the setting is read from storage, and permission is asked for only when the browser has not decided", async () => {
    const saved = storage({ [NOTIFY_KEY]: "true" });
    const browser = notifications("default", "granted");
    const notifier = new Notifier({ storage: saved, api: browser.api });
    expect(notifier.getSnapshot()).toEqual({ enabled: true, permission: "default" });
    await notifier.enable();
    expect(saved.values.get(NOTIFY_KEY)).toBe("true");
    expect(browser.requests()).toBe(1);
    expect(notifier.getSnapshot().permission).toBe("granted");
    await notifier.enable();
    expect(browser.requests(), "already decided").toBe(1);
    notifier.disable();
    expect(saved.values.get(NOTIFY_KEY)).toBe("false");
    expect(notifier.getSnapshot().enabled).toBe(false);
    expect(new Notifier({ storage: storage({ [NOTIFY_KEY]: "yes" }), api: null }).getSnapshot()).toEqual({ enabled: false, permission: "unavailable" });
    expect(new Notifier({ api: null }).getSnapshot().enabled).toBe(false);
    expect(new Notifier().getSnapshot().permission, "no secure browser context here").toBe("unavailable");
  });

  test("a setting the browser cannot save still applies for now and says it will not last", async () => {
    const saved = storage();
    saved.break();
    const notifier = new Notifier({ storage: saved, api: notifications().api });
    expect(notifier.getSnapshot().enabled, "unreadable storage reads as off").toBe(false);
    expect(await notifier.enable().then(() => "", (error: unknown) => String(error))).toContain("will reset on reload");
    expect(notifier.getSnapshot().enabled).toBe(true);
    expect(() => notifier.disable()).toThrow("will reset on reload");
    expect(notifier.getSnapshot().enabled).toBe(false);
    const browser = notifications("default", "denied");
    const asked = new Notifier({ storage: null, api: browser.api });
    await asked.enable();
    expect(asked.getSnapshot()).toEqual({ enabled: true, permission: "denied" });
  });

  test("a reload follows the stored setting and the browser's permission, dropping what is shown when it was turned off elsewhere", () => {
    const saved = storage({ [NOTIFY_KEY]: "true" });
    const browser = notifications();
    const notifier = new Notifier({ storage: saved, api: browser.api });
    notifier.show(about(GARDEN));
    browser.setPermission("denied");
    notifier.reload();
    expect(notifier.getSnapshot()).toEqual({ enabled: true, permission: "denied" });
    expect(browser.shown.map((item) => item.closed)).toEqual([0]);
    saved.values.set(NOTIFY_KEY, "false");
    notifier.reload();
    expect(notifier.getSnapshot()).toEqual({ enabled: false, permission: "denied" });
    expect(browser.shown.map((item) => item.closed)).toEqual([1]);
  });

  test("listeners hear each change once, and only real changes", () => {
    const notifier = new Notifier({ storage: storage(), api: notifications().api });
    let heard = 0;
    const stop = notifier.subscribe(() => { heard += 1; });
    notifier.disable();
    expect(heard, "already off").toBe(0);
    notifier.reload();
    expect(heard, "nothing changed").toBe(0);
    void notifier.enable();
    expect(heard).toBe(1);
    stop();
    notifier.disable();
    expect(heard).toBe(1);
  });
});

describe("a notification from the daemon", () => {
  test("is shown as it was sent, with its picture, in place of the one before it about the same", () => {
    const browser = notifications();
    const notifier = turnedOn(browser);
    notifier.show(about(GARDEN, "the beans are up"));
    notifier.show({ ...about(ROOF), picture: "/api/pictures/leak.png" });
    notifier.show(USAGE);
    expect(browser.shown.map((item) => [item.title, item.options])).toEqual([
      ["Garden · ada", { body: "the beans are up", tag: GARDEN, renotify: true }],
      ["Garden · ada", { body: "news from there", tag: ROOF, renotify: true, icon: "/api/pictures/leak.png", image: "/api/pictures/leak.png" }],
      ["Shore usage warning", { body: "90% used", tag: "Shore usage warning", renotify: true }],
    ]);
  });

  test("isn't shown when notifications are off here, not allowed or refused by the browser", () => {
    const off = notifications();
    const notifier = turnedOn(off);
    notifier.disable();
    notifier.show(about(GARDEN));
    const denied = notifications("denied");
    turnedOn(denied).show(about(GARDEN));
    const refusing = notifications();
    refusing.fail();
    turnedOn(refusing).show(about(GARDEN));
    expect([off.shown, denied.shown, refusing.shown]).toEqual([[], [], []]);
    expect(() => { turnedOn(off, { api: null }).show(about(GARDEN)); }).not.toThrow();
  });

  test("brings the page forward when clicked, opens the thread it is about if it is about one, and is gone", () => {
    const browser = notifications();
    const opened: [string, string][] = [];
    let forward = 0;
    const notifier = turnedOn(browser, { focusWindow: () => { forward += 1; }, open: (character, thread) => { opened.push([character, thread]); } });
    notifier.show({ ...about("/workspace/a%20b/roof%2F2"), tag: "Roof · a b" });
    notifier.show(USAGE);
    for (const shown of browser.shown) shown.onclick?.();
    expect([opened, forward, browser.shown.map((item) => item.closed)]).toEqual([[["a b", "roof/2"]], 2, [1, 1]]);
    notifier.disable();
    expect(browser.shown.map((item) => item.closed), "a clicked one is forgotten").toEqual([1, 1]);
    const nowhere = notifications();
    turnedOn(nowhere).show(about(GARDEN));
    expect(() => { nowhere.shown[0]?.onclick?.(); }, "with nowhere to open, a click still closes it").not.toThrow();
    expect(nowhere.shown[0]?.closed).toBe(1);
  });

  test("that is older leaves the newer one about the same to be closed", () => {
    const browser = notifications();
    const notifier = turnedOn(browser);
    notifier.show(about(GARDEN, "first"));
    notifier.show(about(GARDEN, "second"));
    browser.shown[0]?.onclick?.();
    notifier.close();
    expect(browser.shown.map((item) => item.closed)).toEqual([1, 1]);
  });

  test("goes once what it is about was seen, and any goes when notifications are turned off", () => {
    const browser = notifications();
    const notifier = turnedOn(browser);
    for (const path of [GARDEN, ROOF]) notifier.show(about(path));
    notifier.show(USAGE);
    notifier.close((tag) => tag === GARDEN);
    expect(browser.shown.map((item) => item.closed)).toEqual([1, 0, 0]);
    notifier.disable();
    expect(browser.shown.map((item) => item.closed)).toEqual([1, 1, 1]);
  });

  test("uses the page's own window and notifications by default, the latter only in a secure page", () => {
    const browser = notifications();
    const scope = globalThis as unknown as Record<string, unknown>;
    let focused = 0;
    Object.assign(scope, { focus: () => { focused += 1; }, isSecureContext: true, Notification: browser.api });
    try {
      const notifier = new Notifier({ storage: storage({ [NOTIFY_KEY]: "true" }) });
      expect(notifier.getSnapshot().permission).toBe("granted");
      notifier.show(about(GARDEN, "while away"));
      expect(browser.shown.map((item) => item.options.body)).toEqual(["while away"]);
      browser.shown.at(-1)?.onclick?.();
      expect(focused).toBe(1);
      scope["isSecureContext"] = false;
      expect(new Notifier().getSnapshot().permission).toBe("unavailable");
      scope["isSecureContext"] = true;
      scope["Notification"] = undefined;
      expect(new Notifier().getSnapshot().permission).toBe("unavailable");
    } finally {
      for (const key of ["focus", "isSecureContext", "Notification"]) Reflect.deleteProperty(scope, key);
    }
  });
});

describe("what the user has seen", () => {
  const frame = (message: Record<string, unknown>) => ({ kind: "frame", message }) as unknown as ConnectionUpdate;
  const unread = (thread: string, count: number) => frame({ type: "thread_unread", character: "ada", thread, unread: count });
  const listed = (data: unknown, name = "all_threads") => frame({ type: "command_output", name, success: true, data });
  const thread = (id: string, count?: number) => ({ id, created_at: "2026-12-26T00:00:00Z", current: false, ...(count === undefined ? {} : { unread: count }) });
  const seen = (update: ConnectionUpdate) => {
    const has = seenIn(update);
    return has === undefined ? undefined : [GARDEN, ROOF, "/workspace/b%20o/main", USAGE.tag].filter(has);
  };

  test("is a thread that is said to have nothing unread any more", () => {
    expect(seen(unread("garden", 0))).toEqual([GARDEN]);
    expect(seen(unread("garden", 1))).toBeUndefined();
  });

  test("is every thread that the list of all of them doesn't give as unread, also one that is no longer there, and never what isn't about a thread", () => {
    expect(seen(listed({ characters: [{ character: "ada", threads: [thread("garden", 2), thread("roof", 0)] }, { character: "b o", threads: [thread("main")] }] }))).toEqual([ROOF, "/workspace/b%20o/main"]);
    expect(seen(listed({ characters: [{ character: "ada", threads: [] }, { character: "b o", threads: [thread("main", 1)] }] }))).toEqual([GARDEN, ROOF]);
  });

  test("can't be told from anything else", () => {
    const list = { characters: [] };
    expect([seen(listed(list, "list_threads")), seen(listed({ characters: 5 })), seen(frame({ type: "ping" })), seen({ kind: "status", status: "ready", detail: "" })]).toEqual([undefined, undefined, undefined, undefined]);
  });
});
