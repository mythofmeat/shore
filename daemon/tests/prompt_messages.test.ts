import { expect, test } from "bun:test";

import { assemblePrompt, lengthPhrase, messageBudgetFor, threadOpening, type PromptParams, type PromptSection } from "../src/engine/prompt.ts";
import { estimateTokens } from "../src/engine/tokens.ts";
import type { ContentBlock, Message } from "../src/engine/types.ts";
import { buildLlmMessages } from "../src/handler/wire_messages.ts";
import { Texts } from "../src/texts/texts.ts";
import { opensWith } from "./support/handover.ts";

const MINUTE = 60_000;
const T0 = Date.UTC(2026, 9, 30, 12);
const NOT_SENT = "[These images in your last message were not sent:\n- ![[gone]]: no picture matches]";

function said(role: Message["role"], words: string | ContentBlock[], minutes: number, extra: Partial<Message> = {}): Message {
  const blocks: ContentBlock[] = typeof words === "string" ? [{ type: "text", text: words }] : words;
  return {
    msg_id: `m${String(minutes)}`,
    role,
    content: blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join(""),
    images: [],
    content_blocks: blocks,
    timestamp: new Date(T0 + minutes * MINUTE).toISOString(),
    ...extra,
  };
}

function prompt(messages: Message[], over: Partial<PromptParams> = {}): ReturnType<typeof assemblePrompt> {
  return assemblePrompt({ character_name: "ada", display_name: "eve", has_prior_context: false, user_timestamp_mode: "never", sections: [], messages, texts: new Texts(), ...over }, "UTC");
}

function shown(messages: Message[], over: Partial<PromptParams> = {}): [role: string, text: string][] {
  return prompt(messages, over).messages.map((message) => [message.role, message.content_blocks.map((block) => block.type === "text" ? block.text : `<${block.type}>`).join("|")]);
}

function sized(tokens: number, letter: string): string {
  return letter.repeat(Math.floor(tokens * 3.2));
}

const OPENING: PromptSection[] = [{
  label: "opening.md",
  template: true,
  text: "You are {{char}}, in conversation with {{user}}.\nThis is a text conversation. Communicate directly rather than narrating actions or using roleplay formatting.\nBe consistent with established details and avoid fabricating memory.",
}];

const call: ContentBlock = { type: "tool_use", id: "t1", name: "read", input: {} };
const result: ContentBlock = { type: "tool_result", tool_use_id: "t1", content: "done" };

test("a prompt keeps the newest messages that fit its budget, one that fits exactly included, and its newest message even when that alone is too much", () => {
  const small = { max_context_tokens: 2_000, max_output_tokens: 500, sections: OPENING };
  const budget = prompt([], small).messageBudget;
  expect(budget).toBe(1288);
  const kept = (messages: Message[]): string[] => prompt(messages, small).messages.map((message) => `${message.content.slice(0, 1)}${String(message.content.length)}`);

  expect(kept([said("user", sized(10, "a"), 0), said("user", sized(10, "b"), 1), said("user", sized(1278, "c"), 2)])).toEqual(["b32", "c4089"]);
  expect(kept([said("user", sized(10, "a"), 0), said("user", sized(11, "b"), 1), said("user", sized(1278, "c"), 2)])).toEqual(["c4089"]);
  expect(kept([said("user", sized(10, "a"), 0), said("user", sized(1388, "c"), 1)])).toEqual(["c4441"]);
  expect(kept([said("user", sized(10, "a"), 0), said("user", sized(10, "b"), 1), said("user", sized(1268, "c"), 2)])).toEqual(["a32", "b32", "c4057"]);
});

test("a message is sent with the model and key that wrote it, when it has them", () => {
  const messages = prompt([said("user", "hello", 0), said("assistant", "hi", 1, { provider_key: "anthropic", model: "claude-lamp" })]).messages;
  expect(messages).toEqual([
    { role: "user", content: "hello", images: [], content_blocks: [{ type: "text", text: "hello" }] },
    { role: "assistant", content: "hi", images: [], content_blocks: [{ type: "text", text: "hi" }], provider_key: "anthropic", model: "claude-lamp" },
  ]);
  expect(Object.keys(messages[0] ?? {})).toEqual(["role", "content", "images", "content_blocks"]);
});

