import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { AGY_SNAPSHOTS_KEPT, agyAgentHash, agyChain, agyMessageHash, continuesThread, keptSnapshots, readAgyBook, readAgyStore, samePoint, snapshotFor, writeAgyStore, type AgyThread } from "../src/llm/providers/agy_sessions.ts";
import type { WireMessage } from "../src/llm/types.ts";
import { required } from "../src/util/required.ts";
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

test("the book of sessions is one file that is replaced whole, holding each thread's session and the copies kept of it, and a missing, broken or older one reads as empty", () => {
  const folder = testTmp("agy-sessions-book");
  mkdirSync(folder, { recursive: true });
  const path = join(folder, "sessions.json");
  const empty = { threads: {}, snapshots: {} };
  expect(readAgyStore(path)).toEqual(empty);
  const threads = { "ada\u0000db\u0000side": { sessionId: "s-1", agent: "agent-a", count: 2, chain: "c" } };
  const snapshots = { "ada\u0000db\u0000side": [{ sessionId: "s-0", agent: "agent-a", count: 0, chain: "z" }] };
  writeAgyStore(path, { threads, snapshots });
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ version: 1, threads, snapshots });
  expect(existsSync(`${path}.tmp`)).toBe(false);
  expect(readAgyStore(path)).toEqual({ threads, snapshots });
  expect(readAgyBook(path)).toEqual(threads);
  writeAgyStore(path, empty);
  expect(readAgyStore(path)).toEqual(empty);
  writeFileSync(path, JSON.stringify({ version: 1, threads }));
  expect(readAgyStore(path)).toEqual({ threads, snapshots: {} });
  writeFileSync(path, JSON.stringify({ version: 1, snapshots }));
  expect(readAgyStore(path)).toEqual({ threads: {}, snapshots });
  writeFileSync(path, JSON.stringify({ version: 0, threads, snapshots }));
  expect(readAgyStore(path)).toEqual(empty);
  writeFileSync(path, "{ not json");
  expect(readAgyStore(path)).toEqual(empty);
});

function at(sessionId: string, hashes: string[], agent = "agent-a"): AgyThread {
  return { sessionId, agent, count: hashes.length, chain: agyChain(hashes) };
}

test("two copies stand at the same point when they were made with the same agent and hold the same messages, whichever sessions they are", () => {
  expect(samePoint(at("s-1", ["u1", "a1"]), at("s-2", ["u1", "a1"]))).toBe(true);
  expect(samePoint(at("s-1", ["u1", "a1"]), at("s-1", ["u1", "a1"], "agent-b"))).toBe(false);
  expect(samePoint(at("s-1", ["u1", "a1"]), at("s-1", ["u1", "a2"]))).toBe(false);
});

test("a thread goes back to the kept copy that holds the most of its messages unchanged, made with the same agent, and none when every copy holds a changed one, all of them, or another agent's", () => {
  const kept = [at("s-2", ["u1", "a1"]), at("s-4", ["u1", "a1", "u2", "a2"]), at("s-0", []), at("s-3", ["u1", "a1", "u2"], "agent-b")];
  expect(snapshotFor(kept, "agent-a", ["u1", "a1", "u2", "a2", "u3"])?.sessionId).toBe("s-4");
  expect(snapshotFor(kept, "agent-a", ["u1", "a1", "u2"])?.sessionId).toBe("s-2");
  expect(snapshotFor(kept, "agent-a", ["u1", "a1", "edited", "a2", "u3"])?.sessionId).toBe("s-2");
  expect(snapshotFor(kept, "agent-a", ["edited"])?.sessionId).toBe("s-0");
  expect(snapshotFor(kept, "agent-b", ["u1", "a1", "u2", "a2"])?.sessionId).toBe("s-3");
  expect(snapshotFor(kept.slice(0, 2), "agent-a", ["u1", "a1"])).toBeUndefined();
  expect(snapshotFor([], "agent-a", ["u1"])).toBeUndefined();
});

test(`a thread keeps its ${String(AGY_SNAPSHOTS_KEPT)} newest copies, and a copy added past that lets the oldest go`, () => {
  expect(AGY_SNAPSHOTS_KEPT).toBe(5);
  const made = ["s-1", "s-2", "s-3", "s-4", "s-5", "s-6"].map((id, index) => at(id, Array.from({ length: index }, (_, n) => `m${String(n)}`)));
  const first = required(made[0]);
  expect(keptSnapshots([], first)).toEqual({ kept: [first], dropped: [] });
  expect(keptSnapshots(made.slice(0, 4), required(made[4]))).toEqual({ kept: made.slice(0, 5), dropped: [] });
  expect(keptSnapshots(made.slice(0, 5), required(made[5]))).toEqual({ kept: made.slice(1), dropped: [first] });
  expect(keptSnapshots(made, first)).toEqual({ kept: [...made.slice(2), first], dropped: made.slice(0, 2) });
});
