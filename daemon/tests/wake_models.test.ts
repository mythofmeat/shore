import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { shellCall } from "./support/self.ts";
import { join } from "node:path";

import { ConfigDuration } from "../src/config/duration.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { changePresence } from "../src/autonomy/presence.ts";
import { restoreTestEnv, unsetTestEnv } from "./support/env.ts";
import { KEY_ENV, MINUTE, T0, at, fires, handOff, lastToolResult, stored, turnsOf, wakeShown, withCharacter, wroteLast } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

test("a wake opens with the user's statuses while any is on and with none of what a wake elsewhere ended on, and is made with the keys Shore was started with", async () => {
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
      runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + minutes * MINUTE, file: "show.md" });
      at(minutes);
      await runtime.autonomy.runDue();
    }
    const [first, , second] = script.wakes;
    expect(turnsOf(first)).toEqual([["user", wakeShown("12:20 PM", [
      wroteLast("20 minutes ago", 'your home thread "main"'),
      '[User\'s status: "home" for 18 minutes, "asleep" for 14 minutes]',
    ], ['[Your schedule "show" came due at Friday 2026-10-30 · 12:20 PM]', "[This is its file, `show.md`:]", "r"])]]);
    expect(first?.api_key).toBe("fixture-key");
    expect(turnsOf(second)).toEqual([["user", wakeShown("12:40 PM", [
      wroteLast("40 minutes ago", 'your home thread "main"'),
      '[User\'s status: "home" for 38 minutes, "asleep" for 34 minutes]',
    ], ['[Your schedule "show" came due at Friday 2026-10-30 · 12:40 PM]', "[This is its file, `show.md`:]", "r"])]]);
  });
});

test("schedules due together each wake in their own conversation, told where they are word for word, each for the limit it asks for, and what each sends is posted there below its working", async () => {
  await withCharacter(async ({ runtime, script, workspace, say, thread }) => {
    await writeFile(join(workspace, "tide.md"), "---\nscheduled:\n  every: 10m\n  limit: 45m\n---\nLook at the tide.\n");
    await writeFile(join(workspace, "long.md"), "---\nscheduled:\n  every: 10m\n  limit: 9h\n  cooldown: 50m\n---\nStay a while.\n");
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    script.sends = "The tide is out."; script.closing = "Done.";
    await fires(runtime, 11);

    const due = (name: string, time: string): string => `[Your schedule "${name}" came due at Friday 2026-10-30 · ${time}]`;
    const fired = (name: string, time: string, text: string): string[] => [due(name, time), `[This is its file, \`${name}.md\`:]`, text];
    expect(script.wakes.map((request) => [request.model, request.context?.call_type, request.context?.thread])).toEqual([
      ["claude-fixture", "wake", "long"],
      ["claude-fixture", "wake_tool_loop", "long"],
      ["claude-fixture", "wake", "tide"],
      ["claude-fixture", "wake_tool_loop", "tide"],
    ]);
    expect(turnsOf(script.wakes[0])).toEqual([["user", wakeShown("12:11 PM", [
      wroteLast("11 minutes ago", 'your home thread "main"'),
    ], fired("long", "12:11 PM", "Stay a while."), "2 hours", "105 minutes", "long")]]);
    expect(turnsOf(script.wakes[2])).toEqual([["user", wakeShown("12:11 PM", [
      wroteLast("11 minutes ago", 'your home thread "main"'),
    ], fired("tide", "12:11 PM", "Look at the tide."), "45 minutes", "37 minutes", "tide")]]);
    expect(stored(await thread("main"))).toEqual([["user", "", "hello"], ["assistant", "", "reply to: hello"]]);
    const tide = await thread("tide");
    expect(stored(tide)).toEqual([
      ["user", "autonomous", wakeShown("12:11 PM", [], fired("tide", "12:11 PM", "Look at the tide."), "45 minutes", "37 minutes", "tide")],
      ["assistant", "", ""],
      ["user", "", "<SOUL.md>"],
      ["assistant", "", "Done."],
      ["assistant", "autonomous", "The tide is out."],
    ]);
    expect(tide.at(-1)?.wake).toEqual({ at: new Date(T0 + 11 * MINUTE).toISOString(), thread: "tide" });

    script.wakes.length = 0;
    await fires(runtime, 21);
    expect(turnsOf(script.wakes[0])).toEqual([["user", wakeShown("12:21 PM", [
      wroteLast("21 minutes ago", 'your home thread "main"'),
    ], fired("tide", "12:21 PM", "Look at the tide."), "45 minutes", "37 minutes", "tide")]]);
  }, (app) => {
    app.wakes.wake_cooldown = ConfigDuration.fromSecs(60);
    app.wakes.max_idle_wakes = 10;
  });
});

