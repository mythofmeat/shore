import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { compact, type CompactContext } from "../src/commands/compact.ts";
import { commandCatalogue } from "../src/commands/registry.ts";
import { operationPolicy } from "../src/operations/policy.ts";
import { required } from "../src/util/required.ts";
import { CommandError } from "../src/commands/errors.ts";

import { archiveKey, characterDataDir } from "../src/config/dirs.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { HISTORY_DB_FILE, HistoryStore } from "../src/engine/history_store.ts";
import { MessageStore } from "../src/engine/message_store.ts";
import { markThreadRead } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import type { GenerateResponse } from "../src/llm/types.ts";
import { shoreLog } from "../src/log.ts";
import { priorContext } from "../src/memory/compaction/archive.ts";
import { tryBeginCompaction } from "../src/memory/compaction/manager.ts";
import type { HandoverAsk, HandoverDeps } from "../src/memory/compaction/handover.ts";
import { effectiveConfig, readArchivedSegment, runCompactionPass, type CompactionRunDeps } from "../src/memory/compaction/run.ts";
import { CompactionError } from "../src/memory/compaction/types.ts";
import { ensureActivePromptSnapshot, loadActivePromptFile, pendingDeferredEditPaths, queueDeferredEdit } from "../src/memory/deferred_edits.ts";
import { NO_PRIOR_CONTEXT } from "../src/engine/segments.ts";
import { characterWorkspace } from "../src/tools/character_workspace.ts";
import { HANDOVER, writes } from "./support/handover.ts";
import { rejectionOf } from "./support/outcome.ts";
import { NO_MCP } from "./support/rebuild.ts";
import { until } from "./support/until.ts";
import { testTmp } from "./support/tmp.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";
import * as conversations from "../src/storage/conversations.ts";

function said(id: string, role: Message["role"], text: string, extra: Partial<Message> = {}): Message {
  return { msg_id: id, role, content: text, images: [], content_blocks: [{ type: "text", text }], timestamp: "2026-11-18T10:00:00.000Z", ...extra };
}

const TALK = [said("a", "user", "is the lamp lit"), said("b", "assistant", "it is"), said("c", "user", "and the door"), said("d", "assistant", "shut")];

const HOME_ONLY: Record<string, readonly Message[]> = { main: TALK };

async function world(threads = HOME_ONLY): Promise<{ config: LoadedConfig; data: string; archived: (thread: string) => number; active: (thread: string) => string }> {
  const root = await mkdtemp(testTmp("shore-compact-command-"));
  const data = join(root, "data");
  mkdirSync(join(root, "config", "characters", "ada", "workspace"), { recursive: true });
  for (const [thread, messages] of Object.entries(threads)) {
    mkdirSync(join(data, "ada", "threads", thread), { recursive: true });
    writeConversation(conversationOf(data, "ada", thread), messages.map((message) => `${JSON.stringify(message)}\n`).join(""));
  }
  const app = promptedAppConfig();
  app.compaction.keep_recent_turns = 0;
  app.chat.model = "fixture";
  const models = emptyCatalog();
  models.chat.set("chat.fixture", {
    name: "fixture", qualifiedName: "chat.fixture", category: "chat", providerKey: "anthropic",
    sdk: "anthropic", modelId: "claude-fixture", apiKeyEnv: "SHORE_COMPACT_COMMAND_KEY", maxContextTokens: 200_000, maxOutputTokens: 4096,
  });
  const config: LoadedConfig = {
    app, models, providers: ProviderRegistry.empty(), rawTable: undefined,
    dirs: { config: join(root, "config"), data, cache: join(root, "cache"), runtime: join(root, "runtime") },
  };
  return {
    config, data,
    archived: (thread) => {
      const store = HistoryStore.open(join(data, HISTORY_DB_FILE));
      try {
        return store.entries(archiveKey("ada", thread)).length;
      } finally {
        store.close();
      }
    },
    active: (thread) => (conversations.readConversation(conversationOf(data, "ada", thread)) ?? ""),
  };
}

