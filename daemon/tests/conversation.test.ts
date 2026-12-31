import { withStorage } from "../src/storage/store.ts";
import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { alt, deleteMessages, edit, get, historyPage, injectSystem, listAlternatives, log } from "../src/commands/conversation.ts";
import { CommandError } from "../src/commands/errors.ts";
import { segments } from "../src/commands/segments.ts";
import { ConversationEngine } from "../src/engine/conversation.ts";
import { HISTORY_DB_FILE } from "../src/engine/history_store.ts";
import { withConversation } from "../src/engine/lifecycle.ts";
import type { Message, MessageAlternative } from "../src/engine/types.ts";
import { archiveAndRetain } from "../src/memory/compaction/archive.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { readConversation, writeConversation } from "../src/storage/conversations.ts";
import { asConversation } from "./support/storage.ts";

describe("deleting a tool loop leaves nothing the API will reject", () => {
  function msg(msg_id: string, role: Message["role"], blocks: Message["content_blocks"]): Message {
    return {
      msg_id,
      role,
      content: blocks.map((b) => (b.type === "text" ? b.text : "")).join(""),
      images: [],
      content_blocks: blocks,
      timestamp: "2026-01-01T00:00:00.000+00:00",
    };
  }

  const wedgeShape: Message[] = [
    msg("m_29", "assistant", [{ type: "thinking", thinking: "hm" }, { type: "text", text: "sure" }]),
    msg("m_30", "user", [{ type: "text", text: "the typed message" }]),
    msg("m_31", "assistant", [
      { type: "thinking", thinking: "call it" },
      { type: "tool_use", id: "toolu_017aWq", name: "search", input: {} },
    ]),
    msg("m_32", "user", [{ type: "tool_result", tool_use_id: "toolu_017aWq", content: "hits" }]),
  ];

  async function engineOver(messages: Message[]): Promise<ConversationEngine> {
    const root = await mkdtemp(testTmp("shore-orphan-"));
    const characterDir = join(root, "TestChar");
    await mkdir(join(characterDir, "threads", "main"), { recursive: true });
    writeConversation(asConversation(join(characterDir, "threads", "main", "active.jsonl")), messages.map((m) => JSON.stringify(m)).join("\n") + "\n");
    return await ConversationEngine.load("TestChar", root, () => {});
  }

  function orphanedToolResults(messages: readonly Message[]): string[] {
    const orphans: string[] = [];
    messages.forEach((m, i) => {
      const prev = messages[i - 1];
      const offered = new Set(
        prev?.role === "assistant"
          ? prev.content_blocks.filter((b) => b.type === "tool_use").map((b) => b.id)
          : [],
      );
      for (const b of m.content_blocks) {
        if (b.type === "tool_result" && !offered.has(b.tool_use_id)) orphans.push(b.tool_use_id);
      }
    });
    return orphans;
  }

  test("deleting the last turn takes the whole tool loop, not just the assistant", async () => {
    const engine = await engineOver(wedgeShape);
    const result = await deleteMessages(engine, { refs: "last" });

    expect(result.deleted.sort()).toEqual(["m_31", "m_32"]);
    expect(engine.messages().map((m) => m.msg_id)).toEqual(["m_29", "m_30"]);
    expect(orphanedToolResults(engine.messages())).toEqual([]);
  });

  test("two refs inside one tool loop delete it once", async () => {
    const engine = await engineOver(wedgeShape);
    const before = engine.currentRevision();
    const result = await deleteMessages(engine, { refs: ["m_31", "m_32"] });

    expect(result.deleted.sort()).toEqual(["m_31", "m_32"]);
    expect(engine.messages().map((m) => m.msg_id)).toEqual(["m_29", "m_30"]);
    expect(engine.currentRevision()).toBe(before + 1);
  });

  test("refs must be given, as a string or a list of strings", async () => {
    const engine = await engineOver(wedgeShape);
    const refusal = async (args: Record<string, unknown>): Promise<string> => {
      try {
        await deleteMessages(engine, args);
        return "deleted";
      } catch (e) {
        return e instanceof CommandError ? e.message : String(e);
      }
    };
    expect(await refusal({})).toBe("Missing required argument: refs");
    expect(await refusal({ refs: ["m_31", 5] })).toBe("refs must be an array of strings");
    expect(engine.messages()).toHaveLength(wedgeShape.length);
  });

  test("deleting the assistant by raw msg_id takes its tool results too", async () => {
    const engine = await engineOver(wedgeShape);
    await deleteMessages(engine, { refs: "m_31" });

    expect(engine.messages().map((m) => m.msg_id)).toEqual(["m_29", "m_30"]);
    expect(orphanedToolResults(engine.messages())).toEqual([]);
  });

  test("a multi-round loop goes as one turn", async () => {
    const looped = [
      msg("m_1", "user", [{ type: "text", text: "go" }]),
      msg("m_2", "assistant", [{ type: "tool_use", id: "t1", name: "a", input: {} }]),
      msg("m_3", "user", [{ type: "tool_result", tool_use_id: "t1", content: "r1" }]),
      msg("m_4", "assistant", [{ type: "tool_use", id: "t2", name: "b", input: {} }]),
      msg("m_5", "user", [{ type: "tool_result", tool_use_id: "t2", content: "r2" }]),
      msg("m_6", "assistant", [{ type: "text", text: "done" }]),
    ];
    const engine = await engineOver(looped);
    await deleteMessages(engine, { refs: "last" });

    expect(engine.messages().map((m) => m.msg_id)).toEqual(["m_1"]);
    expect(orphanedToolResults(engine.messages())).toEqual([]);

    const counted = await engineOver(looped);
    expect((await deleteMessages(counted, { refs: "-2" })).deleted, "and counts as one, so the message before it is the second from the end").toEqual(["m_1"]);
    expect(counted.messages().map((m) => m.msg_id)).toEqual(["m_2", "m_3", "m_4", "m_5", "m_6"]);
  });

  test("an already-orphaned tool_result is swept by the next delete", async () => {
    const engine = await engineOver([
      msg("m_29", "assistant", [{ type: "text", text: "sure" }]),
      msg("m_32", "user", [{ type: "tool_result", tool_use_id: "toolu_017aWq", content: "hits" }]),
      msg("m_33", "user", [{ type: "text", text: "still here" }]),
    ]);
    await deleteMessages(engine, { refs: "m_29" });

    expect(engine.messages().map((m) => m.msg_id)).toEqual(["m_33"]);
    expect(orphanedToolResults(engine.messages())).toEqual([]);
  });

  test("one unknown ref means nothing at all is deleted", async () => {
    const engine = await engineOver([
      msg("m_1", "user", [{ type: "text", text: "go" }]),
      msg("m_2", "assistant", [{ type: "text", text: "done" }]),
    ]);
    let thrown: unknown;
    try {
      await deleteMessages(engine, { refs: ["m_1", "nope"] });
    } catch (e) {
      thrown = e;
    }

    expect(thrown).toBeInstanceOf(CommandError);
    expect(String(thrown)).toContain("message not found: nope");
    expect(engine.messages().map((m) => m.msg_id)).toEqual(["m_1", "m_2"]);
  });

  test.skipIf(process.getuid?.() === 0)(
    "a delete that cannot be written is reported, not swallowed",
    async () => {
      const root = await mkdtemp(testTmp("shore-readonly-"));
      const characterDir = join(root, "TestChar");
      await mkdir(join(characterDir, "threads", "main"), { recursive: true });
      writeConversation(asConversation(join(characterDir, "threads", "main", "active.jsonl")), [msg("m_1", "user", [{ type: "text", text: "go" }]), msg("m_2", "user", [{ type: "text", text: "stay" }])]
          .map((m) => JSON.stringify(m))
          .join("\n") + "\n");
      const engine = await ConversationEngine.load("TestChar", root, () => {});

      withStorage(root, (db) => db.run("CREATE TRIGGER refuse_state BEFORE INSERT ON conversations BEGIN SELECT RAISE(ABORT, 'simulated disk failure'); END"));
      let thrown: unknown;
      try {
        await deleteMessages(engine, { refs: ["m_1"] });
      } catch (e) {
        thrown = e;
      } finally {
        withStorage(root, (db) => db.run("DROP TRIGGER refuse_state"));
      }

      expect(thrown, "a store that refused the write is an error, not a silent success").toBeInstanceOf(
        CommandError,
      );
    },
  );

  test("a tool_result the delete did not orphan is left alone", async () => {
    const engine = await engineOver([
      msg("m_1", "user", [{ type: "text", text: "go" }]),
      msg("m_2", "assistant", [{ type: "tool_use", id: "t1", name: "a", input: {} }]),
      msg("m_3", "user", [{ type: "tool_result", tool_use_id: "t1", content: "r1" }]),
      msg("m_4", "assistant", [{ type: "text", text: "done" }]),
      msg("m_5", "user", [{ type: "text", text: "thanks" }]),
    ]);
    await deleteMessages(engine, { refs: "m_5" });

    expect(engine.messages().map((m) => m.msg_id)).toEqual(["m_1", "m_2", "m_3", "m_4"]);
    expect(orphanedToolResults(engine.messages())).toEqual([]);
  });
});

