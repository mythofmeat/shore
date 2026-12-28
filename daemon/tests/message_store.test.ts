import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { INTERRUPTED_REPLY_NOTE } from "../src/engine/interrupted_note.ts";
import { InvalidAlt, MessageNotFound, MessageStore, normalizeMessage, serializeMessages, withoutOrphanToolResults } from "../src/engine/message_store.ts";
import { quarantineDirFor } from "../src/engine/quarantine.ts";
import type { ContentBlock, ImageRef, Message, MessageAlternative, Role } from "../src/engine/types.ts";
import { databasePath } from "../src/storage/store.ts";
import { required } from "../src/util/required.ts";
import { rejectionOf } from "./support/outcome.ts";
import { appendConversationLine, conversationMark, readConversation } from "../src/storage/conversations.ts";
import { asConversation, filesIn } from "./support/storage.ts";
import { readDocument } from "../src/storage/documents.ts";

const INTERRUPTED = "the tool was cut off";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(async (cleanup) => await cleanup()));
});

async function storePath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "shore-message-store-"));
  cleanups.push(async () => await rm(dir, { recursive: true, force: true }));
  return join(dir, "ada", "threads", "main", "active.jsonl");
}

function seed(path: string, text: string): void {
  for (const line of text.match(/[^\n]*\n/g) ?? []) appendConversationLine(asConversation(path), line);
}

const text = (value: string): ContentBlock => ({ type: "text", text: value });
const use = (id: string): ContentBlock => ({ type: "tool_use", id, name: "activity", input: {} });
const result = (id: string, content = `result of ${id}`): ContentBlock => ({ type: "tool_result", tool_use_id: id, content });

function message(id: string, role: Role, blocks: ContentBlock[], extra: Partial<Message> = {}): Message {
  return normalizeMessage({ msg_id: id, role, content: id, images: [], content_blocks: blocks, timestamp: "2026-08-27T00:00:00Z", ...extra });
}

const instruction = (id: string): Message => message(id, "system", [text("Speak softly.")], { content: "Speak softly." });
const cutOffNote = (id: string): Message => message(id, "system", [text(INTERRUPTED_REPLY_NOTE)], { content: INTERRUPTED_REPLY_NOTE });

const lines = (messages: readonly Message[]): string => messages.map((m) => `${JSON.stringify(m)}\n`).join("");

async function storeWith(messages: readonly Message[]): Promise<{ store: MessageStore; path: string }> {
  const path = await storePath();
  seed(path, lines(messages));
  return { store: await MessageStore.load(asConversation(path)), path };
}

async function logged<T>(level: "error" | "warn", run: () => Promise<T>): Promise<{ value: T; said: string[] }> {
  const spy = spyOn(console, level).mockImplementation(() => {});
  try {
    const value = await run();
    return { value, said: spy.mock.calls.map((call) => String(call[0])) };
  } finally {
    spy.mockRestore();
  }
}

describe("dropping tool results nothing asked for", () => {
  test("a result whose call isn't in the message before it is dropped, and the rest of that message kept with its text rebuilt", () => {
    const asked = message("a1", "assistant", [use("t1")]);
    const answered = message("u1", "user", [result("t1", "first"), result("t9", "stray"), text("and a note")]);
    const [first, second] = withoutOrphanToolResults([asked, answered]);
    expect(first).toBe(asked);
    expect(second?.content_blocks).toEqual([result("t1", "first"), text("and a note")]);
    expect(second?.content).toContain("first");
    expect(second?.content).not.toContain("stray");
    expect(second?.version).not.toBe(answered.version);
  });

  test("a message whose results all answer calls is kept as it is, and one holding only stray results goes", () => {
    const asked = message("a1", "assistant", [use("t1"), use("t2")]);
    const answered = message("u1", "user", [result("t1"), result("t2")]);
    const kept = withoutOrphanToolResults([asked, answered, message("u2", "user", [result("t3")])]);
    expect(kept).toHaveLength(2);
    expect(kept[1]).toBe(answered);
  });
});

describe("recovering a tool loop a restart cut short", () => {
  test("only the newest reply's unanswered calls get an interrupted result, even when an earlier round used the same ids", async () => {
    const { store, path } = await storeWith([
      message("q", "user", [text("go")]),
      message("a1", "assistant", [use("call_0")]),
      message("r1", "user", [result("call_0")]),
      message("a2", "assistant", [use("call_0"), use("call_1")]),
      message("r2", "user", [result("call_1")]),
    ]);
    expect(await store.recoverInterruptedToolLoop("m_recovered", "2026-08-27T00:05:00Z", INTERRUPTED)).toBe(1);
    const recovered = store.messages().at(-1);
    expect(recovered?.msg_id).toBe("m_recovered");
    expect(recovered?.content_blocks).toEqual([{ type: "tool_result", tool_use_id: "call_0", content: INTERRUPTED, is_error: true }]);
    expect(recovered?.content).toContain(INTERRUPTED);
    expect((await MessageStore.load(asConversation(path))).messages().at(-1)?.msg_id).toBe("m_recovered");
  });

  test("the interrupted result comes straight after its call, before an instruction that was added since", async () => {
    const { store, path } = await storeWith([message("q", "user", [text("go")]), message("a", "assistant", [use("t1")]), instruction("s")]);
    expect(await store.recoverInterruptedToolLoop("m_recovered", "2026-08-27T00:05:00Z", INTERRUPTED)).toBe(1);
    expect(ids(store.messages())).toEqual(["q", "a", "m_recovered", "s"]);
    expect(ids(await reloaded(path))).toEqual(["q", "a", "m_recovered", "s"]);
  });

  test("nothing is added, and the file is left alone, when the newest reply's calls are answered, it called no tools, or there is no reply yet", async () => {
    for (const history of [
      [message("q", "user", [text("go")]), message("a", "assistant", [use("t1")]), message("r", "user", [result("t1")])],
      [message("q", "user", [text("go")]), message("a", "assistant", [text("hi")])],
      [message("q", "user", [text("go")])],
    ]) {
      const { store, path } = await storeWith(history);
      expect(await store.recoverInterruptedToolLoop("m", "2026-08-27T00:05:00Z", INTERRUPTED)).toBe(0);
      expect(store.messages()).toHaveLength(history.length);
      expect(filesIn(quarantineDirFor(path))).toEqual([]);
    }
  });

  test("changes started together each land", async () => {
    const { store, path } = await storeWith(["a", "b", "c"].map((id) => message(id, "user", [text(id)])));
    await Promise.all([store.deleteAll(["a"]), store.deleteAll(["b"])]);
    expect(store.messages().map((m) => m.msg_id)).toEqual(["c"]);
    expect((await MessageStore.load(asConversation(path))).messages().map((m) => m.msg_id)).toEqual(["c"]);
  });
});

