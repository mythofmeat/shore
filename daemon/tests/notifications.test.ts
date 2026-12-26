import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";

import { defaultNotificationsConfig, type NotificationsConfig } from "../src/config/app.ts";
import { shoreLog } from "../src/log.ts";
import { NotificationService, realSink, truncateSummary, type Browsers, type NotificationSink, type NotifiedThreads } from "../src/notifications.ts";
import type { ThreadPlace } from "../src/util/thread_address.ts";

const GARDEN = { character: "ada", thread: "garden" };
const ROOF = { character: "ada", thread: "roof" };

class Threads implements NotifiedThreads {
  readonly #came = new Map<string, number>();
  readonly #read = new Map<string, number>();
  label = "Garden";
  name({ thread }: ThreadPlace): string { return thread === "garden" ? this.label : thread; }
  latest({ thread }: ThreadPlace): number { return this.#came.get(thread) ?? 0; }
  unreadSince({ thread }: ThreadPlace, at: number): boolean { return at > (this.#read.get(thread) ?? 0); }
  something({ thread }: ThreadPlace): void { this.#came.set(thread, (this.#came.get(thread) ?? 0) + 1); }
  read(place: ThreadPlace): void { this.#read.set(place.thread, this.latest(place)); }
}

function service(settings?: Partial<NotificationsConfig>, browsers?: Browsers) {
  const sent: unknown[][] = [];
  const sink: NotificationSink = {
    notifySend: async (...args) => { sent.push(["notify_send", ...args]); },
    command: async (...args) => { sent.push(["command", ...args]); },
  };
  const threads = new Threads();
  const notifier = new NotificationService({ settings: () => ({ ...defaultNotificationsConfig(), ...settings ?? { via: "notify_send" } }), threads, sink, browsers });
  const comes = (place: ThreadPlace, body: string, picture?: string) => {
    threads.something(place);
    notifier.notifyUnread(["message_complete"], { ...place, body, picture });
  };
  return { notifier, threads, sent, comes };
}

async function passes(ms: number): Promise<void> {
  jest.advanceTimersByTime(ms);
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

test("a new install delivers nothing, and turning delivery on sends the events that are selected", async () => {
  const everything = async (settings: Partial<NotificationsConfig>) => {
    const { notifier, threads, sent } = service(settings);
    threads.something(GARDEN);
    notifier.notifyUnread(["message_complete"], { ...GARDEN, body: "a reply" });
    notifier.notifyUnread(["message_complete", "error"], { ...GARDEN, body: "a failed reply" });
    notifier.notifyUnread(["autonomous_message"], { ...GARDEN, body: "written in a wake" });
    notifier.notifyOf("error", { ...GARDEN, body: "a failed wake" });
    notifier.notify("ada", "usage_warning", "Shore usage warning", "a usage warning");
    const waiting = jest.getTimerCount();
    await passes(5_000);
    return { waiting, sent: sent.map((call) => String(call[2])).sort() };
  };
  expect(await everything({})).toEqual({ waiting: 0, sent: [] });
  expect((await everything({ via: "notify_send" })).sent).toEqual(["a failed reply", "a reply", "written in a wake"]);
  expect((await everything({ via: "notify_send", events: ["error"] })).sent).toEqual(["a failed reply", "a failed wake"]);
  expect((await everything({ via: "notify_send", events: ["usage_warning"] })).sent).toEqual(["a usage warning"]);
  expect((await everything({ via: "notify_send", events: ["autonomous_message"] })).sent).toEqual(["written in a wake"]);
});

test("what is still unread 5 seconds after it came is notified of under the name its thread has by then, and what was read isn't", async () => {
  const { threads, sent, comes } = service();
  comes(GARDEN, "the beans are up", "/p/beans.png");
  comes(ROOF, "it leaks");
  await passes(4_999);
  expect(sent).toEqual([]);
  threads.label = "Beans";
  threads.read(ROOF);
  await passes(1);
  expect(sent).toEqual([["notify_send", "Beans · ada", "the beans are up", "/p/beans.png"]]);
  await passes(600_000);
  expect(sent).toHaveLength(1);
});

test("a thread that a page has in front gets a minute to be read, and any other only the 5 seconds", async () => {
  const asked: ThreadPlace[] = [];
  const { threads, sent, comes } = service({ via: "notify_send" }, {
    inFront: async (place) => { asked.push(place); return place.thread === "garden"; },
    show: async () => {},
  });
  comes(GARDEN, "read in the end");
  comes(ROOF, "nobody is there");
  await passes(4_999);
  expect(asked).toEqual([]);
  await passes(1);
  expect(asked).toEqual([GARDEN, ROOF]);
  expect(sent.map((call) => call[2])).toEqual(["nobody is there"]);
  await passes(54_999);
  threads.read(GARDEN);
  await passes(1);
  expect([sent.length, jest.getTimerCount()]).toEqual([1, 0]);

  comes(GARDEN, "never read");
  await passes(5_000);
  await passes(54_999);
  expect(sent).toHaveLength(1);
  await passes(1);
  expect(sent.map((call) => call[2])).toEqual(["nobody is there", "never read"]);
  expect(asked).toHaveLength(3);

  comes(GARDEN, "read in time");
  threads.read(GARDEN);
  await passes(5_000);
  expect([asked.length, jest.getTimerCount()], "no page is asked about what was read").toEqual([3, 0]);
});

test("a browser is shown the same whatever the delivery is set to, with the thread it is about, and only what waited to be read counts as unread", async () => {
  const shown: unknown[] = [];
  const browsers: Browsers = { inFront: async () => false, show: async (notice) => { shown.push(notice); } };
  for (const via of ["off", "command"] as const) {
    const { notifier, sent, comes } = service({ via, command: ["say", "{title}"], events: ["message_complete", "error", "usage_warning"] }, browsers);
    comes(GARDEN, "hello", "/p/cat.png");
    notifier.notifyOf("error", { ...GARDEN, body: "it broke" });
    notifier.notify("ada", "usage_warning", "Shore usage warning", "90% used");
    await passes(5_000);
    expect(shown.splice(0)).toEqual([
      { title: "Garden · ada", body: "it broke", about: GARDEN, picture: undefined },
      { title: "Shore usage warning", body: "90% used" },
      { title: "Garden · ada", body: "hello", about: GARDEN, unread: true, picture: "/p/cat.png" },
    ]);
    expect(sent).toEqual(via === "off" ? [] : [
      ["command", ["say", "{title}"], "Garden · ada", "it broke"],
      ["command", ["say", "{title}"], "Shore usage warning", "90% used"],
      ["command", ["say", "{title}"], "Garden · ada", "hello"],
    ]);
  }
});

test("a daemon that is stopping sends at once what is still unread, whoever has it in front, and waits until it is sent", async () => {
  const sending = Promise.withResolvers<void>();
  const asked: ThreadPlace[] = [];
  const shown: string[] = [];
  const { notifier, threads, comes } = service({}, {
    inFront: async (place) => { asked.push(place); return true; },
    show: async ({ body }) => { shown.push(body); await sending.promise; },
  });
  comes(GARDEN, "in front");
  await passes(5_000);
  comes(ROOF, "read just now");
  threads.read(ROOF);
  comes(ROOF, "just came");
  expect([shown, asked]).toEqual([[], [GARDEN]]);
  let settled = false;
  const settling = notifier.settle().then(() => { settled = true; });
  await passes(0);
  expect([shown.sort(), asked.length, settled, jest.getTimerCount()]).toEqual([["in front", "just came"], 1, false, 0]);
  comes(GARDEN, "written while it stops");
  await passes(0);
  expect(shown).toContain("written while it stops");
  sending.resolve();
  await settling;
  expect(settled).toBe(true);
});

test("a daemon that is stopping waits for the only notification there is too", async () => {
  const sending = Promise.withResolvers<void>();
  const { notifier, comes } = service({}, { inFront: async () => false, show: async () => { await sending.promise; } });
  comes(GARDEN, "just came");
  let settled = false;
  const settling = notifier.settle().then(() => { settled = true; });
  await passes(0);
  expect(settled).toBe(false);
  sending.resolve();
  await settling;
});

test("a daemon that has stopped sends nothing more", async () => {
  const { notifier, sent, comes } = service();
  comes(GARDEN, "too late");
  notifier.close();
  expect(jest.getTimerCount()).toBe(0);
  await passes(60_000);
  expect(sent).toEqual([]);
});

test("command delivery runs the configured command", () => {
  const { notifier, sent } = service({ via: "command", command: ["say", "{title}"], events: ["usage_warning"] });
  notifier.notify("ada", "usage_warning", "Ada", "hello");
  expect(sent).toEqual([["command", ["say", "{title}"], "Ada", "hello"]]);
});

test("a delivery that fails is logged with its reason, and nothing is thrown at what it is about", async () => {
  const threads = new Threads();
  const broken = async () => { throw new Error("say exited 3"); };
  let inFront: Browsers["inFront"] = async () => false;
  const notifier = new NotificationService({
    settings: () => ({ ...defaultNotificationsConfig(), via: "command", command: ["say"], events: ["message_complete"] }),
    threads, sink: { notifySend: async () => {}, command: broken },
    browsers: { inFront: async (place) => await inFront(place), show: async () => { throw new Error("no way out"); } },
  });
  const warn = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    notifier.notify("ada", "message_complete", "Ada", "hello");
    await passes(0);
    expect(warn.mock.calls.flat().map(String).sort()).toEqual(["shore: browser notifications failed: Error: no way out", "shore: notification dispatch failed: Error: say exited 3"]);
    warn.mockClear();
    inFront = async () => { throw new Error("no pages"); };
    threads.something(GARDEN);
    notifier.notifyUnread(["message_complete"], { ...GARDEN, body: "hello" });
    await passes(5_000);
    expect(warn.mock.calls).toEqual([["shore: could not tell whether to notify: Error: no pages"]]);
  } finally {
    warn.mockRestore();
  }
});

test("each character's notifications follow its own settings, read again for every one so a reload changes them at once", async () => {
  const sent: unknown[][] = [];
  const sink: NotificationSink = {
    notifySend: async (...args) => { sent.push(["notify_send", ...args]); },
    command: async (...args) => { sent.push(["command", ...args]); },
  };
  const settings = new Map<string, Partial<NotificationsConfig>>([["ada", { via: "notify_send" }]]);
  const notifier = new NotificationService({ settings: (character) => ({ ...defaultNotificationsConfig(), ...settings.get(character) }), threads: new Threads(), sink });
  notifier.notify("ada", "message_complete", "Ada", "hello");
  notifier.notify("bo", "message_complete", "Bo", "hello");
  settings.set("bo", { via: "command", command: ["say"] });
  notifier.notify("bo", "message_complete", "Bo", "again");
  expect(sent).toEqual([
    ["notify_send", "Ada", "hello", undefined],
    ["command", ["say"], "Bo", "again"],
  ]);
});

test("a title or a body of more than 200 bytes is cut to 200, and one of exactly 200 is sent whole", () => {
  const { notifier, sent } = service();
  notifier.notify("ada", "message_complete", "é".repeat(101), "x".repeat(201));
  notifier.notify("ada", "message_complete", "é".repeat(100), "y".repeat(200));
  expect(sent.map((call) => call.slice(1, 3))).toEqual([[`${"é".repeat(100)}…`, `${"x".repeat(200)}…`], ["é".repeat(100), "y".repeat(200)]]);
});

test("a summary is cut at a byte limit without splitting a character", () => {
  expect(truncateSummary("hello", 5)).toBe("hello");
  expect(truncateSummary("hello!", 5)).toBe("hello…");
  expect(truncateSummary("aé", 2)).toBe("a…");
  expect(truncateSummary("é", 1)).toBe("…");
  expect([truncateSummary("a€b", 3), truncateSummary("a€b", 4)]).toEqual(["a…", "a€…"]);
});

describe("desktop delivery", () => {
  test("runs notify-send as shore, with the picture as its icon, and finishes when it does", async () => {
    const commands: string[][] = [];
    const exits: PromiseWithResolvers<number>[] = [];
    const spawn = spyOn(Bun, "spawn").mockImplementation(((argv: string[]) => {
      commands.push(argv);
      const exit = Promise.withResolvers<number>();
      exits.push(exit);
      return { exited: exit.promise };
    }) as unknown as typeof Bun.spawn);
    try {
      let finished = false;
      const sending = realSink.notifySend("Ada", "hello", "/p/cat.png").then(() => { finished = true; });
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      expect(finished).toBe(false);
      exits[0]?.resolve(0);
      await sending;
      const plain = realSink.notifySend("Ada", "again");
      exits[1]?.resolve(0);
      await plain;
      expect(commands).toEqual([
        ["notify-send", "--app-name=shore", "--icon=/p/cat.png", "Ada", "hello"],
        ["notify-send", "--app-name=shore", "Ada", "again"],
      ]);
    } finally {
      spawn.mockRestore();
    }
  });
});