const AT = "2026-01-01T00:00:00.000+00:00";

function said(msg_id: string, role: Message["role"], text: string, extra: Partial<Message> = {}): Message {
  return { msg_id, role, content: text, images: [], content_blocks: [{ type: "text", text }], timestamp: AT, ...extra };
}

function attempt(text: string, extra: Partial<MessageAlternative> = {}): MessageAlternative {
  return { content: text, images: [], content_blocks: [{ type: "text", text }], timestamp: AT, ...extra };
}

function replyWith(msg_id: string, texts: string[], shown: number | undefined, extra: Partial<Message> = {}): Message {
  const alternatives = texts.map((text) => attempt(text));
  return said(msg_id, "assistant", texts[shown ?? texts.length - 1] ?? "", {
    alternatives,
    alt_count: texts.length,
    ...(shown === undefined ? {} : { alt_index: shown }),
    ...extra,
  });
}

async function conversation(stored: Message[], appended: Message[] = [], thread = "main"): Promise<{ engine: ConversationEngine; data: string }> {
  const data = await mkdtemp(testTmp("shore-commands-"));
  const dir = join(data, "ada", "threads", thread);
  await mkdir(dir, { recursive: true });
  if (stored.length > 0) writeConversation(asConversation(join(dir, "active.jsonl")), stored.map((m) => JSON.stringify(m)).join("\n") + "\n");
  const engine = await ConversationEngine.load("ada", data, undefined, thread);
  for (const message of appended) await engine.appendMessage(message);
  return { engine, data };
}