describe("writing a message to its file", () => {
  const AT = "2026-10-30T12:00:00.000Z";
  const said = [text("The lamp is lit.")];

  test("a message is written with everything it carries, its last field where its text would go, since the text is in its blocks", () => {
    const full: Message = {
      msg_id: "m1", role: "assistant", content: "The lamp is lit.", images: [{ path: "/pictures/lamp.png", data: "aGVsbG8=" }], content_blocks: said,
      alt_index: 0, alt_count: 1,
      alternatives: [{ content: "The lamp is lit.", images: [{ path: "/pictures/lamp.png", data: "aGVsbG8=" }], content_blocks: said, timestamp: AT, provider_key: "anthropic", model: "claude-lamp", version: "v1", attempt: "a1" }],
      version: "v1", attempt: "a1", timestamp: AT, provider_key: "anthropic", model: "claude-lamp", origin: "autonomous",
      last_elsewhere: { thread: "garden", at: "2026-10-30T11:00:00.000Z" },
      prompt_changes: { kept: true } as unknown as NonNullable<Message["prompt_changes"]>,
      shown_later: "[wake]",
      wake: { at: AT, thread: "ring" },
    };
    expect(serializeMessages([full])).toBe(`${JSON.stringify({
      msg_id: "m1", role: "assistant", wake: { at: AT, thread: "ring" }, images: [{ path: "/pictures/lamp.png" }], content_blocks: said,
      alt_index: 0, alt_count: 1,
      alternatives: [{ content: "The lamp is lit.", images: [{ path: "/pictures/lamp.png" }], content_blocks: said, timestamp: AT, provider_key: "anthropic", model: "claude-lamp", version: "v1", attempt: "a1" }],
      version: "v1", attempt: "a1", timestamp: AT, provider_key: "anthropic", model: "claude-lamp", origin: "autonomous",
      last_elsewhere: { thread: "garden", at: "2026-10-30T11:00:00.000Z" },
      prompt_changes: { kept: true },
      shown_later: "[wake]",
    })}\n`);
  });

  test("a stored message is read with its text taken from its blocks, tool results included, its alternatives counted and the one shown kept among them", () => {
    const tide: ContentBlock = { type: "tool_result", tool_use_id: "t1", content: "  the tide is out  " };
    const alt = (written: string) => ({ content: "stale", images: [], content_blocks: [text(written)], timestamp: AT });
    const stored = (extra: Partial<Message>) => normalizeMessage({ msg_id: "m1", role: "assistant", content: "stale", images: [], content_blocks: [text("looked"), tide], timestamp: AT, ...extra });
    expect(stored({}).content).toBe("looked\nthe tide is out");
    const three = stored({ alternatives: [alt("one"), alt("two"), alt("three")], alt_count: 9 });
    expect([three.alt_count, three.alt_index, three.alternatives?.map((each) => each.content)]).toEqual([3, 2, ["one", "two", "three"]]);
    expect(stored({ alternatives: [alt("one"), alt("two"), alt("three")], alt_index: 1 }).alt_index).toBe(1);
    expect(stored({ alternatives: [alt("one"), alt("two")], alt_index: 7 }).alt_index).toBe(1);
    const one = stored({ alternatives: [alt("one")] });
    expect([one.alt_count, one.alt_index]).toEqual([1, 0]);
    const none = stored({ alternatives: [] });
    expect([none.alt_count, none.alt_index]).toEqual([undefined, undefined]);
  });

  test("a message stored with what Shore once noted on it, a wake running, the user's status, schedules or a reply, is read without it", () => {
    const old = { heartbeat_running: { started_at: AT }, wake_running: { started_at: AT }, schedules_told: ["[paused]"], presence: { status: "asleep", set_at: AT }, responds_to: { thread: "lamp" } };
    const read = normalizeMessage({ msg_id: "m1", role: "user", content: "", images: [], content_blocks: [text("hello")], timestamp: AT, ...old });
    expect(read).toEqual({ msg_id: "m1", role: "user", content: "hello", images: [], content_blocks: [text("hello")], timestamp: AT });
  });

  test("a message is written without what it doesn't carry, and with no list of alternatives when it has none", () => {
    const bare: Message = { msg_id: "m2", role: "user", content: "hello", images: [], content_blocks: [text("hello")], alternatives: [], timestamp: AT };
    expect(serializeMessages([bare])).toBe(`${JSON.stringify({ msg_id: "m2", role: "user", timestamp: AT, images: [], content_blocks: [text("hello")] })}\n`);

    const plain: Message = { ...bare, msg_id: "m3", role: "assistant", alternatives: [{ content: "hello", images: [], content_blocks: [text("hello")], timestamp: AT }] };
    expect(serializeMessages([bare, plain])).toBe([
      JSON.stringify({ msg_id: "m2", role: "user", timestamp: AT, images: [], content_blocks: [text("hello")] }),
      JSON.stringify({ msg_id: "m3", role: "assistant", timestamp: AT, images: [], content_blocks: [text("hello")], alternatives: [{ content: "hello", images: [], content_blocks: [text("hello")], timestamp: AT }] }),
      "",
    ].join("\n"));
  });
});

