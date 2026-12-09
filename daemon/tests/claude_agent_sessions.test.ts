import { describe, expect, test } from "bun:test";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ClaudeAgentProvider, conversationKey, nextEntries, planTurn, type AgentPrompt, type DeliveredEntry, type SessionRecord } from "../src/llm/providers/claude_agent.ts";
import { SESSION_BOOK_VERSION, readBook, writeBook } from "../src/llm/providers/agent_sessions.ts";
import { RESUME_PROMPT } from "../src/llm/providers/claude_agent_injections.ts";
import { fakeAgent, type FakeAgent, type FakeScript } from "../src/testing/fake_agent_query.ts";
import { startMockAnthropic } from "../src/testing/mock_anthropic.ts";
import type { ContentBlock } from "../src/engine/types.ts";
import type { SidecarRequest, StreamEvent, WireMessage } from "../src/llm/types.ts";

function user(text: string): WireMessage {
  return { role: "user", content: [{ type: "text", text }] };
}

function reply(text: string): WireMessage {
  return { role: "assistant", content: [{ type: "text", text }] };
}

function said(role: WireMessage["role"], ...content: ContentBlock[]): WireMessage {
  return { role, content };
}

function hashOf(message: WireMessage): string {
  return nextEntries({ fork: false, keptEntries: [], delivered: [message] }, undefined)[0]?.hash ?? "";
}

function recordOf(messages: readonly WireMessage[], uuids: Record<number, string>, extra: Partial<DeliveredEntry>[] = []): SessionRecord {
  return {
    version: SESSION_BOOK_VERSION,
    sessionId: "s1",
    entries: messages.map((message, index) => ({
      hash: hashOf(message),
      ...(uuids[index] === undefined ? {} : { uuid: uuids[index] }),
      ...extra[index],
    })),
  };
}

describe("where a turn picks up a recorded session", () => {
  const conversation = [user("hello"), reply("hi"), user("how are you?"), reply("well")];

  test("with nothing recorded, or a record from another book version, the turn starts afresh with every message", () => {
    const messages = [user("hello")];
    expect(planTurn(undefined, messages)).toEqual({ fork: false, keptEntries: [], delivered: messages });
    expect(planTurn({ ...recordOf(messages, {}), version: SESSION_BOOK_VERSION - 1 }, messages)).toEqual({ fork: false, keptEntries: [], delivered: messages });
  });

  test("a new message after everything recorded continues the session with just that message", () => {
    const record = recordOf(conversation.slice(0, 2), { 1: "a1" });
    const next = user("and then?");
    expect(planTurn(record, [...conversation.slice(0, 2), next])).toEqual({
      resume: "s1", fork: false, keptEntries: record.entries, delivered: [next],
    });
  });

  test("a changed message forks the session at the last reply before it, in the session that reply lives in", () => {
    const record = recordOf(conversation, { 1: "a1", 3: "a3" }, [{}, { sessionId: "s0" }]);
    const changed = [...conversation.slice(0, 2), user("how old are you?")];
    expect(planTurn(record, changed)).toEqual({
      resume: "s0", resumeSessionAt: "a1", fork: true, keptEntries: record.entries.slice(0, 2), delivered: changed.slice(2),
    });
    const unstamped = recordOf(conversation, { 1: "a1", 3: "a3" });
    expect(planTurn(unstamped, changed).resume).toBe("s1");
  });

  test("a conversation that opens with the character's greeting can fork at the greeting", () => {
    const opened = [reply("Good morning!"), user("morning"), reply("coffee?")];
    const record = recordOf(opened, { 0: "a0", 2: "a2" });
    const changed = [opened[0] ?? reply(""), user("evening")];
    expect(planTurn(record, changed)).toEqual({
      resume: "s1", resumeSessionAt: "a0", fork: true, keptEntries: record.entries.slice(0, 1), delivered: changed.slice(1),
    });
  });

  test("a different first message starts afresh even when what follows matches", () => {
    const record = recordOf(conversation.slice(0, 2), { 1: "a1" });
    const messages = [user("goodbye"), reply("hi"), user("well?")];
    expect(planTurn(record, messages)).toEqual({ fork: false, keptEntries: [], delivered: messages });
  });

  test("with no reply before the change to fork from, the turn starts afresh", () => {
    const first = [user("hello")];
    expect(planTurn(recordOf(first, {}), first)).toEqual({ fork: false, keptEntries: [], delivered: first });
    const twice = [user("hello"), user("are you there?")];
    const changed = [user("hello"), user("hello?")];
    expect(planTurn(recordOf(twice, {}), changed)).toEqual({ fork: false, keptEntries: [], delivered: changed });
  });

  test("a recorded session that holds nothing of the conversation is not resumed", () => {
    const messages = [user("hello")];
    expect(planTurn({ version: SESSION_BOOK_VERSION, sessionId: "s1", entries: [] }, messages)).toEqual({
      fork: false, keptEntries: [], delivered: messages,
    });
  });
});