async function refused(run: () => unknown): Promise<string> {
  const error = await rejectionOf((async () => await run())());
  return error instanceof CommandError ? `${error.code}: ${error.message}` : String(error);
}

const talk = (): Message[] => [
  said("m_u1", "user", "first"),
  said("m_a1", "assistant", "one"),
  said("m_u2", "user", "second"),
  said("m_s1", "system", "a note"),
  said("m_a2", "assistant", "two", { version: "mv_a2" }),
];

const ids = (messages: readonly { msg_id: string }[]): string[] => messages.map((m) => m.msg_id);

describe("reading one message", () => {
  test("a message is found by its place from either end, by its id, or as the last one", async () => {
    const { engine } = await conversation(talk());
    const found = (ref: string): string => get(engine, { ref }).msg_id;

    expect(["1", "2", "+2", "5", "-1", "-5", "last", "latest", "m_s1"].map(found)).toEqual(["m_u1", "m_a1", "m_a1", "m_a2", "m_a2", "m_u1", "m_a2", "m_a2", "m_s1"]);
    expect(get(engine, { ref: "2" })).toMatchObject({ msg_id: "m_a1", role: "assistant", content: "one" });
  });

  test("a place past either end, place zero, or an id nothing has is refused, and says why", async () => {
    const { engine } = await conversation(talk());
    const why = async (ref: unknown): Promise<string> => await refused(() => get(engine, { ref }));

    expect(await why("0")).toBe("invalid_request: Message index must be non-zero (use 1 for first, -1 for last)");
    expect(await why("6")).toBe("not_found: Message index 6 out of range (conversation has 5 messages)");
    expect(await why("-6")).toBe("not_found: Message index -6 out of range (conversation has 5 messages)");
    expect(await why("m_nope")).toBe("not_found: Message not found: m_nope");
    expect(await why(undefined)).toBe("invalid_request: Missing required argument: ref");
    expect(await why(3)).toBe("invalid_request: Missing required argument: ref");
  });

  test("a place that fits in 64 bits is read as a place, and a wider number as an id", async () => {
    const { engine } = await conversation(talk());
    const why = async (ref: string): Promise<string> => await refused(() => get(engine, { ref }));

    expect(await why("9223372036854775807")).toBe("not_found: Message index 9223372036854775807 out of range (conversation has 5 messages)");
    expect(await why("-9223372036854775808")).toBe("not_found: Message index -9223372036854775808 out of range (conversation has 5 messages)");
    expect(await why("9223372036854775808")).toBe("not_found: Message not found: 9223372036854775808");
    expect(await why("-9223372036854775809")).toBe("not_found: Message not found: -9223372036854775809");
  });

  test("an empty conversation has no last message", async () => {
    const { engine } = await conversation([]);
    expect(await refused(() => get(engine, { ref: "last" }))).toBe("not_found: No messages in conversation");
  });

  test("a role narrows which messages the places count", async () => {
    const { engine } = await conversation(talk());

    expect(get(engine, { ref: "1", role: "assistant" }).msg_id).toBe("m_a1");
    expect(get(engine, { ref: "-1", role: "user" }).msg_id).toBe("m_u2");
    expect(get(engine, { ref: "1", role: "system" }).msg_id).toBe("m_s1");
    expect(await refused(() => get(engine, { ref: "1", role: "robot" }))).toBe("invalid_request: role must be one of user, assistant, or system");
  });
});

