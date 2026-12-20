import { describe, expect, spyOn, test } from "bun:test";

import type { LoadedConfig } from "../src/config/loader.ts";
import { afterCommand, afterConfigurationCommand, type DispatchContext, type DispatchRuntime } from "../src/handler/command_dispatch.ts";
import { shoreLog } from "../src/log.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { SessionRouter } from "../src/swp/session.ts";
import type { HistorySnapshot } from "../src/swp/handshake.ts";
import { outcomeOf } from "./support/outcome.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";

function configWith(cacheForensics: boolean): LoadedConfig {
  const app = promptedAppConfig();
  app.daemon.cache_forensics = cacheForensics;
  return { app } as LoadedConfig;
}

interface World {
  ctx: DispatchContext;
  router: SessionRouter;
  frames: Map<number, ServerMessage[]>;
  refreshed: unknown[][];
  done: unknown[][];
  asked: unknown[][];
}

function world(options: { reloaded?: LoadedConfig; warm?: string; history?: () => Promise<HistorySnapshot> } = {}): World {
  const router = new SessionRouter();
  const frames = new Map<number, ServerMessage[]>();
  for (const id of [1, 2]) {
    const received: ServerMessage[] = [];
    frames.set(id, received);
    router.registerSession({ id, clientType: "test", clientName: `test-${String(id)}`, capabilities: [], character: null, thread: null }, (message) => {
      received.push(message);
      return Promise.resolve();
    });
    router.setSelectedCharacter(id, "ada");
  }
  const refreshed: unknown[][] = [];
  const done: unknown[][] = [];
  const asked: unknown[][] = [];
  const running = configWith(false);
  const runtime: DispatchRuntime = {
    globalConfig: () => running,
    reloadGlobalConfig: () => options.reloaded,
    setEffectiveConfig: (character, config) => { done.push(["character config", character, config.app.daemon.cache_forensics]); },
    refreshCachedRequest: (...args) => { refreshed.push(args); },
    latestThread: () => "main",
    cachedCharacters: () => ["ada", "bo", "cy"],
    warmThread: (character) => character === "ada" ? options.warm : `${character}-warm`,
    threadsChanged: (character, thread) => { done.push(["threads changed", character, thread]); },
    applyReloadedConfig: (config) => {
      done.push(["applied", config.app.daemon.cache_forensics]);
      return Promise.resolve({ characterDiscoveryChanged: true, droppedEngines: 2 });
    },
  };
  const handshake = {
    history: (character: string, thread?: string) => {
      asked.push([character, thread]);
      return options.history?.() ?? Promise.resolve({ messages: [], previousSegment: null, handover: null, config: {}, selectedCharacter: character, selectedThread: thread ?? null, revision: 1 });
    },
  };
  const ctx = { character: "ada", config: configWith(true), sessionId: 1, rid: "r-1", runtime, router, handshake } as unknown as DispatchContext;
  return { ctx, router, frames, refreshed, done, asked };
}

describe("after a config command", () => {
  test("an applied reload adopts the config it loaded and says what it invalidated, keeping the restart list it came with", async () => {
    const { ctx, done } = world();
    const data = { applied: true, restart_required: ["[notifications]"], invalidated: { earlier: true } };
    expect(await afterConfigurationCommand("config_reload", {}, data, ctx)).toEqual({
      applied: true,
      restart_required: ["[notifications]"],
      invalidated: { earlier: true, character_discovery: true, merged_character_configs: true, removed_character_engines: 2 },
    });
    expect(done).toEqual([["applied", true]]);
  });

  test("a reload that wasn't applied reads the config again only to say what would need a restart", async () => {
    const changed = world({ reloaded: configWith(true) });
    expect(await afterConfigurationCommand("config_reload", {}, { applied: false }, changed.ctx)).toEqual({ applied: false, restart_required: ["[daemon]"] });
    const same = world({ reloaded: configWith(false) });
    expect(await afterConfigurationCommand("config_reload", {}, { applied: false, restart_required: ["[notifications]"] }, same.ctx)).toEqual({ applied: false, restart_required: ["[notifications]"] });
    expect(await afterConfigurationCommand("config_reload", {}, {}, same.ctx)).toEqual({ restart_required: [] });
    expect([changed.done, same.done]).toEqual([[], []]);
  });

  test("a reload whose config can't be read again, or whose result isn't an object, is passed on as it is", async () => {
    const data = { applied: false };
    expect(await afterConfigurationCommand("config_reload", {}, data, world().ctx)).toBe(data);
    expect(await afterConfigurationCommand("config_reload", {}, "reloaded", world({ reloaded: configWith(true) }).ctx)).toBe("reloaded");
  });

  test("setting a value updates the character's config when there is one, and says what it invalidated", async () => {
    const characterless = world();
    const data = { key: "chat.model", value: "fast" };
    expect(await afterConfigurationCommand("config", { key: "chat.model", value: "fast" }, data, { config: configWith(true), runtime: characterless.ctx.runtime })).toEqual({ ...data, invalidated: { merged_character_configs: true } });
    const selected = world();
    await afterCommand("config", { key: "chat.model", value: "fast" }, data, selected.ctx);
    expect([characterless.done, selected.done]).toEqual([[], [["character config", "ada", true]]]);
  });

  test("reading a value, or a command that isn't about config, changes nothing", async () => {
    const { ctx, done } = world();
    const data = { key: "chat.model", value: "fast" };
    expect(await afterConfigurationCommand("config", { key: "chat.model" }, data, ctx)).toBe(data);
    expect(await afterConfigurationCommand("config", { key: 1, value: "fast" }, data, ctx)).toBe(data);
    expect(await afterConfigurationCommand("status", { key: "chat.model", value: "fast" }, data, ctx)).toBe(data);
    expect(done).toEqual([]);
  });
});

