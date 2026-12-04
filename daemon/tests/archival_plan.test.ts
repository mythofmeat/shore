import { describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { archivedRangeIsCurrent, archiveSplitIndex, canArchiveTurns, conversationView, countTurns, openArchivalCommit, readLiveSource } from "../src/memory/compaction/plan.ts";
import type { Message } from "../src/engine/types.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { jsonlOf, planMessage, planOf } from "./support/archival_plan.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";

const lit = planMessage("user", "is the lamp lit");
const yes = planMessage("assistant", "it is");
const door = planMessage("user", "and the door");
const shut = planMessage("assistant", "shut");

function said(message: Message, text: string): Message {
  return { ...message, content: text, content_blocks: [{ type: "text", text }] };
}

function reordered(messages: readonly Message[]): string {
  return messages.map((message) => JSON.stringify(Object.fromEntries(Object.entries(message).reverse()))).join("\n") + "\n";
}

describe("a range planned for archiving is still the one to archive", () => {
  test("when the conversation only grew after it, even past a line that can't be read", () => {
    const source = jsonlOf([lit, yes]);
    expect(archivedRangeIsCurrent({ sourceContent: source, splitAt: 2 }, `${source}{not json\n`)).toBe(true);
  });

  test("when its messages were written out again unchanged, up to the last one", () => {
    expect(archivedRangeIsCurrent({ sourceContent: jsonlOf([lit, yes]), splitAt: 2 }, reordered([lit, yes]))).toBe(true);
    expect(archivedRangeIsCurrent({ sourceContent: jsonlOf([lit, yes, door]), splitAt: 2 }, reordered([lit, yes, door, shut]))).toBe(true);
  });

  test("but not once one of its messages changed, the conversation got shorter than it, or a line can't be read", () => {
    const source = jsonlOf([lit, yes]);
    expect(archivedRangeIsCurrent({ sourceContent: source, splitAt: 2 }, reordered([lit, said(yes, "it was")]))).toBe(false);
    expect(archivedRangeIsCurrent({ sourceContent: source, splitAt: 2 }, reordered([lit]))).toBe(false);
    expect(archivedRangeIsCurrent({ sourceContent: source, splitAt: 2 }, `${reordered([lit, yes])}{not json\n`)).toBe(false);
  });

  test("and never when it reaches past the messages it was planned from", () => {
    expect(archivedRangeIsCurrent({ sourceContent: jsonlOf([lit, yes]), splitAt: 3 }, reordered([lit, yes, door]))).toBe(false);
  });
});

describe("a plan", () => {
  test("archives from the first message, a wake's reply at the end included unless it is asked to keep that", () => {
    const wake = { ...planMessage("assistant", "a note from a wake"), origin: "autonomous" as const };
    const ids = (keep: boolean): string[] => planOf([lit, yes, wake], { keepRecentTurns: 0, ...(keep ? { retainTrailingAutonomous: true } : {}) }).archival.map((message) => message.msg_id);
    expect(ids(false)).toEqual([lit.msg_id, yes.msg_id, wake.msg_id]);
    expect(ids(true)).toEqual([lit.msg_id, yes.msg_id]);
  });

  test("is committed against the conversation as it now is, keeping what came after the range", () => {
    const plan = planOf([lit, yes, door, shut], { keepRecentTurns: 1 });
    const live = jsonlOf([lit, yes, door, shut, planMessage("user", "and the gate")]);
    expect(openArchivalCommit(plan, live)).toEqual({ liveContent: live, retained: 3, retainedTurns: 2 });
    expect(openArchivalCommit(plan, reordered([said(lit, "was the lamp lit"), yes, door, shut]))).toBeUndefined();
  });
});

describe("where archiving stops", () => {
  const wake = (text: string): Message => ({ ...planMessage("assistant", text), origin: "autonomous" });
  const toolResult: Message = { ...planMessage("user", ""), content_blocks: [{ type: "tool_result", tool_use_id: "t1", content: "lit" }] };
  const splitOf = (messages: Message[], keepTurns: number, retainTrailingAutonomous = false): number =>
    archiveSplitIndex(conversationView(messages), keepTurns, retainTrailingAutonomous);

  test("before the turns to keep, counted from the end by what the user said, not by tool results", () => {
    expect([splitOf([lit, yes, door], 1), splitOf([lit, yes, door, shut], 1), splitOf([lit, door], 1), splitOf([lit, yes, door], 2)]).toEqual([2, 2, 1, 0]);
    expect([splitOf([lit, yes, toolResult, shut], 1), splitOf([lit], 2), splitOf([lit, yes], 0)]).toEqual([0, 0, 2]);
  });

  test("before the wake's replies at the end when they are to be kept, which may be the whole conversation", () => {
    expect([splitOf([lit, yes, wake("one"), wake("two")], 0, true), splitOf([lit, wake("one"), yes, wake("two")], 0, true), splitOf([wake("one"), wake("two")], 0, true)]).toEqual([2, 3, 0]);
  });

  test("a conversation can be archived when something comes before the turns kept, even if it is only wake replies", () => {
    expect([canArchiveTurns([lit, door], 1), canArchiveTurns([lit], 1), canArchiveTurns([wake("one"), wake("two")], 0), canArchiveTurns([], 0)]).toEqual([true, false, true, false]);
  });

  test("a message from the user with no blocks still counts as a turn, while one made only of tool results doesn't", () => {
    expect(countTurns(conversationView([{ ...lit, content_blocks: [] }, toolResult]))).toBe(1);
  });
});

describe("reading the conversation as it now is", () => {
  test("gives what is stored, the fallback when nothing is, and fails when the store can't be read", async () => {
    const data = testTmp(`archival-plan-${crypto.randomUUID()}`);
    await mkdir(data, { recursive: true });
    initializeDatabase(data);
    expect(await readLiveSource(data, "ada", "main", "as planned\n")).toBe("as planned\n");
    writeConversation(conversationOf(data, "ada", "main"), "as it is\n");
    expect(await readLiveSource(data, "ada", "main", "as planned\n")).toBe("as it is\n");
    const broken = testTmp(`archival-plan-${crypto.randomUUID()}`);
    await mkdir(broken, { recursive: true });
    await writeFile(join(broken, "shore.db"), "not a database at all, just words that go on long enough to fill a header");
    expect(await rejectionOf(readLiveSource(broken, "ada", "main", "as planned\n"))).toMatchObject({ message: "file is not a database" });
  });
});
