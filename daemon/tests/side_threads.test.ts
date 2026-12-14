import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { segments } from "../src/commands/segments.ts";
import { archiveKey, threadDataDir } from "../src/config/dirs.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { HISTORY_DB_FILE } from "../src/engine/history_store.ts";
import { serializeMessages } from "../src/engine/message_store.ts";
import { assemblePrompt } from "../src/engine/prompt.ts";
import { readProjects, withNewProject, withProjectEdit, writeProjects } from "../src/engine/projects.ts";
import { archiveThread, createThread, noticeThread, readThreadsIndex, setAutoLabel, setThreadLabel, setThreadPinned, writeThreadsIndex, type ThreadsIndex } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import { archiveAndRetain } from "../src/memory/compaction/archive.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { HISTORY_INDEX_FILE, refreshHistoryIndex } from "../src/memory/history_index.ts";
import { chatLogRows } from "./support/chat_logs.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { outcomeOf } from "./support/outcome.ts";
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

describe("listing threads", () => {
  test("shows every thread, its project, whether it is pinned or archived, and when the user last wrote there", async () => {
    const config = await setup();
    const data = config.dirs.data;
    writeProjects(data, "frank", withNewProject(readProjects(data, "frank"), { name: "Lighthouse", by: "user" }, NOW).index);
    await createThread(data, "frank", "lighthouse", NOW, { label: "The lighthouse", project: "lighthouse", compaction: true, created_by: "character" });
    await createThread(data, "frank", "pier", NOW);
    await setThreadPinned(data, "frank", "lighthouse", true, NOW);
    await archiveThread(data, "frank", "pier", { now: () => NOW });
    writeConversation(conversationOf(data, "frank", "lighthouse"), serializeMessages([message("u1", "chapter two?", "2026-11-01T09:57:00Z")]));
    expect(await chatLogRows(data, "frank", "SELECT id, label, project, pinned, archived, kind, created_at, created_by, last_user_message_at FROM threads")).toEqual([
      { id: "main", label: null, project: null, pinned: 0, archived: null, kind: null, created_at: "2026-11-01 10:00:00", created_by: null, last_user_message_at: null },
      {
        id: "lighthouse", label: "The lighthouse", project: "lighthouse", pinned: 1, archived: null, kind: null,
        created_at: "2026-11-01 10:00:00", created_by: "character", last_user_message_at: "2026-11-01 09:57:00",
      },
      { id: "pier", label: null, project: null, pinned: 0, archived: "2026-11-01 10:00:00", kind: null, created_at: "2026-11-01 10:00:00", created_by: null, last_user_message_at: null },
    ]);
    expect(await chatLogRows(data, "frank", "SELECT id, name FROM projects")).toEqual([{ id: "lighthouse", name: "Lighthouse" }]);
    const path = join(mkdtempSync(testTmp("chat-logs-")), HISTORY_INDEX_FILE);
    const refresh = async () => { await refreshHistoryIndex({ character: "frank", dbPath: join(data, HISTORY_DB_FILE), mainConversationDir: threadDataDir(data, "frank", "main") }, path, { zone: "UTC" }); };
    await refresh();
    const both = withNewProject(readProjects(data, "frank"), { name: "Pier works", by: "user" }, NOW).index;
    writeProjects(data, "frank", withProjectEdit(withProjectEdit(both, "pier-works", { archived: true }, "user", NOW).index, "lighthouse", { name: "Beacon" }, "user", NOW).index);
    await refresh();
    const db = new Database(path, { readonly: true });
    try {
      expect(db.query("SELECT id, name, archived FROM projects ORDER BY id").all(), "the same chat logs, refreshed, list the projects as they are now").toEqual([
        { id: "lighthouse", name: "Beacon", archived: null }, { id: "pier-works", name: "Pier works", archived: "2026-11-01 10:00:00" },
      ]);
    } finally {
      db.close();
    }
  });
});

