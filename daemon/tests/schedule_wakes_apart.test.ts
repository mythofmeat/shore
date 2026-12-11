import { Texts } from "../src/texts/texts.ts";
import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { SidecarRequest } from "../src/llm/types.ts";
import type { ShoreRuntime } from "../src/runtime.ts";
import { restoreTestEnv } from "./support/env.ts";
import { MINUTE, at, hold, stored, textOf, turnsOf, withCharacter, withTriggers } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

const TEXT = "Look at the beds.\n\nWater what is dry, and say what you did.";

async function put(folder: string, path: string, settings: readonly string[], text: string): Promise<void> {
  await mkdir(dirname(join(folder, path)), { recursive: true });
  await writeFile(join(folder, path), ["---", "scheduled:", ...settings.map((line) => `  ${line}`), "---", text, ""].join("\n"));
}

async function comesDue(runtime: ShoreRuntime, minutes: number): Promise<void> {
  at(minutes);
  await runtime.triggers.tick();
  await runtime.autonomy.runDue();
}

test("a schedule's wake is told its file's text and what its check printed, and the message it sends carries the schedule's name and what was printed without the text, which is what a later reply is shown above it", async () => {
  await withCharacter(async ({ runtime, script, workspace, say, thread }) => {
    await put(workspace, "garden/garden-check.md", ["every: 10m", "check: echo two beds are dry"], TEXT);
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    script.sends = "I watered the two dry beds.";
    await comesDue(runtime, 11);

    const due = '[Your schedule "garden-check" came due at Friday 2026-10-30 · 12:11 PM, and its check printed: two beds are dry]';
    const woken = textOf(script.wakes[0] as SidecarRequest);
    expect(woken).toContain(`${due}\n\n[This is its file, \`garden/garden-check.md\`:]\n\n${TEXT}`);
    expect(stored(await thread("main"))).toEqual([
      ["user", "", "hello"],
      ["assistant", "", "reply to: hello"],
      ["assistant", "autonomous", "I watered the two dry beds."],
    ]);

    at(12);
    await say("thank you");
    const reply = script.replies.at(-1) as SidecarRequest;
    expect(turnsOf(reply).slice(2)).toEqual([
      ["user", `[wake · Friday 2026-10-30 · 12:11 PM]\n\n${due}`],
      ["assistant", "I watered the two dry beds."],
      ["user", "thank you"],
    ]);
    expect(JSON.stringify(reply)).not.toContain("Water what is dry");
  }, withTriggers);
});

test("a schedule without a check says only that it came due, and one with a check and no text shows no file", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await put(workspace, "lamp.md", ["every: 10m"], "Trim the lamp.");
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    await comesDue(runtime, 11);
    expect(textOf(script.wakes[0] as SidecarRequest)).toContain('[Your schedule "lamp" came due at Friday 2026-10-30 · 12:11 PM]\n\n[This is its file, `lamp.md`:]\n\nTrim the lamp.');
  }, withTriggers);

  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await put(workspace, "tide.md", ["every: 10m", "check: echo the tide is out"], "");
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    await comesDue(runtime, 11);
    const woken = textOf(script.wakes[0] as SidecarRequest);
    expect(woken).toContain('[Your schedule "tide" came due at Friday 2026-10-30 · 12:11 PM, and its check printed: the tide is out]');
    expect(woken).not.toContain("This is its file");
  }, withTriggers);
});

test("when the user writes in a schedule's thread while its wake runs, they are answered, the wake goes on and is shown what was said, and its message lands under the reply with the schedule's name on it", async () => {
  await withCharacter(async ({ runtime, script, workspace, say, thread }) => {
    await put(workspace, "garden/garden-check.md", ["every: 10m", "check: echo two beds are dry"], TEXT);
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    script.sends = "I watered the two dry beds.";
    const first = hold();
    script.beatHeld = first;
    at(11);
    await runtime.triggers.tick();
    const waking = runtime.autonomy.runDue();
    await first.started.promise;

    at(12);
    await say("leave the roses alone");
    expect(textOf(script.replies.at(-1) as SidecarRequest)).toContain('[A wake of yours for "garden-check" has been running since Friday 2026-10-30 · 12:11 PM. It is attached to this thread: it is shown what is said here, and what it sends will be posted here when it ends.]');

    at(13);
    first.release.resolve();
    await waking;
    expect(turnsOf(script.wakes[1]).at(-1)?.[1]).toEndWith([
      "User · Friday 2026-10-30 · 12:12 PM\nleave the roses alone",
      "you · Friday 2026-10-30 · 12:12 PM\nreply to: leave the roses alone",
    ].join("\n\n"));
    expect(stored(await thread("main"))).toEqual([
      ["user", "", "hello"],
      ["assistant", "", "reply to: hello"],
      ["user", "", "leave the roses alone"],
      ["assistant", "", "reply to: leave the roses alone"],
      ["assistant", "autonomous", "I watered the two dry beds."],
    ]);

    at(14);
    await say("thank you");
    expect(turnsOf(script.replies.at(-1) as SidecarRequest).slice(-3)).toEqual([
      ["user", '[wake · Friday 2026-10-30 · 12:13 PM]\n\n[Your schedule "garden-check" came due at Friday 2026-10-30 · 12:11 PM, and its check printed: two beds are dry]'],
      ["assistant", "I watered the two dry beds."],
      ["user", "thank you"],
    ]);
  }, withTriggers);
});

test("a reply written while a wake the character asked for is running is told that she asked for it", async () => {
  await withCharacter(async ({ runtime, script, say }) => {
    await say("hello");
    const first = hold();
    script.beatHeld = first;
    expect(runtime.autonomy.requestWake("ada", { text: "Check the oven.", thread: "main", from: "main", fromWake: false, limitMs: 30 * MINUTE }, { texts: new Texts(), user: "User", clock: () => "", length: () => "" })).toMatchObject({ wake: { number: 1 } });
    at(11);
    const waking = runtime.autonomy.runDue();
    await first.started.promise;

    at(12);
    await say("is it done?");
    expect(textOf(script.replies.at(-1) as SidecarRequest)).toContain("[A wake of yours that you asked for has been running since Friday 2026-10-30 · 12:11 PM. It is attached to this thread:");
    first.release.resolve();
    await waking;
  });
});
