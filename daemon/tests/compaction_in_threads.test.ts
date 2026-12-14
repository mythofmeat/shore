import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";

import { rebuildRequestFromDisk } from "../src/cache/rebuild.ts";
import { changeAlarms, withNewAlarm } from "../src/engine/alarms.ts";
import { markThreadRead, threadActivityNow } from "../src/engine/threads.ts";
import { required } from "../src/util/required.ts";
import { restoreTestEnv } from "./support/env.ts";
import { HANDOVER, opensWith } from "./support/handover.ts";
import { rejectionOf } from "./support/outcome.ts";
import { NO_MCP } from "./support/rebuild.ts";
import { MINUTE, T0, archivedIn, at, compactByHand, keepNothing, repliedAt, turnsOf, withCharacter, type Harness } from "./support/character_world.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

async function setAlarm(runtime: Harness["runtime"], data: string, minute: number, note: string): Promise<void> {
  await changeAlarms(data, "ada", (index) => ({ index: withNewAlarm(index, { at: T0 + minute * MINUTE, note, by: "character" }, T0).index, value: undefined }));
  expect(runtime.registry.listThreads("ada").some((record) => record.wake !== undefined)).toBe(false);
}

test("a message too long for an empty thread is sent all the same, and the next one is refused with nothing of it kept until the thread is compacted", async () => {
  await withCharacter(async ({ runtime, data, script, say, thread }) => {
    await runtime.registry.createThread("ada", "side");
    markThreadRead(data, "ada", "side", T0 - MINUTE);
    await repliedAt(1, script, () => say(`${"the lamp ".repeat(80_000)}\nwhich lamp?`, "side"));

    const kept = (await thread("side")).map((message) => message.msg_id);
    expect([kept.length, threadActivityNow(data, "ada", "side").unread]).toEqual([2, 1]);

    const refused = "This thread is full, so your message wasn't sent. Compact the thread to go on: the character writes a handover, which opens the thread in place of the older turns.";
    expect(await rejectionOf(say("the tall one", "side"))).toMatchObject({ name: "FullThreadError", code: "invalid_request", message: refused });
    expect((await thread("side")).map((message) => message.msg_id)).toEqual(kept);
    expect(script.replies).toHaveLength(1);

    markThreadRead(data, "ada", "side", T0 + 2 * MINUTE);
    await compactByHand(runtime, "side");
    await say("the tall one", "side");
    expect((await thread("side")).map((message) => message.content)).toEqual(["the tall one", "reply to: the tall one"]);
  }, keepNothing);
});

test("a thread that only the newest reply fills refuses a message, and still writes that reply again", async () => {
  await withCharacter(async ({ runtime, script, say, regenerate, thread }) => {
    await say("hello");
    await say("which lamp?");
    const engine = await runtime.registry.getOrCreate("ada", "main");
    await engine.editMessage(required((await thread("main")).at(-1)).msg_id, "the lamp ".repeat(80_000));
    expect(await rejectionOf(say("and the door"))).toMatchObject({ name: "FullThreadError" });
    await regenerate("main");
    expect(script.replies).toHaveLength(3);
  }, keepNothing);
});

test("changing a handover sends the thread again to whoever has it open, and changing a segment's label doesn't", async () => {
  await withCharacter(async ({ runtime, say, command }) => {
    await say("goodnight");
    await compactByHand(runtime, "main");
    const sent = spyOn(await runtime.registry.getOrCreate("ada", "main"), "broadcastHistory");
    await command("segments", { action: "label", index: 0, value: "Goodnight" });
    expect(sent).not.toHaveBeenCalled();
    expect(await command("segments", { action: "handover", value: "They said goodnight." })).toMatchObject({ data: { index: 0, handover: "They said goodnight." } });
    expect(sent).toHaveBeenCalledTimes(1);
  }, keepNothing);
});

test("after a compaction that kept nothing, the next reply and the request rebuilt from disk open with the handover, then how long it had been", async () => {
  await withCharacter(async ({ runtime, script, data, say, thread }) => {
    await say("goodnight");
    await compactByHand(runtime, "main");
    expect(await thread("main")).toEqual([]);

    at(300);
    await say("good morning");
    const opening: [role: string, text: string] = ["user", `${opensWith(HANDOVER)}|[5 hours later · Friday 2026-10-30 · 5:00 PM]\n\ngood morning`];
    expect(turnsOf(script.replies.at(-1))[0]).toEqual(opening);

    const rebuilt = await rebuildRequestFromDisk("ada", data, runtime.config, { ...NO_MCP, thread: "main" });
    expect(turnsOf(rebuilt?.request)[0]).toEqual(opening);
  }, keepNothing);
});

test("an alarm wakes the character in a thread of its own, which the user is shown once the wake has written something, and the wake never compacts the thread it was in", async () => {
  await withCharacter(async ({ runtime, script, data, say, ring }) => {
    await say("hello");
    const before = archivedIn(data);
    script.closing = "The keeper's log runs on. ".repeat(400).trim();
    await setAlarm(runtime, data, 20, "Read the keeper's log.");
    await ring(20);
    const woken = runtime.registry.listThreads("ada").find((record) => record.wake !== undefined);
    expect(woken).toMatchObject({ id: "read-the-keeper-s-log", created_by: "character", auto_label: true, wake: { alarm: 1, note: "Read the keeper's log.", at: new Date(T0 + 20 * MINUTE).toISOString(), set: new Date(T0).toISOString() } });
    expect(woken).not.toHaveProperty("quiet");
    expect(archivedIn(data), "the thread the user is in isn't compacted by a wake elsewhere").toBe(before);
    const messages = await runtime.registry.getOrCreate("ada", woken?.id ?? "").then((engine) => engine.messages());
    expect(messages.map((message) => [message.role, message.origin ?? ""]), "the alarm's opening is the wake's, and the turn after it is an ordinary one").toEqual([["user", "autonomous"], ["assistant", ""], ["user", ""], ["assistant", ""]]);
    expect(script.wakes).toHaveLength(2);
  }, keepNothing);
});