describe("a thread's name and quiet", () => {
  const stored = async (data: string, id: string) => (await readThreadsIndex(data, "frank"))?.threads.find((each) => each.id === id);

  test("a title lands only on a thread still waiting for one, a name the user gives is kept and ends the wait, and each is written down", async () => {
    const data = (await setup()).dirs.data;
    await createThread(data, "frank", "lamp", NOW, { auto_label: true });
    expect(await setAutoLabel(data, "frank", "ghost", "Ghost", NOW)).toBeUndefined();
    expect((await setAutoLabel(data, "frank", "lamp", "Lamp trip", NOW))?.threads.find((each) => each.id === "lamp")?.label).toBe("Lamp trip");
    expect(await stored(data, "lamp")).toMatchObject({ label: "Lamp trip", auto_label: true });
    expect(await setAutoLabel(data, "frank", "lamp", "A later title", NOW)).toBeUndefined();
    expect((await stored(data, "lamp"))?.label).toBe("Lamp trip");
    await setThreadLabel(data, "frank", "lamp", "Saturday", NOW);
    const named = await stored(data, "lamp");
    expect([named?.label, named?.auto_label]).toEqual(["Saturday", undefined]);
  });

  test("a wake's thread is quiet until it is noticed, once", async () => {
    const data = (await setup()).dirs.data;
    await createThread(data, "frank", "sky", NOW, { created_by: "character", wake: { alarm: 1, note: "Look at the sky", at: NOW, set: NOW } });
    expect((await stored(data, "sky"))?.quiet).toBe(true);
    expect(await noticeThread(data, "frank", "main", NOW)).toBeUndefined();
    expect((await noticeThread(data, "frank", "sky", NOW))?.threads.find((each) => each.id === "sky")?.quiet).toBeUndefined();
    expect((await stored(data, "sky"))?.quiet).toBeUndefined();
    expect(await noticeThread(data, "frank", "sky", NOW)).toBeUndefined();
  });
});

describe("an own-time thread kept from an older Shore, in the character's list of threads", () => {
  test("is listed as a thread like any other", async () => {
    const config = await setup();
    const data = config.dirs.data;
    await writeThreadsIndex(data, "frank", {
      version: 1 as const, heartbeat: "own-time",
      threads: [{ id: "main", created_at: NOW, compaction: true }, { id: "own-time", label: "Own time", created_at: NOW, compaction: false }],
    } as ThreadsIndex);
    expect(await chatLogRows(data, "frank", "SELECT id, label, kind FROM threads")).toEqual([
      { id: "main", label: null, kind: null },
      { id: "own-time", label: "Own time", kind: null },
    ]);
  });

  test("lists the threads in the index's order, whichever one an older Shore called home", async () => {
    const config = await setup();
    const data = config.dirs.data;
    await writeThreadsIndex(data, "frank", {
      version: 1 as const, home: "harbor",
      threads: [{ id: "main", created_at: NOW, compaction: true }, { id: "pier", created_at: NOW, compaction: true, pinned: NOW }, { id: "harbor", created_at: NOW, compaction: true }],
    } as ThreadsIndex);
    expect(await chatLogRows(data, "frank", "SELECT id, kind, pinned FROM threads")).toEqual([
      { id: "main", kind: null, pinned: 0 },
      { id: "pier", kind: null, pinned: 1 },
      { id: "harbor", kind: null, pinned: 0 },
    ]);
  });
});

describe("a thread whose messages were archived", () => {
  test("still knows when the user last wrote there, for the chat logs", async () => {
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
    expect(await chatLogRows(data, "frank", "SELECT id, last_user_message_at FROM threads")).toEqual([
      { id: "main", last_user_message_at: "2026-11-02 02:16:00" },
      { id: "lighthouse", last_user_message_at: "2026-11-01 17:58:00" },
      { id: "harbor", last_user_message_at: "2026-11-01 18:04:00" },
    ]);
  });
});