describe("what a turn records about the messages it delivered", () => {
  test("continuing a session gives each reply it delivers the id the SDK kept for it, and leaves kept entries as they were", () => {
    const kept: DeliveredEntry[] = [{ hash: "h0" }, { hash: "h1", uuid: "a1" }];
    const delivered = [reply("first"), user("more"), reply("second")];
    expect(nextEntries({ resume: "s1", fork: false, keptEntries: kept, delivered }, ["p1"])).toEqual([
      { hash: "h0" },
      { hash: "h1", uuid: "a1" },
      { hash: hashOf(reply("first")), uuid: "p1" },
      { hash: hashOf(user("more")) },
      { hash: hashOf(reply("second")) },
    ]);
  });

  test("a fresh or forked session gives the replies it delivers no ids", () => {
    const delivered = [reply("first"), user("more")];
    const bare = [{ hash: hashOf(reply("first")) }, { hash: hashOf(user("more")) }];
    expect(nextEntries({ fork: false, keptEntries: [], delivered }, ["p1"])).toEqual(bare);
    expect(nextEntries({ resume: "s1", resumeSessionAt: "a1", fork: true, keptEntries: [], delivered }, ["p1"])).toEqual(bare);
  });

  test("a fork notes which session each kept reply lives in, unless it already says", () => {
    const kept: DeliveredEntry[] = [{ hash: "h0" }, { hash: "h1", uuid: "a1" }, { hash: "h2", uuid: "a2", sessionId: "older" }];
    expect(nextEntries({ resume: "s0", resumeSessionAt: "a2", fork: true, keptEntries: kept, delivered: [] }, undefined)).toEqual([
      { hash: "h0" },
      { hash: "h1", uuid: "a1", sessionId: "s0" },
      { hash: "h2", uuid: "a2", sessionId: "older" },
    ]);
  });
});

describe("how a message is recognised as one a session already holds", () => {
  const image = (data: string): ContentBlock => ({ type: "image", source: { type: "base64", media_type: "image/png", data } });
  const call = (input: unknown): ContentBlock => ({ type: "tool_use", id: "toolu_1", name: "read", input });
  const result = (isError?: boolean): ContentBlock => ({
    type: "tool_result", tool_use_id: "toolu_1", content: "boom", ...(isError === undefined ? {} : { is_error: isError }),
  });

  test.each([
    ["text", user("hello"), user("goodbye")],
    ["role", user("hello"), reply("hello")],
    ["picture", said("user", image("AAAA")), said("user", image("BBBB"))],
    ["sound", said("user", { type: "media", source: { type: "base64", media_type: "audio/wav", data: "AAAA" } }), said("user", { type: "media", source: { type: "base64", media_type: "audio/wav", data: "BBBB" } })],
    ["kind of media", said("user", image("AAAA")), said("user", { type: "media", source: { type: "base64", media_type: "image/png", data: "AAAA" } })],
    ["call input", said("assistant", call({ path: "a" })), said("assistant", call({ path: "b" }))],
    ["list in a call", said("assistant", call({ path: ["a"] })), said("assistant", call({ path: { 0: "a" } }))],
    ["failed result", said("user", result(true)), said("user", result())],
    ["result content", said("user", result()), said("user", { type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "fine" }] })],
    ["thinking", said("assistant", { type: "thinking", thinking: "hmm", signature: "s" }), said("assistant", { type: "thinking", thinking: "hmm" })],
    ["redacted thinking", said("assistant", { type: "redacted_thinking", data: "x" }), said("assistant", { type: "redacted_thinking", data: "y" })],
  ])("messages that differ in %s are told apart", (_what, one, other) => {
    expect(hashOf(one)).not.toBe(hashOf(other));
  });

  test("a call's input is compared by content, not key order, and blank text is ignored", () => {
    expect(hashOf(said("assistant", call({ a: 1, b: [2, { c: 3, d: null }] })))).toBe(hashOf(said("assistant", call({ b: [2, { d: null, c: 3 }], a: 1 }))));
    expect(hashOf(said("assistant", call({ a: 1, gone: undefined })))).toBe(hashOf(said("assistant", call({ a: 1 }))));
    expect(hashOf(said("user", { type: "text", text: "hi" }, { type: "text", text: "  \n" }))).toBe(hashOf(user("hi")));
  });

  test("fingerprints stay the ones books written by earlier daemons hold", () => {
    expect(hashOf(user("hello"))).toBe("b6ee5bc36fe4488fac0e58ebc1d1c98f");
    expect(hashOf(said("user", result(true)))).toBe("c6e1d7135b06314cc6c22fc5cd4f5c98");
    expect(hashOf(said("user", result()))).toBe("b79a58e33a3f016ecb880ade0f25046a");
  });
});