describe("loading a conversation file", () => {
  test("unreadable lines are set aside and reported, blank lines skipped, and the next write rewrites the file whole", async () => {
    const [a, b, c] = ["a", "b", "c"].map((id) => message(id, "user", [text(id)]));
    const path = await storePath();
    seed(path, `${lines([a as Message])}\nnot json\n${lines([b as Message])}`);
    const { value: store, said } = await logged("error", () => MessageStore.load(asConversation(path)));
    expect(store.quarantinedLines).toBe(1);
    expect(store.messages().map((m) => m.msg_id)).toEqual(["a", "b"]);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^shore: 1 unreadable line\(s\) in .*active\.jsonl were quarantined to .*active\.jsonl\.quarantine\.[^;]+; 2 message\(s\) loaded$/);
    const quarantine = /quarantined to (.*);/.exec(said[0] ?? "")?.[1] ?? "";
    expect(readDocument(quarantine)).toBe("not json\n");
    await store.append(c as Message);
    expect((readConversation(asConversation(path)) ?? "").split("\n").map((line) => (line === "" ? "" : (JSON.parse(line) as Message).msg_id))).toEqual(["a", "b", "c", ""]);
  });

  test("what Shore once noted on a message is let go the next time the file is written", async () => {
    const path = await storePath();
    seed(path, `${JSON.stringify({ ...message("a", "user", [text("a")]), heartbeat_running: { started_at: "2026-08-27T00:00:00.000Z" }, presence: { statuses: [], changed_at: "2026-08-27T00:00:00.000Z" } })}\n`);
    const store = await MessageStore.load(asConversation(path));
    await store.edit("a", "a, again");
    expect((readConversation(asConversation(path)) ?? "").split("\n").filter((line) => line !== "").map((line) => Object.keys(JSON.parse(line) as object).sort())).toEqual([["content_blocks", "images", "msg_id", "role", "timestamp", "version"]]);
  });

  test("a sound file says nothing and sets nothing aside", async () => {
    const path = await storePath();
    seed(path, lines([message("a", "user", [text("a")])]));
    const errors = await logged("error", () => MessageStore.load(asConversation(path)));
    const warnings = await logged("warn", () => MessageStore.load(asConversation(path)));
    expect([errors.said, warnings.said]).toEqual([[], []]);
    expect(errors.value.quarantinedLines).toBe(0);
    expect(errors.value.alternativeDefects).toEqual([]);
    expect(filesIn(quarantineDirFor(path))).toEqual([]);
  });

  test("a reply whose alternatives are damaged is reported and its defects kept", async () => {
    const path = await storePath();
    const alternatives = [
      { content: "", content_blocks: [], images: [], timestamp: "2026-08-27T00:00:00Z" },
      { content: "fine", content_blocks: [text("fine")], images: [], timestamp: "2026-08-27T00:01:00Z" },
    ];
    seed(path, lines([message("q", "user", [text("go")]), message("a", "assistant", [text("fine")], { alternatives, alt_index: 1, alt_count: 2 })]));
    const { value: store, said } = await logged("warn", () => MessageStore.load(asConversation(path)));
    expect(store.alternativeDefects).toEqual([{ msg_id: "a", alt_index: 0, kind: "empty" }]);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("empty");
  });

  test("a missing file is an empty conversation, but a store that can't be read is an error", async () => {
    const path = await storePath();
    expect((await MessageStore.load(asConversation(path))).messages()).toEqual([]);
    const unreadable = await storePath();
    await mkdir(databasePath(dirname(dirname(dirname(dirname(unreadable))))), { recursive: true });
    const failure = await rejectionOf(MessageStore.load(asConversation(unreadable)));
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(TypeError);
  });
});

const thought: ContentBlock = { type: "thinking", thinking: "hmm", signature: "sig" };
const ids = (messages: readonly Message[]): string[] => messages.map((m) => m.msg_id);

function raw(id: string, role: Role, blocks: ContentBlock[], extra: Partial<Message> = {}): Message {
  return { msg_id: id, role, content: id, images: [], content_blocks: blocks, timestamp: "2026-08-27T00:00:00Z", ...extra };
}

function option(said: string, extra: Partial<MessageAlternative> = {}): MessageAlternative {
  return { content: said, images: [], content_blocks: [text(said)], timestamp: "2026-08-27T00:01:00Z", ...extra };
}

async function appended(messages: readonly Message[]): Promise<{ store: MessageStore; path: string }> {
  const path = await storePath();
  const store = await MessageStore.load(asConversation(path));
  for (const each of messages) await store.append(each);
  return { store, path };
}

async function reloaded(path: string): Promise<readonly Message[]> {
  return (await MessageStore.load(asConversation(path))).messages();
}