describe("after a chat model change", () => {
  test("switching the model rebuilds the cached request of the session's thread, or of the latest one when it has none, and says so", async () => {
    const { ctx, router, refreshed } = world();
    router.setSelectedThread(1, "side");
    expect(await afterCommand("switch_model", { name: "fast" }, { model: "fast" }, ctx)).toEqual({ model: "fast", invalidated: { cached_request: true } });
    await afterCommand("reset_model", {}, {}, { ...ctx, sessionId: 2 });
    expect(refreshed).toEqual([["ada", "model_change", "side"], ["ada", "model_change", "main"]]);
  });

  test("a switch with no model named, or arguments that aren't an object, leaves the chat's request alone", async () => {
    const { ctx, refreshed } = world();
    const data = { model: "fast" };
    for (const [name, args] of [
      ["switch_model", {}], ["switch_model", "fast"], ["reset_model", "fast"], ["reset_model", null],
    ] as const) {
      expect(await afterCommand(name, args, data, ctx)).toBe(data);
    }
    expect(refreshed).toEqual([]);
  });

  test("a model setting refreshes with its own reason, and a global one refreshes every other cached character on its warm thread", async () => {
    const run = async (args: Record<string, unknown>, name = "set_model_setting") => {
      const { ctx, refreshed } = world();
      await afterCommand(name, args, {}, ctx);
      return refreshed;
    };
    expect(await run({ scope: "global" })).toEqual([["ada", "model_setting_change", "main"], ["bo", "model_setting_change", "bo-warm"], ["cy", "model_setting_change", "cy-warm"]]);
    expect(await run({ scope: "character" })).toEqual([["ada", "model_setting_change", "main"]]);
    expect(await run({ name: "fast", scope: "global" }, "switch_model")).toEqual([["ada", "model_change", "main"]]);
  });

  test("a result that isn't an object is passed on as it is", async () => {
    const { ctx, refreshed } = world();
    expect(await afterCommand("switch_model", { name: "fast" }, "switched", ctx)).toBe("switched");
    expect(await afterCommand("switch_model", { name: "fast" }, null, ctx)).toBeNull();
    expect(refreshed).toHaveLength(2);
  });
});

describe("after a thread switch", () => {
  test("a switch to another thread moves the session there, shows it that thread, rebuilds its cached request and says so", async () => {
    const { ctx, router, frames, refreshed } = world();
    const data = { thread: "side", changed: true };
    expect(await afterCommand("switch_thread", { name: "side" }, data, ctx)).toEqual({ ...data, selected_thread: "side", invalidated: { cached_request: true } });
    expect([router.threadFor(1), frames.get(1)?.map((frame) => [frame.type, "rid" in frame ? frame.rid : null]), refreshed]).toEqual(["side", [["history", "r-1"]], [["ada", "thread_change", "side"]]]);
  });

  test("a resync shows the thread again and changes nothing else, and a switch to the same thread without one does nothing", async () => {
    const { ctx, frames, refreshed, asked } = world();
    const data = { thread: "main", changed: false };
    expect(await afterCommand("switch_thread", { name: "main", resync: true }, data, ctx)).toBe(data);
    expect([frames.get(1)?.length, refreshed]).toEqual([1, []]);
    expect(await afterCommand("switch_thread", { name: "main" }, data, ctx)).toBe(data);
    expect(await afterCommand("switch_thread", "main", data, ctx)).toBe(data);
    expect(await afterCommand("switch_thread", { name: "main", resync: "yes" }, data, ctx)).toBe(data);
    expect([frames.get(1)?.length, asked]).toEqual([1, [["ada", "main"]]]);
  });

  test("a result that names no thread does nothing", async () => {
    const { ctx, router, asked } = world();
    const data = { changed: true };
    expect(await afterCommand("switch_thread", { name: "side" }, data, ctx)).toBe(data);
    expect([router.threadFor(1), asked]).toEqual([null, []]);
  });

  test("a thread whose history can't be loaded leaves the session where it was, and the caller gets the error", async () => {
    const { ctx, router, refreshed } = world({ history: () => Promise.reject(new Error("history unreadable")) });
    router.setSelectedThread(1, "main");
    expect(await outcomeOf(afterCommand("switch_thread", { name: "side" }, { thread: "side", changed: true }, ctx))).toThrow("history unreadable");
    expect([router.threadFor(1), refreshed]).toEqual(["main", []]);
  });
});

