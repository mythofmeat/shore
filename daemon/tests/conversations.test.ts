import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";

import { initializeDatabase } from "../src/storage/database.ts";
import {
  appendConversationLine, archivedConversation, conversationIn, conversationLinesAfter, conversationMark, conversationOf, conversationPath,
  forgetThreadState, readConversation, replaceConversationSuffix, startConversation, updateConversationLine, writeConversation,
} from "../src/storage/conversations.ts";
import { withStorage } from "../src/storage/store.ts";
import { required } from "../src/util/required.ts";
import { testTmp } from "./support/tmp.ts";

function freshData(): string {
  const data = testTmp(`conversations-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  return data;
}

test("a conversation is named by its thread's folder, and an archive key names the home thread when it names no other", () => {
  const ada = conversationOf("/data", "ada", "side");
  expect(conversationIn("/data/ada/threads/side")).toEqual(ada);
  expect(conversationPath(ada)).toBe("/data/ada/threads/side/active.jsonl");
  expect([archivedConversation("/data/shore.db", "ada/side"), archivedConversation("/data/shore.db", "ada")]).toEqual([ada, conversationOf("/data", "ada", "main")]);
});

test("a conversation never written reads as missing, and one written reads back as it was, its last line with or without an end", () => {
  const data = freshData();
  const conversation = conversationOf(data, "ada", "main");
  expect([readConversation(conversation), conversationMark(conversation)]).toEqual([undefined, undefined]);
  writeConversation(conversation, "one\ntwo");
  expect(readConversation(conversation)).toBe("one\ntwo");
  writeConversation(conversation, "");
  expect([readConversation(conversation), conversationMark(conversation)?.last]).toEqual(["", -1]);
});

test("a stored line that can't be read is an error, not a missing conversation", () => {
  const data = freshData();
  const conversation = conversationOf(data, "ada", "main");
  appendConversationLine(conversation, "kept\n");
  withStorage(data, (db) => db.query("UPDATE conversation_lines SET content = ?1").run(new Uint8Array([1, 2, 3])));
  expect(() => readConversation(conversation)).toThrow();
});

test("setting up a conversation's lines keeps the ones already stored unless asked to repair them", () => {
  const data = freshData();
  const conversation = conversationOf(data, "ada", "main");
  appendConversationLine(conversation, "kept\n");

  startConversation(conversation, () => "replacement\n");
  expect(readConversation(conversation)).toBe("kept\n");

  startConversation(conversation, () => "repaired\n", true);
  expect(readConversation(conversation)).toBe("repaired\n");
});

test("updating a line that isn't there fails, naming the line", () => {
  const data = freshData();
  const conversation = conversationOf(data, "ada", "main");
  appendConversationLine(conversation, "only\n");

  updateConversationLine(conversation, 0, "changed\n");
  expect(readConversation(conversation)).toBe("changed\n");
  expect(() => updateConversationLine(conversation, 1, "nowhere\n")).toThrow("Missing message row ada/main:1");
});

test("adding lines keeps the revision so a reader takes only the new ones, and anything that changes a line already read moves it on", () => {
  const data = freshData();
  const conversation = conversationOf(data, "ada", "main");
  appendConversationLine(conversation, "a\n");
  const first = conversationMark(conversation);
  appendConversationLine(conversation, "b\n");
  replaceConversationSuffix(conversation, 2, ["c\n"]);
  expect(conversationMark(conversation)).toEqual({ revision: required(first).revision, last: 2 });
  expect(conversationLinesAfter(conversation, 0)).toEqual(["b\n", "c\n"]);

  const revisions: (number | undefined)[] = [first?.revision];
  for (const change of [
    () => { updateConversationLine(conversation, 0, "A\n"); },
    () => { replaceConversationSuffix(conversation, 1, ["B\n"]); },
    () => { writeConversation(conversation, "x\n"); },
  ]) {
    change();
    revisions.push(conversationMark(conversation)?.revision);
  }
  expect(new Set(revisions).size).toBe(4);
  expect(readConversation(conversation)).toBe("x\n");
});

test("forgetting a thread takes its conversation, prompt snapshot and waiting edits, and leaves other threads'", () => {
  const data = freshData();
  for (const thread of ["side", "main"]) {
    writeConversation(conversationOf(data, "ada", thread), `${thread}\n`);
    withStorage(data, (db) => {
      db.query("INSERT INTO prompt_snapshots VALUES ('ada', ?1, 'SOUL.md', x'00')").run(thread);
      db.query("INSERT INTO deferred_edits VALUES ('ada', ?1, 'SOUL.md')").run(thread);
    });
  }
  forgetThreadState(data, "ada", "side");
  expect([readConversation(conversationOf(data, "ada", "side")), readConversation(conversationOf(data, "ada", "main"))]).toEqual([undefined, "main\n"]);
  const left = (table: string) => withStorage(data, (db) => db.query(`SELECT thread FROM ${table} ORDER BY thread`).all());
  expect([left("conversation_lines"), left("prompt_snapshots"), left("deferred_edits")]).toEqual([[{ thread: "main" }], [{ thread: "main" }], [{ thread: "main" }]]);
});
