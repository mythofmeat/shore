import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { segments } from "../src/commands/segments.ts";
import { CommandError } from "../src/commands/errors.ts";
import { MAIN_THREAD, archiveKey, threadDataDir } from "../src/config/dirs.ts";
import { HISTORY_DB_FILE } from "../src/engine/history_store.ts";
import { serializeMessages } from "../src/engine/message_store.ts";
import { forkThread } from "../src/engine/fork.ts";
import { createThread } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import { archiveAndRetain, priorContext } from "../src/memory/compaction/archive.ts";
import { historyIndexPath, withHistoryIndexLock } from "../src/memory/history_index.ts";
import { HistoryIndexService } from "../src/memory/history_index_service.ts";
import type { SegmentSummary } from "../src/protocol/operations.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { handlesUnder } from "./support/handles.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";

const NOW = "2026-12-01T10:00:00Z";

function message(id: string, text: string): Message {
  return { msg_id: id, role: id.startsWith("u") ? "user" : "assistant", content: text, images: [], content_blocks: [{ type: "text", text }], timestamp: NOW };
}

async function frank(): Promise<{ data: string; cache: string }> {
  const root = testTmp(`segment-commands-${crypto.randomUUID()}`);
  const data = join(root, "data");
  await mkdir(join(data, "frank"), { recursive: true });
  initializeDatabase(data);
  return { data, cache: join(root, "cache") };
}

async function archive(data: string, thread: string, messages: Message[]): Promise<void> {
  await archiveAndRetain(threadDataDir(data, "frank", thread), { dbPath: join(data, HISTORY_DB_FILE), archiveKey: archiveKey("frank", thread) }, 0, serializeMessages(messages));
}

async function refusal(run: () => unknown): Promise<unknown> {
  const error = await rejectionOf(Promise.resolve().then(run));
  return error instanceof CommandError ? [error.code, error.message] : error;
}