describe("editing a message", () => {
  const around = (): Message[] => [
    message("q", "user", [text("go"), text("now")], { version: "mv_asked" }),
    message("a1", "assistant", [thought, text("Let me look."), use("t1")], { version: "mv_looked" }),
    message("r1", "user", [result("t1")], { version: "mv_seen" }),
    message("a2", "assistant", [text("In the south bed.")], { version: "mv_said", alt_index: 1, alternatives: [option("Somewhere."), option("In the south bed.")] }),
    message("q2", "user", [text("thanks")], { version: "mv_thanked" }),
  ];
  const versions = (store: MessageStore) => store.messages().map((each) => each.version);
  const other = (version: string): string => expect.stringMatching(new RegExp(`^mv_(?!${version.slice("mv_".length)})`)) as string;

  test("a user's message becomes just the new words, with a new version", async () => {
    const { store, path } = await storeWith(around());
    await store.edit("q", "asked again");
    expect(store.messages()[0]).toMatchObject({ content: "asked again", content_blocks: [text("asked again")] });
    expect(versions(store)).toEqual([other("mv_asked"), "mv_looked", "mv_seen", "mv_said", "mv_thanked"]);
    expect(await reloaded(path)).toEqual(store.messages());
  });

  test("a reply's words are changed where they stand around its tool calls, and what it thought and did stays", async () => {
    const { store, path } = await storeWith(around());
    await store.edit("a2", "Let me look.\nIn the north bed.");
    expect(store.messages().slice(1, 4).map((each) => each.content_blocks)).toEqual([[thought, text("Let me look."), use("t1")], [result("t1")], [text("In the north bed.")]]);
    expect(versions(store)).toEqual(["mv_asked", "mv_looked", "mv_seen", other("mv_said"), "mv_thanked"]);

    await store.edit("a2", "Let me see.\nIn the north bed.");
    expect(store.messages().slice(1, 4).map((each) => each.content)).toEqual(["Let me see.", "result of t1", "In the north bed."]);
    expect(versions(store)).toEqual(["mv_asked", other("mv_looked"), "mv_seen", other("mv_said"), "mv_thanked"]);
    expect(await reloaded(path)).toEqual(store.messages());
  });

  test("an edited response is still the edited one after another was chosen, among the responses and in the thread", async () => {
    const { store } = await storeWith(around().slice(0, 4));
    await store.edit("a2", "Let me look.\nIn the north bed.");
    const [first, second] = store.messages()[3]?.alternatives ?? [];
    expect([first?.content, second?.content]).toEqual(["Somewhere.", "Let me look.\nIn the north bed."]);
    expect(second?.version).toBe(required(store.messages()[3]?.version));
    await store.selectAlt("a2", 0);
    expect((await store.selectAlt("a2", 1)).content).toBe("Let me look.\nIn the north bed.");
  });

  test("an edited reply that has one response still has one, with the new words, and one that has none gets none", async () => {
    const alone = (alternatives: MessageAlternative[]) => storeWith([message("q", "user", [text("go")]), message("a", "assistant", [text("first")], { alternatives })]);
    const { store: one } = await alone([option("first")]);
    await one.edit("a", "rewritten");
    expect(one.messages()[1]?.alternatives?.map((each) => each.content)).toEqual(["rewritten"]);
    const { store: none } = await alone([]);
    await none.edit("a", "rewritten");
    expect(none.messages()[1]?.alternatives ?? []).toEqual([]);
  });

  test("editing or deleting a message that isn't there is refused as not found, and changes nothing", async () => {
    const { store, path } = await storeWith([message("q", "user", [text("go")]), message("a", "assistant", [text("hi")])]);
    const editing = await rejectionOf(store.edit("gone", "words"));
    expect(editing).toBeInstanceOf(MessageNotFound);
    expect(String(editing)).toBe("MessageNotFound: message not found: gone");
    const deleting = await rejectionOf(store.deleteAll(["a", "lost"]));
    expect(deleting).toBeInstanceOf(MessageNotFound);
    expect(String(deleting)).toBe("MessageNotFound: message not found: lost");
    expect(ids(store.messages())).toEqual(["q", "a"]);
    expect(ids(await reloaded(path))).toEqual(["q", "a"]);
  });
});

describe("where the last user turn falls", () => {
  test("what follows the last user turn is the reply in progress, tool results aren't a user turn, and with no user turn everything is", async () => {
    const cases: [Message[], string[], string[]][] = [
      [[message("q", "user", [text("go")]), message("a", "assistant", [use("t1")]), message("r", "user", [result("t1")])], ["q"], ["a", "r"]],
      [[message("q1", "user", [text("go")]), message("a", "assistant", [text("hi")]), message("q2", "user", [text("and?")])], ["q1", "a", "q2"], []],
      [[message("a1", "assistant", [text("hello")]), message("a2", "assistant", [text("again")])], [], ["a1", "a2"]],
    ];
    for (const [history, through, after] of cases) {
      const { store } = await storeWith(history);
      expect([ids(store.messagesThroughLastUserTurn()), ids(store.messagesAfterLastUserTurn())]).toEqual([through, after]);
    }
  });

  test("an instruction goes with the user turn when no reply had begun, and otherwise comes after the reply, while the note about a cut-off reply is part of it", async () => {
    const asked = message("q", "user", [text("go")]);
    const cases: [Message[], string[], string[]][] = [
      [[asked, instruction("s")], ["q", "s"], []],
      [[asked, instruction("s"), message("a", "assistant", [text("hi")])], ["q", "s"], ["a"]],
      [[asked, message("a", "assistant", [text("hi")]), instruction("s1"), instruction("s2")], ["q"], ["a", "s1", "s2"]],
      [[asked, instruction("s1"), message("a", "assistant", [use("t1")]), message("r", "user", [result("t1")]), cutOffNote("n"), instruction("s2"), message("b", "assistant", [text("done")])], ["q", "s1"], ["a", "r", "n", "b", "s2"]],
      [[asked, cutOffNote("n")], ["q"], ["n"]],
    ];
    for (const [history, through, after] of cases) {
      const { store } = await storeWith(history);
      expect([ids(store.messagesThroughLastUserTurn()), ids(store.messagesAfterLastUserTurn())]).toEqual([through, after]);
    }
  });
});

