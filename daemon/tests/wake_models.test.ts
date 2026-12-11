import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { shellCall } from "./support/self.ts";
import { join } from "node:path";

import { ConfigDuration } from "../src/config/duration.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { changePresence } from "../src/autonomy/presence.ts";
import { restoreTestEnv, unsetTestEnv } from "./support/env.ts";
import { KEY_ENV, MINUTE, T0, at, fires, handOff, lastToolResult, said, setOffBy, stored, turnsOf, wakeShown, withCharacter, wroteLast } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

function homeWakeShown(now: string, shown: readonly string[], lines: readonly string[], limit = "30 minutes", nudgeAfter = "25 minutes"): string {
  return wakeShown(now, shown, lines, limit, nudgeAfter, "main");
}

test("a wake in any thread opens with the user's statuses while any is on and with none of what a wake elsewhere ended on, and is made with the keys Shore was started with", async () => {
  await withCharacter(async ({ runtime, script, data, say, wakeNow }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    script.sends = undefined; script.closing = "The log is read up to March.";
    at(5);
    await wakeNow();
    changePresence(data, { on: ["home"] }, T0 + 2 * MINUTE);
    changePresence(data, { on: ["asleep"] }, T0 + 6 * MINUTE);
    unsetTestEnv(KEY_ENV);
    script.wakes.length = 0;
    script.sends = undefined; script.closing = "Done.";
    for (const minutes of [20, 40]) {
      runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + minutes * MINUTE, file: "show.md", thread: "ring" });
      at(minutes);
      await runtime.autonomy.runDue();
    }
    const [first, , second] = script.wakes;
    expect(turnsOf(first)).toEqual([["user", wakeShown("12:20 PM", [
      "Nothing has been said in this thread yet.",
      wroteLast("20 minutes ago", 'your home thread "main"'),
      '[User\'s status: "home" for 18 minutes, "asleep" for 14 minutes]',
    ], ['[Your schedule "show" came due at Friday 2026-10-30 · 12:20 PM]', "[This is its file, `show.md`:]", "r"])]]);
    expect(first?.api_key).toBe("fixture-key");
    expect(turnsOf(second)).toEqual([["user", wakeShown("12:40 PM", [
      "Nothing has been said in this thread since your last wake here.",
      wroteLast("40 minutes ago", 'your home thread "main"'),
      '[User\'s status: "home" for 38 minutes, "asleep" for 34 minutes]',
    ], ['[Your schedule "show" came due at Friday 2026-10-30 · 12:40 PM]', "[This is its file, `show.md`:]", "r"])]]);
  });
});