test("the model and settings the user chose for wakes hold wherever a wake runs", async () => {
  await withCharacter(async ({ runtime, script, say, wakeNow, command }) => {
    await runtime.registry.createThread("ada", "ring");
    expect((await command("set_model_setting", { key: "reasoning_effort", value: "low", background_task: "wake" })).type).toBe("command_output");
    await say("hello");
    await wakeNow();
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0, file: "show.md" });
    await runtime.autonomy.runDue();
    expect(script.wakes.map((request) => [request.context?.thread, request.model, request.provider_options?.reasoning_effort])).toEqual([
      ["one-offs", "claude-pinned", "low"], ["one-offs", "claude-pinned", "low"], ["show", "claude-pinned", "low"], ["show", "claude-pinned", "low"],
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
    expect((await thread("one-offs")).at(-1)?.content).toBe("I found the keeper's log.");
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

test("a wake set off by a schedule can ask for a wake, and the wake it asked for can't ask for another", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    script.sends = undefined; script.closing = "Done.";

    at(10);
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "Tell part one.", at: T0 + 10 * MINUTE, file: "show.md" });
    script.beatTool = shellCall("wake_in_thread", { reason: "Water the beans.", when: "1m" });
    await runtime.autonomy.runDue();
    expect(lastToolResult(await thread("show"))).toEqual({
      text: 'Wake 1 starts Friday 2026-10-30 · 12:11 PM and may run for 30 minutes. It runs in "one-offs", and what it sends is posted there.\nIf you are dormant then, it is dropped, and you are told.', failed: false,
    });

    at(11);
    script.beatTool = shellCall("wake_in_thread", { reason: "And back." });
    await runtime.autonomy.runDue();
    expect(script.wakes.map((request) => request.context?.thread)).toEqual(["show", "show", "one-offs", "one-offs"]);
    expect(lastToolResult(await thread("one-offs"))).toEqual({ text: "io: a wake can't be asked for from here: one you asked for can't ask for another", failed: true });
    at(13);
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(4);
  }, handOff());
});

test("a wake whose request can't be built, or that a budget holds back, leaves its conversation untouched and the log says why", async () => {
  await withCharacter(async ({ runtime, script, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    const pinned = runtime.config.models.chat.get("chat.pinned");
    if (pinned === undefined) throw new Error("no pinned model");
    runtime.config.models.chat.set("chat.keyless", { ...pinned, name: "keyless", qualifiedName: "chat.keyless", apiKeyEnv: "SHORE_NO_SUCH_KEY" });
    await runtime.registry.ensureFeedThread("ada", "show");
    await runtime.registry.setThreadModel("ada", "show", "keyless");
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + 20 * MINUTE, file: "show.md" });
    at(20);
    await runtime.autonomy.runDue();
    expect(script.wakes).toEqual([]);
    expect(await thread("show")).toEqual([]);
    expect(runtime.autonomy.log("ada", 100).map((event) => [event.kind, event.detail]).slice(-2)).toEqual([
      ["tick_fired", 'Woken in "show" by schedule "show"'],
      ["call_failed", "Wake could not build its request: MissingApiKey: API key environment variable SHORE_NO_SUCH_KEY is not set"],
    ]);
  });

  await withCharacter(async ({ runtime, script, say, thread }) => {
    await runtime.registry.createThread("ada", "ring");
    await say("hello");
    runtime.autonomy.wakeFor("ada", { name: "show", reason: "r", at: T0 + 20 * MINUTE, file: "show.md" });
    at(20);
    await runtime.autonomy.runDue();
    expect(script.wakes).toEqual([]);
    expect(await thread("show")).toEqual([]);
    expect(runtime.autonomy.log("ada", 100).map((event) => [event.kind, event.detail]).slice(-2)).toEqual([
      ["tick_fired", 'Woken in "show" by schedule "show"'],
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
      ["tick_fired", 'Woken in "one-offs" by a start by hand'],
      ["call_failed", "Wake skipped: no chat model resolves"],
    ]);
  });
});