describe("coming back to a thread", () => {
  test("after a long session in another one, the gap marker says where the user was, from what the message recorded", async () => {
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

  test("the time marker says when the user was last in another thread, from what the message recorded", () => {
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

  test("a pause longer than the cache lasts refreshes the thread's files, whichever thread it is, and says when the user last wrote in another", async () => {
    for (const [here, elsewhere] of [["story", "main"], ["main", "story"]] as const) {
      const { provider, sent } = replying();
      const h = await reliabilityGeneration(provider, here);
      writeConversation(conversationOf(h.config.dirs.data, "ada", elsewhere), serializeMessages([message("u0", "going to write", at("09:30"))]));
      h.deps.registry.listThreads = () => ["main", "story"].map((id) => ({ id, created_at: NOW, compaction: true }));
      const refreshed: (string | undefined)[] = [];
      h.deps.compaction.applyDeferredEdits = async (_dir, _workspace, thread) => { refreshed.push(thread); };
      await h.engine.appendMessage(message("u1", "chapter one", at("08:00")));
      await h.engine.appendMessage(message("a1", "the keeper wakes", at("08:01")));
      await compactEverything(h);
      h.deps.now = () => at("10:00");

      await h.run(undefined, "chapter two");

      expect(refreshed).toEqual([here]);
      expect(textOf(sent[0], 0)).toMatch(new RegExp(`^\\[2 hours later · [^\\]]* · last in ${elsewhere} 30 minutes ago\\]\n\nchapter two$`));
    }
  });

  test("a thread whose cache keepalive has kept warm through the pause keeps its files until the cache lapses", async () => {
    const refreshedWhenWarmedAt = async (warmed: string | undefined): Promise<(string | undefined)[]> => {
      const h = await reliabilityGeneration(replying().provider, "story");
      const refreshed: (string | undefined)[] = [];
      const asked: string[][] = [];
      h.deps.compaction.applyDeferredEdits = async (_dir, _workspace, thread) => { refreshed.push(thread); };
      h.deps.warmedAt = (character, thread) => { asked.push([character, thread]); return warmed === undefined ? undefined : Date.parse(at(warmed)); };
      await h.engine.appendMessage(message("u1", "chapter one", at("08:00")));
      await h.engine.appendMessage(message("a1", "the keeper wakes", at("08:01")));
      h.deps.now = () => at("10:00");
      await h.run(undefined, "chapter two");
      expect(asked).toEqual([["ada", "story"]]);
      return refreshed;
    };
    expect([await refreshedWhenWarmedAt("09:57"), await refreshedWhenWarmedAt("08:30"), await refreshedWhenWarmedAt(undefined)]).toEqual([[], ["story"], ["story"]]);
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

  test("where else the user wrote is found in archived conversations too, the latest of them, and only since the last message here", async () => {
    const { provider } = replying();
    const h = await reliabilityGeneration(provider, "story");
    const data = h.config.dirs.data;
    h.deps.registry.listThreads = () => [...["main", "harbor", "story"].map((id) => ({ id, created_at: NOW, compaction: true })), { id: "pier", created_at: NOW, compaction: true, archived: NOW }];
    const wroteIn = async (thread: string, time: string): Promise<void> => {
      await archiveAndRetain(threadDataDir(data, "ada", thread), { dbPath: join(data, HISTORY_DB_FILE), archiveKey: archiveKey("ada", thread) }, 0, serializeMessages([message(`u-${thread}`, "off again", at(time)), message(`a-${thread}`, "see you", at(time))]));
    };
    const elsewhere: Message["last_elsewhere"][] = [];
    const comeBack = async (time: string): Promise<void> => {
      h.deps.now = () => at(time);
      await h.run(undefined, `back at ${time}`);
      elsewhere.push(h.engine.messages().find((m) => m.content === `back at ${time}`)?.last_elsewhere);
    };
    await h.engine.appendMessage(message("u0", "chapter one", at("05:00")));
    await h.engine.appendMessage(message("a0", "the keeper wakes", at("05:01")));

    await wroteIn("harbor", "05:30");
    await wroteIn("main", "06:00");
    await wroteIn("pier", "07:00");
    await comeBack("08:00");
    await comeBack("09:00");

    expect(elsewhere, "an archived thread isn't one the user can go back to, and what came before the last message here was said already").toEqual([{ thread: "main", at: at("06:00").replace("Z", ".000Z") }, undefined]);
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
  test("hold every thread's messages, before they're archived too", async () => {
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