describe("reading the history", () => {
  test("the log shows the last 64 turns unless told otherwise", async () => {
    const turns = Array.from({ length: 65 }, (_, i) => [said(`m_u${String(i)}`, "user", `ask ${String(i)}`), said(`m_a${String(i)}`, "assistant", `answer ${String(i)}`)]).flat();
    const { engine } = await conversation(turns);
    const page = log(engine, {});

    expect(page.messages).toHaveLength(128);
    expect(page.messages[0]?.msg_id).toBe("m_u1");
    expect([page.cursor, page.next_before, page.has_more_before, page.total_turns]).toEqual([2, 2, true, 65]);
  });

  test("the log can be cut to a number of turns or of messages, and a cut that isn't a count is ignored", async () => {
    const { engine } = await conversation(talk());
    const shown = (args: Record<string, unknown>): string[] => ids(log(engine, args).messages);

    expect(shown({ turns: 1 })).toEqual(["m_u2", "m_s1", "m_a2"]);
    expect(shown({ turns: 1, count: 1 })).toEqual(["m_u2", "m_s1", "m_a2"]);
    expect(shown({ count: 1 })).toEqual(["m_a2"]);
    expect(shown({ turns: 0 })).toEqual([]);
    expect(shown({ count: 0 })).toEqual([]);
    expect(shown({ count: -1 })).toEqual(ids(talk()));
    expect(shown({ count: 1.5 })).toEqual(ids(talk()));
    expect(shown({ count: "2" })).toEqual(ids(talk()));
  });

  test("the log shows only one role when asked", async () => {
    const { engine } = await conversation(talk());

    expect(ids(log(engine, { role: "assistant" }).messages)).toEqual(["m_a1", "m_a2"]);
    expect(ids(log(engine, { role: "user" }).messages)).toEqual(["m_u1", "m_u2"]);
    expect(ids(log(engine, { role: "system" }).messages)).toEqual(["m_s1"]);
    expect(await refused(() => log(engine, { role: "robot" }))).toBe("invalid_request: role must be one of user, assistant, or system");
  });

  test("a history page ends before the cursor it is given, or at the end without one", async () => {
    const { engine } = await conversation(talk());
    const shown = (args: Record<string, unknown>): string[] => ids(historyPage(engine, args).messages);

    expect(shown({ before: 2 })).toEqual(["m_u1", "m_a1"]);
    expect(shown({ before: 0 })).toEqual([]);
    expect(shown({})).toEqual(ids(talk()));
    expect(shown({ before: null })).toEqual(ids(talk()));
    expect(historyPage(engine, { before: 4, count: 1 })).toMatchObject({ cursor: 3, has_more_before: true, total_turns: 2, handover: null, segment: null, next_segment: null });
  });

  test("a cursor that isn't a place in the history is refused", async () => {
    const { engine } = await conversation(talk());
    for (const before of [-1, 1.5, "2"]) {
      expect(await refused(() => historyPage(engine, { before }))).toBe("invalid_request: before must be a message cursor");
    }
  });

  test("an archived segment is shown when asked for by number, and one that isn't there is refused", async () => {
    const { engine, data } = await conversation(talk());
    const threadDir = join(data, "ada", "threads", "main");
    await archiveAndRetain(threadDir, { dbPath: join(data, HISTORY_DB_FILE), archiveKey: "ada" }, 0, (readConversation(asConversation(join(threadDir, "active.jsonl"))) ?? ""));
    await engine.reload();
    await engine.appendMessage(said("m_u3", "user", "third"));

    const archived = log(engine, { segment: 0 });
    expect(ids(archived.messages)).toEqual(ids(talk()));
    expect(archived.segment?.index).toBe(0);
    expect(ids(log(engine, { segment: null }).messages)).toEqual(["m_u3"]);
    expect(ids(historyPage(engine, { segment: 0, before: 2 }).messages)).toEqual(["m_u1", "m_a1"]);
    await segments(data, "ada", "main", { action: "exclude", index: 0 });
    expect(ids(log(engine, { segment: 0 }).messages), "the user can read one kept from the character's search").toEqual(ids(talk()));
    expect(await refused(() => log(engine, { segment: 3 }))).toBe("not_found: segment 3 not found for ada");
    expect(await refused(() => log(engine, { segment: "0" }))).toBe("invalid_request: segment must be a non-negative integer");
    expect(await refused(() => log(engine, { segment: -1 }))).toBe("invalid_request: segment must be a non-negative integer");
  });

  test("a missing segment of another thread names the thread", async () => {
    const { engine } = await conversation(talk(), [], "t_side");
    expect(await refused(() => log(engine, { segment: 3 }))).toBe("not_found: segment 3 not found for ada thread t_side");
  });

  test("the pictures of current messages come with their bytes, and archived ones without", async () => {
    const { engine, data } = await conversation([]);
    const picture = join(data, "lamp.png");
    await writeFile(picture, "lamp bytes");
    const threadDir = join(data, "ada", "threads", "main");
    await engine.appendMessage(said("m_u1", "user", "look", { images: [{ path: picture }] }));
    await archiveAndRetain(threadDir, { dbPath: join(data, HISTORY_DB_FILE), archiveKey: "ada" }, 0, (readConversation(asConversation(join(threadDir, "active.jsonl"))) ?? ""));
    await engine.reload();
    await engine.appendMessage(said("m_u2", "user", "again", { images: [{ path: picture }] }));

    expect(log(engine, {}).messages[0]?.images[0]?.data).toBe(Buffer.from("lamp bytes").toString("base64"));
    const archived = log(engine, { segment: 0 }).messages[0]?.images[0];
    expect(archived?.path).toBe(picture);
    expect(archived?.data).toBeUndefined();
    expect(engine.messages()[0]?.images[0]?.data).toBeUndefined();
  });
});

