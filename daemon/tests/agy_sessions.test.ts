import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { agyAgentHash, agyChain, agyMessageHash, continuesThread, readAgyBook, writeAgyBook, type AgyThread } from "../src/llm/providers/agy_sessions.ts";
import type { WireMessage } from "../src/llm/types.ts";
import { testTmp } from "./support/tmp.ts";

function digest(...parts: string[]): string {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 32);
}

const PIXELS = "aGVsbG8=";

test("a message is told apart by who said it and by its text, pictures, tool calls and tool results, in order", () => {
  expect(agyMessageHash({ role: "user", content: [{ type: "text", text: "hello" }] })).toBe(digest("user", "text:hello"));
  expect(agyMessageHash({ role: "assistant", content: [{ type: "text", text: "hello" }] })).toBe(digest("assistant", "text:hello"));
  expect(agyMessageHash({ role: "user", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] })).toBe(digest("user", "text:a", "text:b"));
  expect(agyMessageHash({ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: PIXELS } }] })).toBe(digest("user", `image:image/png:${digest(PIXELS)}`));
  expect(agyMessageHash({ role: "assistant", content: [{ type: "tool_use", id: "call-1", name: "bash", input: { command: "ls" } }] })).toBe(digest("assistant", 'tool_use:bash:{"command":"ls"}'));
  expect(agyMessageHash({ role: "user", content: [{ type: "tool_result", tool_use_id: "call-1", content: "a.txt" }] })).toBe(digest("user", "tool_result:false:a.txt"));
  expect(agyMessageHash({ role: "user", content: [{ type: "tool_result", tool_use_id: "call-1", content: "no such file", is_error: true }] })).toBe(digest("user", "tool_result:true:no such file"));
  expect(agyMessageHash({ role: "user", content: [{ type: "tool_result", tool_use_id: "call-1", content: [{ type: "text", text: "a.txt" }, { type: "image", source: { type: "base64", media_type: "image/png", data: PIXELS } }] }] }))
    .toBe(digest("user", `tool_result:false:text:a.txt\u0000image:image/png:${digest(PIXELS)}`));
});

test("thinking, empty text and the space around text are no part of what a message is", () => {
  const plain: WireMessage = { role: "assistant", content: [{ type: "text", text: "hi there" }] };
  const dressed: WireMessage = {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "Greeting the user." },
      { type: "redacted_thinking", data: "opaque" },
      { type: "text", text: "  \n" },
      { type: "text", text: "\nhi there\n\n" },
    ],
  };
  expect(agyMessageHash(dressed)).toBe(agyMessageHash(plain));
  expect(agyMessageHash({ role: "assistant", content: [] })).toBe(digest("assistant"));
});

test("a run of messages has one mark, and what a session is made with has another: its prompt, whether Shore's tools are let in, agy's own tools and the folder it works in", () => {
  expect(agyChain(["a", "b"])).toBe(digest("a", "b"));
  expect(agyChain([])).toBe(digest(""));
  expect(agyAgentHash({ systemPrompt: "You are Ada." })).toBe(digest("You are Ada.", "false", "", ""));
  expect(agyAgentHash({ systemPrompt: "You are Ada.", mcp: false, tools: [] })).toBe(digest("You are Ada.", "false", "", ""));
  expect(agyAgentHash({ systemPrompt: "You are Ada.", mcp: true })).toBe(digest("You are Ada.", "true", "", ""));
  expect(agyAgentHash({ systemPrompt: "You are Ada.", tools: ["run_command", "read_file"], cwd: "/w" })).toBe(digest("You are Ada.", "false", "run_command,read_file", "/w"));
  expect(agyAgentHash({ systemPrompt: "You are Ada.", tools: ["read_file"] })).toBe(digest("You are Ada.", "false", "read_file", ""));
});

test("a thread goes on in its session only with the same agent, every message the session holds unchanged, and something new after them", () => {
  const thread: AgyThread = { sessionId: "s-1", agent: "agent-a", count: 2, chain: agyChain(["u1", "a1"]) };
  expect(continuesThread(thread, "agent-a", ["u1", "a1", "u2"])).toBe(true);
  expect(continuesThread(thread, "agent-a", ["u1", "a1", "note", "u2"])).toBe(true);
  expect(continuesThread(thread, "agent-b", ["u1", "a1", "u2"])).toBe(false);
  expect(continuesThread(thread, "agent-a", ["u1", "a1"])).toBe(false);
  expect(continuesThread(thread, "agent-a", ["u1"])).toBe(false);
  expect(continuesThread(thread, "agent-a", ["u1", "edited", "u2"])).toBe(false);
  expect(continuesThread(thread, "agent-a", ["edited", "a1", "u2"])).toBe(false);
});

test("the book of sessions is one file that is replaced whole, and a missing, broken or older one reads as empty", () => {
  const folder = testTmp("agy-sessions-book");
  mkdirSync(folder, { recursive: true });
  const path = join(folder, "sessions.json");
  expect(readAgyBook(path)).toEqual({});
  const book = { "ada\u0000db\u0000side": { sessionId: "s-1", agent: "agent-a", count: 2, chain: "c" } };
  writeAgyBook(path, book);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ version: 1, threads: book });
  expect(existsSync(`${path}.tmp`)).toBe(false);
  expect(readAgyBook(path)).toEqual(book);
  writeAgyBook(path, {});
  expect(readAgyBook(path)).toEqual({});
  writeFileSync(path, JSON.stringify({ version: 0, threads: book }));
  expect(readAgyBook(path)).toEqual({});
  writeFileSync(path, JSON.stringify({ version: 1 }));
  expect(readAgyBook(path)).toEqual({});
  writeFileSync(path, "{ not json");
  expect(readAgyBook(path)).toEqual({});
});
