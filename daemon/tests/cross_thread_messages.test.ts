import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";

import { shoreLog } from "../src/log.ts";
import { restoreTestEnv } from "./support/env.ts";
import { KEY_ENV, at, hold, lastToolResult, withCharacter } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

test("from a conversation the character sends to another thread once its reply is done, and with a push the message reaches the user's topic once, at normal priority", async () => {
  const pushed: { path: string; method: string; title: string | null; auth: string | null; priority: string | null; body: string }[] = [];
  const ntfy = Bun.serve({
    port: 0,
    fetch: async (request) => {
      pushed.push({
        path: new URL(request.url).pathname, method: request.method, title: request.headers.get("title"),
        auth: request.headers.get("authorization"), priority: request.headers.get("priority"), body: await request.text(),
      });
      return new Response("ok");
    },
  });
  const without = "Send it again without `push` to post it all the same.";
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  const pushLines = (): string[] => warned.mock.calls.map((call) => String(call[0])).filter((line) => !line.startsWith("shore: rejected a "));
  try {
    await withCharacter(async ({ runtime, script, fromReplies, say, thread }) => {
      await runtime.registry.createThread("ada", "garden");
      const announced: unknown[][] = [];
      runtime.notifier.notify = (...told) => { announced.push(told); };
      const result = async (): Promise<{ text: string; failed: boolean }> => {
        const last = lastToolResult(await thread("main"));
        return { text: String(last?.text), failed: last?.failed === true };
      };
      const garden = async () => (await thread("garden")).map((message) => [message.role, message.origin, message.content]);
      await say("hello");
      script.replyTool = { name: "send_message", input: { text: "  I miss you.  ", thread: "garden", push: true } };
      at(5);
      await say("you can reach my phone now");
      expect(await result()).toEqual({ text: 'It will be posted in "garden" when this turn ends. It goes to peggy\'s phone then too.', failed: false });
      expect(await garden()).toEqual([["assistant", "autonomous", "I miss you."]]);
      const reply = (await thread("main")).at(-1);
      expect(reply?.content).toBe("reply to: you can reach my phone now");
      expect(typeof reply?.model).toBe("string");
      expect((await thread("garden")).map((message) => [message.provider_key, message.model])).toEqual([[reply?.provider_key, reply?.model]]);
      expect(fromReplies.flatMap((event) => event.type === "new_message" && event.thread === "garden" ? [[event.role, event.origin, event.content]] : [])).toEqual([["assistant", "autonomous", "I miss you."]]);
      expect(pushed).toEqual([{ path: "/phone", method: "POST", title: "Shore - ada", auth: "Bearer fixture-key", priority: null, body: "I miss you." }]);
      expect(announced.filter(([kind]) => kind === "autonomous_message")).toEqual([["autonomous_message", "Shore - ada", "I miss you.", undefined]]);
      expect(pushLines()).toEqual([]);

      script.replyTool = { name: "send_message", input: { text: "Still here.", thread: "garden", push: true } };
      at(65);
      await say("try again");
      expect(await result()).toEqual({
        text: `io: not sent: your last push was Friday 2026-10-30 · 12:05 PM, and the next one is allowed from Saturday 2026-10-31 · 12:05 PM. ${without}`,
        failed: true,
      });
      script.replyTool = { name: "send_message", input: { text: "Still here.", thread: "garden" } };
      await say("without the push, then");
      expect(await result()).toEqual({ text: 'It will be posted in "garden" when this turn ends.', failed: false });
      expect(await garden()).toEqual([["assistant", "autonomous", "I miss you."], ["assistant", "autonomous", "Still here."]]);
      expect(pushed).toHaveLength(1);

      const refused = async (input: Record<string, unknown>): Promise<string> => {
        script.replyTool = { name: "send_message", input };
        await say("and again");
        const answer = await result();
        expect(answer.failed, JSON.stringify(input)).toBe(true);
        return answer.text;
      };
      const here = "io: your reply here is already a message to peggy; `send_message` is for saying something in another thread, so name one with `thread`";
      expect(await refused({ text: "Hello." })).toBe(here);
      expect(await refused({ text: "Hello.", thread: "main" })).toBe(here);
      expect(await refused({ text: "Hello.", thread: "nowhere" })).toBe('io: you have no thread "nowhere" to send it in; `threads` lists the ones you have');
      expect(await refused({ text: "Hello.", thread: "the garden" })).toBe("invalid args: thread must be a thread's id, as `threads` lists it");
      expect(await refused({ text: "   ", thread: "garden" })).toBe("invalid args: text must be a non-empty string");
      expect(await refused({ text: "Hello.", thread: "garden", loud: true })).toStartWith("The call to send_message was not run because argument `loud` is not allowed.");
      expect(await refused({ text: "Look: ![[missing.png]]", thread: "garden" })).toStartWith("io: not sent: these pictures in it could not be sent:\n- ![[missing.png]]: ");
      expect(await garden()).toHaveLength(2);
    }, (app) => {
      app.notifications.push_topic = "phone";
      app.notifications.url = `http://127.0.0.1:${String(ntfy.port)}`;
      app.notifications.token_env = KEY_ENV;
    });

    await withCharacter(async ({ runtime, script, say, thread }) => {
      await runtime.registry.createThread("ada", "garden");
      await say("hello");
      script.replyTool = { name: "send_message", input: { text: "I miss you.", thread: "garden", push: true } };
      await say("can you reach my phone?");
      expect(lastToolResult(await thread("main"))).toEqual({
        text: `io: not sent: push notifications aren't set up, because peggy hasn't given Shore a topic to send them to. ${without}`,
        failed: true,
      });
      expect(await thread("garden")).toEqual([]);
      expect(pushed).toHaveLength(1);
    });

    const gone = Bun.serve({ port: 0, fetch: () => new Response("ok") });
    const unreachable = `http://127.0.0.1:${String(gone.port)}`;
    await gone.stop(true);
    warned.mockClear();
    await withCharacter(async ({ runtime, script, say, thread }) => {
      await runtime.registry.createThread("ada", "garden");
      await say("hello");
      script.replyTool = { name: "send_message", input: { text: "I miss you.", thread: "garden", push: true } };
      await say("can you reach my phone?");
      expect((await thread("garden")).map((message) => message.content)).toEqual(["I miss you."]);
      expect(pushLines()).toHaveLength(1);
      expect(pushLines()[0]).toStartWith("shore: The push that went with a message failed: ");
    }, (app) => {
      app.notifications.push_topic = "phone";
      app.notifications.url = unreachable;
    });
  } finally {
    warned.mockRestore();
    await ntfy.stop(true);
  }
});

