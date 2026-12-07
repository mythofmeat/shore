import { describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { lastWroteNote } from "../src/autonomy/wake.ts";

import { CharacterRegistry } from "../src/characters.ts";
import { segments } from "../src/commands/segments.ts";
import { archiveKey, characterDataDir, threadDataDir } from "../src/config/dirs.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog, type ResolvedModel } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { ConversationEngine } from "../src/engine/conversation.ts";
import { HISTORY_DB_FILE } from "../src/engine/history_store.ts";
import { serializeMessages } from "../src/engine/message_store.ts";
import { assemblePrompt } from "../src/engine/prompt.ts";
import { NO_PRIOR_CONTEXT } from "../src/engine/segments.ts";
import { createThread, readThreadsIndex, writeThreadsIndex, type ThreadsIndex } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import { generationEngine } from "../src/handler/generation.ts";
import { buildGenerationRequest } from "../src/handler/setup.ts";
import { archiveAndRetain } from "../src/memory/compaction/archive.ts";
import { applyDeferredEdits } from "../src/memory/deferred_edits.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { characterWorkspace } from "../src/tools/character_workspace.ts";
import { chatLogRows } from "./support/chat_logs.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { outcomeOf } from "./support/outcome.ts";
import { required } from "../src/util/required.ts";
import { reliabilityGeneration } from "./support/reliability_generation.ts";
import { testTmp } from "./support/tmp.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { Texts } from "../src/texts/texts.ts";
import { conversationOf, readConversation, writeConversation } from "../src/storage/conversations.ts";

const NOW = "2026-11-01T10:00:00Z";

function message(id: string, text: string, timestamp: string, extra: Partial<Message> = {}): Message {
  return {
    msg_id: id,
    role: id.startsWith("u") ? "user" : "assistant",
    content: text,
    images: [],
    content_blocks: [{ type: "text", text }],
    timestamp,
    ...extra,
  };
}

async function archive(data: string, thread: string, messages: Message[], keep = 0): Promise<void> {
  const history = { dbPath: join(data, HISTORY_DB_FILE), archiveKey: archiveKey("frank", thread) };
  await archiveAndRetain(threadDataDir(data, "frank", thread), history, keep, serializeMessages(messages));
}

async function setup(): Promise<LoadedConfig> {
  const root = testTmp(`side-threads-${crypto.randomUUID()}`);
  const dirs = { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "run") };
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
  await mkdir(join(dirs.data, "frank"), { recursive: true });
  initializeDatabase(dirs.data);
  return { app: promptedAppConfig(), models: emptyCatalog(), providers: ProviderRegistry.empty(), dirs, rawTable: undefined };
}

const resolved = {
  name: "fixture",
  qualifiedName: "chat.fixture",
  category: "chat",
  providerKey: "anthropic",
  sdk: "anthropic",
  modelId: "claude-fixture",
  apiKeyEnv: "SHORE_SIDE_THREAD_KEY",
  maxContextTokens: 200_000,
  maxOutputTokens: 4096,
} as unknown as ResolvedModel;

async function registryWith(config: LoadedConfig, files: Record<string, string>): Promise<CharacterRegistry> {
  const workspace = characterWorkspace(config, "frank").dir;
  for (const [path, content] of Object.entries({ "SOUL.md": "Frank", ...files })) {
    await mkdir(join(workspace, path, ".."), { recursive: true });
    await writeFile(join(workspace, path), content);
  }
  return await CharacterRegistry.create(config.dirs.config, config.dirs.data, config);
}

async function systemText(config: LoadedConfig, thread: string, messages: Message[]): Promise<string> {
  const built = await buildGenerationRequest({
    engine: { thread, messages: () => messages, messagesThroughLastUserTurn: () => messages, priorContext: () => NO_PRIOR_CONTEXT },
    dataDir: config.dirs.data,
    charName: "frank",
    config,
    resolved,
    regen: false,
    mcpRegistry: { toolDefsFiltered: () => [] },
  });
  return JSON.stringify(built.request.system);
}

