import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { SidecarRequest } from "../src/llm/types.ts";
import { restoreTestEnv } from "./support/env.ts";
import { at, firedOf, fires, textOf, turnsOf, withCharacter, withTriggers } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

function schedule(settings: readonly string[], text = ""): string {
  return ["---", "scheduled:", ...settings.map((line) => `  ${line}`), "---", text, ""].join("\n");
}

test("a schedule for status changes runs after the user turns a status on, with its check told what went on, and not again until the next change", async () => {
  await withCharacter(async ({ runtime, script, workspace, say, command }) => {
    await writeFile(join(workspace, "status.md"), schedule(["when: status_changed", `check: 'printf "added: %s" "$SHORE_USER_STATUSES_ADDED"'`], "A status changed."));
    await say("hello");
    script.sends = undefined; script.closing = "Noted.";
    await fires(runtime, 1);
    expect(await firedOf(runtime, "status")).toBe(0);
    await command("presence", { on: ["asleep"] });
    await fires(runtime, 2);
    expect(await firedOf(runtime, "status")).toBe(1);
    expect(textOf(script.wakes[0] as SidecarRequest)).toContain("its check printed: added: asleep]");
    await fires(runtime, 200);
    await command("presence", { on: ["asleep"] });
    await fires(runtime, 201);
    expect(await firedOf(runtime, "status")).toBe(1);
  }, withTriggers);
});

test("a schedule for the user's quiet runs once they have gone that long without writing, and not again while they stay quiet", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await writeFile(join(workspace, "quiet.md"), schedule(["when: user_quiet", "after: 2h"], "They have gone quiet."));
    await say("hello");
    script.sends = undefined; script.closing = "Noted.";
    await fires(runtime, 119);
    expect(await firedOf(runtime, "quiet")).toBe(0);
    await fires(runtime, 120);
    expect(await firedOf(runtime, "quiet")).toBe(1);
    expect(textOf(script.wakes[0] as SidecarRequest)).toContain("They have gone quiet.");
    await fires(runtime, 400);
    expect(await firedOf(runtime, "quiet")).toBe(1);
  });
});

test("a schedule that follows another runs once that one's wake is over", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await writeFile(join(workspace, "lamp.md"), schedule(["every: 1h"], "Trim the lamp."));
    await writeFile(join(workspace, "wick.md"), schedule(["follows: lamp"], "Check the wick."));
    await say("hello");
    script.sends = undefined; script.closing = "Done.";
    await fires(runtime, 1);
    await fires(runtime, 61);
    expect([await firedOf(runtime, "lamp"), await firedOf(runtime, "wick")]).toEqual([1, 0]);
    await fires(runtime, 62);
    expect([await firedOf(runtime, "lamp"), await firedOf(runtime, "wick")]).toEqual([1, 1]);
    expect(textOf(script.wakes.at(-1) as SidecarRequest)).toContain("Check the wick.");
  });
});

test("a failed wake of a schedule that waits for something is told without a time it comes due again, since none is known", async () => {
  await withCharacter(async ({ runtime, script, workspace, say, command }) => {
    await writeFile(join(workspace, "status.md"), schedule(["when: status_changed"], "A status changed."));
    await say("hello");
    await fires(runtime, 1);
    script.fails = new Error("the provider hung up");
    await command("presence", { on: ["asleep"] });
    await fires(runtime, 2);
    at(3);
    await say("one");
    expect((turnsOf(script.replies.at(-1)).at(-1)?.[1] ?? "").split("|")).toEqual(['[Their status: "asleep" for 2 minutes]', '[The wake of "status" at Friday 2026-10-30 · 12:02 PM failed: the provider hung up.]', "one"]);
  }, withTriggers);
});