describe("a thread's segments", () => {
  test("one is shown with its messages, and one that isn't there is refused, naming the thread when it isn't main", async () => {
    const { data } = await frank();
    await archive(data, MAIN_THREAD, [message("u1", "the lamp"), message("a1", "lit")]);
    await archive(data, MAIN_THREAD, [message("u2", "the boat"), message("a2", "leaks")]);
    await createThread(data, "frank", "story", NOW);
    const shown = await segments(data, "frank", MAIN_THREAD, { action: "show", index: 1 });
    expect(shown).toMatchObject({ character: "frank", thread: MAIN_THREAD, segment: { index: 1, excluded: false } });
    expect((shown as { messages: Message[] }).messages.map((each) => each.msg_id)).toEqual(["u2", "a2"]);
    expect(await refusal(() => segments(data, "frank", MAIN_THREAD, { action: "show", index: 5 }))).toEqual(["not_found", "segment 5 not found for frank"]);
    expect(await refusal(() => segments(data, "frank", "story", { action: "show", index: 0 }))).toEqual(["not_found", "segment 0 not found for frank thread story"]);
  });

  test("an index that isn't a whole number from zero is refused", async () => {
    const { data } = await frank();
    for (const index of [-1, 1.5, "1"]) {
      expect(await refusal(() => segments(data, "frank", MAIN_THREAD, { action: "show", index: index as number }))).toEqual(["invalid_request", "segment index must be a non-negative integer"]);
    }
  });

  test("the list says of each when its messages were written, how many turns it holds, its label and note, and whether the character's search leaves it out", async () => {
    const { data } = await frank();
    const at = (hour: number): string => `2026-11-03T${String(hour).padStart(2, "0")}:00:00Z`;
    const wrote = (id: string, text: string, hour: number): Message => ({ ...message(id, text), timestamp: at(hour) });
    await archive(data, MAIN_THREAD, [wrote("u1", "the lamp", 8), wrote("a1", "lit", 9)]);
    await archive(data, MAIN_THREAD, [wrote("u2", "the boat", 11), wrote("a2", "leaks", 12), wrote("u3", "and the oars", 13), wrote("a3", "gone", 14)]);
    await segments(data, "frank", MAIN_THREAD, { action: "exclude", index: 0 });
    await segments(data, "frank", MAIN_THREAD, { action: "label", index: 1, value: "The boat" });
    await segments(data, "frank", MAIN_THREAD, { action: "note", index: 1, value: "Buy oars" });
    const listed = await segments(data, "frank", MAIN_THREAD, {}) as { segments: SegmentSummary[]; count: number };
    expect(listed.count).toBe(2);
    expect(listed.segments.map((each) => [each.index, each.first_message_at, each.last_message_at, each.turn_count, each.label, each.note, each.excluded])).toEqual([
      [0, at(8), at(9), 1, null, null, true],
      [1, at(11), at(14), 2, "The boat", "Buy oars", false],
    ]);
  });

  test("one excluded can be included again, its label and note are each set alone, cleared with null, and must be text", async () => {
    const { data } = await frank();
    await archive(data, MAIN_THREAD, [message("u1", "the lamp"), message("a1", "lit")]);
    const change = async (args: Parameters<typeof segments>[3]) => ((await segments(data, "frank", MAIN_THREAD, args)) as { segment: { excluded: boolean; label: string | null; note: string | null } }).segment;
    expect((await change({ action: "exclude", index: 0 })).excluded).toBe(true);
    expect((await change({ action: "include", index: 0 })).excluded).toBe(false);
    expect(await change({ action: "label", index: 0, value: " The lamp " })).toMatchObject({ label: "The lamp", note: null });
    expect(await change({ action: "note", index: 0, value: "Kept lit" })).toMatchObject({ label: "The lamp", note: "Kept lit" });
    expect(await change({ action: "label", index: 0, value: null })).toMatchObject({ label: null, note: "Kept lit" });
    expect(await refusal(() => segments(data, "frank", MAIN_THREAD, { action: "note", index: 0, value: 5 as unknown as string }))).toEqual(["invalid_request", "note must be a string or null"]);
    expect(await refusal(() => segments(data, "frank", MAIN_THREAD, { action: "include", index: 3 }))).toEqual(["not_found", "segment 3 not found for frank"]);
    expect(await refusal(() => segments(data, "frank", MAIN_THREAD, { action: "bogus" as "note", index: 0 }))).toEqual(["invalid_request", "unknown segment action: bogus"]);
  });

  test("a thread's handover is the newest segment's unless one is named, can be changed or cleared, and is refused where there is none to have", async () => {
    const { data } = await frank();
    const on = (thread: string, args: Parameters<typeof segments>[3]) => segments(data, "frank", thread, { action: "handover", ...args });
    expect(await refusal(() => on(MAIN_THREAD, { value: "The lamp is lit." }))).toEqual(["invalid_request", "Thread has not been compacted and has no handover."]);
    await archive(data, MAIN_THREAD, [message("u1", "the lamp"), message("a1", "lit")]);
    await archive(data, MAIN_THREAD, [message("u2", "the boat"), message("a2", "leaks")]);
    expect(await on(MAIN_THREAD, { value: " The boat leaks. " })).toEqual({ character: "frank", thread: MAIN_THREAD, action: "handover", index: 1, handover: "The boat leaks." });
    expect(await on(MAIN_THREAD, { index: 0, value: "The lamp is lit." })).toMatchObject({ index: 0, handover: "The lamp is lit." });
    const written = async () => ((await segments(data, "frank", MAIN_THREAD, { action: "list" })) as { segments: { handover: string | null }[] }).segments.map((each) => each.handover);
    expect(await written()).toEqual(["The lamp is lit.", "The boat leaks."]);
    expect(priorContext(data, "frank", MAIN_THREAD).handover).toBe("The boat leaks.");
    expect(await on(MAIN_THREAD, { value: null })).toMatchObject({ index: 1, handover: null });
    expect(await written()).toEqual(["The lamp is lit.", null]);
    expect(await refusal(() => on(MAIN_THREAD, { index: 7, value: "x" }))).toEqual(["not_found", "segment 7 not found for frank"]);
    expect(await refusal(() => on(MAIN_THREAD, { index: 0 }))).toEqual(["invalid_request", "handover must be a string or null"]);

    await createThread(data, "frank", "story", NOW);
    await forkThread(data, "frank", "story", "branch", { now: () => NOW });
    expect(await on("branch", { value: "They told a story." })).toEqual({ character: "frank", thread: "branch", action: "handover", index: null, handover: "They told a story." });
    expect(priorContext(data, "frank", "branch")).toEqual({ archived: true, handover: "They told a story." });
  });

  test("excluding or including one, or changing its handover, has the chat log index rebuilt, and labelling, noting or a change to one that isn't there doesn't", async () => {
    const { data, cache } = await frank();
    await archive(data, MAIN_THREAD, [message("u1", "the lamp"), message("a1", "lit")]);
    const service = new HistoryIndexService();
    const indexPath = historyIndexPath(cache, "frank");
    service.register({ character: "frank", conversationDir: threadDataDir(data, "frank", MAIN_THREAD), dbPath: join(data, HISTORY_DB_FILE), indexPath });
    const sink = { progressFor: (character: string) => service.progress(character), noteMutation: (character: string) => { service.noteMutation(character); } };
    await service.reconcileAll();
    const rebuiltAfter = async (args: Parameters<typeof segments>[3]): Promise<boolean> => {
      await rm(indexPath);
      await Promise.resolve().then(() => segments(data, "frank", MAIN_THREAD, args, sink)).catch(() => undefined);
      await service.runOnce();
      const rebuilt = existsSync(indexPath);
      if (!rebuilt) await service.reconcileAll();
      return rebuilt;
    };
    expect(await rebuiltAfter({ action: "exclude", index: 0 })).toBe(true);
    expect(await rebuiltAfter({ action: "include", index: 0 })).toBe(true);
    expect(await rebuiltAfter({ action: "handover", value: "The lamp is lit." })).toBe(true);
    expect(await rebuiltAfter({ action: "label", index: 0, value: "Lamp" })).toBe(false);
    expect(await rebuiltAfter({ action: "note", index: 0, value: "Lit" })).toBe(false);
    expect(await rebuiltAfter({ action: "exclude", index: 4 })).toBe(false);
  });

  test("listing or showing them doesn't wait for the chat log index, and a change waits until the index is free", async () => {
    const { data, cache } = await frank();
    await archive(data, MAIN_THREAD, [message("u1", "the lamp"), message("a1", "lit")]);
    const indexPath = historyIndexPath(cache, "frank");
    const sink = { progressFor: () => ({ indexPath }) };
    let release = (): void => {};
    const rebuilding = withHistoryIndexLock(indexPath, () => new Promise<void>((resolve) => { release = resolve; }));
    const listed = segments(data, "frank", MAIN_THREAD, { action: "list" }, sink);
    const shown = segments(data, "frank", MAIN_THREAD, { action: "show", index: 0 }, sink);
    const excluded = segments(data, "frank", MAIN_THREAD, { action: "exclude", index: 0 }, sink);
    expect([Bun.peek.status(listed), Bun.peek.status(shown), Bun.peek.status(excluded)]).toEqual(["fulfilled", "fulfilled", "pending"]);
    release();
    await rebuilding;
    expect(await excluded).toMatchObject({ segment: { excluded: true } });
    expect(Bun.peek.status(segments(data, "frank", MAIN_THREAD, { action: "include", index: 0 }))).toBe("fulfilled");
  });

  test("leave no history database open behind them", async () => {
    const { data } = await frank();
    await archive(data, MAIN_THREAD, [message("u1", "the lamp"), message("a1", "lit")]);
    const before = handlesUnder(data);
    await segments(data, "frank", MAIN_THREAD, { action: "list" });
    await segments(data, "frank", MAIN_THREAD, { action: "label", index: 0, value: "Lamp" });
    await segments(data, "frank", MAIN_THREAD, { action: "find", msg_ids: ["u1"] });
    expect(handlesUnder(data)).toBe(before);
  });
});