describe("a thread's pinned files", () => {
  test("a path that leaves the workspace is refused before the thread exists", async () => {
    const config = await setup();
    for (const files of [["../secrets.md"], ["notes/../../secrets.md"]]) {
      expect(await outcomeOf(createThread(config.dirs.data, "frank", "story", NOW, { pins: files }))).toThrow("leaves the workspace");
    }
  });

  test("a file the prompt list already sends, however it is named in the pin, is refused, and any other file can be pinned", async () => {
    const config = await setup();
    config.app.prompt = [{ workspace: "notes/MAP.md" }];
    const registry = await registryWith(config, { "notes/MAP.md": "- places" });
    for (const pins of [["notes/MAP.md"], ["./workspace/notes/MAP.md"], ["[[MAP]]"]]) {
      expect(await outcomeOf(registry.createThread("frank", "story", { pins }))).toThrow("notes/MAP.md is already in every thread's prompt");
    }
    await registry.createThread("frank", "story", { pins: ["SOUL.md"] });
    expect(registry.listThreads("frank").find((thread) => thread.id === "story")?.pins).toEqual(["SOUL.md"]);
  });

  test("stay as they were when the thread started until a refresh, so the cached prompt doesn't change mid-conversation", async () => {
    const config = await setup();
    const workspace = characterWorkspace(config, "frank").dir;
    await mkdir(join(workspace, "stories"), { recursive: true });
    await writeFile(join(workspace, "stories", "lighthouse.md"), "Mara keeps the light.");
    await createThread(config.dirs.data, "frank", "story", NOW, {
      label: "The lighthouse",
      purpose: "A story we write a chapter at a time.",
      pins: ["stories/lighthouse.md"],
    });
    const messages = [message("u1", "chapter two?", NOW)];

    const first = await systemText(config, "story", messages);
    expect(first).toContain("A story we write a chapter at a time.");
    expect(first).toContain("Mara keeps the light.");
    expect(await systemText(config, "main", messages)).not.toContain("side thread");

    await writeFile(join(workspace, "stories", "lighthouse.md"), "Mara left the light.");
    expect(await systemText(config, "story", messages)).toBe(first);

    writeConversation(conversationOf(config.dirs.data, "frank", "story"), serializeMessages(messages));
    await applyDeferredEdits(characterDataDir(config.dirs.data, "frank"), characterWorkspace(config, "frank"), "story");
    expect(await systemText(config, "story", messages)).toContain("Mara left the light.");
  });
});

describe("setting a thread's pins", () => {
  test("a file that can't be found refuses the whole change and names each one, with the names read would suggest", async () => {
    const config = await setup();
    const registry = await registryWith(config, { "stories/lighthouse.md": "Mara keeps the light.", "city/market.md": "Stalls." });
    const refused = await outcomeOf(registry.createThread("frank", "story", { pins: ["stories/lighthose.md", "[[city/]]", "stories/lighthouse.md"] }));
    expect(refused).toThrow("stories/lighthose.md does not exist; tried as [[stories/lighthose.md]]: no file matches; did you mean [[lighthouse]]?");
    expect(refused).toThrow("[[city/]]: city/ has no INDEX.md");
    expect(registry.listThreads("frank").map((thread) => thread.id)).toEqual(["main"]);

    await registry.createThread("frank", "story", { pins: ["stories/lighthouse.md"] });
    expect(await outcomeOf(registry.setThreadPins("frank", "story", ["city"]))).toThrow("city is a folder");
    expect((await readThreadsIndex(config.dirs.data, "frank"))?.threads.find((thread) => thread.id === "story")?.pins).toEqual(["stories/lighthouse.md"]);
  });

  test("links resolve the way read resolves them and are stored as plain paths", async () => {
    const config = await setup();
    const registry = await registryWith(config, {
      "stories/lighthouse.md": "Mara keeps the light.",
      "world/INDEX.md": "The coast.",
      "city/market.md": "Stalls.",
      "harbor/market.md": "Fish.",
    });
    expect(await outcomeOf(registry.createThread("frank", "story", { pins: ["[[market]]"] }))).toThrow("[[market]]: 2 files match: [[city/market]], [[harbor/market]]");
    await registry.createThread("frank", "story", { pins: ["[[lighthouse]]", "[[world/]]", "[[city/market]]"] });
    expect(registry.listThreads("frank").find((thread) => thread.id === "story")?.pins).toEqual(["stories/lighthouse.md", "world/INDEX.md", "city/market.md"]);
  });
});