describe("listing a reply's alternates", () => {
  const several = (): Message[] => [
    said("m_u1", "user", "first"),
    replyWith("m_a1", ["one-a", "one-b"], 0),
    said("m_u2", "user", "second"),
    replyWith("m_a2", ["two-a", "two-b", "two-c"], 2),
    said("m_u3", "user", "third"),
  ];

  test("the latest reply's alternates are listed with the one shown marked", async () => {
    const { engine } = await conversation(several());

    expect(listAlternatives(engine, {})).toEqual({
      ref: "m_a2",
      alt_index: 2,
      position: 3,
      alt_count: 3,
      alternatives: [
        { index: 0, position: 1, active: false, content: "two-a", images: [], timestamp: AT },
        { index: 1, position: 2, active: false, content: "two-b", images: [], timestamp: AT },
        { index: 2, position: 3, active: true, content: "two-c", images: [], timestamp: AT },
      ],
    });
    expect(listAlternatives(engine, { ref: "last" }).ref).toBe("m_a2");
    expect(listAlternatives(engine, { ref: "latest" }).ref).toBe("m_a2");
  });

  test("an alternate that failed partway is listed as failed, with why", async () => {
    const { engine } = await conversation([said("m_u1", "user", "hi"), said("m_a1", "assistant", "whole", {
      alternatives: [attempt("half", { failed: "the model went away" }), attempt("whole")], alt_count: 2, alt_index: 1,
    })]);
    expect(listAlternatives(engine, {}).alternatives.map((alternative) => [alternative.content, alternative.failed])).toStrictEqual([["half", "the model went away"], ["whole", undefined]]);
    expect(listAlternatives(engine, {}).alternatives[1]).not.toHaveProperty("failed");
  });

  test("an earlier reply is named by its id or its place", async () => {
    const { engine } = await conversation(several());

    expect(listAlternatives(engine, { ref: "m_a1" })).toMatchObject({ ref: "m_a1", alt_index: 0, position: 1, alt_count: 2 });
    expect(listAlternatives(engine, { ref: "2" }).alternatives.map((a) => a.active)).toEqual([true, false]);
  });

  test("the latest reply is found at either end of the conversation", async () => {
    expect(listAlternatives((await conversation([replyWith("m_a1", ["a", "b"], 0), said("m_u1", "user", "hi")])).engine, {}).ref).toBe("m_a1");
    expect(listAlternatives((await conversation([said("m_u1", "user", "hi"), replyWith("m_a1", ["a", "b"], 0), said("m_u2", "user", "and"), replyWith("m_a2", ["c", "d"], 0)])).engine, {}).ref).toBe("m_a2");
  });

  test("only a reply has alternates", async () => {
    const { engine } = await conversation(several());

    expect(await refused(() => listAlternatives(engine, { ref: "m_u1" }))).toBe("invalid_request: Alternate response selection only applies to assistant messages");
    expect(await refused(() => listAlternatives(engine, { ref: "1" }))).toBe("invalid_request: Alternate response selection only applies to assistant messages");
    expect(await refused(() => listAlternatives(engine, { ref: "m_nope" }))).toBe("not_found: Message not found: m_nope");
    expect(await refused(async () => listAlternatives((await conversation([said("m_u1", "user", "hi")])).engine, {}))).toBe("not_found: No assistant messages in conversation");
  });

  test("a reply without alternates lists none, and says which it showed if it says", async () => {
    const { engine } = await conversation([said("m_u1", "user", "hi"), said("m_a1", "assistant", "one"), said("m_a2", "assistant", "two", { alt_index: 1, alt_count: 2 })]);

    expect(listAlternatives(engine, { ref: "m_a1" })).toEqual({ ref: "m_a1", alt_index: null, position: null, alt_count: 0, alternatives: [] });
    expect(listAlternatives(engine, { ref: "m_a2" })).toEqual({ ref: "m_a2", alt_index: 1, position: 2, alt_count: 0, alternatives: [] });
  });

  test("a reply held without a shown alternate marks the first, and one shown past the end marks the last", async () => {
    const { engine } = await conversation([], [
      said("m_u1", "user", "hi"),
      replyWith("m_a1", ["a", "b", "c"], undefined),
      replyWith("m_a2", ["d", "e"], 5),
      replyWith("m_a3", ["f"], 1),
      replyWith("m_a4", ["g", "h"], 1),
    ]);
    const marked = (ref: string): boolean[] => listAlternatives(engine, { ref }).alternatives.map((a) => a.active);

    expect(marked("m_a1")).toEqual([true, false, false]);
    expect(listAlternatives(engine, { ref: "m_a1" })).toMatchObject({ alt_index: null, position: null });
    expect(marked("m_a2")).toEqual([false, true]);
    expect(marked("m_a3")).toEqual([true]);
    expect(marked("m_a4")).toEqual([false, true]);
  });

  test("an alternate's pictures come with their bytes", async () => {
    const { engine, data } = await conversation([]);
    const picture = join(data, "lamp.png");
    await writeFile(picture, "lamp bytes");
    await engine.appendMessage(said("m_u1", "user", "draw"));
    await engine.appendMessage(replyWith("m_a1", ["a"], 0, { alternatives: [attempt("a", { images: [{ path: picture }] })] }));

    expect(listAlternatives(engine, {}).alternatives[0]?.images).toEqual([{ path: picture, data: Buffer.from("lamp bytes").toString("base64") }]);
    expect(engine.messages()[1]?.alternatives?.[0]?.images).toEqual([{ path: picture }]);
  });
});

