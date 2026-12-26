import { describe, expect, spyOn, test } from "bun:test";

import { defaultNotificationsConfig, type NotificationsConfig } from "../src/config/app.ts";
import { ConfigDuration } from "../src/config/duration.ts";
import { shoreLog } from "../src/log.ts";
import { NotificationService, realSink, truncateSummary, type NotificationSink } from "../src/notifications.ts";

function service(settings: Partial<NotificationsConfig>): { notifier: NotificationService; sent: unknown[][] } {
  const sent: unknown[][] = [];
  const sink: NotificationSink = {
    notifySend: async (...args) => { sent.push(["notify_send", ...args]); },
    command: async (...args) => { sent.push(["command", ...args]); },
  };
  return { notifier: new NotificationService(() => ({ ...defaultNotificationsConfig(), ...settings }), sink), sent };
}

test("a new install delivers nothing, and turning delivery on sends only the events that are selected", () => {
  const off = service({});
  off.notifier.notify("ada", "message_complete", "Ada", "hello");
  expect(off.sent).toEqual([]);

  const on = service({ via: "notify_send" });
  on.notifier.notify("ada", "message_complete", "Ada", "hello");
  on.notifier.notify("ada", "autonomous_message", "Ada", "thinking of you", "/p/cat.png");
  on.notifier.notify("ada", "error", "Ada", "it broke");
  expect(on.sent).toEqual([
    ["notify_send", "Ada", "hello", undefined],
    ["notify_send", "Ada", "thinking of you", "/p/cat.png"],
  ]);

  const chosen = service({ via: "notify_send", events: ["error"] });
  chosen.notifier.notify("ada", "message_complete", "Ada", "hello");
  chosen.notifier.notify("ada", "error", "Ada", "it broke");
  expect(chosen.sent).toEqual([["notify_send", "Ada", "it broke", undefined]]);
});

test("a browser push is left out when it isn't wanted, while the other delivery still goes", () => {
  const pushed: unknown[][] = [];
  const asked: unknown[][] = [];
  const { sent } = service({});
  const sink: NotificationSink = { notifySend: async (...args) => { sent.push(args); }, command: async () => {} };
  let unwanted = true;
  const notifier = new NotificationService(
    () => ({ ...defaultNotificationsConfig(), via: "notify_send" }), sink,
    { push: async (...args: unknown[]) => { pushed.push(args); } },
    (...args) => { asked.push(args); return unwanted; },
  );
  notifier.notify("ada", "message_complete", "Ada", "hello", undefined, "garden", 900);
  expect([pushed, sent.length, asked]).toEqual([[], 1, [["ada", "garden", "message_complete", 900]]]);
  unwanted = false;
  notifier.notify("ada", "message_complete", "Ada", "hello", undefined, "garden", 900);
  notifier.notify("ada", "message_complete", "Ada", "hello");
  expect([pushed, sent.length], "the browser is told which thread it is about, when it is about one").toEqual([[["Ada", "hello", { character: "ada", thread: "garden" }], ["Ada", "hello", undefined]], 3]);
});

test("command delivery runs the configured command", () => {
  const { notifier, sent } = service({ via: "command", command: ["say", "{title}"] });
  notifier.notify("ada", "message_complete", "Ada", "hello");
  expect(sent).toEqual([["command", ["say", "{title}"], "Ada", "hello"]]);
});

test("a delivery that fails is logged with its reason, and nothing is thrown at what it is about", async () => {
  const sink: NotificationSink = { notifySend: async () => {}, command: async () => { throw new Error("say exited 3"); } };
  const notifier = new NotificationService(() => ({ ...defaultNotificationsConfig(), via: "command", command: ["say"] }), sink);
  const warn = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    notifier.notifyMessageComplete("ada", "Ada", "hello", 60_000);
    await Bun.sleep(0);
    expect(warn.mock.calls).toEqual([["shore: notification dispatch failed: Error: say exited 3"]]);
  } finally {
    warn.mockRestore();
  }
});

test("a finished reply is announced only when it took at least notifications.min_generation_duration, and a long body is cut short", () => {
  const any = service({ via: "notify_send" });
  any.notifier.notifyMessageComplete("ada", "Ada", "quick", 1);
  expect(any.sent).toEqual([["notify_send", "Ada", "quick", undefined]]);

  const slow = service({ via: "notify_send", min_generation_duration: ConfigDuration.fromSecs(30) });
  slow.notifier.notifyMessageComplete("ada", "Ada", "too quick", 29_999);
  slow.notifier.notifyMessageComplete("ada", "Ada", "long enough", 30_000, "/p/a.png");
  slow.notifier.notifyMessageComplete("ada", "Ada", "é".repeat(150), 45_000);
  expect(slow.sent).toEqual([
    ["notify_send", "Ada", "long enough", "/p/a.png"],
    ["notify_send", "Ada", `${"é".repeat(100)}…`, undefined],
  ]);

  const unselected = service({ via: "notify_send", events: ["error"] });
  unselected.notifier.notifyMessageComplete("ada", "Ada", "done", 60_000);
  expect(unselected.sent).toEqual([]);
});

test("each character's notifications follow its own settings, read again for every one so a reload changes them at once", () => {
  const sent: unknown[][] = [];
  const sink: NotificationSink = {
    notifySend: async (...args) => { sent.push(["notify_send", ...args]); },
    command: async (...args) => { sent.push(["command", ...args]); },
  };
  const settings = new Map<string, Partial<NotificationsConfig>>([["ada", { via: "notify_send" }]]);
  const notifier = new NotificationService((character) => ({ ...defaultNotificationsConfig(), ...settings.get(character) }), sink);
  notifier.notify("ada", "message_complete", "Ada", "hello");
  notifier.notify("bo", "message_complete", "Bo", "hello");
  settings.set("bo", { via: "command", command: ["say"], min_generation_duration: ConfigDuration.fromSecs(10) });
  notifier.notifyMessageComplete("bo", "Bo", "quick", 5_000);
  notifier.notifyMessageComplete("bo", "Bo", "slow", 20_000);
  notifier.notifyMessageComplete("ada", "Ada", "quick", 5_000);
  expect(sent).toEqual([
    ["notify_send", "Ada", "hello", undefined],
    ["command", ["say"], "Bo", "slow"],
    ["notify_send", "Ada", "quick", undefined],
  ]);
});

test("a body of more than 200 bytes is cut to 200, and one of exactly 200 is sent whole", () => {
  const { notifier, sent } = service({ via: "notify_send" });
  notifier.notify("ada", "message_complete", "Ada", "x".repeat(201));
  notifier.notify("ada", "message_complete", "Ada", "y".repeat(200));
  expect(sent.map((call) => call[2])).toEqual([`${"x".repeat(200)}…`, "y".repeat(200)]);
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