test("a prompt that would open inside a tool loop opens after it, and one holding nothing else is empty", () => {
  expect(shown([said("assistant", [call], 0), said("user", [result], 1), said("assistant", "The answer.", 2), said("user", "thanks", 3)])).toEqual([
    ["user", "[earlier conversation not shown]"],
    ["assistant", "The answer."],
    ["user", "thanks"],
  ]);
  expect(shown([said("user", [result], 0)])).toEqual([]);
  expect(shown([said("assistant", [call], 0), said("user", [result], 1)])).toEqual([]);
  expect(shown([said("assistant", [{ type: "text", text: "Let me look." }, call], 0), said("user", [result], 1)])).toEqual([
    ["user", "[this conversation starts with your message]"],
    ["assistant", "Let me look.|<tool_use>"],
    ["user", "<tool_result>"],
  ]);
});

test("a thread that opens with the character's own message says so, or that earlier conversation isn't shown when there was some", () => {
  const opened = [said("assistant", "Part one.", 0), said("user", "go on", 1)];
  expect(shown(opened)).toEqual([["user", "[this conversation starts with your message]"], ["assistant", "Part one."], ["user", "go on"]]);
  expect(shown(opened, { has_prior_context: true })).toEqual([["user", "[earlier conversation not shown]"], ["assistant", "Part one."], ["user", "go on"]]);
  expect(shown([said("system", "[A note.]", 0), said("assistant", "Part one.", 1)])).toEqual([["user", "[this conversation starts with your message]"], ["system", "[A note.]"], ["assistant", "Part one."]]);
  expect(shown([said("user", "hello", 0), said("assistant", "hi", 1)])).toEqual([["user", "hello"], ["assistant", "hi"]]);
});

test("a compacted thread opens with its handover, which takes its room from the messages, says so when some are left out besides, and needs no other opening", () => {
  const handover = "Ada lit the lamp.";
  const opening = opensWith(handover);
  const opened = [said("assistant", "Part one.", 0), said("user", "go on", 1)];
  const compacted = { has_prior_context: true, handover };
  expect([prompt(opened, compacted).opening, shown(opened, compacted)]).toEqual([opening, [["assistant", "Part one."], ["user", "go on"]]]);
  expect(prompt(opened, { has_prior_context: true }).opening).toBeUndefined();
  expect(threadOpening(new Texts(), handover)).toBe(opening);
  expect(threadOpening(new Texts(), undefined)).toBeUndefined();

  const small = { ...compacted, max_context_tokens: 2_000, max_output_tokens: 500 };
  const room = prompt([], { ...small, handover: undefined }).messageBudget;
  const left = prompt([], small).messageBudget;
  expect(left).toBe(messageBudgetFor([], 2_000, 500, opening));
  expect(messageBudgetFor([], 2_000, 500, undefined)).toBe(room);
  expect(room - left).toBeGreaterThan(estimateTokens(opening) * 0.8);
  const crowded = prompt([said("user", sized(400, "a"), 0), said("assistant", "ok", 1), said("user", sized(left - 100, "b"), 2)], small);
  expect([crowded.opening, crowded.messages.map((message) => message.content.slice(0, 2))]).toEqual([`${opening}\n\n[earlier conversation not shown]`, ["ok", "bb"]]);
});

test("a handover is sent at the head of the first message when that is the user's, and as a message of its own before a reply", async () => {
  const opening = { type: "text" as const, text: opensWith("Ada lit the lamp.") };
  const sent = async (messages: Message[]) => (await buildLlmMessages(prompt(messages, { has_prior_context: true, handover: "Ada lit the lamp." }), new Texts())).messages.map((message) => [message.role, message.content]);
  const hello = { type: "text" as const, text: "hello" };
  const hi = { type: "text" as const, text: "hi" };
  expect(await sent([said("user", "hello", 0), said("assistant", "hi", 1), said("user", "hello", 2)])).toEqual([["user", [opening, hello]], ["assistant", [hi]], ["user", [hello]]]);
  expect(await sent([said("assistant", "hi", 0), said("user", "hello", 1)])).toEqual([["user", [opening]], ["assistant", [hi]], ["user", [hello]]]);
  expect(await sent([said("system", "[A note.]", 0), said("user", "hello", 1)])).toEqual([["system", [{ type: "text", text: "[A note.]" }]], ["user", [opening, hello]]]);
  expect(await sent([])).toEqual([["user", [opening]]]);
});

