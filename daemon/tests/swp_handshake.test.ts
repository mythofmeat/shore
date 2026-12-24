import { expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { EngineCharacterNotFound } from "../src/characters.ts";
import { loadConfig } from "../src/config/loader.ts";
import { emptyPreferences, saveGlobalPreferences } from "../src/config/preferences.ts";
import type { ConversationEngine } from "../src/engine/conversation.ts";
import type { ThreadRecord } from "../src/engine/threads.ts";
import type { SegmentSummary } from "../src/protocol/operations.ts";
import type { Message } from "../src/protocol/types.ts";
import { buildHandshakeProvider, HistorySnapshotError, type HandshakeRegistry } from "../src/swp/handshake.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const said: Message = { msg_id: "u1", role: "user", content: "hello", images: [], content_blocks: [{ type: "text", text: "hello" }], timestamp: "2026-11-29T09:00:00Z" };
const segment = { index: 2, message_count: 9 } as unknown as SegmentSummary;

async function world(selected?: () => string | undefined) {
  const root = await mkdtemp(testTmp("swp-handshake-"));
  const data = join(root, "data");
  await mkdir(data, { recursive: true });
  await writeFile(join(root, "config.toml"), '[chat]\nmodel = "anthropic:claude-x"\n[providers.anthropic]\napi_key_env = "K"\n');
  const config = loadConfig(join(root, "config.toml"), { env: { SHORE_CONFIG_DIR: root, SHORE_DATA_DIR: data, SHORE_CACHE_DIR: join(root, "cache"), K: "k" }, onWarn: () => {} });
  saveGlobalPreferences(config.dirs.data, { ...emptyPreferences(), selected: { provider: "anthropic", modelId: "claude-y" } });
  const opened: (readonly [string, string | undefined])[] = [];
  const failures: Record<string, unknown> = { broken: new Error("the archive is unreadable"), locked: { toString: () => "the lock is held" } };
  const engine = (thread: string) => ({
    thread,
    historySnapshot: () => ({ messages: [said], revision: 4, selected_character: "ada", ...(thread === "garden" ? { previous_segment: segment, handover: "the lamp is lit" } : {}) }),
  }) as unknown as ConversationEngine;
  const registry: HandshakeRegistry = {
    availableCharacters: () => ["ada", "bo"],
    ...(selected === undefined ? {} : { selectedCharacter: selected }),
    globalConfig: () => config,
    effectiveConfig: (name) => {
      if (typeof name !== "string") throw new Error("no character has no config of its own");
      return config;
    },
    getOrCreate: async (name, thread) => {
      opened.push([name, thread]);
      if (name === "ghost") throw new EngineCharacterNotFound(name);
      if (name in failures) throw failures[name] as Error;
      return engine(thread ?? "main");
    },
    listThreads: (name) => name === "ada" ? [{ id: "garden", chat_model: "anthropic:claude-z" } as ThreadRecord, { id: "attic" } as ThreadRecord] : [],
  };
  return { provider: buildHandshakeProvider(registry), opened };
}

test("a hello lists every available character, and names the one selected only when there is one", async () => {
  expect(await (await world()).provider.hello()).toStrictEqual({ characters: [{ name: "ada" }, { name: "bo" }] });
  expect(await (await world(() => "bo")).provider.hello()).toStrictEqual({ characters: [{ name: "ada" }, { name: "bo" }], selected: "bo" });
  expect(await (await world(() => undefined)).provider.hello()).toStrictEqual({ characters: [{ name: "ada" }, { name: "bo" }] });
});

test("a history for no character holds nothing, names the configured model, and opens no conversation", async () => {
  const w = await world();
  expect(await w.provider.history(null, null)).toStrictEqual({
    messages: [], previousSegment: null, handover: null, config: { active_model: "anthropic:claude-x" }, selectedCharacter: null, selectedThread: null, revision: 0,
  });
  expect(w.opened).toEqual([]);
});

test("a history for a character that doesn't exist holds nothing, though it names the model that character would use", async () => {
  const w = await world();
  expect(await w.provider.history("ghost", null)).toStrictEqual({
    messages: [], previousSegment: null, handover: null, config: { active_model: "anthropic:claude-y" }, selectedCharacter: null, selectedThread: null, revision: 0,
  });
  expect(w.opened).toEqual([["ghost", undefined]]);
});

test("a history for a character opens the thread asked for when it has one, else its usual one, and names the model that thread uses", async () => {
  const w = await world();
  expect(await w.provider.history("ada", "garden")).toStrictEqual({
    messages: [said], previousSegment: segment, handover: "the lamp is lit", config: { active_model: "anthropic:claude-z" }, selectedCharacter: "ada", selectedThread: "garden", revision: 4,
  });
  expect(await w.provider.history("ada", "nowhere")).toStrictEqual({
    messages: [said], previousSegment: null, handover: null, config: { active_model: "anthropic:claude-y" }, selectedCharacter: "ada", selectedThread: "main", revision: 4,
  });
  await w.provider.history("ada", null);
  await w.provider.history("ada");
  expect(w.opened).toEqual([["ada", "garden"], ["ada", undefined], ["ada", undefined], ["ada", undefined]]);
});

test("a character whose conversation can't be opened is an internal error that names it and says why", async () => {
  const w = await world();
  const broken = await rejectionOf(w.provider.history("broken", null));
  expect(broken).toBeInstanceOf(HistorySnapshotError);
  expect(broken).toMatchObject({ name: "HistorySnapshotError", code: "internal_error", character: "broken", message: "could not load \"broken\"'s conversation: the archive is unreadable" });
  expect(await rejectionOf(w.provider.history("locked", null))).toMatchObject({ message: "could not load \"locked\"'s conversation: the lock is held" });
});

test("selecting a character opens it on the thread asked for, and selecting one that doesn't exist, or none, selects nothing", async () => {
  const w = await world();
  expect(await w.provider.select("ada", "garden")).toEqual({ character: "ada", thread: "garden" });
  expect(await w.provider.select("ghost", "garden")).toEqual({ character: null, thread: null });
  expect(await w.provider.select(null, "garden")).toEqual({ character: null, thread: null });
  expect(w.opened).toEqual([["ada", "garden"], ["ghost", undefined]]);
});