describe("what a pinned file can be", () => {
  test("a picture, a file that isn't UTF-8 text, or one too big is refused, and the error says why", async () => {
    const config = await setup();
    const registry = await registryWith(config, { "stories/lighthouse.md": "Mara keeps the light." });
    const workspace = characterWorkspace(config, "frank").dir;
    await mkdir(join(workspace, "art"), { recursive: true });
    await writeFile(join(workspace, "art", "map.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]));
    await writeFile(join(workspace, "save.dat"), Buffer.from([0xc3, 0x28, 0xff, 0xfe]));
    await writeFile(join(workspace, "run.log"), "x".repeat(40 * 1024));
    for (const name of ["a", "b", "c", "d", "e"]) await writeFile(join(workspace, `${name}.md`), "y".repeat(30 * 1024));

    const refused = await outcomeOf(registry.createThread("frank", "story", { pins: ["[[map]]", "save.dat", "run.log", "stories/lighthouse.md"] }));
    expect(refused).toThrow("[[map]] (art/map.png) is a picture; a prompt file must be text");
    expect(refused).toThrow("save.dat isn't UTF-8 text; a prompt file must be text");
    expect(refused).toThrow("run.log is 40 KB; a prompt file can be at most 32 KB");
    expect(await outcomeOf(registry.createThread("frank", "story", { pins: ["a.md", "b.md", "c.md", "d.md", "e.md"] })))
      .toThrow("together these files are 150 KB; a thread's prompt files can be at most 128 KB together");
    expect(registry.listThreads("frank").map((thread) => thread.id)).toEqual(["main"]);

    await registry.createThread("frank", "story", { pins: ["stories/lighthouse.md"] });
    expect(await outcomeOf(registry.setThreadPins("frank", "story", ["art/map.png"]))).toThrow("art/map.png is a picture");
    expect(registry.listThreads("frank").find((thread) => thread.id === "story")?.pins).toEqual(["stories/lighthouse.md"]);
  });

  test("a file that grows too big or stops being text after it's set is cut or left out of the prompt, not sent whole", async () => {
    const config = await setup();
    const workspace = characterWorkspace(config, "frank").dir;
    await mkdir(join(workspace, "notes"), { recursive: true });
    await writeFile(join(workspace, "notes", "log.md"), "short");
    await writeFile(join(workspace, "notes", "map.md"), "a map");
    await createThread(config.dirs.data, "frank", "story", NOW, { pins: ["notes/log.md", "notes/map.md"] });
    const messages = [message("u1", "go on", NOW)];
    writeConversation(conversationOf(config.dirs.data, "frank", "story"), serializeMessages(messages));

    await writeFile(join(workspace, "notes", "log.md"), "line of the log\n".repeat(64 * 1024));
    await writeFile(join(workspace, "notes", "map.md"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]));
    await applyDeferredEdits(characterDataDir(config.dirs.data, "frank"), characterWorkspace(config, "frank"), "story");
    const system = await systemText(config, "story", messages);
    expect(system).toContain("[Cut at 32 KB of 1.0 MB; `read` notes/log.md for the rest.]");
    expect(system).toContain("(notes/map.md is a picture, so it isn't shown. A prompt file must be text.)");
    expect(system.length).toBeLessThan(40 * 1024);
  });
});

describe("who started a thread", () => {
  test("a thread the character started tells her she started it", async () => {
    const config = await setup();
    await createThread(config.dirs.data, "frank", "lighthouse", NOW, { created_by: "character" });
    await createThread(config.dirs.data, "frank", "harbor", NOW);
    const messages = [message("u1", "hi", NOW)];
    expect(await systemText(config, "lighthouse", messages)).toContain("which you started on Sunday 2026-11-01");
    expect(await systemText(config, "harbor", messages)).not.toContain("which you started");
  });
});

describe("listing threads", () => {
  test("shows every thread, which is home, what each is for and when the user last wrote there", async () => {
    const config = await setup();
    const data = config.dirs.data;
    await createThread(data, "frank", "lighthouse", NOW, {
      label: "The lighthouse",
      purpose: "A story we write a chapter at a time.",
      pins: ["stories/lighthouse.md"],
      compaction: true,
      created_by: "character",
    });
    writeConversation(conversationOf(data, "frank", "lighthouse"), serializeMessages([message("u1", "chapter two?", "2026-11-01T09:57:00Z")]));
    expect(await chatLogRows(data, "frank", "SELECT id, label, purpose, pins, kind, created_at, created_by, last_user_message_at FROM threads")).toEqual([
      { id: "main", label: null, purpose: null, pins: "[]", kind: "home", created_at: expect.any(String) as string, created_by: null, last_user_message_at: null },
      {
        id: "lighthouse", label: "The lighthouse", purpose: "A story we write a chapter at a time.", pins: '["stories/lighthouse.md"]', kind: null,
        created_at: "2026-11-01 10:00:00", created_by: "character", last_user_message_at: "2026-11-01 09:57:00",
      },
    ]);
  });
});

describe("an own-time thread kept from an older Shore, in the character's list of threads", () => {
  test("is listed as a thread like any other", async () => {
    const config = await setup();
    const data = config.dirs.data;
    await writeThreadsIndex(data, "frank", {
      version: 1 as const, home: "main", heartbeat: "own-time",
      threads: [{ id: "main", created_at: NOW, compaction: true }, { id: "own-time", label: "Own time", created_at: NOW, compaction: false }],
    } as ThreadsIndex);
    expect(await chatLogRows(data, "frank", "SELECT id, label, kind FROM threads")).toEqual([
      { id: "main", label: null, kind: "home" },
      { id: "own-time", label: "Own time", kind: null },
    ]);
  });

  test("lists the home thread first wherever it sits in the index, the others in the index's order, and says which are locked", async () => {
    const config = await setup();
    const data = config.dirs.data;
    await writeThreadsIndex(data, "frank", {
      version: 1, home: "harbor",
      threads: [{ id: "main", created_at: NOW, compaction: true }, { id: "pier", created_at: NOW, compaction: true, locked: true }, { id: "harbor", created_at: NOW, compaction: true }],
    });
    expect(await chatLogRows(data, "frank", "SELECT id, kind, locked FROM threads")).toEqual([
      { id: "harbor", kind: "home", locked: 0 },
      { id: "main", kind: null, locked: 0 },
      { id: "pier", kind: null, locked: 1 },
    ]);
  });

  test("leaves out a thread the user put on hold", async () => {
    const config = await setup();
    const data = config.dirs.data;
    await writeThreadsIndex(data, "frank", {
      version: 1, home: "main",
      threads: [{ id: "main", created_at: NOW, compaction: true }, { id: "pier", created_at: NOW, compaction: true, on_hold: true }, { id: "harbor", created_at: NOW, compaction: true }],
    });
    expect(await chatLogRows(data, "frank", "SELECT id FROM threads")).toEqual([{ id: "main" }, { id: "harbor" }]);
  });

});

describe("a thread whose messages were archived", () => {
  test("still knows when the user last wrote there, for the chat logs and a wake's note on where the user last wrote", async () => {
    const config = await setup();
    const data = config.dirs.data;
    const at = (day: number, time: string) => `2026-11-0${String(day)}T${time}:00Z`;
    await createThread(data, "frank", "lighthouse", NOW, { label: "The lighthouse" });
    await createThread(data, "frank", "harbor", NOW);
    await archive(data, "lighthouse", [message("u1", "the keeper sleeps", at(1, "17:58")), message("a1", "so does the light", at(1, "17:59"))]);
    writeConversation(conversationOf(data, "frank", "harbor"), serializeMessages([message("u2", "fish market tomorrow", at(1, "18:04"))]));
    await archive(data, "main", [
      message("u3", "goodnight", at(2, "02:16")),
      message("a3", "sleep well", at(2, "02:17")),
      message("h1", "the house is quiet", at(2, "03:30"), { origin: "autonomous" }),
    ], 1);
    const nowMs = Date.parse(at(2, "06:50"));

    expect(await chatLogRows(data, "frank", "SELECT id, last_user_message_at FROM threads")).toEqual([
      { id: "main", last_user_message_at: "2026-11-02 02:16:00" },
      { id: "lighthouse", last_user_message_at: "2026-11-01 17:58:00" },
      { id: "harbor", last_user_message_at: "2026-11-01 18:04:00" },
    ]);
    const index = await readThreadsIndex(data, "frank");
    expect(await lastWroteNote(new Texts(), data, "frank", index, "harbor", "sam", nowMs)).toBe('[sam last wrote to you 5 hours ago, in your home thread "main".]');
    expect(await lastWroteNote(new Texts(), data, "frank", index, "main", "sam", nowMs)).toBe("[sam last wrote to you 5 hours ago, in this thread.]");
    expect(await lastWroteNote(new Texts(), data, "frank", undefined, "main", "sam", nowMs)).toBeUndefined();

    await archive(data, "lighthouse", [message("u4", "one more page", at(2, "05:00")), message("a4", "just one", at(2, "05:01"))]);
    expect(await lastWroteNote(new Texts(), data, "frank", index, "main", "sam", nowMs)).toBe(
      '[sam last wrote to you 2 hours ago, in the side thread "lighthouse" (The lighthouse), which isn\'t shown here.]',
    );
    expect(await lastWroteNote(new Texts(), data, "frank", index, "harbor", "sam", nowMs)).toBe(
      '[sam last wrote to you 2 hours ago, in the side thread "lighthouse" (The lighthouse), which isn\'t shown here.]',
    );
    expect(await lastWroteNote(new Texts(), data, "frank", index, "lighthouse", "sam", nowMs)).toBe("[sam last wrote to you 2 hours ago, in this thread.]");
  });

  test("a wake's note on where the user last wrote is left out until they have written, counts the time to the second, and names the thread made first when two were written in at once", async () => {
    const config = await setup();
    const data = config.dirs.data;
    await createThread(data, "frank", "harbor", NOW);
    const index = await readThreadsIndex(data, "frank");
    const nowMs = Date.parse("2026-11-02T06:50:00Z");
    expect(await lastWroteNote(new Texts(), data, "frank", index, "main", "sam", nowMs)).toBeUndefined();

    writeConversation(conversationOf(data, "frank", "harbor"), serializeMessages([message("u1", "fish market tomorrow", "2026-11-02T05:20:00Z")]));
    expect(await lastWroteNote(new Texts(), data, "frank", index, "main", "sam", nowMs)).toBe('[sam last wrote to you 2 hours ago, in the side thread "harbor", which isn\'t shown here.]');
    expect(await lastWroteNote(new Texts(), data, "frank", index, "main", "sam", nowMs - 1000)).toBe('[sam last wrote to you about an hour ago, in the side thread "harbor", which isn\'t shown here.]');

    writeConversation(conversationOf(data, "frank", "main"), serializeMessages([message("u2", "goodnight", "2026-11-02T05:20:00Z")]));
    expect(await lastWroteNote(new Texts(), data, "frank", index, "harbor", "sam", nowMs)).toBe('[sam last wrote to you 2 hours ago, in your home thread "main".]');
  });

  test("a wake's note on where the user last wrote passes over a thread on hold for the newest one she can see", async () => {
    const config = await setup();
    const data = config.dirs.data;
    await createThread(data, "frank", "harbor", NOW);
    writeConversation(conversationOf(data, "frank", "main"), serializeMessages([message("u1", "goodnight", "2026-11-02T04:20:00Z")]));
    writeConversation(conversationOf(data, "frank", "harbor"), serializeMessages([message("u2", "fish market tomorrow", "2026-11-02T05:20:00Z")]));
    const index = required(await readThreadsIndex(data, "frank"));
    const held: ThreadsIndex = { ...index, threads: index.threads.map((thread) => thread.id === "harbor" ? { ...thread, on_hold: true } : thread) };
    const nowMs = Date.parse("2026-11-02T06:50:00Z");
    expect(await lastWroteNote(new Texts(), data, "frank", index, "main", "sam", nowMs)).toBe('[sam last wrote to you 2 hours ago, in the side thread "harbor", which isn\'t shown here.]');
    expect(await lastWroteNote(new Texts(), data, "frank", held, "main", "sam", nowMs)).toBe("[sam last wrote to you 3 hours ago, in this thread.]");
  });
});

describe("coming back to the home thread", () => {
  test("after a long side-thread session, the gap marker says where the user was, from what the message recorded", async () => {
    let sent: SidecarRequest | undefined;
    const h = await reliabilityGeneration({
      generate: async () => { throw new Error("stream only"); },
      async *stream(request) {
        sent = request;
        yield {
          type: "done", content: "welcome back", finish_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 },
          timing: { total_ms: 1, time_to_first_token_ms: 1 },
        };
      },
    });
    const at = (time: string) => `2026-11-02T${time}:00Z`;
    await h.engine.appendMessage(message("u1", "off to the lighthouse", at("18:40")));
    await h.engine.appendMessage(message("a1", "have fun", at("18:41")));
    writeConversation(conversationOf(h.config.dirs.data, "ada", "harbor"), serializeMessages([message("u2", "earlier", at("12:00"))]));
    writeConversation(conversationOf(h.config.dirs.data, "ada", "lighthouse"), serializeMessages([
      message("u3", "last chapter tonight", at("23:37")),
      message("a3", "the light goes out", at("23:38")),
    ]));
    h.deps.registry.listThreads = () => ["main", "harbor", "lighthouse"].map((id) => ({ id, created_at: NOW, compaction: true }));
    h.deps.now = () => at("23:40");

    await h.run(undefined, "back");

    expect(h.engine.messages().find((m) => m.content === "back")?.last_elsewhere).toEqual({ thread: "lighthouse", at: "2026-11-02T23:37:00.000Z" });
    expect(JSON.stringify(sent?.messages.at(-1))).toMatch(/5 hours later · [^\]]* · last in lighthouse 3 minutes ago\]/);
  });
});