const reply = (text: string): GenerateResponse => ({
  model: "claude-fixture", content: text, content_blocks: [{ type: "text", text }], finish_reason: "end_turn",
  usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 },
});

function command(config: LoadedConfig, generate: HandoverDeps["generate"] = async () => reply(`<label>The lamp is lit</label>\n<handover>\n${HANDOVER}\n</handover>`)): CompactContext {
  return { config, handover: { ...NO_MCP, env: { SHORE_COMPACT_COMMAND_KEY: "fixture-key" }, generate } };
}

const engine = (thread: string) => ({ characterName: "ada", thread });

describe("compacting from a command", () => {
  test("archives the thread it is asked in, says what it archived and kept, and has the cached request looked at for that thread only when it archived", async () => {
    const w = await world({ main: TALK, side: TALK });
    const repointed: unknown[][] = [];
    const ctx = { ...command(w.config), repoint: async (...args: unknown[]) => { repointed.push(args); } };
    expect(await compact(engine("side"), ctx, { keep_turns: 1 })).toEqual({
      status: "rotated", character: "ada", dry_run: false, compacted_turns: 1, retained_turns: 1, handover: HANDOVER,
    });
    expect([w.archived("side"), w.archived("main"), repointed]).toEqual([1, 0, [["ada", w.config, "side"]]]);
    expect(await compact(engine("main"), { ...ctx, handover: { ...ctx.handover, generate: () => Promise.reject(new Error("a dry run asks no model")) } }, { keep_turns: 1, dry_run: true })).toEqual({
      status: "rotated", character: "ada", dry_run: true, compacted_turns: 1, retained_turns: 1,
    });
    expect([w.archived("main"), repointed.length]).toEqual([0, 1]);
  });

  test("a thread with no more turns than are normally kept is archived whole, unless how many to keep was said", async () => {
    const w = await world();
    w.config.app.compaction.keep_recent_turns = 2;
    expect(await compact(engine("main"), command(w.config), {})).toMatchObject({ compacted_turns: 2, retained_turns: 0 });
    expect(w.archived("main")).toBe(1);
  });

  test("as many of the latest turns stay as are normally kept, or as was said, and the older ones move into a segment", async () => {
    const turns = Array.from({ length: 10 }, (_, at) => [said(`u${String(at)}`, "user", "is the lamp lit"), said(`a${String(at)}`, "assistant", "it is")]);
    const w = await world({ normal: turns.flat(), five: turns.flat(), none: turns.flat() });
    w.config.app.compaction.keep_recent_turns = 2;
    const ids = (messages: readonly Message[]) => messages.map((message) => message.msg_id);
    for (const [thread, args, archived] of [["normal", {}, 8], ["five", { keep_turns: 5 }, 5], ["none", { keep_turns: 0 }, 10]] as const) {
      expect(await compact(engine(thread), command(w.config), { ...args, dry_run: true })).not.toHaveProperty("kept_unread");
      expect(await compact(engine(thread), command(w.config), args)).toMatchObject({ compacted_turns: archived, retained_turns: 10 - archived });
      expect(ids(readArchivedSegment(w.data, "ada", thread, 0))).toEqual(ids(turns.slice(0, archived).flat()));
      expect(ids(w.active(thread).split("\n").filter(Boolean).map((line) => JSON.parse(line) as Message))).toEqual(ids(turns.slice(archived).flat()));
    }
  });

  test("a reply the user hasn't read stays in the thread when no turns are kept, and everything before it moves into a segment", async () => {
    const unread = said("d", "assistant", "shut", { timestamp: "2026-11-18T10:05:00.000Z" });
    const w = await world({ main: [...TALK.slice(0, 3), unread] });
    markThreadRead(w.data, "ada", "main", Date.parse("2026-11-18T10:01:00.000Z"));
    expect(await compact(engine("main"), command(w.config), { keep_turns: 0, dry_run: true })).toMatchObject({ compacted_turns: 2, retained_turns: 0, kept_unread: true });
    expect(await compact(engine("main"), command(w.config), { keep_turns: 0 })).toMatchObject({ compacted_turns: 2, retained_turns: 0, kept_unread: true });
    expect(readArchivedSegment(w.data, "ada", "main", 0).map((message) => message.msg_id)).toEqual(["a", "b", "c"]);
    expect(w.active("main").split("\n").filter(Boolean)).toEqual([JSON.stringify(unread)]);
  });

  test("says why when there is nothing to archive, the thread is already being compacted or the handover can't be written, and archives nothing", async () => {
    const w = await world({ main: TALK, empty: [] });
    const refusal = async (thread: string, args: Parameters<typeof compact>[2], ctx = command(w.config)) => {
      const error = await rejectionOf(compact(engine(thread), ctx, args)) as CommandError;
      return [error.code, error.message];
    };
    expect(await refusal("empty", {})).toEqual(["invalid_request", "Thread is empty; nothing to compact."]);
    expect(await refusal("main", { keep_turns: 9 })).toEqual(["invalid_request", "Nothing to archive: thread has 2 turns and keep_turns is 9. Use a smaller keep_turns value."]);
    expect(await refusal("main", { keep_turns: 2 })).toEqual(["invalid_request", "Nothing to archive: thread has 2 turns and keep_turns is 2. Use a smaller keep_turns value."]);
    const guard = tryBeginCompaction(w.data, "ada", "main");
    expect(await refusal("main", {})).toEqual(["busy", "Thread main is already being compacted"]);
    guard?.release();
    expect(await refusal("main", {}, command(w.config, () => Promise.reject(new Error("overloaded"))))).toEqual(["provider_error", "Failed to generate handover (nothing archived): overloaded"]);
    const keyless = command(w.config);
    expect(await refusal("main", {}, { ...keyless, handover: { ...keyless.handover, env: {} } })).toEqual(["provider_error", "Failed to generate handover (nothing archived): API key environment variable SHORE_COMPACT_COMMAND_KEY is not set. Add a key in Settings › Providers or set SHORE_COMPACT_COMMAND_KEY."]);
    expect([w.archived("main"), w.active("main").split("\n").filter(Boolean)]).toEqual([0, TALK.map((message) => JSON.stringify(message))]);
  });

  test("asks with what the handover should focus on when there is something, and hands on the signal that stops it", async () => {
    const w = await world({ main: TALK, side: TALK, spare: TALK });
    const asked: [string, AbortSignal | undefined][] = [];
    const ctx = command(w.config, async (request, _model, _character, options) => {
      asked.push([JSON.stringify(request.messages.at(-1)), options.signal]);
      return reply(HANDOVER);
    });
    const { signal } = new AbortController();
    await compact(engine("main"), { ...ctx, signal }, { focus: " the oil " });
    await compact(engine("side"), ctx, { focus: "  " });
    await compact(engine("spare"), ctx, {});
    expect(asked.map(([text, stop]) => [/focus on: ([^\\]*)/.exec(text)?.[1], stop === signal])).toEqual([["the oil", true], [undefined, false], [undefined, false]]);
  });

  test("without a handover asks no model, isn't announced as under way, and starts the thread with neither a new handover nor the one it had", async () => {
    const w = await world({ main: TALK, side: TALK });
    const began: string[] = [];
    const ctx = { ...command(w.config, () => Promise.reject(new Error("no model is asked"))), underWay: (_character: string, thread: string) => { began.push(thread); return () => {}; } };
    await compact(engine("main"), command(w.config), { keep_turns: 1 });
    expect(priorContext(w.data, "ada", "main").handover).toBe(HANDOVER);
    const { active } = w;
    expect(await compact(engine("main"), ctx, { keep_turns: 0, handover: false })).toEqual({ status: "rotated", character: "ada", dry_run: false, compacted_turns: 1, retained_turns: 0 });
    expect([w.archived("main"), active("main"), began]).toEqual([2, "", []]);
    expect(priorContext(w.data, "ada", "main")).toMatchObject({ archived: true, handover: undefined });
    expect(await compact(engine("side"), ctx, { keep_turns: 1, handover: false, dry_run: true })).toEqual({ status: "rotated", character: "ada", dry_run: true, compacted_turns: 1, retained_turns: 1 });
    const error = await rejectionOf(compact(engine("side"), ctx, { handover: false, focus: "the oil" })) as CommandError;
    expect([error.code, error.message, w.archived("side")]).toEqual(["invalid_request", "focus only applies when a handover is generated", 0]);
  });

  test("tries again with nothing kept when there is too little to keep, and says why that try failed in the same words", async () => {
    const w = await world({ main: TALK, side: TALK });
    expect(await compact(engine("main"), command(w.config), {})).toMatchObject({ compacted_turns: 2, retained_turns: 0 });
    const error = await rejectionOf(compact(engine("side"), command(w.config, () => Promise.reject(new Error("overloaded"))), {})) as CommandError;
    expect([error.code, error.message, w.archived("side")]).toEqual(["provider_error", "Failed to generate handover (nothing archived): overloaded", 0]);
  });

  test("is under way from when the handover is asked for until the pass ends, however it ends, and never for a preview or a refusal", async () => {
    const w = await world({ main: TALK, side: TALK, empty: [] });
    const steps: string[] = [];
    const underWay = (character: string, thread: string) => {
      steps.push(`${character}/${thread} began`);
      return () => {
        const free = tryBeginCompaction(w.data, character, thread);
        free?.release();
        steps.push(`${character}/${thread} ended, ${free === undefined ? "still held" : "free"}`);
      };
    };
    const tracked = (generate?: HandoverDeps["generate"]) => ({ ...command(w.config, generate), underWay });
    await compact(engine("main"), tracked(), { keep_turns: 1, dry_run: true });
    await rejectionOf(compact(engine("main"), tracked(), { keep_turns: 9 }));
    await rejectionOf(compact(engine("empty"), tracked(), {}));
    expect(steps).toEqual([]);
    await rejectionOf(compact(engine("main"), tracked(() => { steps.push("asked"); return Promise.reject(new Error("overloaded")); }), {}));
    expect(steps.splice(0)).toEqual(["ada/main began", "asked", "ada/main ended, free"]);
    await compact(engine("side"), tracked(), {});
    expect(steps, "a thread with too little to keep is tried again with nothing kept, and only the try that asks counts").toEqual(["ada/side began", "ada/side ended, free"]);
    expect(w.archived("side")).toBe(1);
  });

  test("passes on a failure to write the archive as it is", async () => {
    const w = await world();
    const write = spyOn(conversations, "writeConversation").mockImplementation(() => {
      throw new Error("disk full");
    });
    try {
      const rejection = await rejectionOf(compact(engine("main"), command(w.config), {}));
      expect(rejection).toBeInstanceOf(CompactionError);
      expect(String(rejection)).toContain("failed to write retained messages: disk full");
    } finally {
      write.mockRestore();
    }
    const unread = new Error("disk gone");
    const load = spyOn(MessageStore, "loadWithRaw").mockRejectedValue(unread);
    try {
      expect(await rejectionOf(compact(engine("main"), command(w.config), {}))).toBe(unread);
    } finally {
      load.mockRestore();
    }
  });

  test("applies the prompt-file edits the conversation put off, so the next turn's prompt has them", async () => {
    const w = await world();
    const home = characterDataDir(w.data, "ada");
    const workspace = characterWorkspace(w.config, "ada");
    await Bun.write(join(w.config.dirs.config, "characters", "ada", "workspace", "MEMORY.md"), "the lamp is lit\n");
    await ensureActivePromptSnapshot(home, workspace, "main");
    await Bun.write(join(w.config.dirs.config, "characters", "ada", "workspace", "MEMORY.md"), "the lamp is out\n");
    await queueDeferredEdit(home, "MEMORY.md", "main");
    expect([await loadActivePromptFile(home, "MEMORY.md", "main"), await pendingDeferredEditPaths(home, "main")]).toEqual(["the lamp is lit\n", ["MEMORY.md"]]);
    await compact(engine("main"), command(w.config), { keep_turns: 1 });
    expect([await loadActivePromptFile(home, "MEMORY.md", "main"), await pendingDeferredEditPaths(home, "main")]).toEqual(["the lamp is out\n", []]);
  });

  test("a dry run only reads and asks nothing first, while compacting for real asks for the archive to be confirmed", () => {
    for (const [name, confirmation] of [["compact", "archive"], ["purge", "delete"]] as const) {
      const operation = required(commandCatalogue().find((each) => each.name === name));
      expect(operationPolicy(operation, { dry_run: true })).toMatchObject({ effects: ["read"], confirmation: "none" });
      expect([operationPolicy(operation, { dry_run: false }).confirmation, operationPolicy(operation, {}).confirmation]).toEqual([confirmation, confirmation]);
    }
  });
});