interface Book {
  path: string;
  key: string;
}

interface Conversation extends Book {
  agent: FakeAgent;
  turn: (messages: WireMessage[], baseUrl?: string) => Promise<StreamEvent[]>;
  record: () => SessionRecord | undefined;
}

function request(messages: WireMessage[], baseUrl?: string): SidecarRequest {
  return { sdk: "claude_agent", model: "claude-opus-5", api_key: "", messages, max_tokens: 4096, reasoning_replay: "all", ...(baseUrl === undefined ? {} : { base_url: baseUrl }) };
}

async function chatting(scripts: (book: Book) => FakeScript[]): Promise<Conversation> {
  const dir = await mkdtemp(join(tmpdir(), "shore-agent-sessions-"));
  const where = { path: join(dir, "sessions.json"), key: conversationKey(request([])) };
  const agent = fakeAgent(scripts(where));
  const provider = new ClaudeAgentProvider({ runQuery: agent.query, bookPath: () => where.path });
  return {
    ...where,
    agent,
    turn: async (messages, baseUrl) => {
      const events: StreamEvent[] = [];
      for await (const event of provider.stream(request(messages, baseUrl))) events.push(event);
      return events;
    },
    record: () => readBook(where.path)[where.key],
  };
}

async function promptOf(prompt: AgentPrompt | undefined): Promise<unknown> {
  for await (const message of prompt ?? []) return message.message.content;
  return undefined;
}

function answerIn(events: readonly StreamEvent[]): WireMessage {
  const done = events.find((event) => event.type === "done");
  if (done === undefined) throw new Error(`no done event in ${JSON.stringify(events)}`);
  return { role: "assistant", content: (done.content_blocks ?? []) as ContentBlock[] };
}

const HI: FakeScript = { rounds: [{ blocks: [{ kind: "text", text: "Hi." }] }] };