describe("coming back to a side thread", () => {
  test("the time marker says when the user was last in the home thread, from what the message recorded", () => {
    const messages = [
      message("u1", "one more chapter", "2026-10-11T09:00:00Z"),
      message("a1", "done", "2026-10-11T09:01:00Z"),
      message("u2", "back", "2026-11-01T09:00:00Z", { last_elsewhere: { thread: "main", at: "2026-11-01T07:00:00Z" } }),
    ];
    const prompt = assemblePrompt({ texts: new Texts(),
      character_name: "frank",
      display_name: "sam",
      sections: [],
      has_prior_context: false,
      messages,
      user_timestamp_mode: "auto",
    }, "UTC");
    expect(prompt.messages.at(-1)?.content).toBe("[21 days later · Sunday 2026-11-01 · 9:00 AM · last in main 2 hours ago]\n\nback");
  });
});

function replying(): { provider: Parameters<typeof reliabilityGeneration>[0]; sent: SidecarRequest[] } {
  const sent: SidecarRequest[] = [];
  return {
    sent,
    provider: {
      generate: async () => { throw new Error("stream only"); },
      async *stream(request) {
        sent.push(structuredClone(request));
        yield {
          type: "done", content: "welcome back", finish_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 },
          timing: { total_ms: 1, time_to_first_token_ms: 1 },
        };
      },
    },
  };
}