test("a wake whose schedule names no thread runs for home, is shown what was said there and is told where it is, word for word, runs for the limit its schedule asks for, and what it sends is posted in home under what set it off", async () => {
  await withCharacter(async ({ runtime, script, workspace, say, thread }) => {
    await writeFile(join(workspace, "tide.md"), "---\nscheduled:\n  every: 10m\n  limit: 45m\n---\nLook at the tide.\n");
    await writeFile(join(workspace, "long.md"), "---\nscheduled:\n  every: 10m\n  limit: 9h\n  cooldown: 50m\n---\nStay a while.\n");
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    script.sends = "The tide is out."; script.closing = "Done.";
    await fires(runtime, 11);

    const due = (name: string, time: string): string => `[Your schedule "${name}" came due at Friday 2026-10-30 · ${time}]`;
    const fired = [due("long", "12:11 PM"), "[This is its file, `long.md`:]", "Stay a while.", due("tide", "12:11 PM"), "[This is its file, `tide.md`:]", "Look at the tide."];
    expect(script.wakes.map((request) => [request.model, request.context?.call_type, request.context?.thread])).toEqual([
      ["claude-fixture", "wake", "main"],
      ["claude-fixture", "wake_tool_loop", "main"],
    ]);
    expect(turnsOf(script.wakes[0])).toEqual([["user", homeWakeShown("12:11 PM", [
      `The last of what was said in this thread:\n\n${said("User", "12:00 PM", "hello")}\n\n${said("you", "12:00 PM", "reply to: hello")}`,
      wroteLast("11 minutes ago"),
    ], fired, "2 hours", "105 minutes")]]);
    const home = await thread("main");
    expect(stored(home)).toEqual([["user", "", "hello"], ["assistant", "", "reply to: hello"], ["assistant", "autonomous", "The tide is out."]]);
    expect(home.at(-1)?.wake).toEqual({ at: new Date(T0 + 11 * MINUTE).toISOString(), thread: "main", set_off: `${due("long", "12:11 PM")}\n\n${due("tide", "12:11 PM")}` });
    expect(stored(await thread("wakes"))).toEqual([
      ["user", "autonomous", homeWakeShown("12:11 PM", [], fired, "2 hours", "105 minutes").replace("[wake]", '[wake in "main"]')],
      ["assistant", "", ""],
      ["user", "", "<SOUL.md>"],
      ["assistant", "", "Done."],
    ]);

    script.wakes.length = 0;
    await fires(runtime, 21);
    expect(turnsOf(script.wakes[0])).toEqual([["user", homeWakeShown("12:21 PM", [
      "Nothing has been said in this thread since your last wake here.",
      wroteLast("21 minutes ago"),
    ], [due("tide", "12:21 PM"), "[This is its file, `tide.md`:]", "Look at the tide."], "45 minutes", "37 minutes")]]);
  }, (app) => {
    app.wakes.wake_cooldown = ConfigDuration.fromSecs(60);
    app.wakes.max_idle_wakes = 10;
  });
});

test("the model and settings the user chose for wakes hold in whichever thread a wake runs", async () => {
  await withCharacter(async ({ runtime, script, say, wakeNow, command }) => {
    await runtime.registry.createThread("ada", "ring");
    expect((await command("set_model_setting", { key: "reasoning_effort", value: "low", background_task: "wake" })).type).toBe("command_output");
    await say("hello");
    await wakeNow();
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0, file: "show.md", thread: "ring" });
    await runtime.autonomy.runDue();
    expect(script.wakes.map((request) => [request.context?.thread, request.model, request.provider_options?.reasoning_effort])).toEqual([
      ["main", "claude-pinned", "low"], ["main", "claude-pinned", "low"], ["ring", "claude-pinned", "low"], ["ring", "claude-pinned", "low"],
    ]);
    expect(script.replies.map((request) => request.model)).toEqual(["claude-fixture"]);
    const asked = script.wakes[0];
    expect((asked?.system ?? []).map((block) => block.text).join("\n")).toContain("Ada");
    expect((asked?.tools ?? []).map((tool) => tool.name)).toEqual(["read", "bash"]);
  }, (app) => {
    app.wakes.model = "pinned";
    app.wakes.max_idle_wakes = 10;
  });
});

test("a model chosen for wakes that isn't in the catalog, or can't be called, leaves wakes on the chat model", async () => {
  await withCharacter(async ({ script, say, wakeNow }) => {
    await say("hello");
    await wakeNow();
    expect(script.wakes.map((request) => request.model)).toEqual(["claude-fixture", "claude-fixture"]);
  }, (app) => { app.wakes.model = "missing"; });

  await withCharacter(async ({ runtime, script, say, wakeNow, thread }) => {
    const pinned = runtime.config.models.chat.get("chat.pinned");
    if (pinned === undefined) throw new Error("no pinned model");
    runtime.config.models.chat.set("chat.keyless", { ...pinned, name: "keyless", qualifiedName: "chat.keyless", apiKeyEnv: "SHORE_NO_SUCH_KEY" });
    await say("hello");
    await wakeNow();
    expect(script.wakes.map((request) => request.model)).toEqual(["claude-fixture", "claude-fixture"]);
    expect((await thread("main")).at(-1)?.content).toBe("I found the keeper's log.");
  }, (app) => { app.wakes.model = "keyless"; });
});

