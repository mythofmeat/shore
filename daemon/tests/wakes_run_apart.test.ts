import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { markThreadRead, threadActivityNow } from "../src/engine/threads.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import type { ShoreRuntime } from "../src/runtime.ts";
import { restoreTestEnv } from "./support/env.ts";
import { MINUTE, T0, at, hold, stored, textOf, turnsOf, withCharacter } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

const FIRED = (time: string): string => `[Your schedule "show" came due at Friday 2026-10-30 · ${time}]`;

function fire(runtime: ShoreRuntime, minutes: number): Promise<void> {
  runtime.autonomy.wakeFor("ada", { name: "show", reason: "Tell the next part.", at: T0 + minutes * MINUTE, thread: "ring", file: "show.md" });
  at(minutes);
  return runtime.autonomy.runDue();
}

function logged(runtime: ShoreRuntime): string[] {
  return runtime.autonomy.log("ada", 200).map((event) => event.detail);
}

test("a wake starts while a reply in its thread is still being written, runs to its end beside it, and what it sends lands under that reply", async () => {
  await withCharacter(async ({ script, say, wakeNow, thread }) => {
    await say("hello");
    const reply = hold();
    script.held = reply;
    at(1);
    const replying = say("is the lamp lit?");
    await reply.started.promise;

    at(2);
    const last = hold();
    script.endHeld = last;
    const waking = wakeNow();
    await last.started.promise;
    expect(script.wakes, "the wake has taken both its steps while the reply is still being written").toHaveLength(2);
    expect(stored(await thread("main"))).toEqual([["user", "", "hello"], ["assistant", "", "reply to: hello"], ["user", "", "is the lamp lit?"]]);

    last.release.resolve();
    await new Promise<void>((resolve) => { setTimeout(resolve, 50); });
    expect(await thread("main"), "the wake is over, and what it sent waits for the reply").toHaveLength(3);

    at(3);
    reply.release.resolve();
    await replying;
    await waking;
    expect(stored(await thread("main"))).toEqual([
      ["user", "", "hello"],
      ["assistant", "", "reply to: hello"],
      ["user", "", "is the lamp lit?"],
      ["assistant", "", "reply to: is the lamp lit?"],
      ["assistant", "autonomous", "I found the keeper's log."],
    ]);
  });
});

test("when the user writes in a wake's thread while it runs, the wake goes on, the reply is told the wake is attached to this thread, and at its next step the wake is shown what was said", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("tell me a story in parts", "ring");
    const first = hold();
    script.beatHeld = first;
    const waking = fire(runtime, 11);
    await first.started.promise;

    at(12);
    await say("leave the fox out of it", "ring");
    expect(textOf(script.replies.at(-1) as SidecarRequest)).toContain('[A wake of yours for "show" has been running since Friday 2026-10-30 · 12:11 PM. It is attached to this thread: it is shown what is said here, and what it sends will be posted here when it ends.]');

    at(13);
    first.release.resolve();
    await waking;
    expect(script.wakes).toHaveLength(2);
    expect(textOf(script.wakes[0] as SidecarRequest)).not.toContain("leave the fox out of it");
    expect(turnsOf(script.wakes[1]).at(-1)?.[1]).toEndWith([
      '[While this wake has been running, this was said in "ring". Another turn of you is answering User there, and it knows this wake is running. What you send will be posted under it.]',
      "User · Friday 2026-10-30 · 12:12 PM\nleave the fox out of it",
      "you · Friday 2026-10-30 · 12:12 PM\nreply to: leave the fox out of it",
    ].join("\n\n"));
    expect(stored(await thread("ring"))).toEqual([
      ["user", "", "tell me a story in parts"],
      ["assistant", "", "reply to: tell me a story in parts"],
      ["user", "", "leave the fox out of it"],
      ["assistant", "", "reply to: leave the fox out of it"],
      ["assistant", "autonomous", "I found the keeper's log."],
    ]);
    expect(logged(runtime).filter((detail) => /stopped/.test(detail))).toEqual([]);
    expect(runtime.autonomy.askedWakes("ada"), "nothing is left to pick up").toEqual([]);
  });
});

test("a wake leaves nothing in its thread but what it sends, its working is in the store kept for it, and a later reply there is shown what the wake was for above its message", async () => {
  await withCharacter(async ({ runtime, script, data, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("tell me a story in parts", "ring");
    markThreadRead(data, "ada", "ring", 2);
    script.sends = "Part one: the fox came to the gate.";
    await fire(runtime, 11);

    expect(stored(await thread("ring"))).toEqual([
      ["user", "", "tell me a story in parts"],
      ["assistant", "", "reply to: tell me a story in parts"],
      ["assistant", "autonomous", "Part one: the fox came to the gate."],
    ]);
    expect(threadActivityNow(data, "ada", "ring"), "the wake added no turn to its thread, and its message is unread").toMatchObject({ turns: 1, user_turns: 1, unread: 1 });
    const working = stored(await thread("wakes"));
    expect(working.map(([role]) => role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(working[0]?.[2]).toStartWith('[wake in "ring"]');
    expect(working.at(-1)?.[2]).toBe("Done.");

    at(12);
    await say("and then?", "ring");
    expect(turnsOf(script.replies.at(-1)).slice(2)).toEqual([
      ["user", `[wake · Friday 2026-10-30 · 12:11 PM]\n\n${FIRED("12:11 PM")}`],
      ["assistant", "Part one: the fox came to the gate."],
      ["user", "and then?"],
    ]);
  });
});

test("a wake starts at its time though the user wrote in its thread a minute before", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    at(10);
    await say("tell me a story in parts", "ring");
    await fire(runtime, 11);
    expect(script.wakes).toHaveLength(2);
    expect(stored(await thread("ring")).at(-1)).toEqual(["assistant", "autonomous", "I found the keeper's log."]);
  });
});