async function compactEverything(h: Awaited<ReturnType<typeof reliabilityGeneration>>): Promise<void> {
  const data = h.config.dirs.data;
  const history = { dbPath: join(data, HISTORY_DB_FILE), archiveKey: archiveKey("ada", h.engine.thread) };
  await archiveAndRetain(threadDataDir(data, "ada", h.engine.thread), history, 0, (readConversation(conversationOf(data, "ada", h.engine.thread)) ?? ""));
  await h.engine.reload();
}

const textOf = (request: SidecarRequest | undefined, index: number): string =>
  (request?.messages[index]?.content ?? []).flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");

describe("coming back after a compaction that kept nothing", () => {
  const at = (time: string) => `2026-11-02T${time}:00Z`;

  test("the first message says how long it has been since the archived conversation, and where the user wrote in between", async () => {
    const { provider, sent } = replying();
    const h = await reliabilityGeneration(provider);
    await h.engine.appendMessage(message("u1", "off to the lighthouse", at("18:40")));
    await h.engine.appendMessage(message("a1", "have fun", at("18:41")));
    await compactEverything(h);
    writeConversation(conversationOf(h.config.dirs.data, "ada", "lighthouse"), serializeMessages([
      message("u3", "last chapter tonight", at("23:37")),
      message("a3", "the light goes out", at("23:38")),
    ]));
    h.deps.registry.listThreads = () => ["main", "lighthouse"].map((id) => ({ id, created_at: NOW, compaction: true }));
    h.deps.now = () => at("23:40");

    await h.run(undefined, "back");

    expect(h.engine.messages()[0]?.last_elsewhere).toEqual({ thread: "lighthouse", at: "2026-11-02T23:37:00.000Z" });
    expect(textOf(sent[0], 0)).toMatch(/^\[5 hours later · [^\]]* · last in lighthouse 3 minutes ago\]\n\nback$/);
  });

  test("a message a few minutes after the archived conversation still says the time, since the earlier conversation isn't shown", async () => {
    const { provider, sent } = replying();
    const h = await reliabilityGeneration(provider);
    await h.engine.appendMessage(message("u1", "one more thing", at("18:40")));
    await h.engine.appendMessage(message("a1", "go on", at("18:41")));
    await compactEverything(h);
    h.deps.now = () => at("18:50");

    await h.run(undefined, "never mind");

    expect(textOf(sent[0], 0)).toMatch(/^\[[A-Z][a-z]+day 2026-11-02 · \d+:50 [AP]M\]\n\nnever mind$/);
  });

  test("in a side thread, a pause longer than the cache lasts refreshes the thread's files and says when the user was last home", async () => {
    const { provider, sent } = replying();
    const h = await reliabilityGeneration(provider, "story");
    const home = await ConversationEngine.load("ada", h.config.dirs.data);
    await home.appendMessage(message("u0", "going to write", at("09:30")));
    h.deps.registry.getOrCreate = async (_name, thread) => generationEngine(thread === "main" ? home : h.engine);
    h.deps.registry.listThreads = () => ["main", "story"].map((id) => ({ id, created_at: NOW, compaction: true }));
    const refreshed: (string | undefined)[] = [];
    h.deps.compaction.applyDeferredEdits = async (_dir, _workspace, thread) => { refreshed.push(thread); };
    await h.engine.appendMessage(message("u1", "chapter one", at("08:00")));
    await h.engine.appendMessage(message("a1", "the keeper wakes", at("08:01")));
    await compactEverything(h);
    h.deps.now = () => at("10:00");

    await h.run(undefined, "chapter two");

    expect(refreshed).toEqual(["story"]);
    expect(textOf(sent[0], 0)).toMatch(/^\[2 hours later · [^\]]* · last in main 30 minutes ago\]\n\nchapter two$/);
  });

  test("a message within half an hour of the last reply notes nowhere else the user wrote, however long ago their own last message was", async () => {
    const { provider } = replying();
    const h = await reliabilityGeneration(provider);
    await h.engine.appendMessage(message("u1", "tell me everything", at("18:00")));
    await h.engine.appendMessage(message("a1", "a long answer", at("18:50")));
    writeConversation(conversationOf(h.config.dirs.data, "ada", "lighthouse"), serializeMessages([message("u3", "quick note", at("19:00"))]));
    h.deps.registry.listThreads = () => ["main", "lighthouse"].map((id) => ({ id, created_at: NOW, compaction: true }));
    h.deps.now = () => at("19:10");

    await h.run(undefined, "thanks");

    expect(h.engine.messages().find((m) => m.content === "thanks")?.last_elsewhere).toBeUndefined();
  });

  test("a message exactly half an hour after the last reply notes where else the user wrote", async () => {
    const { provider } = replying();
    const h = await reliabilityGeneration(provider);
    await h.engine.appendMessage(message("u1", "tell me everything", at("18:00")));
    await h.engine.appendMessage(message("a1", "a long answer", at("18:50")));
    writeConversation(conversationOf(h.config.dirs.data, "ada", "lighthouse"), serializeMessages([message("u3", "quick note", at("19:00"))]));
    h.deps.registry.listThreads = () => ["main", "lighthouse"].map((id) => ({ id, created_at: NOW, compaction: true }));
    h.deps.now = () => at("19:20");

    await h.run(undefined, "thanks");

    expect(h.engine.messages().find((m) => m.content === "thanks")?.last_elsewhere).toEqual({ thread: "lighthouse", at: "2026-11-02T19:00:00.000Z" });
  });

  test("in a side thread, when the user was last home is looked for in the newest three of the home thread's archived conversations", async () => {
    const { provider } = replying();
    const h = await reliabilityGeneration(provider, "story");
    const data = h.config.dirs.data;
    const home = await ConversationEngine.load("ada", data);
    h.deps.registry.getOrCreate = async (_name, thread) => generationEngine(thread === "main" ? home : h.engine);
    h.deps.registry.listThreads = () => ["main", "story"].map((id) => ({ id, created_at: NOW, compaction: true }));
    const archiveHome = async (messages: Message[]): Promise<void> => {
      await archiveAndRetain(threadDataDir(data, "ada", "main"), { dbPath: join(data, HISTORY_DB_FILE), archiveKey: archiveKey("ada", "main") }, 0, serializeMessages(messages));
      await home.reload();
    };
    const lastHome: Message["last_elsewhere"][] = [];
    const comeBack = async (time: string): Promise<void> => {
      h.deps.now = () => at(time);
      await h.run(undefined, `back at ${time}`);
      lastHome.push(h.engine.messages().find((m) => m.content === `back at ${time}`)?.last_elsewhere);
    };
    await h.engine.appendMessage(message("u0", "chapter one", at("05:00")));
    await h.engine.appendMessage(message("a0", "the keeper wakes", at("05:01")));

    await archiveHome([message("u1", "going to write", at("06:00")), message("a1", "good luck", at("06:01"))]);
    await comeBack("08:00");
    await archiveHome([message("a2", "still here", at("08:30"))]);
    await comeBack("09:00");
    await archiveHome([message("a3", "and here", at("09:30"))]);
    await comeBack("10:00");
    await archiveHome([message("a4", "and still here", at("10:30"))]);
    await comeBack("11:00");

    const wrote = { thread: "main", at: at("06:00") };
    expect(lastHome).toEqual([wrote, wrote, wrote, undefined]);
  });
});