describe("finding a message's copies", () => {
  test("lists main's first, then the other threads by name, each by segment with the copy not archived yet last", async () => {
    const { data } = await frank();
    for (const thread of ["zeta", "beta", "alpha", "empty"]) await createThread(data, "frank", thread, NOW);
    const said = [message("u1", "Mara rows out"), message("a1", "the boat leaks")];
    await archive(data, "zeta", [message("u0", "before")]);
    await archive(data, "zeta", said);
    await archive(data, "alpha", said);
    await archive(data, MAIN_THREAD, said);
    writeConversation(conversationOf(data, "frank", "zeta"), `${serializeMessages([message("u1", "Mara rows out")])}\n{"broken\nnull\n${JSON.stringify({ msg_id: 7 })}\n`);
    writeConversation(conversationOf(data, "frank", MAIN_THREAD), serializeMessages([message("u1", "Mara rows out")]));
    writeConversation(conversationOf(data, "frank", "beta"), serializeMessages([message("u1", "Mara rows out")]));
    expect(await segments(data, "frank", "zeta", { action: "find", msg_ids: [" u1 ", "u1"] })).toEqual({
      character: "frank",
      found: [{
        msg_id: "u1",
        copies: [
          { thread: MAIN_THREAD, segment: 0, excluded: false },
          { thread: MAIN_THREAD, segment: null, excluded: false },
          { thread: "alpha", segment: 0, excluded: false },
          { thread: "beta", segment: null, excluded: false },
          { thread: "zeta", segment: 1, excluded: false },
          { thread: "zeta", segment: null, excluded: false },
        ],
      }],
    });
  });

  test("needs one or more message ids, each of them text", async () => {
    const { data } = await frank();
    for (const ids of [undefined, "u1", [], [5], [" "], ["u1", ""]]) {
      expect(await refusal(() => segments(data, "frank", MAIN_THREAD, { action: "find", msg_ids: ids as string[] }))).toEqual(["invalid_request", "find requires msg_ids (one or more message IDs)"]);
    }
  });
});
