import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { conversationTokens } from "../src/ledger/conversation_spend.ts";
import { closeLedgers, ledgerFor } from "../src/ledger/record.ts";
import { shoreLog } from "../src/log.ts";
import { required } from "../src/util/required.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(() => {
  closeLedgers();
});

const NONE = { input: 0, output: 0, cache_read: 0, cache_write: 0 };

function ledgerWithCalls(): string {
  const path = join(mkdtempSync(testTmp("conversation-spend-")), "shore.db");
  const insert = required(ledgerFor(path)).database.query(
    `INSERT INTO calls (ts, character, provider, api_key_name, model, call_type, input_tokens, output_tokens,
       cache_read_tokens, cache_write_tokens, total_ms, ttft_ms, finish_reason, thinking_enabled)
     VALUES (?1, ?2, 'anthropic', NULL, 'claude-opus-4-6', 'message', ?3, ?4, ?5, ?6, 100, 10, 'end_turn', 0)`,
  );
  insert.run("2026-03-18T09:00:00Z", "ada", 1000, 100, 10, 1);
  insert.run("2026-03-18T12:00:00Z", "ada", 20, 5, 300, 40);
  insert.run("2026-03-18T13:00:00Z", "ada", 30, 6, 400, 50);
  insert.run("2026-03-18T13:00:00Z", "bo", 7000, 700, 70, 7);
  return path;
}

test("a conversation's tokens add up the character's calls since the conversation started", () => {
  const path = ledgerWithCalls();
  expect(conversationTokens(path, "ada", "2026-03-18T12:00:00Z")).toEqual({ input: 50, output: 11, cache_read: 700, cache_write: 90 });
});

test("a conversation with no ledger, no start, or a ledger that can't be opened has spent no tokens", () => {
  const path = ledgerWithCalls();
  const blocker = join(mkdtempSync(testTmp("conversation-spend-")), "not-a-folder");
  writeFileSync(blocker, "");
  const errors = spyOn(shoreLog, "error").mockImplementation(() => {});
  try {
    expect([
      conversationTokens(undefined, "ada", "2026-03-18T12:00:00Z"),
      conversationTokens(path, "ada", undefined),
      conversationTokens(join(blocker, "shore.db"), "ada", "2026-03-18T12:00:00Z"),
    ]).toEqual([NONE, NONE, NONE]);
  } finally {
    errors.mockRestore();
  }
});