describe("when a conversation started", () => {
  test("it started when its first message was sent, and has no start when it is empty or that time can't be read", async () => {
    const started = await storeWith([
      message("q", "user", [text("go")], { timestamp: "2026-08-27T09:30:00+02:00" }),
      message("a", "assistant", [text("hi")], { timestamp: "2026-08-28T00:00:00Z" }),
    ]);
    expect(started.store.startedAt()).toBe("2026-08-27T07:30:00.000Z");
    expect((await storeWith([message("q", "user", [text("go")], { timestamp: "sometime" })])).store.startedAt()).toBeUndefined();
    expect((await storeWith([])).store.startedAt()).toBeUndefined();
  });
});

describe("replacing the reply in progress", () => {
  test("messages given again by their ids take the place of the ones there, each with a new version, and with none of them there nothing is written", async () => {
    const { store, path } = await storeWith([message("u1", "user", [text("one")]), message("a1", "assistant", [text("two")], { version: "v1" })]);
    await store.replace([message("a1", "assistant", [text("other")], { version: "v1" })]);
    const [kept, changed] = store.messages();
    expect([kept?.content, changed?.content, changed?.version === "v1"]).toEqual(["one", "other", false]);
    const written = conversationMark(asConversation(path));
    await store.replace([message("gone", "user", [text("x")])]);
    expect(conversationMark(asConversation(path))).toEqual(written);
  });

  test("everything after the last user turn is replaced, and how many messages went is returned", async () => {
    const { store, path } = await storeWith([
      message("q1", "user", [text("go")]),
      message("a1", "assistant", [text("hi")]),
      message("q2", "user", [text("again")]),
      message("a2", "assistant", [use("t1")]),
      message("r2", "user", [result("t1")]),
    ]);
    expect(await store.replaceAfterLastUserTurn([message("b", "assistant", [text("better")])])).toBe(2);
    expect(ids(store.messages())).toEqual(["q1", "a1", "q2", "b"]);
    expect(ids(await reloaded(path))).toEqual(["q1", "a1", "q2", "b"]);
  });

  test("an instruction keeps its place before or after the reply that is replaced", async () => {
    const before = [message("q", "user", [text("go")]), instruction("s1"), message("a", "assistant", [use("t1")]), message("r", "user", [result("t1")]), cutOffNote("n"), instruction("s2"), message("b", "assistant", [text("done")]), instruction("s3")];
    const { store, path } = await storeWith(before);
    expect(await store.replaceAfterLastUserTurn([message("c", "assistant", [use("t2")]), message("rc", "user", [result("t2")])])).toBe(4);
    expect(ids(store.messages())).toEqual(["q", "s1", "c", "rc", "s2", "s3"]);
    expect(await store.replaceAfterLastUserTurn([message("d", "assistant", [text("better")])])).toBe(2);
    expect(ids(store.messages())).toEqual(["q", "s1", "d", "s2", "s3"]);
    expect(ids(await reloaded(path))).toEqual(["q", "s1", "d", "s2", "s3"]);

    const unanswered = await storeWith([message("q", "user", [text("go")]), instruction("s")]);
    expect(await unanswered.store.replaceAfterLastUserTurn([message("a", "assistant", [text("hi")])])).toBe(0);
    expect(ids(unanswered.store.messages())).toEqual(["q", "s", "a"]);
  });

  test("what comes from one message on is replaced, and what comes before it stays, but not from a message that isn't there", async () => {
    const { store, path } = await storeWith([message("q", "user", [text("go")]), message("a", "assistant", [use("t1")]), message("r", "user", [result("t1")]), cutOffNote("n"), message("b", "assistant", [text("on")], { version: "mv_on" }), message("c", "assistant", [text("half")])]);
    await store.replaceFrom("b", [required(store.messages()[4]), message("d", "assistant", [text("whole")])]);
    expect(ids(store.messages())).toEqual(["q", "a", "r", "n", "b", "d"]);
    expect(store.messages()[4]?.version).toBe("mv_on");
    expect(ids(await reloaded(path))).toEqual(["q", "a", "r", "n", "b", "d"]);
    expect(await rejectionOf(store.replaceFrom("gone", [message("e", "assistant", [text("lost")])]))).toBeInstanceOf(MessageNotFound);
    expect(ids(store.messages())).toEqual(["q", "a", "r", "n", "b", "d"]);
  });

  test("a reply given back the same but for its version keeps the version it had", async () => {
    const { store, path } = await storeWith([message("q", "user", [text("go")]), message("a", "assistant", [text("hi")], { version: "mv_kept" })]);
    expect(await store.replaceAfterLastUserTurn([{ ...structuredClone(required(store.messages()[1])), version: "mv_other" }])).toBe(1);
    expect(store.messages()[1]?.version).toBe("mv_kept");
    expect((await reloaded(path))[1]?.version).toBe("mv_kept");
  });

  test("a reply given back with other words under the same id is replaced and gets a new version", async () => {
    const { store } = await storeWith([message("q", "user", [text("go")]), message("a", "assistant", [text("hi")], { version: "mv_said" })]);
    await store.replaceAfterLastUserTurn([message("a", "assistant", [text("hello")])]);
    expect(store.messages()[1]?.content).toBe("hello");
    expect(store.messages()[1]?.version).not.toBe("mv_said");
    expect(store.messages()[1]?.version).toStartWith("mv_");
  });

  test("each message given back the same keeps its version whatever comes before it, one that had none gets one, and one left out goes", async () => {
    const { store, path } = await storeWith([
      message("q", "user", [text("go")]),
      message("a", "assistant", [use("t1")]),
      message("r", "user", [result("t1")], { version: "mv_answered" }),
      message("b", "assistant", [text("done")], { version: "mv_said" }),
      message("c", "assistant", [text("gone")], { version: "mv_gone" }),
    ]);
    const [, called, answered, said] = store.messages().map((each) => structuredClone(each));
    const { version: _said, ...rewritten } = { ...required(said), content: "done better", content_blocks: [text("done better")] };
    await store.replaceAfterLastUserTurn([required(called), required(answered), rewritten]);
    const versions = store.messages().map((each) => each.version);
    expect(ids(store.messages())).toEqual(["q", "a", "r", "b"]);
    expect(versions[1]).toStartWith("mv_");
    expect(versions[2]).toBe("mv_answered");
    expect(versions[3]).not.toBe("mv_said");
    expect(versions[3]).toStartWith("mv_");
    expect((await reloaded(path)).map((each) => each.version)).toEqual(versions);
  });
});