test("pictures of the character's that weren't sent are named above the user's next message, once, and not on a tool's result", () => {
  const gone = { path: "", embed: "![[gone]]", problem: "no picture matches" };
  const messages = [
    said("user", "show me", 0),
    said("assistant", [{ type: "text", text: "Here: ![[gone]]" }, call], 1, { images: [gone] }),
    said("user", [result], 2),
    said("assistant", "That is it.", 3),
    said("user", "I see nothing", 4),
    said("assistant", "Sorry.", 5),
    said("user", "never mind", 6),
  ];
  const built = prompt(messages).messages;
  expect(built.map((message) => message.content_blocks.map((block) => block.type === "text" ? block.text : `<${block.type}>`))).toEqual([
    ["show me"],
    ["Here: ![[gone]]", "<tool_use>"],
    ["<tool_result>"],
    ["That is it."],
    [NOT_SENT, "I see nothing"],
    ["Sorry."],
    ["never mind"],
  ]);
  expect(built[4]?.content).toBe(`${NOT_SENT}\n\nI see nothing`);
  expect(built[2]?.content).toBe("");
});

test("a picture of the user's is never named as one that wasn't sent, and a wake's message is told of the character's own before it", () => {
  const gone = { path: "", embed: "![[gone]]", problem: "no picture matches" };
  expect(shown([said("user", "look", 0, { images: [gone] }), said("assistant", "I see.", 1), said("user", "good", 2)])).toEqual([
    ["user", "look"], ["assistant", "I see."], ["user", "good"],
  ]);
  expect(shown([said("user", "hello", 0), said("assistant", "Here: ![[gone]]", 1, { images: [gone] }), said("assistant", "And another thing.", 2, { origin: "autonomous" })])).toEqual([
    ["user", "hello"],
    ["assistant", "Here: ![[gone]]"],
    ["user", `${NOT_SENT}|[wake]`],
    ["assistant", "And another thing."],
  ]);
});

test("with times always shown every message of the user's says when it was, on its first block of text only, and nothing else does", () => {
  const messages = [
    said("user", [{ type: "text", text: "hello" }, { type: "text", text: "again" }], 0),
    said("assistant", [{ type: "text", text: "Let me look." }, call], 1),
    said("user", [result], 2),
    said("assistant", "hi", 3),
  ];
  const built = prompt(messages, { user_timestamp_mode: "always" }).messages;
  expect(built.map((message) => message.content_blocks.map((block) => block.type === "text" ? block.text : `<${block.type}>`))).toEqual([
    ["[Friday 2026-10-30 · 12:00 PM]\n\nhello", "again"],
    ["Let me look.", "<tool_use>"],
    ["<tool_result>"],
    ["hi"],
  ]);
  expect(built.map((message) => message.content)).toEqual(["[Friday 2026-10-30 · 12:00 PM]\n\nhelloagain", "Let me look.", "", "hi"]);
});

test("with times never shown no message says when it was, however long the gap", () => {
  expect(shown([said("user", "hello", 0), said("assistant", "hi", 1), said("user", "back", 600)], { has_prior_context: true })).toEqual([
    ["user", "hello"], ["assistant", "hi"], ["user", "back"],
  ]);
});

test("left to Shore, a time is shown after half an hour's gap, once an hour has passed since the last one shown, and on the first message after earlier conversation that isn't shown", () => {
  const auto = { user_timestamp_mode: "auto" as const };
  expect(shown([said("user", "hello", 0), said("assistant", "hi", 1), said("user", "soon", 30), said("user", "sooner", 59.99), said("user", "later", 90)], auto)).toEqual([
    ["user", "hello"],
    ["assistant", "hi"],
    ["user", "soon"],
    ["user", "sooner"],
    ["user", "[30 minutes later · Friday 2026-10-30 · 1:30 PM]\n\nlater"],
  ]);
  expect(shown([said("user", "hello", 0), said("user", "exactly", 30)], auto)).toEqual([
    ["user", "hello"],
    ["user", "[30 minutes later · Friday 2026-10-30 · 12:30 PM]\n\nexactly"],
  ]);

  const steady = [said("user", "one", 0), said("user", "two", 20), said("user", "three", 40), said("user", "four", 59.99), said("user", "five", 60), said("user", "six", 80)];
  expect(shown(steady, { ...auto, has_prior_context: true })).toEqual([
    ["user", "[Friday 2026-10-30 · 12:00 PM]\n\none"],
    ["user", "two"],
    ["user", "three"],
    ["user", "four"],
    ["user", "[Friday 2026-10-30 · 1:00 PM]\n\nfive"],
    ["user", "six"],
  ]);
  expect(shown(steady.slice(0, 2), auto)).toEqual([["user", "one"], ["user", "two"]]);
});

