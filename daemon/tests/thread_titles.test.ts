import { afterEach, expect, spyOn, test } from "bun:test";

import { CommandError } from "../src/commands/errors.ts";
import { newUsageBudget } from "../src/config/app.ts";
import { awaitsAutoLabel } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import { nameNewThreads, renameThreads } from "../src/handler/deps.ts";
import { ThreadTitles, UnnamedThread, titleConversation, titleFromReply, titleFromWords, type ThreadTitleDeps } from "../src/handler/thread_title.ts";
import { systemToText, type GenerateResponse, type SidecarProvider, type SidecarRequest } from "../src/llm/types.ts";
import { shoreLog } from "../src/log.ts";
import { afterFirstChat, type ChatWorld } from "./support/chat_world.ts";
import { rejectionOf } from "./support/outcome.ts";
import { restoreTestEnv } from "./support/env.ts";
import { eventsForResponse } from "./support/stream.ts";

const KEY_ENV = "SHORE_TEST_THREAD_TITLES_KEY";
const NAMES = { char: "ada", user: "Mara" };
const START = "Above is the start of a thread between Mara and ada. Write a short sidebar title for it in the thread's language.\n\n";
const CUT_START = "Above is the start of a thread between Mara and ada (long messages truncated). Write a short sidebar title for it in the thread's language.\n\n";
const LATEST = "Above is the recent part of a thread between Mara and ada. Write a short sidebar title for it in the thread's language. Mara asked for a new title, so reflect what the thread is about now.\n\n";

afterEach(() => {
  restoreTestEnv();
});

function said(role: Message["role"], text: string, more: Partial<Message> = {}): Message {
  return { msg_id: `m_${role}_${text.slice(0, 8)}`, role, content: text, images: [], content_blocks: [{ type: "text", text }], alternatives: [], timestamp: "2026-12-14T00:00:00.000Z", ...more };
}

test("a title is the model's JSON title, or else the first line it wrote, without quotes, a Title: lead or a full stop, and one over 60 characters ends at the last whole word that fits, then an ellipsis", () => {
  expect(titleFromReply("{\"title\": \"Lamp trip plans\"}")).toBe("Lamp trip plans");
  expect(titleFromReply("```json\n{ \"title\" : \"Le phare.\" }\n```")).toBe("Le phare");
  expect(titleFromReply("{\"title\": \"Two\\nlines \\\"here\\\"\"}")).toBe("Two lines \"here");
  expect(titleFromReply("{\"title\": \"  Title: Lamp\"}")).toBe("Lamp");
  expect(titleFromReply("{\"title\": \"\"}\nLamp")).toBeUndefined();
  expect(titleFromReply("{\"title\": \"Bad \\q\"}"), "a title JSON can't read leaves the first line").toBe("{\"title\": \"Bad \\q\"}");
  expect(titleFromReply("  \"Lamp trip plans.\"  \nand more")).toBe("Lamp trip plans");
  expect(titleFromReply("\n \nTitle: **Lamp trip**")).toBe("Lamp trip");
  expect(titleFromReply("“Le phare”。")).toBe("Le phare");
  expect(titleFromReply("# Lamp")).toBe("Lamp");
  expect(titleFromReply(" \n ")).toBeUndefined();
  expect(titleFromReply("\"\"")).toBeUndefined();
  expect(titleFromReply("x".repeat(60))).toBe("x".repeat(60));
  expect(titleFromReply(`a${" word".repeat(15)}`)).toBe(`a${" word".repeat(11)}…`);
  expect(titleFromReply("y".repeat(70))).toBe(`${"y".repeat(59)}…`);
  expect(titleFromReply(`a ${"y".repeat(70)}`)).toBe("a…");
});

test("without the model, a title is the first six words, with an ellipsis when there were more", () => {
  expect(titleFromWords("  Plan the\nlamp   trip  ")).toBe("Plan the lamp trip");
  expect(titleFromWords("one two three four five six")).toBe("one two three four five six");
  expect(titleFromWords("one two three four five six seven")).toBe("one two three four five six…");
  expect(titleFromWords(`${"z".repeat(80)} and more`)).toBe(`${"z".repeat(59)}…`);
  expect(titleFromWords(" \n")).toBeUndefined();
});

test("a thread waits for its name only while it was made to be named and has no label", () => {
  expect(awaitsAutoLabel({ auto_label: true })).toBe(true);
  expect(awaitsAutoLabel({ auto_label: true, label: "Lamp" })).toBe(false);
  expect(awaitsAutoLabel({ label: "Lamp" })).toBe(false);
  expect(awaitsAutoLabel({})).toBe(false);
  expect(awaitsAutoLabel(undefined)).toBe(false);
});

