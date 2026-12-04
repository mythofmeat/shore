import { readdir } from "./support/stored_files.ts";
import { readFile } from "./support/stored_files.ts";
import { required } from "../src/util/required.ts";

import { describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { quarantineDirFor, quarantineLines } from "../src/engine/quarantine.ts";
import { MessageStore } from "../src/engine/message_store.ts";
import { outcomeOf } from "./support/outcome.ts";
import { writeConversation } from "../src/storage/conversations.ts";
import { asConversation, filesIn } from "./support/storage.ts";
import * as documents from "../src/storage/documents.ts";

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "shore-durability-"));
  await mkdir(join(dir, "threads", "main"), { recursive: true });
  return dir;
}

function line(id: string, text: string): string {
  return JSON.stringify({
    msg_id: id,
    role: "user",
    content: text,
    content_blocks: [{ type: "text", text }],
    images: [],
    alternatives: [],
    timestamp: "2026-08-12T00:00:00Z",
  });
}

describe("one malformed line no longer costs the whole conversation", () => {
  test("the readable turns load and the unreadable one is quarantined", async () => {
    const dir = await workspace();
    const path = join(dir, "threads", "main", "active.jsonl");
    writeConversation(
      asConversation(path),
      [line("m1", "kept"), "{ truncated", line("m3", "also kept")].join("\n") + "\n",
    );

    const store = await MessageStore.load(asConversation(path));

    expect(store.messages().map((m) => m.msg_id)).toEqual(["m1", "m3"]);
    expect(store.quarantinedLines).toBe(1);

    const kept = await readdir(quarantineDirFor(path));
    const quarantine = kept.find((name) => name.includes("quarantine"));
    expect(quarantine).toBeDefined();
    expect(await readFile(join(quarantineDirFor(path), required(quarantine)), "utf8")).toBe("{ truncated\n");
  });

  test("a clean conversation quarantines nothing and writes no quarantine file", async () => {
    const dir = await workspace();
    const path = join(dir, "threads", "main", "active.jsonl");
    writeConversation(asConversation(path), `${line("m1", "fine")}\n`);

    const store = await MessageStore.load(asConversation(path));
    expect(store.quarantinedLines).toBe(0);
    expect(await outcomeOf(readdir(quarantineDirFor(path)))).toThrow();
  });
});

describe("quarantineLines", () => {
  test("quarantining no lines writes nothing", async () => {
    const dir = await workspace();
    const path = join(dir, "threads", "main", "active.jsonl");
    expect(quarantineLines(asConversation(path), [])).toBeUndefined();
    expect(filesIn(quarantineDirFor(path))).toEqual([]);
  });

  test("the lines are set aside together, one to a line, under the file's name and the time", async () => {
    const dir = await workspace();
    const path = join(dir, "threads", "main", "active.jsonl");
    const made = quarantineLines(asConversation(path), ["{ one", "two }"], () => Date.parse("2026-11-24T12:34:56.789Z"));
    expect(made).toBe(join(dir, "threads", "main", "backups", "active.jsonl.quarantine.2026-11-24T12-34-56-789Z"));
    expect(await readFile(required(made), "utf8")).toBe("{ one\ntwo }\n");
  });

  test("lines that can't be set aside are reported and nothing is returned", async () => {
    const dir = await workspace();
    const path = join(dir, "threads", "main", "active.jsonl");
    const failing = spyOn(documents, "writeDocument").mockImplementation(() => { throw new Error("disk full"); });
    const said = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(quarantineLines(asConversation(path), ["{ one"])).toBeUndefined();
      expect(said.mock.calls.map((call) => String(call[0]))).toEqual([`shore: could not quarantine unreadable lines from ${path}: Error: disk full`]);
    } finally {
      failing.mockRestore();
      said.mockRestore();
    }
  });
});

describe("the store keeps no copies of its own", () => {
  test("an edit or a deletion sets nothing aside", async () => {
    const dir = await workspace();
    const path = join(dir, "threads", "main", "active.jsonl");
    writeConversation(asConversation(path), `${line("m1", "before")}\n${line("m2", "doomed")}\n`);

    const store = await MessageStore.load(asConversation(path));
    await store.edit("m1", "after");
    await store.deleteAll(["m2"]);

    expect(filesIn(quarantineDirFor(path))).toEqual([]);
    expect(await readFile(path, "utf8")).toContain("after");
    expect(await readFile(path, "utf8")).not.toContain("doomed");
  });
});
