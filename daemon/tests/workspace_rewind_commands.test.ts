
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { alt, deleteMessages, edit } from "../src/commands/conversation.ts";
import { ConversationEngine } from "../src/engine/conversation.ts";
import type { Message, MessageAlternative } from "../src/engine/types.ts";
import { redoTurns, undoTurns, WorkspaceRecorder, workspaceTurnsFor, type WorkspaceTurns } from "../src/tools/workspace_turns.ts";
import { testTmp } from "./support/tmp.ts";
import { writeConversation } from "../src/storage/conversations.ts";
import { asConversation } from "./support/storage.ts";

function user(id: string, text: string): Message {
  return { msg_id: id, role: "user", content: text, images: [], content_blocks: [{ type: "text", text }], timestamp: "2026-10-08T10:00:00Z", version: `mv_${id}` };
}

function assistant(id: string, text: string, version: string, alternatives?: MessageAlternative[], altIndex?: number): Message {
  return {
    msg_id: id, role: "assistant", content: text, images: [], content_blocks: [{ type: "text", text }],
    timestamp: "2026-10-08T10:00:01Z", version,
    ...(alternatives === undefined ? {} : { alternatives, alt_count: alternatives.length, alt_index: altIndex ?? alternatives.length - 1 }),
  };
}

async function world(history: Message[]): Promise<{ engine: ConversationEngine; turns: WorkspaceTurns }> {
  const root = await mkdtemp(testTmp("shore-rewind-"));
  const dirs = { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache") };
  const thread = join(dirs.data, "ada", "threads", "main");
  mkdirSync(thread, { recursive: true });
  writeConversation(asConversation(join(thread, "active.jsonl")), history.map((m) => JSON.stringify(m)).join("\n") + "\n");
  const turns = workspaceTurnsFor(dirs, "ada");
  mkdirSync(turns.workspace, { recursive: true });
  return { engine: await ConversationEngine.load("ada", dirs.data, undefined), turns };
}

async function wrote(turns: WorkspaceTurns, version: string, path: string): Promise<void> {
  const recorder = new WorkspaceRecorder(turns);
  await recorder.track(async () => writeFileSync(join(turns.workspace, path), `${version}\n`));
  await recorder.settle("main", version);
}

const there = (turns: WorkspaceTurns, path: string): boolean => existsSync(join(turns.workspace, path));

const history = (): Message[] => [
  user("m_u1", "first"),
  assistant("m_a1", "one", "mv_1"),
  user("m_u2", "second"),
  assistant("m_a2", "two", "mv_2"),
];

describe("deleting turns", () => {

  test("deleting a turn with later turns after it keeps the files and says so", async () => {
    const { engine, turns } = await world(history());
    await wrote(turns, "mv_1", "one.md");
    await wrote(turns, "mv_2", "two.md");

    const result = await deleteMessages(engine, { refs: "m_a1" }, turns);

    expect(result.workspace).toEqual({ restored: [], skipped: [], kept: "later_turns" });
    expect(there(turns, "one.md")).toBe(true);
  });

  test("deleting only what the user said, before any reply, touches no files and reports nothing", async () => {
    const { engine, turns } = await world([user("m_u1", "first")]);
    const result = await deleteMessages(engine, { refs: "m_u1" }, turns);
    expect(result).toEqual({ deleted: ["m_u1"] });
  });

  test("a file changed after the reply is left alone and reported", async () => {
    const { engine, turns } = await world(history());
    await wrote(turns, "mv_2", "two.md");
    writeFileSync(join(turns.workspace, "two.md"), "the user's edit\n");

    const result = await deleteMessages(engine, { refs: "last" }, turns);

    expect(result.workspace).toEqual({ restored: [], skipped: ["two.md"] });
    expect(there(turns, "two.md")).toBe(true);
  });
});

describe("editing a reply", () => {
  test("an edited reply's file changes are still undone when the reply is deleted", async () => {
    const { engine, turns } = await world(history());
    await wrote(turns, "mv_2", "two.md");

    expect(await edit(engine, { ref: "last", content: "two, reworded" }, turns)).toEqual({ ref: "m_a2", edited: true });
    const result = await deleteMessages(engine, { refs: "last" }, turns);

    expect(result.workspace).toEqual({ restored: ["two.md"], skipped: [] });
    expect(there(turns, "two.md")).toBe(false);
  });

  test("a reply can be edited without workspace history", async () => {
    const { engine } = await world(history());
    expect(await edit(engine, { ref: "last", content: "two, reworded" })).toEqual({ ref: "m_a2", edited: true });
    expect(await edit(engine, { ref: "m_u2", content: "second, reworded" })).toEqual({ ref: "m_u2", edited: true });
  });
});

describe("switching alternates", () => {
  const regenerated = (): Message[] => [
    user("m_u1", "first"),
    assistant("m_a1", "one-a", "mv_1a", [alternative("one-a", "mv_1a"), alternative("one-b", "mv_1b")], 0),
    user("m_u2", "second"),
    assistant("m_a2", "two-b", "mv_2b", [alternative("two-a", "mv_2a"), alternative("two-b", "mv_2b")], 1),
  ];

  function alternative(text: string, version: string): MessageAlternative {
    return { content: text, images: [], content_blocks: [{ type: "text", text }], timestamp: "2026-10-08T10:00:01Z", version };
  }

  async function writtenTwice(turns: WorkspaceTurns, first: string, second: string, stem: string): Promise<void> {
    await wrote(turns, first, `${stem}-a.md`);
    await undoTurns(turns, "main", [first]);
    await wrote(turns, second, `${stem}-b.md`);
  }

  test("switching the latest reply to another alternate swaps the files each one wrote", async () => {
    const { engine, turns } = await world(regenerated());
    await writtenTwice(turns, "mv_2a", "mv_2b", "two");

    const result = await alt(engine, { index: 0 }, turns);

    expect(result).toEqual({ ref: "m_a2", alt_index: 0, position: 1, alt_count: 2, content: "two-a", workspace: { restored: ["two-b.md", "two-a.md"], skipped: [] } });
    expect([there(turns, "two-a.md"), there(turns, "two-b.md")]).toEqual([true, false]);
  });

  test("switching an earlier reply's alternate leaves the files alone", async () => {
    const { engine, turns } = await world(regenerated());
    await writtenTwice(turns, "mv_1a", "mv_1b", "one");
    await undoTurns(turns, "main", ["mv_1b"]);
    await redoTurns(turns, "main", ["mv_1a"]);

    const result = await alt(engine, { ref: "m_a1", index: 1 }, turns);

    expect("workspace" in result).toBe(false);
    expect([there(turns, "one-a.md"), there(turns, "one-b.md")]).toEqual([true, false]);
  });

  test("an alternate can be switched without workspace history", async () => {
    const { engine } = await world(regenerated());
    expect(await alt(engine, { index: 0 })).toStrictEqual({ ref: "m_a2", alt_index: 0, position: 1, alt_count: 2, content: "two-a" });
  });
});