test("a time goes only on a message with words to put it on, so a tool's result or a picture sent alone leaves the hour's time for the next one that has them", () => {
  const auto = { user_timestamp_mode: "auto" as const, has_prior_context: true };
  expect(shown([
    said("user", "start", 0),
    said("assistant", [call], 1),
    said("user", [result], 61),
    said("assistant", "Done.", 61),
    said("user", "later", 62),
    said("assistant", "Good.", 63),
    said("user", "soon", 90),
  ], auto)).toEqual([
    ["user", "[Friday 2026-10-30 · 12:00 PM]\n\nstart"],
    ["assistant", "<tool_use>"],
    ["user", "<tool_result>"],
    ["assistant", "Done."],
    ["user", "[Friday 2026-10-30 · 1:02 PM]\n\nlater"],
    ["assistant", "Good."],
    ["user", "soon"],
  ]);
  expect(shown([said("user", "start", 0), said("assistant", "Look.", 40), said("user", [], 61, { images: [{ path: "/nowhere/cat.png" }] }), said("user", "that's mine", 62)], auto)).toEqual([
    ["user", "[Friday 2026-10-30 · 12:00 PM]\n\nstart"],
    ["assistant", "Look."],
    ["user", ""],
    ["user", "[Friday 2026-10-30 · 1:02 PM]\n\nthat's mine"],
  ]);
  expect(shown([said("assistant", [{ type: "text", text: "Let me look." }, call], 0), said("user", [result], 1), said("assistant", "Found it.", 2), said("user", "thanks", 3)], auto)).toEqual([
    ["user", "[earlier conversation not shown]"],
    ["assistant", "Let me look.|<tool_use>"],
    ["user", "<tool_result>"],
    ["assistant", "Found it."],
    ["user", "[Friday 2026-10-30 · 12:03 PM]\n\nthanks"],
  ]);
});

test("what was cut or archived before the first message shown still counts for how long it has been, and one message cut is enough to say that earlier conversation isn't shown", () => {
  const small = { max_context_tokens: 2_000, max_output_tokens: 500, sections: OPENING };
  const cut = shown([said("user", sized(10, "a"), 0), said("user", sized(1280, "c"), 120)], { ...small, user_timestamp_mode: "auto" });
  expect(cut.map(([role, text]) => [role, text.slice(0, 50)])).toEqual([["user", "[2 hours later · Friday 2026-10-30 · 2:00 PM]\n\nccc"]]);
  expect(shown([said("user", sized(10, "a"), 0), said("assistant", sized(10, "b"), 1), said("user", sized(1278, "c"), 2)], small).map(([role, text]) => [role, text.slice(0, 32)])).toEqual([
    ["user", "[earlier conversation not shown]"],
    ["assistant", "b".repeat(32)],
    ["user", "c".repeat(32)],
  ]);
  expect(shown([said("user", "hello", 0)], { user_timestamp_mode: "auto", has_prior_context: true, archived_last_at: new Date(T0 - 180 * MINUTE).toISOString() })).toEqual([
    ["user", "[3 hours later · Friday 2026-10-30 · 12:00 PM]\n\nhello"],
  ]);
});

test("the system prompt has a block for each listed part that has something in it, in the order listed", () => {
  const overview = { written: new Date(T0).toISOString(), here: { id: "story", project: { id: "story", name: "Story", files: ["notes.md"] } }, pinned: [], projects: [], threads: [], more_threads: 0, reminders: [], more_reminders: 0 };
  const thread = { overview, pins: [{ pin: "notes.md", content: "Chapter three." }] };
  const sections: PromptSection[] = [
    { shore: "project" },
    { label: "MAP.md", text: "- {{char}}'s notes", template: false },
    { label: "opening.md", text: "You are {{char}}, talking with {{user}}.", template: true },
    { label: "SOUL.md", text: undefined, template: false },
    { label: "USER.md", text: " \n", template: false },
    { shore: "current_thread" },
    { shore: "pinned_threads" },
    { shore: "shell" },
  ];
  const full = prompt([said("user", "hi", 0)], { sections, thread }).system;
  expect(full.map((block) => block.label)).toEqual(["project", "MAP.md", "opening.md", "current_thread", "shell"]);
  expect(full[0]?.content).toContain("This thread belongs to project \"Story\".");
  expect(full[1]?.content).toBe("- {{char}}'s notes");
  expect(full[2]?.content).toBe("You are ada, talking with eve.");
  expect(full[3]?.content).toContain(`This thread is "story", in the project "Story".`);

  expect(prompt([said("user", "hi", 0)], { sections }).system.map((block) => block.label)).toEqual(["MAP.md", "opening.md", "shell"]);
  const loose = { ...thread, overview: { ...overview, here: { id: "story" } } };
  expect(prompt([said("user", "hi", 0)], { sections, thread: loose }).system.map((block) => block.label)).toEqual(["MAP.md", "opening.md", "current_thread", "shell"]);
});