test("a model chosen for wakes is used, and takes their settings, even when its provider's list keeps it out of the pickers", async () => {
  await withCharacter(async ({ runtime, script, say, wakeNow, command }) => {
    await say("hello");
    runtime.registry.setRuntimeEffectiveConfig("ada", {
      ...runtime.registry.effectiveConfig("ada"),
      providers: ProviderRegistry.fromSection({ anthropic: { sdk: "anthropic", api_key_env: KEY_ENV, discover: true, ignore_models: ["claude-tucked-*"] } }),
    });
    await wakeNow();
    expect(script.wakes.map((request) => request.model)).toEqual(["claude-tucked-away", "claude-tucked-away"]);
    expect(await command("model_settings", { background_task: "wake" })).toMatchObject({ type: "command_output", data: { model: "anthropic:claude-tucked-away" } });
  }, (app) => { app.wakes.model = "anthropic:claude-tucked-away"; });
});

test("a wake set off by a schedule can hand on from whichever thread it is for, and one that was itself handed over can't, even when a schedule joined it", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    script.sends = undefined; script.closing = "Done.";
    const refused = { text: "io: a wake can't be handed on from here", failed: true };

    at(10);
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "Tell part one.", at: T0 + 10 * MINUTE, file: "show.md", thread: "ring" });
    script.beatTool = shellCall("wake_in_thread", { thread: "garden", reason: "Water the beans." });
    await runtime.autonomy.runDue();
    expect(lastToolResult(await thread("wakes"))).toEqual({
      text: 'Shore will wake you for "garden" for up to 30 minutes, once this turn is over.', failed: false,
    });

    at(11);
    script.beatTool = shellCall("wake_in_thread", { thread: "ring", reason: "And back." });
    await runtime.autonomy.runDue();
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["ring", "ring", "garden", "garden"]);
    expect(lastToolResult(await thread("wakes"))).toEqual(refused);

    at(12);
    runtime.autonomy.wakeFor("ada", { name: "weeds", reason: "Pull the weeds.", at: T0 + 12 * MINUTE, file: "weeds.md", thread: "garden" });
    runtime.autonomy.requestWake("ada", { name: "", from: "main", reason: "Tie up the beans.", at: T0 + 12 * MINUTE, thread: "garden" }, false);
    script.beatTool = shellCall("wake_in_thread", { thread: "ring", reason: "And back." });
    await runtime.autonomy.runDue();
    expect(setOffBy(turnsOf(script.wakes.at(-2)).at(-1)?.[1])).toEqual([
      '[Your schedule "weeds" came due at Friday 2026-10-30 · 12:12 PM]',
      "[This is its file, `weeds.md`:]",
      '[You asked for this wake from "main" at Friday 2026-10-30 · 12:12 PM: Tie up the beans.]',
    ]);
    expect(lastToolResult(await thread("wakes"))).toEqual(refused);
    at(13);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(6);
  }, handOff());
});