test("a wake that fails leaves nothing in its thread, and the store kept for its working says how it ended", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("tell me a story in parts", "ring");
    script.fails = new Error("the model is away");
    await fire(runtime, 11);
    expect(stored(await thread("ring"))).toEqual([["user", "", "tell me a story in parts"], ["assistant", "", "reply to: tell me a story in parts"]]);
    expect(stored(await thread("wakes")).at(-1)?.[2]).toContain("the model is away");
    expect(logged(runtime).some((detail) => detail.includes("the model is away"))).toBe(true);
  });
});

test("a reply regenerated in a wake's thread while the wake runs doesn't stop the wake", async () => {
  await withCharacter(async ({ runtime, script, say, regenerate, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("tell me a story in parts", "ring");
    const first = hold();
    script.beatHeld = first;
    const waking = fire(runtime, 11);
    await first.started.promise;

    at(12);
    await regenerate("ring");
    at(13);
    first.release.resolve();
    await waking;
    expect(script.wakes).toHaveLength(2);
    expect(stored(await thread("ring")).at(-1)).toEqual(["assistant", "autonomous", "I found the keeper's log."]);
    expect(logged(runtime).filter((detail) => /stopped|changed while it ran/.test(detail))).toEqual([]);
  });
});

test("a thread put on hold while its wake runs still gets what the wake sent, and one archived meanwhile doesn't, which the log says unless the wake sent nothing", async () => {
  await withCharacter(async ({ runtime, script, say, thread, command }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("tell me a story in parts", "ring");
    const first = hold();
    script.beatHeld = first;
    const waking = fire(runtime, 11);
    await first.started.promise;
    expect((await command("thread_hold", { name: "ring", on_hold: true })).type).not.toBe("error");
    first.release.resolve();
    await waking;
    expect(stored(await thread("ring")).at(-1)).toEqual(["assistant", "autonomous", "I found the keeper's log."]);

    expect((await command("thread_hold", { name: "ring", on_hold: false })).type).not.toBe("error");
    script.wakes.length = 0;
    const second = hold();
    script.beatHeld = second;
    const again = fire(runtime, 71);
    await second.started.promise;
    expect((await command("archive_thread", { name: "ring" })).type).not.toBe("error");
    second.release.resolve();
    await again;
    expect(logged(runtime).filter((detail) => detail.includes("was not sent"))).toEqual(['A message for the thread "ring" was not sent: that thread was gone by the time its wake ended']);

    await runtime.registry.createThread("ada", "bell");
    script.sends = undefined;
    const silent = hold();
    script.beatHeld = silent;
    runtime.autonomy.wakeFor("ada", { name: "chime", reason: "Look in.", at: T0 + 131 * MINUTE, thread: "bell", file: "chime.md" });
    at(131);
    const quiet = runtime.autonomy.runDue();
    await silent.started.promise;
    expect((await command("archive_thread", { name: "bell" })).type).not.toBe("error");
    silent.release.resolve();
    await quiet;
    expect(script.wakes.at(-1)?.context?.thread).toBe("bell");
    expect(logged(runtime).filter((detail) => detail.includes("was not sent"))).toHaveLength(1);
  });
});

test("deleting an earlier wake while another runs leaves the running one alone", async () => {
  await withCharacter(async ({ runtime, script, say, thread, command }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("tell me a story in parts", "ring");
    script.sends = "Part one.";
    await fire(runtime, 11);
    const earlier = (await thread("wakes"))[0];

    script.wakes.length = 0;
    script.sends = "Part two.";
    const first = hold();
    script.beatHeld = first;
    const waking = fire(runtime, 71);
    await first.started.promise;
    expect((await command("delete_wake", { ref: earlier?.msg_id }, "wakes")).type).toBe("command_output");
    first.release.resolve();
    await waking;

    expect(script.wakes).toHaveLength(2);
    expect(stored(await thread("ring")).map(([, , text]) => text)).toEqual(["tell me a story in parts", "reply to: tell me a story in parts", "Part two."]);
    expect(logged(runtime).filter((detail) => /stopped|changed while it ran/.test(detail))).toEqual([]);
  });
});

test("deleting a wake takes its working, the message it sent to its thread and the file it changed, and leaves what was said there meanwhile", async () => {
  await withCharacter(async ({ runtime, script, workspace, say, thread, command }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("tell me a story in parts", "ring");
    script.beatTool = { name: "bash", input: { command: "printf 'Pip' > cat.md" } };
    script.sends = "The cat is called Pip.";
    const first = hold();
    script.beatHeld = first;
    const waking = fire(runtime, 11);
    await first.started.promise;
    at(12);
    await say("is there a cat?", "ring");
    first.release.resolve();
    await waking;
    expect(await Bun.file(join(workspace, "cat.md")).text()).toBe("Pip");
    expect(stored(await thread("ring")).map(([, , text]) => text)).toEqual(["tell me a story in parts", "reply to: tell me a story in parts", "is there a cat?", "reply to: is there a cat?", "The cat is called Pip."]);

    const opening = (await thread("wakes"))[0];
    expect(await command("delete_wake", { ref: opening?.msg_id }, "wakes")).toMatchObject({ type: "command_output", data: { threads: [
      { thread: "ring", deleted: [expect.any(String)] },
      { thread: "wakes", workspace: { restored: ["cat.md"] } },
    ] } });
    expect(stored(await thread("ring")).map(([, , text]) => text)).toEqual(["tell me a story in parts", "reply to: tell me a story in parts", "is there a cat?", "reply to: is there a cat?"]);
    expect(await thread("wakes")).toEqual([]);
    expect(existsSync(join(workspace, "cat.md"))).toBe(false);
  });
});