describe("how one turn's session carries into the next", () => {
  test("the next message resumes the session at the last record of the reply it holds", async () => {
    const chat = await chatting(() => [
      { rounds: [{ blocks: [{ kind: "thinking", text: "hm", signature: "sig" }, { kind: "text", text: "Hi." }] }] },
      HI,
    ]);
    const answer = answerIn(await chat.turn([user("hello")]));
    await chat.turn([user("hello"), answer, user("how are you?")]);
    const options = chat.agent.calls[1]?.options;
    expect(options?.resume).toBe("session-fake");
    expect(options?.resumeSessionAt).toBe("msg_0_asst_1");
    expect(options).not.toHaveProperty("forkSession");
    expect(await promptOf(chat.agent.calls[1]?.prompt)).toEqual([{ type: "text", text: "how are you?" }]);
  });

  test("a reply edited before the next message is not taken for the one the session holds", async () => {
    const chat = await chatting(() => [HI, HI]);
    await chat.turn([user("hello")]);
    await chat.turn([user("hello"), reply("Hi!"), user("how are you?")]);
    const options = chat.agent.calls[1]?.options;
    expect(options?.resume).toBeDefined();
    expect(options?.resume).not.toBe("session-fake");
    expect(options).not.toHaveProperty("resumeSessionAt");
  });

  test("after a turn that recorded no reply, the next message continues the same session", async () => {
    const chat = await chatting(() => [{ rounds: [{ blocks: [] }] }, HI]);
    await chat.turn([user("hello")]);
    await chat.turn([user("hello"), user("are you there?")]);
    const options = chat.agent.calls[1]?.options;
    expect(options?.resume).toBe("session-fake");
    expect(options).not.toHaveProperty("resumeSessionAt");
    expect(await promptOf(chat.agent.calls[1]?.prompt)).toEqual([{ type: "text", text: "are you there?" }]);
  });

  test("a conversation taken over from Shore's history is recorded whole, so a regenerate forks inside it", async () => {
    const chat = await chatting(() => [HI, HI]);
    const messages = [user("hello"), reply("Hi."), user("how are you?")];
    await chat.turn(messages);
    const seeded = chat.agent.calls[0]?.options.resume;
    expect(seeded).toBeDefined();
    expect(seeded).not.toBe("session-fake");
    expect(await promptOf(chat.agent.calls[0]?.prompt)).toEqual([{ type: "text", text: "how are you?" }]);
    const entries = chat.record()?.entries ?? [];
    expect(entries.map((entry) => entry.uuid !== undefined)).toEqual([false, true, false]);
    await chat.turn(messages);
    const again = chat.agent.calls[1]?.options;
    expect(again?.forkSession).toBe(true);
    expect(again?.resume).toBe("session-fake");
    expect(again?.resumeSessionAt).toBe(entries[1]?.uuid);
  });

  test("a message that only carries tool results is taken into the session's history, not sent as the prompt", async () => {
    const chat = await chatting(() => [HI]);
    await chat.turn([said("user", { type: "tool_result", tool_use_id: "toolu_1", content: "42" })]);
    expect(chat.agent.calls[0]?.options.resume).toBeDefined();
    expect(await promptOf(chat.agent.calls[0]?.prompt)).toEqual([{ type: "text", text: RESUME_PROMPT }]);
  });
});

describe("a session whose resume point has gone", () => {
  const MISSING = "No message found with message.uuid of: msg_0_asst_0";
  const looping = new Error("the CLI went round in circles");
  looping.cause = looping;

  test.each([
    ["the SDK says so", new Error(MISSING)],
    ["the failure was caused by it", new Error("Claude Code process exited with code 1", { cause: new Error(MISSING) })],
    ["the failure's cause says so", new Error("Claude Code process exited with code 1", { cause: MISSING })],
  ])("is forgotten so the next message starts afresh, when %s", async (_name, error) => {
    const chat = await chatting(() => [HI, { rounds: [], throwOn: error }]);
    await chat.turn([user("hello")]);
    const events = await chat.turn([user("hello"), reply("Hi."), user("again")]);
    expect(events.at(-1)?.type).toBe("error");
    expect(chat.agent.calls[1]?.options.resumeSessionAt).toBe("msg_0_asst_0");
    expect(chat.record()).toBeUndefined();
  });

  test.each([
    ["the failure is another one", new Error("the CLI fell over")],
    ["the failure isn't even an Error", { code: 1 }],
    ["the failure's causes lead back to itself", looping],
  ])("is kept when %s", async (_name, error) => {
    const chat = await chatting(() => [HI, { rounds: [], throwOn: error }]);
    await chat.turn([user("hello")]);
    const before = chat.record();
    const events = await chat.turn([user("hello"), reply("Hi."), user("again")]);
    expect(events.at(-1)?.type).toBe("error");
    expect(chat.record()).toEqual(before);
  });

  test("is kept when the turn resumed without asking for a point", async () => {
    const chat = await chatting(() => [{ rounds: [{ blocks: [] }] }, { rounds: [], throwOn: new Error(MISSING) }]);
    await chat.turn([user("hello")]);
    const before = chat.record();
    await chat.turn([user("hello"), user("again")]);
    expect(chat.agent.calls[1]?.options).not.toHaveProperty("resumeSessionAt");
    expect(chat.record()).toEqual(before);
  });

  test("is kept when another turn recorded something newer meanwhile", async () => {
    const chat = await chatting(({ path, key }) => [HI, {
      rounds: [{ blocks: [], before: () => {
        const stored = readBook(path);
        const current = stored[key];
        if (current !== undefined) writeBook(path, { ...stored, [key]: { ...current, model: "claude-sonnet-5" } });
      } }],
      throwOn: new Error(MISSING),
    }]);
    await chat.turn([user("hello")]);
    await chat.turn([user("hello"), reply("Hi."), user("again")]);
    expect(chat.record()?.model).toBe("claude-sonnet-5");
  });
});