test("a wake whose request can't be built, or that a budget holds back, leaves its thread untouched and the log says why", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    const pinned = runtime.config.models.chat.get("chat.pinned");
    if (pinned === undefined) throw new Error("no pinned model");
    runtime.config.models.chat.set("chat.keyless", { ...pinned, name: "keyless", qualifiedName: "chat.keyless", apiKeyEnv: "SHORE_NO_SUCH_KEY" });
    await runtime.registry.setThreadModel("ada", "ring", "keyless");
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + 20 * MINUTE, file: "show.md", thread: "ring" });
    at(20);
    await runtime.autonomy.runDue();
    expect(script.wakes).toEqual([]);
    expect(await thread("ring")).toEqual([]);
    expect(runtime.autonomy.log("ada", 100).map((event) => [event.kind, event.detail]).slice(-2)).toEqual([
      ["tick_fired", 'Woken in "ring" by trigger "show"'],
      ["call_failed", "Wake could not build its request: MissingApiKey: API key environment variable SHORE_NO_SUCH_KEY is not set"],
    ]);
  });

  await withCharacter(async ({ runtime, script, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + 20 * MINUTE, file: "show.md", thread: "ring" });
    at(20);
    await runtime.autonomy.runDue();
    expect(script.wakes).toEqual([]);
    expect(await thread("ring")).toEqual([]);
    expect(runtime.autonomy.log("ada", 100).map((event) => [event.kind, event.detail]).slice(-2)).toEqual([
      ["tick_fired", 'Woken in "ring" by trigger "show"'],
      ["budget_paused", 'Wake paused before round 0 — budget "beats" is over its month limit ($0.00/$0.00); resets 2026-11-01 12:00 AM'],
    ]);
  }, (app) => {
    app.budgets = [{
      name: "beats", period: "month", cost_usd: 0, warn_fractions: [], limit_action: "block", character: undefined, provider: undefined,
      api_key: undefined, model: undefined, call_type: "wake", usage_kinds: [], allow_compaction: false,
      reset_hour: undefined, reset_day_of_week: undefined, reset_day_of_month: undefined, pace_period: undefined,
      pace_action: undefined, pace_warn_fractions: undefined, warn_action: undefined, pace_warn_action: undefined,
    }];
  });
});

test("a wake started by hand runs at the next look, one for a dormant character is dropped with word of how to change that, and making the character active again starts nothing by itself", async () => {
  await withCharacter(async ({ runtime, script, say, command }) => {
    const answered = async (name: string): Promise<unknown> => {
      const reply = await command(name, {});
      return reply.type === "command_output" ? reply.data : reply;
    };
    expect(await answered("session_activate")).toEqual({ character: "ada", registered: true, keepalive: { status: "off" }, triggers: "Active" });
    await say("hello");
    at(1);
    expect(await answered("wake_now")).toEqual({ status: "queued", character: "ada" });
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(2);

    expect(await answered("set_dormant")).toEqual({ status: "dormant", character: "ada" });
    expect(await answered("session_activate")).toEqual({ character: "ada", registered: false, keepalive: { status: "off" }, triggers: "Dormant" });
    expect(await answered("wake_now")).toEqual({
      status: "queued", character: "ada",
      warning: "ada is dormant, so nothing wakes them and this wake is dropped. Run `shore dormant --off` first.",
    });
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(2);

    expect(await answered("set_active")).toEqual({ status: "active", character: "ada" });
    expect(runtime.autonomy.status("ada")?.state).toBe("Active");
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(2);
  });
});

test("with daemon.cache_forensics on a reply's request says where to keep what was sent, and with it off it says nothing", async () => {
  const asked = async (forensics: boolean): Promise<unknown[]> => {
    const seen: unknown[] = [];
    await withCharacter(async ({ runtime, script, say }) => {
      await say("hello");
      seen.push(script.replies[0]?.context?.forensics_dir, runtime.config.dirs.cache);
    }, (app) => { app.daemon.cache_forensics = forensics; });
    return seen;
  };
  const [on, cacheDir] = await asked(true);
  expect(on).toBe(cacheDir);
  expect(typeof cacheDir).toBe("string");
  expect((await asked(false))[0]).toBeUndefined();
});

test("a wake for a character left with no chat model at all is skipped, and the log says so", async () => {
  await withCharacter(async ({ runtime, script, say, thread, wakeNow }) => {
    await say("hello");
    runtime.config.models.chat.clear();
    at(20);
    await wakeNow();
    expect(script.wakes).toEqual([]);
    expect((await thread("main")).map((message) => message.content)).toEqual(["hello", "reply to: hello"]);
    expect(runtime.autonomy.log("ada", 100).map((event) => [event.kind, event.detail]).slice(-2)).toEqual([
      ["tick_fired", 'Woken in "main" by a start by hand'],
      ["call_failed", "Wake skipped: no chat model resolves"],
    ]);
  });
});