describe("keeping a conversation's file in step with what was read", () => {
  async function damaged(history: readonly Message[]): Promise<{ store: MessageStore; path: string }> {
    const path = await storePath();
    const [first, ...rest] = history;
    seed(path, `${lines([required(first)])}not json\n${lines(rest)}`);
    const { value: store } = await logged("error", () => MessageStore.load(asConversation(path)));
    return { store, path };
  }

  test("after an unreadable line is set aside, an edit or a replaced reply rewrites the file from what was read", async () => {
    const edited = await damaged([message("a", "user", [text("a")]), message("b", "user", [text("b")])]);
    await edited.store.edit("b", "b again");
    expect((await reloaded(edited.path)).map((m) => m.content)).toEqual(["a", "b again"]);

    const replaced = await damaged([message("q1", "user", [text("go")]), message("q2", "user", [text("again")]), message("a", "assistant", [text("hi")])]);
    await replaced.store.replaceAfterLastUserTurn([message("c", "assistant", [text("hello")])]);
    expect(ids(await reloaded(replaced.path))).toEqual(["q1", "q2", "c"]);
  });

  test("once a store has put its file right, its later writes only add their own lines", async () => {
    const { store, path } = await damaged([message("a", "user", [text("a")]), message("b", "user", [text("b")])]);
    await store.append(message("c", "user", [text("c")]));
    await (await MessageStore.load(asConversation(path))).append(message("d", "user", [text("d")]));
    await store.append(message("e", "user", [text("e")]));
    expect(ids(await reloaded(path))).toEqual(["a", "b", "c", "d", "e"]);
  });

  test("two stores opened before their file existed keep each other's writes, but a store made afresh replaces what the file held", async () => {
    const path = await storePath();
    const early = await MessageStore.load(asConversation(path));
    const other = await MessageStore.load(asConversation(path));
    expect([early.quarantinedLines, MessageStore.create(asConversation(path)).quarantinedLines]).toEqual([0, 0]);
    await other.append(message("a", "user", [text("a")]));
    await early.append(message("b", "user", [text("b")]));
    expect(ids(await reloaded(path))).toEqual(["a", "b"]);

    await MessageStore.create(asConversation(path)).append(message("c", "user", [text("c")]));
    expect(ids(await reloaded(path))).toEqual(["c"]);
  });
});