describe("an archive", () => {
  test("of older messages that changed while the handover was being written isn't made, and what the user wrote meanwhile stays when they didn't", async () => {
    const w = await world({ main: TALK, side: TALK });
    const meanwhile = (thread: string, change: (lines: string) => string): CompactionRunDeps => ({ config: w.config, handover: async () => {
      writeConversation(conversationOf(w.data, "ada", thread), change(w.active(thread)));
      return { text: HANDOVER };
    } });
    const refused = await rejectionOf(runCompactionPass("ada", meanwhile("main", (lines) => lines.replaceAll("is the lamp lit", "was the lamp lit")), { thread: "main" }));
    expect([(refused as CompactionError).kind, (refused as CompactionError).message, w.archived("main")]).toEqual(["changed", "Older messages changed during compaction (nothing archived). Try compacting again.", 0]);
    const late = said("e", "user", "one more thing");
    await runCompactionPass("ada", meanwhile("side", (lines) => `${lines}${JSON.stringify(late)}\n`), { thread: "side" });
    expect([w.archived("side"), w.active("side").split("\n").filter(Boolean).map((line) => (JSON.parse(line) as Message).msg_id)]).toEqual([1, ["e"]]);
  });

  test("takes a wake's reply at the end with the rest", async () => {
    const wake = said("e", "assistant", "a note from a wake", { origin: "autonomous" });
    const w = await world({ main: [...TALK, wake] });
    await runCompactionPass("ada", { config: w.config, handover: writes() }, { thread: "main" });
    expect(w.active("main")).toBe("");
  });

  test("asks for the handover without holding the thread or the character, so another thread can be compacted meanwhile and the same one can't", async () => {
    const w = await world({ main: TALK, side: TALK });
    const started = Promise.withResolvers<void>();
    const written = Promise.withResolvers<void>();
    const first = runCompactionPass("ada", { config: w.config, handover: async () => { started.resolve(); await written.promise; return { text: HANDOVER }; } }, { thread: "main" });
    await started.promise;
    expect(await rejectionOf(runCompactionPass("ada", { config: w.config, handover: writes() }, { thread: "main" }))).toMatchObject({ kind: "busy", message: "Thread main is already being compacted" });
    await runCompactionPass("ada", { config: w.config, handover: writes() }, { thread: "side" });
    expect([w.archived("main"), w.archived("side")]).toEqual([0, 1]);
    written.resolve();
    await first;
    expect(w.archived("main")).toBe(1);
    await runCompactionPass("ada", { config: w.config, handover: writes() }, { thread: "main" }).catch((error: unknown) => { expect((error as CompactionError).kind).toBe("insufficient_messages"); });
  });

  test("waits for a fork or another archive of the character to finish before it moves anything", async () => {
    const w = await world();
    const guard = required(tryBeginCompaction(w.data, "ada"));
    const asked: HandoverAsk[] = [];
    let done = false;
    const pass = runCompactionPass("ada", { config: w.config, handover: writes(undefined, asked) }, {}).then(() => { done = true; });
    await until(() => asked.length === 1, "the handover being asked for");
    await Bun.sleep(20);
    expect([done, w.archived("main")]).toEqual([false, 0]);
    guard.release();
    await pass;
    expect(w.archived("main")).toBe(1);
  });

  test("stopped while its handover was being written archives nothing, and the thread can be compacted again", async () => {
    const w = await world();
    const stop = new AbortController();
    expect(String(await rejectionOf(runCompactionPass("ada", { config: w.config, handover: async () => { stop.abort(new Error("stopped by the user")); return { text: HANDOVER }; } }, { signal: stop.signal })))).toContain("stopped by the user");
    expect(w.archived("main")).toBe(0);
    await runCompactionPass("ada", { config: w.config, handover: writes() }, {});
    expect(w.archived("main")).toBe(1);
  });

  test("asks for a handover of the whole conversation, with the turns it keeps and what to focus on, and stores it and its label with the segment it closed", async () => {
    const w = await world();
    const asked: HandoverAsk[] = [];
    const outcome = await runCompactionPass("ada", { config: w.config, handover: writes({ text: HANDOVER, label: "The lamp is lit" }, asked) }, { keepTurnsOverride: 1, focus: "the lamp" });
    expect(asked.map((ask) => [ask.character, ask.thread, ask.messages.map((message) => message.msg_id), ask.keepTurns, ask.focus])).toEqual([["ada", "main", ["a", "b", "c", "d"], 1, "the lamp"]]);
    expect(outcome).toEqual({ conversationId: "ada", dryRun: false, compactedTurns: 1, retainedTurns: 1, handover: HANDOVER });
    expect(priorContext(w.data, "ada", "main").handover).toBe(HANDOVER);
    const store = HistoryStore.open(join(w.data, HISTORY_DB_FILE));
    try {
      expect(store.entries(archiveKey("ada", "main")).map((entry) => [entry.label, entry.handover])).toEqual([["The lamp is lit", HANDOVER]]);
    } finally {
      store.close();
    }
  });

  test("is made all the same when the cached request can't be repointed, which the log says", async () => {
    const w = await world();
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      await runCompactionPass("ada", { config: w.config, handover: writes(), afterArchive: () => Promise.reject(new Error("no request")) }, { thread: "main" });
      expect([w.archived("main"), warned.mock.calls.map(([line]) => String(line))]).toEqual([1, ["shore: failed to repoint the cached request after compacting ada/main: Error: no request"]]);
    } finally {
      warned.mockRestore();
    }
  });
});

describe("what a compaction starts from", () => {
  test("the character's own config, or the global one when the character's can't be loaded, which the log says", async () => {
    const w = await world();
    expect(effectiveConfig("ada", w.config)).toBe(w.config);
    writeFileSync(join(w.config.dirs.config, "characters", "ada", "config.toml"), "not = [toml");
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      expect(effectiveConfig("ada", w.config)).toBe(w.config);
      expect(String(warned.mock.calls[0]?.[0])).toStartWith("shore: character config failed to load for ada; compacting under the global config: ");
    } finally {
      warned.mockRestore();
    }
  });

  test("a data folder with nothing stored has no prior context, and looking for one stores nothing", async () => {
    const data = await mkdtemp(testTmp("shore-compact-command-"));
    expect(priorContext(data, "ada", "main")).toEqual(NO_PRIOR_CONTEXT);
    expect(existsSync(join(data, HISTORY_DB_FILE))).toBe(false);
  });
});