describe("switching a reply's alternate", () => {
  const latest = (shown: number | undefined, texts = ["two-a", "two-b", "two-c"]): Message[] => [
    said("m_u1", "user", "first"),
    replyWith("m_a1", ["one-a", "one-b"], 0),
    said("m_u2", "user", "second"),
    replyWith("m_a2", texts, shown),
  ];

  async function switched(args: Record<string, unknown>, shown: number): Promise<number> {
    const { engine } = await conversation(latest(shown));
    return (await alt(engine, args)).alt_index;
  }

  test("the chosen alternate is shown, and the switch says which it is", async () => {
    const { engine } = await conversation(latest(2));

    expect(await alt(engine, { index: 0 })).toStrictEqual({ ref: "m_a2", alt_index: 0, position: 1, alt_count: 3, content: "two-a" });
    expect(engine.messages().at(-1)).toMatchObject({ msg_id: "m_a2", content: "two-a", alt_index: 0 });
  });

  test("an alternate is chosen by index, by position, or by a direction from the one shown", async () => {
    expect(await switched({ index: 0 }, 1)).toBe(0);
    expect(await switched({ index: 2, direction: "first" }, 1)).toBe(2);
    expect(await switched({ position: 1 }, 1)).toBe(0);
    expect(await switched({ position: 3 }, 1)).toBe(2);
    expect(await switched({ position: 2, direction: "first" }, 0)).toBe(1);
    expect(await switched({}, 0)).toBe(1);
    expect(await switched({}, 1)).toBe(2);
    expect(await switched({ direction: "next" }, 2)).toBe(2);
    expect(await switched({ direction: "prev" }, 2)).toBe(1);
    expect(await switched({ direction: "previous" }, 1)).toBe(0);
    expect(await switched({ direction: "prev" }, 0)).toBe(0);
    expect(await switched({ direction: "first" }, 2)).toBe(0);
    expect(await switched({ direction: "last" }, 0)).toBe(2);
  });

  test("an earlier reply's alternate is switched by naming it", async () => {
    const { engine } = await conversation(latest(2));

    expect(await alt(engine, { ref: "m_a1", direction: "next" })).toMatchObject({ ref: "m_a1", alt_index: 1, content: "one-b" });
    expect(engine.messages()[1]).toMatchObject({ msg_id: "m_a1", content: "one-b" });
  });

  test("a reply held without a shown alternate moves on from the first, and one shown past the end moves back from the last", async () => {
    const unshown = await conversation([], [replyWith("m_a1", ["a", "b", "c"], undefined)]);
    expect((await alt(unshown.engine, {})).alt_index).toBe(1);

    const past = await conversation([], [replyWith("m_a1", ["a", "b", "c"], 5)]);
    expect((await alt(past.engine, { direction: "prev" })).alt_index).toBe(1);
  });

  test("a reply with one alternate stays on it", async () => {
    const { engine } = await conversation(latest(0, ["only"]));
    expect(await alt(engine, {})).toMatchObject({ alt_index: 0, alt_count: 1, content: "only" });
  });

  test("an alternate that isn't there is refused, and says what there is", async () => {
    const { engine } = await conversation(latest(1));
    const why = async (args: Record<string, unknown>): Promise<string> => await refused(() => alt(engine, args));

    expect(await why({ index: 3 })).toBe("invalid_request: alternate index 4 out of range (message has 3 alternate response(s))");
    expect(await why({ position: 0 })).toBe("invalid_request: alternate position 0 out of range (message has 3 alternate response(s))");
    expect(await why({ position: 4 })).toBe("invalid_request: alternate position 4 out of range (message has 3 alternate response(s))");
    expect(await why({ direction: "sideways" })).toBe("invalid_request: unknown alt direction: sideways");
    expect(await why({ ref: "m_u1" })).toBe("invalid_request: Alternate response selection only applies to assistant messages");
    expect(engine.messages().at(-1)).toMatchObject({ alt_index: 1, content: "two-b" });
  });

  test("a reply without alternates has none to switch to", async () => {
    const { engine } = await conversation([said("m_u1", "user", "hi"), said("m_a1", "assistant", "one")]);
    expect(await refused(() => alt(engine, { index: 0 }))).toBe("invalid_request: message m_a1 has no alternate responses");
  });

  test("a switch the store refuses to write is reported", async () => {
    const { engine, data } = await conversation(latest(1));
    withStorage(data, (db) => db.run("CREATE TRIGGER refuse_state BEFORE INSERT ON conversations BEGIN SELECT RAISE(ABORT, 'simulated disk failure'); END"));
    const why = await refused(() => alt(engine, { index: 0 }));
    withStorage(data, (db) => db.run("DROP TRIGGER refuse_state"));

    expect(why).toStartWith("internal_error: ");
    expect(why).toContain("simulated disk failure");
  });

  test("an alternate out of range is refused without interrupting a reply being written", async () => {
    const { engine } = await conversation(latest(1));
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let interrupted = false;
    const turn = withConversation(engine.conversationDir, "turn", async (signal) => {
      signal.addEventListener("abort", () => {
        interrupted = true;
        finish.resolve();
      });
      started.resolve();
      await finish.promise;
    });
    await started.promise;

    expect(await refused(() => alt(engine, { index: 3 }))).toBe("invalid_request: alternate index 4 out of range (message has 3 alternate response(s))");
    finish.resolve();
    await turn;
    expect(interrupted).toBe(false);
  });
});