test("the time line after a gap says how long in rough words, turning over at an hour, an hour and a half, eighteen hours and a day and a half", () => {
  const gapOf = (minutes: number): string | undefined => shown([said("user", "before", 0), said("user", "after", minutes)], { user_timestamp_mode: "always" }).at(-1)?.[1].split("]")[0];
  expect([29.99, 30, 42, 60, 89.99, 90, 1_079.99, 1_080, 1_440, 2_159.99, 2_160].map(gapOf)).toEqual([
    "[Friday 2026-10-30 · 12:29 PM",
    "[30 minutes later · Friday 2026-10-30 · 12:30 PM",
    "[42 minutes later · Friday 2026-10-30 · 12:42 PM",
    "[about an hour later · Friday 2026-10-30 · 1:00 PM",
    "[about an hour later · Friday 2026-10-30 · 1:29 PM",
    "[2 hours later · Friday 2026-10-30 · 1:30 PM",
    "[18 hours later · Saturday 2026-10-31 · 5:59 AM",
    "[about a day later · Saturday 2026-10-31 · 6:00 AM",
    "[about a day later · Saturday 2026-10-31 · 12:00 PM",
    "[about a day later · Saturday 2026-10-31 · 11:59 PM",
    "[2 days later · Sunday 2026-11-01 · 12:00 AM",
  ]);
});

test("the time line names the thread the user was last in only when that time can be read, and a time after the message reads as a minute ago", () => {
  const back = (at: string): string | undefined => shown([said("user", "before", 0), said("user", "back", 120, { last_elsewhere: { thread: "garden", at } })], { user_timestamp_mode: "always" }).at(-1)?.[1].split("\n")[0];
  expect([back("sometime"), back(new Date(T0 + 60 * MINUTE).toISOString()), back(new Date(T0 + 130 * MINUTE).toISOString())]).toEqual([
    "[2 hours later · Friday 2026-10-30 · 2:00 PM]",
    "[2 hours later · Friday 2026-10-30 · 2:00 PM · last in garden about an hour ago]",
    "[2 hours later · Friday 2026-10-30 · 2:00 PM · last in garden a minute ago]",
  ]);
});

test("a length of time is told in whole minutes under an hour, never less than a minute", () => {
  expect([0, 29, 60, 90, 3_540].map((secs) => lengthPhrase(new Texts(), secs))).toEqual(["a minute", "a minute", "a minute", "2 minutes", "59 minutes"]);
});

test("the time line gives lengths of time and day names in the user's words, and with day names off a time has none", () => {
  const back = said("user", "back", 150, {
    last_elsewhere: { thread: "garden", at: new Date(T0 + 140 * MINUTE).toISOString() },
  });
  const notes = (texts: Texts): string[] | undefined => shown([said("user", "before", 0), back], { user_timestamp_mode: "always", texts }).at(-1)?.[1].split(/[|\n]/).filter((block) => block.startsWith("["));
  const theirs = Texts.from({
    length: "{{#if a_minute}}1 min{{/if}}{{#if minutes}}{{minutes}} min{{/if}}{{#if about_an_hour}}~1 h{{/if}}{{#if hours}}{{hours}} h{{/if}}{{#if about_a_day}}~1 d{{/if}}{{#if days}}{{days}} d{{/if}}",
    weekday: "{{#if thursday}}Thu{{/if}}{{#if friday}}Fri{{/if}}",
  });
  expect(notes(theirs)).toEqual(["[3 h later · Fri 2026-10-30 · 2:30 PM · last in garden 10 min ago]"]);
  expect(notes(Texts.from({ weekday: null }))).toEqual(["[3 hours later · 2026-10-30 · 2:30 PM · last in garden 10 minutes ago]"]);
});