test("a title reads who said what, without notes or the character's own wake prompts, from the start of a thread or its latest part, cut at 1,000 bytes a message and 3,000 in all", () => {
  const talk = [said("system", "A note"), said("user", "Wake up", { origin: "autonomous" }), said("user", "Plan the lamp trip"), said("assistant", "Saturday works."), said("user", " ")];
  const both = { text: "Mara: Plan the lamp trip\nada: Saturday works.", cut: false };
  expect([titleConversation(talk, NAMES, "start"), titleConversation(talk, NAMES, "latest")]).toEqual([both, both]);
  expect(titleConversation([said("user", "é".repeat(500))], NAMES, "start")).toEqual({ text: `Mara: ${"é".repeat(500)}`, cut: false });
  expect(titleConversation([said("user", "é".repeat(501))], NAMES, "start")).toEqual({ text: `Mara: ${"é".repeat(500)}…`, cut: true });

  expect(titleConversation([said("user", "a".repeat(1_001))], NAMES, "start")).toEqual({ text: `Mara: ${"a".repeat(1_000)}…`, cut: true });

  const full = ["1", "2", "3"].map((n, index) => said(index === 1 ? "assistant" : "user", `${n}${"a".repeat(index === 1 ? 993 : 992)}`));
  const lines = ["Mara: 1", "ada: 2", "Mara: 3"].map((lead, index) => `${lead}${"a".repeat(index === 1 ? 993 : 992)}`);
  expect(titleConversation(full, NAMES, "start"), "three lines of exactly 3,000 bytes with their breaks fit").toEqual({ text: lines.join("\n"), cut: false });
  expect(titleConversation([...full.slice(0, 2), said("user", `3${"a".repeat(993)}`)], NAMES, "start"), "and one byte more doesn't").toEqual({ text: lines.slice(0, 2).join("\n"), cut: true });
  const more = [...full, said("assistant", "x")];
  expect(titleConversation(more, NAMES, "start")).toEqual({ text: lines.join("\n"), cut: true });
  expect(titleConversation(more, NAMES, "latest")).toEqual({ text: [...lines.slice(1), "ada: x"].join("\n"), cut: true });
});

test("a thread is named once at a time, from its first words when the model can't be asked, or from a wake's note when nothing was written in it, and nothing names a thread with no words", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const labelled: string[][] = [];
    const deps: ThreadTitleDeps = {
      config: () => { throw new Error("no config"); },
      generate: () => { throw new Error("not asked"); },
      label: async (character, thread, label) => { await Promise.resolve(); labelled.push([character, thread, label]); },
    };
    const titles = new ThreadTitles(() => deps);
    titles.name("ada", "lamp", [said("user", "Wake up", { origin: "autonomous" }), said("assistant", "Plan the lamp trip")]);
    titles.name("ada", "lamp", [said("user", "Something else")]);
    titles.name("ada", "quiet", [said("user", "  ")]);
    titles.name("ada", "wake", [said("user", "Wake up", { origin: "autonomous" }), said("assistant", "Watering now")], "Water the plants every morning");
    titles.name("ada", "hush", [said("user", "Wake up", { origin: "autonomous" }), said("assistant", "")], "Look at the sky");
    await titles.settled();
    expect(labelled).toEqual([["ada", "lamp", "Plan the lamp trip"], ["ada", "wake", "Watering now"], ["ada", "hush", "Look at the sky"]]);
    titles.name("ada", "lamp", [said("user", "Once more")]);
    await titles.settled();
    expect(labelled.at(-1)).toEqual(["ada", "lamp", "Once more"]);
    expect(warned.mock.calls.map(([line]) => line)).toEqual(["lamp", "quiet", "wake", "hush", "lamp"].map((thread) => `shore: model did not return a title for thread ${thread} of ada; falling back to first words: Error: no config`));

    const broken = new ThreadTitles(() => ({ ...deps, label: () => Promise.reject(new Error("disk full")) }));
    broken.name("ada", "lamp", [said("user", "Plan")]);
    await broken.settled();
    expect(warned.mock.calls.at(-1)?.[0]).toBe("shore: failed to generate title for thread lamp of ada: Error: disk full");

    const empty = await titles.rename("ada", "lamp", [said("system", "A note")]).catch((error: unknown) => error);
    expect([empty instanceof UnnamedThread, (empty as Error).name, (empty as Error).message], "a rename with nothing to read doesn't ask").toEqual([true, "UnnamedThread", "Thread has no messages to generate a title from."]);
  } finally {
    warned.mockRestore();
  }
});

