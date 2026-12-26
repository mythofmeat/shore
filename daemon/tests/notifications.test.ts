import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defaultNotificationsConfig, type NotificationsConfig } from "../src/config/app.ts";
import { ConfigDuration } from "../src/config/duration.ts";
import { NotificationService, realSink, truncateSummary, type NotificationSink } from "../src/notifications.ts";
import { setTestEnv, unsetTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";

function service(settings: Partial<NotificationsConfig>): { notifier: NotificationService; sent: unknown[][] } {
  const sent: unknown[][] = [];
  const sink: NotificationSink = {
    notifySend: async (...args) => { sent.push(["notify_send", ...args]); },
    ntfy: async (...args) => { sent.push(["ntfy", ...args]); },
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
  on.notifier.notify("ada", "autonomous_message", "Ada", "thinking of you", { path: "/p/cat.png", name: "cat.png" });
  on.notifier.notify("ada", "error", "Ada", "it broke");
  expect(on.sent).toEqual([
    ["notify_send", "Ada", "hello", undefined],
    ["notify_send", "Ada", "thinking of you", { path: "/p/cat.png", name: "cat.png" }],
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
  const sink: NotificationSink = { notifySend: async (...args) => { sent.push(args); }, ntfy: async () => {}, command: async () => {} };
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

test("ntfy delivery goes to the configured server and topic with the token from the named variable, and command delivery runs the configured command", () => {
  setTestEnv("SHORE_TEST_NTFY_TOKEN", "tk-1");
  const withToken = service({ via: "ntfy", url: "https://ntfy.example", topic: "shore", token_env: "SHORE_TEST_NTFY_TOKEN" });
  withToken.notifier.notify("ada", "message_complete", "Ada", "hello");
  expect(withToken.sent).toEqual([["ntfy", { url: "https://ntfy.example", topic: "shore", token: "tk-1" }, "Ada", "hello", undefined]]);

  unsetTestEnv("SHORE_TEST_NTFY_TOKEN");
  const unset = service({ via: "ntfy", topic: "shore", token_env: "SHORE_TEST_NTFY_TOKEN" });
  unset.notifier.notify("ada", "message_complete", "Ada", "hello");
  const open = service({ via: "ntfy", topic: "shore" });
  open.notifier.notify("ada", "message_complete", "Ada", "hello");
  expect([unset.sent, open.sent]).toEqual([
    [["ntfy", { url: "https://ntfy.sh", topic: "shore", token: "" }, "Ada", "hello", undefined]],
    [["ntfy", { url: "https://ntfy.sh", topic: "shore", token: "" }, "Ada", "hello", undefined]],
  ]);

  const command = service({ via: "command", command: ["say", "{title}"] });
  command.notifier.notify("ada", "message_complete", "Ada", "hello");
  expect(command.sent).toEqual([["command", ["say", "{title}"], "Ada", "hello"]]);
});

test("a finished reply is announced only when it took at least notifications.min_generation_duration, and a long body is cut short", () => {
  const any = service({ via: "notify_send" });
  any.notifier.notifyMessageComplete("ada", "Ada", "quick", 1);
  expect(any.sent).toEqual([["notify_send", "Ada", "quick", undefined]]);

  const slow = service({ via: "notify_send", min_generation_duration: ConfigDuration.fromSecs(30) });
  slow.notifier.notifyMessageComplete("ada", "Ada", "too quick", 29_999);
  slow.notifier.notifyMessageComplete("ada", "Ada", "long enough", 30_000, { path: "/p/a.png", name: "a.png" });
  slow.notifier.notifyMessageComplete("ada", "Ada", "é".repeat(150), 45_000);
  expect(slow.sent).toEqual([
    ["notify_send", "Ada", "long enough", { path: "/p/a.png", name: "a.png" }],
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
    ntfy: async (...args) => { sent.push(["ntfy", ...args]); },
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

describe("ntfy delivery", () => {
  interface Seen {
    method: string;
    path: string;
    title: string | null;
    message: string | null;
    filename: string | null;
    authorization: string | null;
    body: string;
  }

  const servers: { stop: (force?: boolean) => unknown }[] = [];

  afterEach(async () => {
    jest.useRealTimers();
    for (const server of servers.splice(0)) await server.stop(true);
  });

  function ntfyServer(answer: (method: string) => number | "never" = () => 200) {
    const seen: Seen[] = [];
    const arrived = Promise.withResolvers<void>();
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        seen.push({
          method: req.method,
          path: new URL(req.url).pathname,
          title: req.headers.get("title"),
          message: req.headers.get("message"),
          filename: req.headers.get("filename"),
          authorization: req.headers.get("authorization"),
          body: await req.text(),
        });
        arrived.resolve();
        const status = answer(req.method);
        if (status === "never") return await new Promise<Response>(() => {});
        return new Response("", { status });
      },
    });
    servers.push(server);
    return { seen, arrived: arrived.promise, url: `http://127.0.0.1:${String(server.port)}/` };
  }

  function picture(): { path: string; name: string } {
    const path = join(mkdtempSync(join(tmpdir(), "shore-ntfy-")), "cat.png");
    writeFileSync(path, "PNG bytes");
    return { path, name: "cat.png" };
  }

  test("posts the message to the topic with its title and token", async () => {
    const ntfy = ntfyServer();
    await realSink.ntfy({ url: ntfy.url, topic: "shore", token: "tk-1" }, "Ada", "hello");
    await realSink.ntfy({ url: ntfy.url, topic: "shore", token: "" }, "Ada", "again");
    expect(ntfy.seen).toEqual([
      { method: "POST", path: "/shore", title: "Ada", message: null, filename: null, authorization: "Bearer tk-1", body: "hello" },
      { method: "POST", path: "/shore", title: "Ada", message: null, filename: null, authorization: null, body: "again" },
    ]);
  });

  test("sends a picture as the message's attachment, and nothing else once it is taken", async () => {
    const ntfy = ntfyServer();
    await realSink.ntfy({ url: ntfy.url, topic: "shore", token: "" }, "Ada", "look", picture());
    expect(ntfy.seen).toEqual([{ method: "PUT", path: "/shore", title: "Ada", message: "look", filename: "cat.png", authorization: null, body: "PNG bytes" }]);
  });

  test("sends the message without its picture when the picture is refused or can't be read", async () => {
    const refused = ntfyServer((method) => method === "PUT" ? 413 : 200);
    await realSink.ntfy({ url: refused.url, topic: "shore", token: "" }, "Ada", "look", picture());
    expect(refused.seen.map((request) => [request.method, request.body])).toEqual([["PUT", "PNG bytes"], ["POST", "look"]]);
    const missing = ntfyServer();
    await realSink.ntfy({ url: missing.url, topic: "shore", token: "" }, "Ada", "look", { path: join(tmpdir(), "no-such-picture.png"), name: "gone.png" });
    expect(missing.seen.map((request) => request.method)).toEqual(["POST"]);
  });

  test("with no topic, or a message the server refuses, fails and says why", async () => {
    const ntfy = ntfyServer(() => 500);
    expect(await rejectionOf(realSink.ntfy({ url: ntfy.url, topic: "", token: "" }, "Ada", "hello"))).toMatchObject({ message: "ntfy topic is not configured" });
    expect(ntfy.seen).toEqual([]);
    expect(await rejectionOf(realSink.ntfy({ url: ntfy.url, topic: "shore", token: "" }, "Ada", "hello"))).toMatchObject({ message: "ntfy returned 500" });
  });

  test("gives up on a server that doesn't answer after ten seconds", async () => {
    const ntfy = ntfyServer(() => "never");
    jest.useFakeTimers();
    const timeouts = spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
      return controller.signal;
    });
    try {
      let settled = false;
      const sending = realSink.ntfy({ url: ntfy.url, topic: "shore", token: "" }, "Ada", "hello").finally(() => { settled = true; });
      await ntfy.arrived;
      jest.advanceTimersByTime(9_999);
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      expect(settled).toBe(false);
      jest.advanceTimersByTime(1);
      expect(await rejectionOf(sending)).toMatchObject({ name: "TimeoutError" });
    } finally {
      timeouts.mockRestore();
    }
  });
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
      const sending = realSink.notifySend("Ada", "hello", { path: "/p/cat.png", name: "cat.png" }).then(() => { finished = true; });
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