describe("editing a message", () => {
  test("an edit changes the message's words and says which message it was", async () => {
    const { engine } = await conversation(talk());

    expect(await edit(engine, { ref: "2", content: "uno" })).toEqual({ ref: "m_a1", edited: true });
    expect(await edit(engine, { ref: "last", content: "dos" })).toEqual({ ref: "m_a2", edited: true });
    expect(engine.messages().map((m) => m.content)).toEqual(["first", "uno", "second", "a note", "dos"]);
  });

  test("an edit needs a message and words, and a message that is there", async () => {
    const { engine } = await conversation(talk());

    expect(await refused(() => edit(engine, { content: "uno" }))).toBe("invalid_request: Missing required argument: ref");
    expect(await refused(() => edit(engine, { ref: "2" }))).toBe("invalid_request: Missing required argument: content");
    expect(await refused(() => edit(engine, { ref: "2", content: " \n" }))).toBe("invalid_request: Cannot replace a message with empty text; delete it instead");
    expect(await refused(() => edit(engine, { ref: "m_nope", content: "uno" }))).toBe("not_found: message not found: m_nope");
    expect(engine.messages().map((m) => m.content)).toEqual(talk().map((m) => m.content));
  });
});

describe("adding a system note", () => {
  test("a system note goes at the end of the conversation", async () => {
    const { engine } = await conversation(talk());

    expect(await injectSystem(engine, { text: "be brief" }, () => "m_sys", () => AT)).toEqual({ injected: true });
    expect(engine.messages().at(-1)).toMatchObject({ msg_id: "m_sys", role: "system", content: "be brief", images: [], content_blocks: [{ type: "text", text: "be brief" }], alternatives: [], timestamp: AT });
    expect(await refused(() => injectSystem(engine, {}))).toBe("invalid_request: Missing required argument: text");
    expect(engine.messages()).toHaveLength(6);
  });

  test("a system note the store refuses to write is reported", async () => {
    const { engine, data } = await conversation(talk());
    withStorage(data, (db) => db.run("CREATE TRIGGER refuse_line BEFORE INSERT ON conversation_lines BEGIN SELECT RAISE(ABORT, 'simulated disk failure'); END"));
    const why = await refused(() => injectSystem(engine, { text: "be brief" }));
    withStorage(data, (db) => db.run("DROP TRIGGER refuse_line"));

    expect(why).toStartWith("internal_error: ");
    expect(why).toContain("simulated disk failure");
  });
});