interface Script {
  calls: SidecarRequest[];
  title: string | Error;
  reply?: Error;
  cost?: number;
}

function provider(script: Script): SidecarProvider {
  const respond = (request: SidecarRequest, text: string, refused = false): GenerateResponse => ({
    model: request.model,
    content: text,
    content_blocks: [{ type: "text", text }],
    finish_reason: refused ? "refusal" : "end_turn",
    usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0, ...(script.cost === undefined ? {} : { total_cost_usd: script.cost }) },
    timing: { total_ms: 1, time_to_first_token_ms: 1 },
  });
  const answer = async (request: SidecarRequest): Promise<GenerateResponse> => {
    script.calls.push(structuredClone(request));
    if (request.context?.call_type !== "label") {
      if (script.reply !== undefined) throw script.reply;
      return respond(request, "The lamp is lit.");
    }
    if (script.title instanceof Error) throw script.title;
    return script.title === "refuse" ? respond(request, "I can't.", true) : respond(request, script.title);
  };
  return {
    generate: answer,
    stream: async function* (request) { yield* eventsForResponse(await answer(request)); },
  };
}

async function world(run: (chat: ChatWorld, script: Script) => Promise<void>): Promise<void> {
  const script: Script = { calls: [], title: "{\"title\": \"Lamp trip plans\"}" };
  await afterFirstChat({
    name: "thread-titles", keyEnv: KEY_ENV, provider: provider(script), tools: [], models: ["fixture", "pinned"],
    tune: (app) => { app.chat.display_name = "Mara"; },
  }, async (chat) => { await run(chat, script); });
}

const record = (chat: ChatWorld, thread: string) => chat.runtime.registry.listThreads("ada").find((each) => each.id === thread);

async function named(chat: ChatWorld, thread: string): Promise<string | undefined> {
  const deadline = performance.now() + 5_000;
  while (record(chat, thread)?.label === undefined && performance.now() < deadline) await Bun.sleep(5);
  return record(chat, thread)?.label;
}

const asked = (script: Script) => script.calls.filter((call) => call.context?.call_type === "label");
const texts = (call: SidecarRequest | undefined) => call?.messages.flatMap((message) => message.content.flatMap((block) => block.type === "text" ? [block.text] : [])) ?? [];
const chats = (script: Script) => script.calls.filter((call) => call.context?.call_type === "message");
const prompted = (call: SidecarRequest | undefined, lead: string) => { const [conversation, prompt = ""] = texts(call); return [conversation, prompt.startsWith(lead), prompt.endsWith("{\"title\": \"...\"}")]; };

test("a thread made to be named is named once its first reply is saved, from the message and the reply, by its chat model without thinking, and later messages and regenerations leave the name alone", async () => {
  await world(async (chat, script) => {
    await chat.runtime.registry.createThread("ada", "lamp", { auto_label: true, chat_model: "chat.pinned" });
    expect(record(chat, "lamp")).toMatchObject({ id: "lamp", auto_label: true });
    await chat.say("Can we plan the lamp trip for Saturday?", "lamp");
    expect(await named(chat, "lamp")).toBe("Lamp trip plans");
    expect(record(chat, "lamp")?.auto_label).toBe(true);
    expect(script.calls.slice(-2).map((call) => call.context?.call_type), "the title is asked for after the reply").toEqual(["message", "label"]);
    expect([chats(script).at(-1)?.model, asked(script)[0]?.model], "both by the thread's own model").toEqual(["claude-pinned", "claude-pinned"]);
    expect(prompted(asked(script)[0], START)).toEqual(["Mara: Can we plan the lamp trip for Saturday?\nada: The lamp is lit.", true, true]);
    expect(asked(script)[0]?.provider_options).toEqual({ thinking_enabled: false, cache_ttl: "5m" });

    await chat.say("And Sunday?", "lamp");
    await chat.regenerate("lamp");
    expect(asked(script).length, "a later message or a regeneration names nothing").toBe(1);
    const prompt = systemToText(chats(script).at(-1)?.system);
    expect([prompt.includes("This thread is \"lamp\"."), prompt.includes("Lamp trip plans")]).toEqual([true, false]);

    await chat.runtime.registry.setThreadLabel("ada", "lamp", "Saturday");
    expect(record(chat, "lamp")?.auto_label).toBeUndefined();
    await chat.say("Or Monday?", "lamp");
    expect(systemToText(chats(script).at(-1)?.system)).toContain("This thread is \"lamp\".");
  });
});