describe("after a character switch", () => {
  test("the session is shown the character it switched to", async () => {
    const { ctx, router, frames } = world();
    router.setSelectedCharacter(1, "bo");
    await afterCommand("switch_character", { name: "ada" }, { character: "ada" }, ctx);
    expect([router.characterFor(1), frames.get(1)?.map((frame) => [frame.type, "rid" in frame ? frame.rid : null])]).toEqual(["ada", [["history", "r-1"]]]);
  });

  test("the session stays on the thread it was shown, even when none was named, so a thread that later becomes the latest doesn't take it along", async () => {
    const { ctx, router } = world();
    router.setSelectedCharacter(1, "bo");
    ctx.handshake.history = (character, thread) => Promise.resolve({ messages: [], previousSegment: null, handover: null, config: {}, selectedCharacter: character, selectedThread: thread ?? "main", revision: 1 } as unknown as HistorySnapshot);
    await afterCommand("switch_character", { name: "ada" }, { character: "ada" }, ctx);
    expect(router.threadFor(1)).toBe("main");
    await afterCommand("switch_character", { name: "ada", thread: "side" }, { character: "ada" }, ctx);
    expect(router.threadFor(1)).toBe("side");
  });

  test("a thread named with it has its cached request rebuilt, unless it is the one kept warm, or the latest when none is", async () => {
    const refreshedFor = async (warm: string | undefined, thread: string | undefined): Promise<unknown[][]> => {
      const { ctx, refreshed } = world(warm === undefined ? {} : { warm });
      await afterCommand("switch_character", { name: "ada", ...(thread === undefined ? {} : { thread }) }, { character: "ada" }, ctx);
      return refreshed;
    };
    const side = [["ada", "thread_change", "side"]];
    expect([await refreshedFor(undefined, undefined), await refreshedFor(undefined, "main"), await refreshedFor(undefined, "side"), await refreshedFor("side", "side"), await refreshedFor("main", "side"), await refreshedFor("side", "main")]).toEqual([
      [], [], side, [], side, [["ada", "thread_change", "main"]],
    ]);
  });

  test("a character whose history can't be loaded leaves the session on the character and thread it had, and the caller gets the error", async () => {
    const { ctx, router, frames } = world({ history: () => Promise.reject(new Error("history unreadable")) });
    router.setSelectedCharacter(1, "bo");
    router.setSelectedThread(1, "notes");
    expect(await outcomeOf(afterCommand("switch_character", { name: "ada", thread: "side" }, { character: "ada" }, ctx))).toThrow("history unreadable");
    expect([router.characterFor(1), router.threadFor(1), frames.get(1)]).toEqual(["bo", "notes", []]);
  });
});

describe("after archiving a thread", () => {
  test("a thread nobody is on and nothing keeps warm only reports the change", async () => {
    const { ctx, asked, done, refreshed } = world({ warm: "main" });
    expect(await afterCommand("archive_thread", { name: "side" }, {}, ctx)).toEqual({});
    expect([asked, refreshed, done]).toEqual([[], [], [["threads changed", "ada", "side"]]]);
  });

  test("the one session on it is moved to the latest of the others and shown that one", async () => {
    const { ctx, router, frames, done } = world({ warm: "main" });
    router.setSelectedThread(1, "side");
    await afterCommand("archive_thread", { name: "side" }, {}, ctx);
    expect([router.threadFor(1), frames.get(1)?.map((frame) => frame.type), done]).toEqual(["main", ["history"], [["threads changed", "ada", "side"]]]);
  });

  test("only the other sessions moved off it are reported as moved, not the one that archived it", async () => {
    const { ctx, router } = world({ warm: "main" });
    const moved: number[] = [];
    router.observeMoves((sessionId) => { moved.push(sessionId); });
    for (const id of [1, 2]) router.setSelectedThread(id, "side");
    await afterCommand("archive_thread", { name: "side" }, {}, ctx);
    expect(moved).toEqual([2]);
  });

  test("when the latest of the others can't be loaded the sessions still move there and the change is still reported", async () => {
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      const { ctx, router, frames, done } = world({ warm: "main", history: () => Promise.reject(new Error("history unreadable")) });
      router.setSelectedThread(1, "side");
      await afterCommand("archive_thread", { name: "side" }, {}, ctx);
      expect([router.threadFor(1), frames.get(1), done]).toEqual(["main", [], [["threads changed", "ada", "side"]]]);
      expect(warned.mock.calls.map(([line]) => String(line))).toEqual(["shore: could not show ada/main to sessions moved off an archived thread: Error: history unreadable"]);
    } finally {
      warned.mockRestore();
    }
  });

  test("sessions on any of several archived together are moved once, to a thread that is left, and one change is reported", async () => {
    const { ctx, router, frames, refreshed, done } = world({ warm: "pond" });
    router.setSelectedThread(1, "side");
    router.setSelectedThread(2, "pond");
    expect(await afterCommand("archive_thread", { name: ["side", "pond"] }, {}, ctx)).toEqual({});
    expect([router.threadFor(1), router.threadFor(2), frames.get(1)?.length, frames.get(2)?.length]).toEqual(["main", "main", 1, 1]);
    expect([refreshed, done]).toEqual([[["ada", "thread_change", "main"]], [["threads changed", "ada", "side"]]]);
  });

  test.each([[{}], [{ name: [] }], [null]])("with no thread named nothing happens: %j", async (args) => {
    const { ctx, asked, done, refreshed } = world();
    expect(await afterCommand("archive_thread", args, {}, ctx)).toEqual({});
    expect([asked, refreshed, done]).toEqual([[], [], []]);
  });
});