describe("regenerating the reply in progress", () => {
  test("the whole reply, without its calls, their results or blank text, becomes its one alternative, with its details", async () => {
    const lamp: ImageRef = { path: "/pictures/lamp.png" };
    const { store } = await storeWith([
      message("q", "user", [text("go")]),
      message("a1", "assistant", [thought, text("looking"), use("t1"), text("  ")], { images: [lamp] }),
      message("r1", "user", [result("t1")]),
      message("a2", "assistant", [text("found it")], { timestamp: "2026-08-27T00:02:00Z", provider_key: "anthropic", model: "claude-lamp", version: "mv_found", attempt: "at_found" }),
    ]);
    expect(store.pendingRegenAlt()).toStrictEqual({
      alternatives: [{
        content: "looking\nfound it", images: [lamp], content_blocks: [thought, text("looking"), text("found it")],
        timestamp: "2026-08-27T00:02:00Z", provider_key: "anthropic", model: "claude-lamp", version: "mv_found", attempt: "at_found",
      }],
    });
  });

  test("a reply that was cut off and continued becomes one alternative with the words of all its parts, beside those that any part had", async () => {
    const lamp: ImageRef = { path: "/pictures/lamp.png" };
    const parts = (first: Partial<Message> = {}): Message[] => [
      message("q", "user", [text("go")]),
      message("a1", "assistant", [text("looking"), use("t1")], { images: [lamp], ...first }),
      message("r1", "user", [result("t1")]),
      cutOffNote("n"),
      instruction("s"),
      message("a2", "assistant", [text("found it")], { model: "claude-lamp" }),
    ];
    const read = async (messages: Message[]) => (await storeWith(messages)).store.pendingRegenAlt()?.alternatives.map((alt) => [alt.content, alt.images, alt.model]);
    expect(await read(parts())).toEqual([["looking\nfound it", [lamp], "claude-lamp"]]);
    expect(await read(parts({ alternatives: [option("earlier"), option("looking")], alt_index: 1 }))).toEqual([["earlier", [], undefined], ["looking\nfound it", [lamp], "claude-lamp"]]);
    const cutOff = (first: Partial<Message>, last: Partial<Message>): Message[] => [
      message("q", "user", [text("go")]), message("a1", "assistant", [text("looking"), use("t1")], first), message("r1", "user", [result("t1")]), cutOffNote("n"), message("a2", "assistant", [text("found it")], last),
    ];
    expect(await read(cutOff({ alternatives: [] }, { alternatives: [option("only")], alt_index: 0 })), "one is enough to count as having them, and none is not").toEqual([["looking\nfound it", [], undefined]]);
    expect(await read(cutOff({ alternatives: [] }, { alternatives: [option("earlier"), option("found it")], alt_index: 1 }))).toEqual([["earlier", [], undefined], ["looking\nfound it", [], undefined]]);
    expect(await read([message("q", "user", [text("go")]), cutOffNote("n")])).toBeUndefined();
  });

  test("the reply as it stands takes the place of the alternative it shows, or of the last one when it doesn't say", async () => {
    const shown = await storeWith([message("q", "user", [text("go")]), message("a", "assistant", [text("x now")], { alternatives: [option("x"), option("y")], alt_index: 0 })]);
    expect(shown.store.pendingRegenAlt()?.alternatives.map((alt) => alt.content)).toEqual(["x now", "y"]);
    const unsaid = await appended([raw("q", "user", [text("go")]), raw("a", "assistant", [text("latest")], { alternatives: [option("x"), option("y")] })]);
    expect(unsaid.store.pendingRegenAlt()?.alternatives.map((alt) => alt.content)).toEqual(["x", "latest"]);
  });

  test("a reply that called no tools drops its blank text, and before any reply there is nothing to regenerate", async () => {
    const { store } = await storeWith([message("q", "user", [text("go")]), message("a", "assistant", [text("hi"), text("  ")])]);
    expect(store.pendingRegenAlt()?.alternatives.map((alt) => alt.content_blocks)).toEqual([[text("hi")]]);
    expect((await storeWith([message("q", "user", [text("go")])])).store.pendingRegenAlt()).toBeUndefined();
  });

  test("a reply kept only as words, with no text blocks, becomes an alternative of those words, and a blank one stays empty", async () => {
    const worded = await appended([raw("q", "user", [text("go")]), raw("a", "assistant", [], { content: "said aloud" })]);
    expect(worded.store.pendingRegenAlt()?.alternatives.map((alt) => [alt.content, alt.content_blocks])).toEqual([["said aloud", [text("said aloud")]]]);
    const blank = await appended([raw("q", "user", [text("go")]), raw("a", "assistant", [], { content: "   " })]);
    expect(blank.store.pendingRegenAlt()?.alternatives.map((alt) => [alt.content, alt.content_blocks])).toEqual([["", []]]);
  });
});

describe("attaching a regenerated reply to its alternatives", () => {
  test("the newest reply takes the earlier alternatives and, last and shown, the whole new reply", () => {
    const generated = [
      raw("q", "user", [text("go")]),
      raw("a1", "assistant", [text("looking"), use("t1")]),
      raw("r1", "user", [result("t1")]),
      raw("a2", "assistant", [text("done")]),
    ];
    MessageStore.attachGeneratedAlt(generated, [option("before")]);
    const [, first, , last] = generated;
    expect([last?.alt_index, last?.alt_count, last?.alternatives?.map((alt) => alt.content)]).toEqual([1, 2, ["before", "looking\ndone"]]);
    expect(first).not.toHaveProperty("alternatives");
  });

  test("a conversation with no reply yet is left as it is", () => {
    const generated = [raw("q", "user", [text("go")])];
    MessageStore.attachGeneratedAlt(generated, [option("before")]);
    expect(generated).toEqual([raw("q", "user", [text("go")])]);
  });
});

