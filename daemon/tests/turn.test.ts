
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { defaultAppConfig } from "../src/config/app.ts";
import { archiveKey } from "../src/config/dirs.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { ConversationEngine } from "../src/engine/conversation.ts";
import { HISTORY_DB_FILE, HistoryStore } from "../src/engine/history_store.ts";
import { writeThreadsIndex } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import type { ServerMessage } from "../src/protocol/ServerMessage.ts";
import { appendUserTurn, archiveTrimmedTurns, bodyHasContent, contextTokensFor, emitPostPersistStreamEnd, ensureAndBackfillAutonomy, notifyUserMessageIfFresh, threadShouldCompact, type TurnAutonomy, type TurnContext } from "../src/handler/turn.ts";
import { tryBeginCompaction } from "../src/memory/compaction/manager.ts";
import { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { closeStorageConnections, withStorage } from "../src/storage/store.ts";
import { handlesUnder } from "./support/handles.ts";
import { Texts } from "../src/texts/texts.ts";
import { conversationOf, readConversation, writeConversation } from "../src/storage/conversations.ts";
import { asConversation } from "./support/storage.ts";

const MINTED_ID = "m_00000000-0000-4000-8000-000000000000";
const MINTED_TS = "2026-01-01T00:00:00-05:00";

async function tempRoot(): Promise<string> {
  return await mkdtemp(join(tmpdir(), "shore-turn-"));
}

interface Recorder {
  ctx: TurnContext;
  events: ServerMessage[];
  direct: ServerMessage[];
  backfills: { character: string; timestamps: Date[] }[];
}

function recorder(overrides: Partial<TurnAutonomy> = {}): Recorder {
  const events: ServerMessage[] = [];
  const direct: ServerMessage[] = [];
  const backfills: { character: string; timestamps: Date[] }[] = [];

  const autonomy: TurnAutonomy = {
    ensureState: () => true,
    needsActivityBackfill: () => true,
    backfillActivity: (character, timestamps) =>
      backfills.push({ character, timestamps: [...timestamps] }),
    onUserMessage: () => {},
    shouldCompactNow: () => false,
    onCompactionComplete: () => {},
    onCompactionFailed: () => {},
    ...overrides,
  };

  return {
    ctx: {
      emitEvent: (m) => events.push(m),
      sendDirect: (m) => direct.push(m),
      autonomy,
      now: () => MINTED_TS,
      newMessageId: () => MINTED_ID,
    },
    events,
    direct,
    backfills,
  };
}

async function seedCharacter(root: string, history: unknown[]): Promise<string> {
  const dataDir = join(root, "data");
  const charDir = join(dataDir, "ada");
  await mkdir(join(charDir, "threads", "main"), { recursive: true });
  if (history.length > 0) {
    writeConversation(asConversation(join(charDir, "threads", "main", "active.jsonl")), history.map((m) => JSON.stringify(m)).join("\n") + "\n");
  }
  return dataDir;
}

describe("appendUserTurn", () => {

  test("acceptance is confirmed only once the user turn is on disk, and never for a regen or an empty body", async () => {
    const root = await tempRoot();
    try {
      const dataDir = await seedCharacter(root, []);
      const rec = recorder();
      const saved: number[] = [];
      const ctx: TurnContext = { ...rec.ctx, accepted: async () => { saved.push((await ConversationEngine.load("ada", dataDir)).messages().length); } };
      const engine = await ConversationEngine.load("ada", dataDir);
      await appendUserTurn(ctx, engine, dataDir, "ada", { text: "", images: [], image_data: [] }, false, new Texts(), "empty");
      await appendUserTurn(ctx, engine, dataDir, "ada", { text: "hello", images: [], image_data: [] }, false, new Texts(), "send-1");
      await appendUserTurn(ctx, engine, dataDir, "ada", { text: "", images: [], image_data: [] }, true, new Texts(), "regen-1");
      expect(saved).toEqual([1]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("ensureAndBackfillAutonomy", () => {
  const NOW = new Date("2026-11-24T12:00:00Z");
  const DAY_MS = 24 * 60 * 60 * 1000;
  const WINDOW_MS = 90 * DAY_MS;
  const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();

  const said = (id: string, role: Message["role"], timestamp: string, more: Partial<Message> = {}): Message => ({
    msg_id: id, role, content: id, images: [], content_blocks: [{ type: "text", text: id }], timestamp, ...more,
  });
  const toolResults = (id: string, timestamp: string): Message =>
    said(id, "user", timestamp, { content_blocks: [{ type: "tool_result", tool_use_id: "t1", content: "done" }] });
  const wakeOpener = (id: string, timestamp: string): Message => said(id, "user", timestamp, { origin: "autonomous" });

  function loadedConfig(root: string, dataDir: string): LoadedConfig {
    return {
      app: defaultAppConfig(),
      models: emptyCatalog(),
      providers: ProviderRegistry.empty(),
      dirs: { config: join(root, "config"), data: dataDir, runtime: join(root, "runtime"), cache: join(root, "cache") },
      rawTable: undefined,
    };
  }

  async function storedCharacter(root: string, threads: Record<string, { active: Message[]; archived: Message[] }>): Promise<string> {
    const dataDir = join(root, "data");
    await mkdir(dataDir, { recursive: true });
    initializeDatabase(dataDir);
    await writeThreadsIndex(dataDir, "ada", {
      version: 1,
      home: "main",
      threads: Object.keys(threads).map((id) => ({ id, created_at: ago(200 * DAY_MS), compaction: true })),
    });
    const history = HistoryStore.open(join(dataDir, HISTORY_DB_FILE));
    try {
      for (const [id, { active, archived }] of Object.entries(threads)) {
        writeConversation(conversationOf(dataDir, "ada", id), active.map((m) => `${JSON.stringify(m)}\n`).join(""));
        if (archived.length > 0) history.putSegment(archiveKey("ada", id), 0, { file: HISTORY_DB_FILE, compacted_at: ago(DAY_MS) }, archived);
      }
    } finally {
      history.close();
    }
    return dataDir;
  }

  const times = (backfills: Recorder["backfills"]): [string, number[]][] =>
    backfills.map(({ character, timestamps }) => [character, timestamps.map((at) => NOW.getTime() - at.getTime()).sort((a, b) => b - a)]);

  test("the user's own messages from the last 90 days count once each, live and archived, from every thread, without reading an archived message or leaving anything open", async () => {
    const root = await tempRoot();
    try {
      const dataDir = await storedCharacter(root, {
        main: {
          active: [said("u-live", "user", ago(DAY_MS)), said("a-live", "assistant", ago(DAY_MS)), toolResults("t-live", ago(2 * DAY_MS)), wakeOpener("w-live", ago(3 * DAY_MS)), said("u-garbled", "user", "not a time")],
          archived: [said("u-edge", "user", ago(WINDOW_MS)), said("u-old", "user", ago(WINDOW_MS + 1)), said("u-month", "user", ago(30 * DAY_MS)), said("a-month", "assistant", ago(30 * DAY_MS)), toolResults("t-month", ago(30 * DAY_MS)), wakeOpener("w-month", ago(30 * DAY_MS))],
        },
        side: {
          active: [said("u-side", "user", ago(5 * DAY_MS))],
          archived: [said("u-side-old", "user", ago(40 * DAY_MS))],
        },
      });
      const bodies = new Database(join(dataDir, HISTORY_DB_FILE));
      bodies.run("DELETE FROM history_blobs");
      bodies.close();
      const rec = recorder();
      const engine = await ConversationEngine.load("ada", dataDir);
      const config = loadedConfig(root, dataDir);

      await ensureAndBackfillAutonomy(rec.ctx, engine, "ada", config, NOW);
      closeStorageConnections();
      const settled = handlesUnder(dataDir);
      await ensureAndBackfillAutonomy(rec.ctx, engine, "ada", config, NOW);
      closeStorageConnections();
      const after = handlesUnder(dataDir);
      engine.close();

      expect(after).toBe(settled);
      const expected: [string, number[]] = ["ada", [WINDOW_MS, 40 * DAY_MS, 30 * DAY_MS, 5 * DAY_MS, DAY_MS]];
      expect(times(rec.backfills)).toEqual([expected, expected]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a character already backfilled is still set up, and its history is not read again", async () => {
    const root = await tempRoot();
    try {
      const dataDir = await storedCharacter(root, { main: { active: [said("u-live", "user", ago(DAY_MS))], archived: [] } });
      const ensured: string[] = [];
      const rec = recorder({ ensureState: (character) => { ensured.push(character); return false; }, needsActivityBackfill: () => false });
      const engine = await ConversationEngine.load("ada", dataDir);
      await ensureAndBackfillAutonomy(rec.ctx, engine, "ada", loadedConfig(root, dataDir), NOW);
      engine.close();
      expect({ ensured, backfills: rec.backfills }).toEqual({ ensured: ["ada"], backfills: [] });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a thread whose archive can't be opened is passed over, and the threads after it still count", async () => {
    const root = await tempRoot();
    try {
      const dataDir = await storedCharacter(root, {
        main: { active: [], archived: [] },
        broken: { active: [said("u-broken", "user", ago(DAY_MS))], archived: [] },
        side: { active: [said("u-side", "user", ago(5 * DAY_MS))], archived: [] },
      });
      const history = HistoryStore.open(join(dataDir, HISTORY_DB_FILE));
      history.beginCompaction(archiveKey("ada", "broken"), { file: HISTORY_DB_FILE, compacted_at: ago(DAY_MS) }, [said("u-compacting", "user", ago(2 * DAY_MS))], "before\n", "after\n");
      history.close();
      const rec = recorder();
      const engine = await ConversationEngine.load("ada", dataDir);
      await ensureAndBackfillAutonomy(rec.ctx, engine, "ada", loadedConfig(root, dataDir), NOW);
      engine.close();
      expect(times(rec.backfills)).toEqual([["ada", [5 * DAY_MS]]]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("what a turn decides from its body and its result", () => {
  const usage = (input: number, read: number, write: number) => ({ input_tokens: input, output_tokens: 1, cache_read_tokens: read, cache_creation_tokens: write });

  test("a body has content when it has words, a picture it names or a picture it uploads", () => {
    const upload = { filename: "lamp.png", mime_type: "image/png", data: "" };
    expect([
      bodyHasContent({ text: "", images: [], image_data: [] }),
      bodyHasContent({ text: "hi", images: [], image_data: [] }),
      bodyHasContent({ text: "", images: ["lamp.png"], image_data: [] }),
      bodyHasContent({ text: "", images: [], image_data: [upload] }),
    ]).toEqual([false, true, true, true]);
  });

  test("the character's own time hears of a fresh message with content, and not of a regenerate or an empty body", () => {
    const heard: [string, number][] = [];
    const rec = recorder({ onUserMessage: (character, turns) => { heard.push([character, turns]); } });
    const engine = { userTurnCount: () => 3 } as unknown as Parameters<typeof notifyUserMessageIfFresh>[1];
    notifyUserMessageIfFresh(rec.ctx, engine, "ada", { text: "again", images: [], image_data: [] }, true);
    notifyUserMessageIfFresh(rec.ctx, engine, "ada", { text: "", images: [], image_data: [] }, false);
    expect(heard).toEqual([]);
    notifyUserMessageIfFresh(rec.ctx, engine, "ada", { text: "hello", images: [], image_data: [] }, false);
    expect(heard).toEqual([["ada", 3]]);
  });

  test("the context a reply used is its input and both kinds of cache, held to what fits in 64 bits", () => {
    expect(contextTokensFor(usage(10, 200, 3_000))).toBe(3_210);
    expect(contextTokensFor(usage(2 ** 64, 2 ** 64, 0))).toBe(2 ** 64);
  });

  test("the reply's last frame names the message it ended on, or none when nothing is there", () => {
    const rec = recorder();
    const result = { content: "done", model: "claude-fixture", finish_reason: "end_turn", usage: usage(1, 0, 0), timing: { total_ms: 1, time_to_first_token_ms: 1 }, tool_uses: [], content_blocks: [] };
    const engineWith = (messages: Message[]) => ({ messages: () => messages, currentRevision: () => 4 }) as unknown as Parameters<typeof emitPostPersistStreamEnd>[1];
    const message = (id: string, role: Message["role"]): Message => ({ msg_id: id, role, content: id, images: [], content_blocks: [{ type: "text", text: id }], timestamp: MINTED_TS });
    emitPostPersistStreamEnd(rec.ctx, engineWith([message("u1", "user"), message("a1", "assistant")]), "r-1", result);
    emitPostPersistStreamEnd(rec.ctx, engineWith([]), undefined, result);
    expect(rec.direct.map((frame) => frame.type === "stream_end" ? [frame.rid, frame.msg_id, frame.revision, frame.is_final] : [])).toEqual([["r-1", "a1", 4, true], [null, null, 4, true]]);
  });

  test("a side thread compacts once it reaches its turn limit or its token limit, a limit of zero being none", () => {
    const config = (maxTurns: number, maxTokens: number): LoadedConfig => {
      const app = defaultAppConfig();
      app.compaction = { ...app.compaction, enabled: true, min_turns: 1, max_turns: maxTurns, max_context_tokens: maxTokens };
      return { app, models: emptyCatalog(), providers: ProviderRegistry.empty(), dirs: { config: "", data: "", runtime: "", cache: "" }, rawTable: undefined };
    };
    expect([
      threadShouldCompact(config(1, 0), 1, 0, false),
      threadShouldCompact(config(0, 0), 5, 1_000_000, false),
      threadShouldCompact(config(0, 1), 1, 1, false),
      threadShouldCompact(config(0, 500), 1, 500, false),
      threadShouldCompact(config(0, 500), 1, 499, false),
    ]).toEqual([true, false, true, true, false]);
  });
});

describe("archiving the turns a thread trimmed without compacting", () => {
  const at = (minute: number): string => `2026-11-24T12:${String(minute).padStart(2, "0")}:00.000Z`;
  const said = (id: string, role: Message["role"], minute: number, more: Partial<Message> = {}): Message => ({
    msg_id: id, role, content: id, images: [], content_blocks: [{ type: "text", text: id }], timestamp: at(minute), ...more,
  });

  async function trimmed(active: Message[] | undefined, keepTurns: number, during?: (dataDir: string) => Promise<void>) {
    const root = await tempRoot();
    const dataDir = join(root, "data");
    await mkdir(dataDir, { recursive: true });
    initializeDatabase(dataDir);
    if (active !== undefined) writeConversation(conversationOf(dataDir, "ada", "main"), active.map((m) => `${JSON.stringify(m)}\n`).join(""));
    let reloads = 0;
    const refreshed: [string, string | undefined][] = [];
    const workspace = new CharacterWorkspace(join(root, "workspace"));
    const engine = { thread: "main", reload: async () => { reloads += 1; } };
    const run = async () => await archiveTrimmedTurns(dataDir, engine, "ada", workspace, keepTurns, () => at(59), {
      applyDeferredEdits: async (characterDir, handed, thread) => { refreshed.push([characterDir === join(dataDir, "ada") && handed === workspace ? "ada" : characterDir, thread]); },
    });
    if (during === undefined) await run();
    else await during(dataDir).then(run);
    const kept = active === undefined ? [] : (readConversation(conversationOf(dataDir, "ada", "main")) ?? "").split("\n").filter((line) => line !== "").map((line) => (JSON.parse(line) as Message).msg_id);
    return { kept, reloads, refreshed, root };
  }

  test("archive all but the turns kept, then reload the conversation and refresh its prompt files", async () => {
    const run = await trimmed([said("u1", "user", 1), said("a1", "assistant", 2), said("u2", "user", 3), said("a2", "assistant", 4), said("u3", "user", 5), said("a3", "assistant", 6)], 1);
    expect([run.kept, run.reloads, run.refreshed]).toEqual([["u3", "a3"], 1, [["ada", "main"]]]);
    const next = tryBeginCompaction(join(run.root, "data"), "ada");
    expect(next).toBeDefined();
    next?.release();
    await rm(run.root, { recursive: true, force: true });
  });

  test("keeping no turns archives everything, even what the character said on its own at the end", async () => {
    const run = await trimmed([said("u1", "user", 1), said("a1", "assistant", 2), said("a2", "assistant", 3, { origin: "autonomous" })], 0);
    expect(run.kept).toEqual([]);
    await rm(run.root, { recursive: true, force: true });
  });

  test("leave a thread with nothing to trim, one that can't be read, or one being compacted as it is", async () => {
    const short = await trimmed([said("u1", "user", 1), said("a1", "assistant", 2)], 1);
    expect([short.kept, short.reloads, short.refreshed]).toEqual([["u1", "a1"], 0, []]);
    const unreadable = await trimmed(undefined, 1, async (dataDir) => {
      withStorage(dataDir, (db) => {
        db.run("INSERT INTO conversations VALUES ('ada', 'main', 1)");
        db.run("INSERT INTO conversation_lines VALUES ('ada', 'main', 0, ?1)", [new Uint8Array([1, 2, 3])]);
      });
    });
    expect([unreadable.reloads, unreadable.refreshed]).toEqual([0, []]);
    const busy = await trimmed([said("u1", "user", 1), said("a1", "assistant", 2), said("u2", "user", 3), said("a2", "assistant", 4)], 1, async (dataDir) => {
      expect(tryBeginCompaction(dataDir, "ada")).toBeDefined();
    });
    expect([busy.kept, busy.reloads, busy.refreshed]).toEqual([["u1", "a1", "u2", "a2"], 0, []]);
    for (const run of [short, unreadable, busy]) await rm(run.root, { recursive: true, force: true });
  });
});