describe("after archiving a project, or bringing one back", () => {
  test("sessions on any of its threads are moved to the latest of the others, the warm one's request is rebuilt there, and one change is reported", async () => {
    const { ctx, router, frames, refreshed, done } = world({ warm: "pond" });
    router.setSelectedThread(1, "beans");
    router.setSelectedThread(2, "pond");
    expect(await afterCommand("edit_project", { id: "garden", archived: true }, { threads: ["beans", "pond"] }, ctx)).toEqual({ threads: ["beans", "pond"] });
    expect([router.threadFor(1), router.threadFor(2), frames.get(1)?.length, frames.get(2)?.length]).toEqual(["main", "main", 1, 1]);
    expect([refreshed, done]).toEqual([[["ada", "thread_change", "main"]], [["threads changed", "ada", "beans"]]]);
  });

  test("a session on another thread stays there, and its request is left alone", async () => {
    const { ctx, router, frames, refreshed } = world({ warm: "side" });
    router.setSelectedThread(1, "side");
    await afterCommand("edit_project", { id: "garden", archived: true }, { threads: ["beans"] }, ctx);
    expect([router.threadFor(1), frames.get(1), refreshed]).toEqual(["side", [], []]);
  });

  test.each([{ threads: ["beans", "pond"] }, { threads: ["beans"] }])("threads that came back are reported and nobody is moved: %j", async (data) => {
    const { ctx, router, asked, done, refreshed } = world({ warm: "beans" });
    router.setSelectedThread(1, "beans");
    await afterCommand("edit_project", { id: "garden", archived: false }, data, ctx);
    expect([router.threadFor(1), asked, refreshed, done]).toEqual(["beans", [], [], [["threads changed", "ada", "beans"]]]);
  });

  test("an edit that moved no threads, or whose result isn't an object, changes nothing", async () => {
    const { ctx, asked, done, refreshed } = world();
    for (const data of [{}, { threads: [] }, { threads: "beans" }, null]) await afterCommand("edit_project", { id: "garden", archived: true }, data, ctx);
    expect([asked, refreshed, done]).toEqual([[], [], []]);
  });
});

describe("after choosing a thread's model", () => {
  test("a model for a thread other than the one being talked in leaves the cached request alone", async () => {
    const { ctx, router, refreshed } = world();
    router.setSelectedThread(1, "side");
    const data = { character: "ada" };
    expect(await afterCommand("thread_model", { name: "main" }, data, ctx)).toBe(data);
    expect(await afterCommand("thread_model", {}, data, ctx)).toBe(data);
    expect(await afterCommand("thread_model", { name: "side" }, data, ctx)).toEqual({ ...data, invalidated: { cached_request: true } });
    expect(refreshed).toEqual([["ada", "model_change", "side"]]);
  });

  test("an effort for the thread being talked in rebuilds the cached request as a setting change, and for another thread leaves it alone", async () => {
    const { ctx, router, refreshed } = world();
    router.setSelectedThread(1, "side");
    const data = { character: "ada" };
    expect(await afterCommand("thread_effort", { name: "main", effort: "high" }, data, ctx)).toBe(data);
    expect(await afterCommand("thread_effort", { name: "side", effort: "high" }, data, ctx)).toEqual({ ...data, invalidated: { cached_request: true } });
    expect(refreshed).toEqual([["ada", "model_setting_change", "side"]]);
  });
});