describe("choosing an alternative", () => {
  const T2 = "2026-08-27T00:02:00Z";
  const toolLoop = (): Message[] => [
    message("q", "user", [text("go")]),
    message("a1", "assistant", [use("t1")]),
    message("r1", "user", [result("t1")]),
    message("a2", "assistant", [text("first")], {
      timestamp: T2, provider_key: "anthropic", model: "claude-lamp", origin: "assistant_reply", alt_index: 0,
      alternatives: [option("first", { provider_key: "openai", model: "gpt", version: "mv_first", attempt: "at_first" }), option("second", { timestamp: "" })],
    }),
  ];

  test("choosing another alternative of the newest reply puts it in place of the whole reply, with a version of its own and the reply's details where it has none", async () => {
    const { store, path } = await storeWith(toolLoop());
    expect(await store.selectAlt("a2", 1)).toEqual({ msg_id: "a2", alt_index: 1, alt_count: 2, content: "second" });
    expect(ids(store.messages())).toEqual(["q", "a2"]);
    const second = required(store.messages()[1]);
    expect([second.content, second.content_blocks, second.alt_index, second.alt_count, second.provider_key, second.model, second.origin, second.timestamp])
      .toEqual(["second", [text("second")], 1, 2, "anthropic", "claude-lamp", "assistant_reply", T2]);
    expect(second.version).toStartWith("mv_");
    expect(second.alternatives?.[1]?.version).toBe(second.version);
    expect(second).not.toHaveProperty("attempt");
    expect(await reloaded(path)).toEqual(store.messages());

    expect((await store.selectAlt("a2", 0)).content).toBe("first");
    const first = required(store.messages()[1]);
    expect([first.provider_key, first.model, first.timestamp, first.version, first.attempt]).toEqual(["openai", "gpt", "2026-08-27T00:01:00Z", "mv_first", "at_first"]);
  });

  test("choosing another alternative of the newest reply leaves the instructions before and after it where they are", async () => {
    const [asked, ...reply] = toolLoop();
    const { store, path } = await storeWith([required(asked), instruction("s1"), ...reply, instruction("s2")]);
    expect((await store.selectAlt("a2", 1)).content).toBe("second");
    expect(ids(store.messages())).toEqual(["q", "s1", "a2", "s2"]);
    expect(await reloaded(path)).toEqual(store.messages());
  });

  test("choosing another alternative at the end of a reply that was cut off and continued puts it in place of every part of the reply", async () => {
    const [asked, call, results, last] = toolLoop().map((each) => required(each));
    const { store, path } = await storeWith([asked, call, results, cutOffNote("n"), last].map((each) => required(each)));
    expect((await store.selectAlt("a2", 1)).content).toBe("second");
    expect(ids(store.messages())).toEqual(["q", "a2"]);
    expect(await reloaded(path)).toEqual(store.messages());
  });

  test("an attempt that failed partway says so wherever it is shown, and one that didn't says nothing of it", async () => {
    const { store, path } = await storeWith([
      message("q", "user", [text("go")]),
      message("a", "assistant", [text("whole")], { alternatives: [option("whole"), { ...option("half"), failed: "the model went away", cut_off: [{ name: "bash", input: { command: "ec" } }] }], alt_index: 0 }),
    ]);
    await store.selectAlt("a", 1);
    expect(store.messages()[1]).toMatchObject({ failed: "the model went away", cut_off: [{ name: "bash", input: { command: "ec" } }] });
    expect(await reloaded(path)).toEqual(store.messages());
    await store.selectAlt("a", 0);
    expect(store.messages()[1]).not.toHaveProperty("failed");
    expect(store.messages()[1]).not.toHaveProperty("cut_off");
    expect(store.messages()[1]?.alternatives?.[1]?.cut_off).toEqual([{ name: "bash", input: { command: "ec" } }]);
    expect(await reloaded(path)).toEqual(store.messages());
  });

  test("choosing an alternative of an earlier reply changes only that reply", async () => {
    const { store } = await storeWith([
      message("q1", "user", [text("go")]),
      message("a1", "assistant", [text("y")], { alternatives: [option("x"), option("y")], alt_index: 1 }),
      message("q2", "user", [text("again")]),
      message("a2", "assistant", [text("hi")]),
    ]);
    expect(await store.selectAlt("a1", 0)).toEqual({ msg_id: "a1", alt_index: 0, alt_count: 2, content: "x" });
    expect(store.messages().map((m) => m.content)).toEqual(["go", "x", "again", "hi"]);
  });

  test("choosing an alternative of an earlier reply that used tools replaces its tool calls and their results too", async () => {
    const { store, path } = await storeWith([...toolLoop(), message("q2", "user", [text("again")]), message("a3", "assistant", [text("hi")])]);
    expect((await store.selectAlt("a2", 1)).content).toBe("second");
    expect(store.messages().map((each) => [each.msg_id, each.content])).toEqual([["q", "go"], ["a2", "second"], ["q2", "again"], ["a3", "hi"]]);
    expect(await reloaded(path)).toEqual(store.messages());
  });

  test("choosing the alternative already shown changes nothing, and a reply that doesn't say which it shows is showing its first", async () => {
    const { store } = await storeWith(toolLoop());
    const before = store.messages();
    expect(await store.selectAlt("a2", 0)).toEqual({ msg_id: "a2", alt_index: 0, alt_count: 2, content: "first" });
    expect(store.messages()).toBe(before);

    const unsaid = await appended([raw("q", "user", [text("go")]), raw("a", "assistant", [text("shown now")], { alternatives: [option("x"), option("y")] })]);
    expect(await unsaid.store.selectAlt("a", 0)).toEqual({ msg_id: "a", alt_index: 0, alt_count: 2, content: "a" });
  });

  test("an alternative that isn't there is refused, naming its place and how many there are", async () => {
    const { store } = await storeWith(toolLoop());
    const refusal = async (msgId: string, index: number): Promise<unknown> => await rejectionOf(store.selectAlt(msgId, index));
    const past = await refusal("a2", 2);
    expect(past).toBeInstanceOf(InvalidAlt);
    expect(String(past)).toBe("InvalidAlt: alternate index 3 out of range (message has 2 alternate response(s))");
    expect(String(await refusal("a2", -1))).toBe("InvalidAlt: alternate index 0 out of range (message has 2 alternate response(s))");
    expect(String(await refusal("q", 0))).toBe("InvalidAlt: message q has no alternate responses");
    expect(await refusal("gone", 0)).toBeInstanceOf(MessageNotFound);

    const claimsMore = await appended([raw("q", "user", [text("go")]), raw("a", "assistant", [text("y")], { alternatives: [option("x"), option("y")], alt_index: 2 })]);
    expect(String(await rejectionOf(claimsMore.store.selectAlt("a", 2)))).toBe("InvalidAlt: alternate index 3 out of range (message has 2 alternate response(s))");
  });
});

describe("reading a tool result's words", () => {
  test("a result given as blocks is read from its text, in a message and in its stored alternatives alike", () => {
    const picture: ContentBlock = { type: "image", source: { type: "base64", media_type: "image/png", data: "aGVsbG8=" } };
    const read = normalizeMessage({
      msg_id: "a", role: "assistant", content: "", images: [], timestamp: "2026-08-27T00:00:00Z",
      content_blocks: [{ type: "tool_result", tool_use_id: "t1", content: [text("first"), picture, text("second")] }],
      alternatives: [{ content: "", images: [], content_blocks: [result("t1", "  kept  ")], timestamp: "2026-08-27T00:00:00Z" }],
    });
    expect([read.content, read.alternatives?.[0]?.content]).toEqual(["first\nsecond", "kept"]);
  });
});