test("a reply's message for a thread that is archived before the reply is done isn't sent, and Shore's log says so", async () => {
  const lines: string[] = [];
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  await withCharacter(async ({ runtime, script, say, thread, command }) => {
    await runtime.registry.createThread("ada", "garden");
    await runtime.registry.createThread("ada", "attic");
    await say("hello");
    const called = hold();
    script.held = called;
    script.replyTool = { name: "send_message", input: { text: "The beans are up.", thread: "garden" } };
    const saying = say("tell the garden");
    await called.started.promise;
    const answered = hold();
    called.release.resolve();
    script.held = answered;
    await answered.started.promise;
    expect(await command("archive_thread", { name: "garden" })).toMatchObject({ type: "command_output" });
    answered.release.resolve();
    await saying;

    expect((await thread("main")).at(-1)?.content).toBe("reply to: tell the garden");
    expect(runtime.registry.listThreads("ada").map((record) => [record.id, record.archived !== undefined])).toEqual([["main", false], ["garden", true], ["attic", false]]);
  }).finally(() => {
    lines.push(...warned.mock.calls.map(([line]) => String(line)));
    warned.mockRestore();
  });
  expect(lines).toContain('shore: A message for the thread "garden" was not sent: that thread was gone by the time the turn in "main" ended');
});

test("a wake's message with a push reaches the user's phone when the wake ends, and a push asked for too soon after is refused as it is sent", async () => {
  const pushed: string[] = [];
  const ntfy = Bun.serve({ port: 0, fetch: async (request) => { pushed.push(await request.text()); return new Response("ok"); } });
  try {
    await withCharacter(async ({ script, say, wakeNow, thread }) => {
      await say("hello");
      script.sends = undefined; script.closing = "Done.";
      script.beatTool = { name: "send_message", input: { text: "The lamp is lit.", push: true } };
      at(10);
      await wakeNow();
      expect(lastToolResult(await thread("wakes"))).toEqual({ text: "It will be posted in this thread when this wake ends. It goes to User's phone then too.", failed: false });
      expect((await thread("main")).at(-1)?.content).toBe("The lamp is lit.");
      expect(pushed).toEqual(["The lamp is lit."]);

      script.beatTool = { name: "send_message", input: { text: "Still lit.", push: true } };
      at(40);
      await wakeNow();
      expect(lastToolResult(await thread("wakes"))).toEqual({
        text: "io: not sent: your last push was Friday 2026-10-30 · 12:10 PM, and the next one is allowed from Saturday 2026-10-31 · 12:10 PM. Send it again without `push` to post it all the same.",
        failed: true,
      });
      expect((await thread("main")).filter((message) => message.role === "assistant" && message.origin === "autonomous").map((message) => message.content)).toEqual(["The lamp is lit."]);
      expect(pushed).toHaveLength(1);
    }, (app) => {
      app.notifications.push_topic = "phone";
      app.notifications.url = `http://127.0.0.1:${String(ntfy.port)}`;
    });
  } finally {
    await ntfy.stop(true);
  }
});