test("a first reply that fails leaves the thread waiting, and the next reply saved names it from everything so far, long messages cut and the model told so", async () => {
  await world(async (chat, script) => {
    await chat.runtime.registry.createThread("ada", "flaky", { auto_label: true });
    script.reply = new Error("provider fell over");
    expect(String(await rejectionOf(chat.say("Lamp first", "flaky")))).toContain("provider fell over");
    await Bun.sleep(20);
    expect([record(chat, "flaky")?.label, asked(script).length]).toEqual([undefined, 0]);
    delete script.reply;
    await chat.say("é".repeat(501), "flaky");
    expect(await named(chat, "flaky")).toBe("Lamp trip plans");
    expect(prompted(asked(script)[0], CUT_START)).toEqual([`Mara: Lamp first\nMara: ${"é".repeat(500)}…\nada: The lamp is lit.`, true, true]);
  });
});

test("when the title can't be had the first words name the thread, and a thread given a label, or not made to be named, is never sent for one", async () => {
  await world(async (chat, script) => {
    script.title = new Error("provider fell over");
    await chat.runtime.registry.createThread("ada", "fails", { auto_label: true });
    await chat.say("one two three four five six seven", "fails");
    expect(await named(chat, "fails")).toBe("one two three four five six…");

    script.title = "refuse";
    await chat.runtime.registry.createThread("ada", "refused", { auto_label: true });
    await chat.say("Tell me about lamps", "refused");
    expect(await named(chat, "refused")).toBe("Tell me about lamps");

    script.title = "   ";
    await chat.runtime.registry.createThread("ada", "blank", { auto_label: true });
    await chat.say("Blank title", "blank");
    expect(await named(chat, "blank")).toBe("Blank title");

    script.title = "Unused";
    const before = asked(script).length;
    await chat.runtime.registry.createThread("ada", "given", { auto_label: true, label: "Given" });
    await chat.runtime.registry.createThread("ada", "plain", {});
    expect([record(chat, "given")?.auto_label, record(chat, "plain")?.auto_label]).toEqual([undefined, undefined]);
    await chat.say("Hello", "given");
    await chat.say("Hello", "plain");
    await Bun.sleep(20);
    expect([asked(script).length, record(chat, "given")?.label, record(chat, "plain")?.label]).toEqual([before, "Given", undefined]);

    script.cost = 2;
    chat.config.app.budgets = [{ ...newUsageBudget(), cost_usd: 1, limit_action: "pause_background" }];
    await chat.say("Spend it");
    await chat.runtime.registry.createThread("ada", "paused", { auto_label: true });
    await chat.say("Which lamp is brightest?", "paused");
    expect([await named(chat, "paused"), asked(script).length], "a spent budget that pauses background calls").toEqual(["Which lamp is brightest?", before]);
  });
});

test("asked to, the model renames a thread from its latest part, a typed name included, and the name is kept as the model's; a thread that isn't there, has nothing in it, or gets no name says why", async () => {
  await world(async (chat, script) => {
    const titles = renameThreads(chat.runtime, nameNewThreads({ runtime: chat.runtime, providers: chat.runtime.providers }));
    await chat.runtime.registry.createThread("ada", "lamp", {});
    await chat.say("Can we plan the lamp trip?", "lamp");
    await chat.runtime.registry.setThreadLabel("ada", "lamp", "Mine");
    script.title = "{\"title\": \"Sunday picnic\"}";
    const listed = await titles.rename("ada", "lamp");
    const shown = listed.threads.find((each) => each.id === "lamp");
    expect([shown?.label, shown?.auto_label, record(chat, "lamp")?.label, record(chat, "lamp")?.auto_label]).toEqual(["Sunday picnic", true, "Sunday picnic", true]);
    expect(prompted(asked(script).at(-1), LATEST)).toEqual(["Mara: Can we plan the lamp trip?\nada: The lamp is lit.", true, true]);

    const refused = async (thread: string) => { const error = await rejectionOf(titles.rename("ada", thread)); return error instanceof CommandError ? [error.code, error.message] : error; };
    expect(await refused("nowhere")).toEqual(["not_found", "Thread not found: nowhere"]);
    await chat.runtime.registry.createThread("ada", "empty", {});
    expect(await refused("empty")).toEqual(["invalid_request", "Thread has no messages to generate a title from."]);
    script.title = "refuse";
    expect(await refused("lamp")).toEqual(["invalid_request", "Model did not return a title. Try again or enter one manually."]);
    script.title = new Error("overloaded");
    const [code, message] = await refused("lamp") as [string, string];
    expect([code, message.startsWith("The model couldn't name the thread: ")]).toEqual(["provider_error", true]);
    expect(record(chat, "lamp")?.label).toBe("Sunday picnic");
  });
});