describe("a history trimmed to fit", () => {
  test("measures the first message kept from the one dropped just before it, and says the time even when that was minutes earlier", () => {
    const keptAfter = (dropped: Message) => assemblePrompt({ texts: new Texts(),
      character_name: "frank",
      display_name: "sam",
      sections: [],
      has_prior_context: false,
      messages: [dropped, message("u2", "back", "2026-11-01T12:00:00Z"), message("a2", "hello again", "2026-11-01T12:01:00Z")],
      max_context_tokens: 40_000,
      max_output_tokens: 1_000,
      user_timestamp_mode: "auto",
    }, "UTC").messages.map((m) => m.content);
    const long = "word ".repeat(40_000);

    expect(keptAfter(message("a1", long, "2026-11-01T09:01:00Z"))).toEqual(["[3 hours later · Sunday 2026-11-01 · 12:00 PM]\n\nback", "hello again"]);
    expect(keptAfter(message("u1", long, "2026-11-01T11:50:00Z"))).toEqual(["[Sunday 2026-11-01 · 12:00 PM]\n\nback", "hello again"]);
  });

  test("with nothing dropped, measures the first message from the newest archived one", () => {
    const prompt = assemblePrompt({ texts: new Texts(),
      character_name: "frank",
      display_name: "sam",
      sections: [],
      has_prior_context: true,
      archived_last_at: "2026-11-01T06:00:00Z",
      messages: [message("u1", "back", "2026-11-01T09:00:00Z"), message("a1", "hello again", "2026-11-01T09:01:00Z")],
      user_timestamp_mode: "auto",
    }, "UTC");
    expect(prompt.messages.map((m) => m.content)).toEqual(["[3 hours later · Sunday 2026-11-01 · 9:00 AM]\n\nback", "hello again"]);
  });
});