function note(text: string): WireMessage {
  return { role: "system", content: [{ type: "text", text }] };
}

async function sent(options: Options, messages: readonly WireMessage[]): Promise<void> {
  const base = (options.env ?? {}).ANTHROPIC_BASE_URL;
  const response = await fetch(`${String(base)}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "claude-opus-5", max_tokens: 16, messages }),
  });
  await response.text();
}

function replying(wire: readonly WireMessage[]): FakeScript {
  return { rounds: [{ blocks: [{ kind: "text", text: "Hi." }], before: (options) => sent(options, wire) }] };
}

describe("notes Shore adds to the conversation", () => {
  test("a note reaches the model right after the message it belongs to, and the book remembers it once it has", async () => {
    const mock = await startMockAnthropic({ fallback: { text: "ok" } });
    try {
      const chat = await chatting(() => [replying([user("hello")])]);
      await chat.turn([user("hello"), note("It is late.")], mock.url);
      expect(mock.requests[0]?.body.messages).toEqual([user("hello"), note("It is late.")]);
      expect(chat.record()?.systemNotes?.map((kept) => kept.text)).toEqual(["It is late."]);
    } finally {
      await mock.stop();
    }
  });

  test("a note meant only for this attempt reaches the model but is not remembered for later turns", async () => {
    const mock = await startMockAnthropic({ fallback: { text: "ok" } });
    try {
      const chat = await chatting(() => [replying([user("hello")])]);
      await chat.turn([user("hello"), { ...note("Try a shorter answer."), attempt_only: true }], mock.url);
      expect(mock.requests[0]?.body.messages).toEqual([user("hello"), note("Try a shorter answer.")]);
      expect(chat.record()).not.toHaveProperty("systemNotes");
    } finally {
      await mock.stop();
    }
  });

  test.each([
    ["after the latest message", [user("hello"), reply("Hi."), user("and?"), note("It is late.")], [user("hello"), reply("Hi."), user("and?"), note("It is late.")]],
    ["before the message it precedes", [user("hello"), reply("Hi."), note("It is late."), user("and?")], [user("hello"), reply("Hi."), user("and?"), note("It is late.")]],
    ["with nothing to follow, or nothing to say", [note("Before anything."), reply("Good morning!"), user("hello"), note(" "), note("It is late.")], [reply("Good morning!"), user("hello"), note("It is late.")]],
  ])("a note placed %s goes with the message whose reply it bears on", async (_name, messages, seen) => {
    const mock = await startMockAnthropic({ fallback: { text: "ok" } });
    try {
      const wire = messages.filter((message) => message.role !== "system");
      const chat = await chatting(() => [replying(wire)]);
      await chat.turn(messages, mock.url);
      expect(mock.requests[0]?.body.messages).toEqual(seen);
    } finally {
      await mock.stop();
    }
  });

  test("a note from an earlier turn reaches the model again once, and the same words noted later reach it there too", async () => {
    const mock = await startMockAnthropic({ fallback: { text: "ok" } });
    try {
      const later = [user("hello"), reply("Hi."), user("and?")];
      const chat = await chatting(() => [replying([user("hello")]), replying(later)]);
      await chat.turn([user("hello"), note("It is late.")], mock.url);
      await chat.turn([user("hello"), note("It is late."), reply("Hi."), user("and?"), note("It is late.")], mock.url);
      expect(chat.agent.calls[1]?.options.resume).toBe("session-fake");
      expect(mock.requests[1]?.body.messages).toEqual([user("hello"), note("It is late."), reply("Hi."), user("and?"), note("It is late.")]);
    } finally {
      await mock.stop();
    }
  });

  test("a turn started over from Shore's history forgets notes the conversation no longer has", async () => {
    const mock = await startMockAnthropic({ fallback: { text: "ok" } });
    try {
      const retold = [user("hello"), reply("Hello!"), user("and?")];
      const chat = await chatting(() => [replying([user("hello")]), replying(retold)]);
      await chat.turn([user("hello"), note("It is late.")], mock.url);
      await chat.turn(retold, mock.url);
      expect(chat.agent.calls[1]?.options.resume).not.toBe("session-fake");
      expect(mock.requests[1]?.body.messages).toEqual(retold);
    } finally {
      await mock.stop();
    }
  });
});