describe("chat logs across threads", () => {
  test("hold every thread's messages, a side thread's before they're archived too", async () => {
    const config = await setup();
    const data = config.dirs.data;
    await createThread(data, "frank", "story", NOW, { label: "The lighthouse" });
    writeConversation(conversationOf(data, "frank", "story"), serializeMessages([
      message("u1", "the keeper's name is Mara", NOW),
      message("a1", "Mara it is", NOW),
    ]));
    writeConversation(conversationOf(data, "frank", "main"), serializeMessages([
      message("u2", "Mara should visit the harbor", NOW),
    ]));
    expect(await chatLogRows(data, "frank", "SELECT m.thread, m.message_id FROM messages m JOIN messages_fts f ON f.rowid = m.id WHERE messages_fts MATCH 'mara' ORDER BY m.id")).toEqual([
      { thread: "main", message_id: "u2" },
      { thread: "story", message_id: "u1" },
      { thread: "story", message_id: "a1" },
    ]);
  });

  test("finding a message lists every thread and segment holding a copy, and a copy not archived yet, so the right segment can be excluded", async () => {
    const config = await setup();
    const data = config.dirs.data;
    await createThread(data, "frank", "story", NOW);
    await archive(data, "main", [message("u1", "the keeper's name is Mara", NOW), message("a1", "Mara it is", NOW)]);
    const forked = [message("u3", "Mara rows out at dawn", NOW), message("a3", "the boat leaks", NOW)];
    await archive(data, "main", forked);
    await archive(data, "story", forked);
    writeConversation(conversationOf(data, "frank", "main"), serializeMessages([message("u4", "and then?", NOW)]));
    await segments(data, "frank", "main", { action: "exclude", index: 1 });

    expect(await segments(data, "frank", "story", { action: "find", msg_ids: ["u3", "u1", "u4", "u1", "gone"] })).toEqual({
      character: "frank",
      found: [
        { msg_id: "u3", copies: [{ thread: "main", segment: 1, excluded: true }, { thread: "story", segment: 0, excluded: false }] },
        { msg_id: "u1", copies: [{ thread: "main", segment: 0, excluded: false }] },
        { msg_id: "u4", copies: [{ thread: "main", segment: null, excluded: false }] },
        { msg_id: "gone", copies: [] },
      ],
    });

    expect(await segments(data, "frank", "main", { action: "exclude", index: 0, thread: "story" })).toMatchObject({ thread: "story", segment: { index: 0, excluded: true } });
    expect(await segments(data, "frank", "main", { action: "find", msg_ids: ["u3"] })).toMatchObject({
      found: [{ msg_id: "u3", copies: [{ thread: "main", segment: 1, excluded: true }, { thread: "story", segment: 0, excluded: true }] }],
    });
    expect(await outcomeOf(segments(data, "frank", "main", { action: "exclude", index: 0, thread: "../story" }))).toThrow("invalid thread");
  });




  test("a message still in a thread's conversation is marked as from a wake only when it was", async () => {
    const config = await setup();
    const data = config.dirs.data;
    const at = (time: string) => `2026-11-01T${time}:00Z`;
    writeConversation(conversationOf(data, "frank", "main"), serializeMessages([
      message("u1", "where is Mara?", at("09:00")),
      message("a1", "Mara is out", at("09:01")),
      message("h1", "Mara came back", at("12:00"), { origin: "autonomous" }),
    ]));
    expect(await chatLogRows(data, "frank", "SELECT message_id, speaker, wake FROM messages")).toEqual([
      { message_id: "u1", speaker: "user", wake: 0 },
      { message_id: "a1", speaker: "character", wake: 0 },
      { message_id: "h1", speaker: "character", wake: 1 },
    ]);
  });


});
