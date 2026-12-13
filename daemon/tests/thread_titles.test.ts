import { afterEach, expect, spyOn, test } from "bun:test";

import { awaitsAutoLabel } from "../src/engine/threads.ts";
import { ThreadTitles, titleFromReply, titleFromWords, type ThreadTitleDeps } from "../src/handler/thread_title.ts";
import { systemToText, type GenerateResponse, type SidecarProvider, type SidecarRequest } from "../src/llm/types.ts";
import { shoreLog } from "../src/log.ts";
import { afterFirstChat, type ChatWorld } from "./support/chat_world.ts";
import { restoreTestEnv } from "./support/env.ts";
import { eventsForResponse } from "./support/stream.ts";

const KEY_ENV = "SHORE_TEST_THREAD_TITLES_KEY";
const ASK = "Above is the first message Mara sent ada in a new thread. Write a title for the thread: a few words that say what it is about, in the language of the message, with no quotation marks and no full stop. Reply with only the title.";

afterEach(() => {
  restoreTestEnv();
});

test("a title is the first line the model wrote, without quotes, a Title: lead or a full stop, and one over 60 characters ends at the last whole word that fits, then an ellipsis", () => {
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

test("without the model, a title is the message's first six words, with an ellipsis when there were more", () => {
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

test("a thread is named once at a time, a message with no words names nothing, and a model that can't be asked leaves the first words as the name", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const labelled: string[][] = [];
    const deps: ThreadTitleDeps = {
      config: () => { throw new Error("no config"); },
      generate: () => { throw new Error("not asked"); },
      label: async (character, thread, label) => { await Promise.resolve(); labelled.push([character, thread, label]); },
    };
    const titles = new ThreadTitles(() => deps);
    titles.name("ada", "lamp", "Plan the lamp trip");
    titles.name("ada", "lamp", "Something else");
    titles.name("ada", "quiet", "  ");
    await titles.settled();
    expect(labelled).toEqual([["ada", "lamp", "Plan the lamp trip"]]);
    titles.name("ada", "lamp", "Once more");
    await titles.settled();
    expect(labelled.at(-1)).toEqual(["ada", "lamp", "Once more"]);
    expect(warned.mock.calls.map(([line]) => line)).toEqual([
      "shore: the model gave no title for thread lamp of ada, so its first words name it: Error: no config",
      "shore: the model gave no title for thread lamp of ada, so its first words name it: Error: no config",
    ]);

    const broken = new ThreadTitles(() => ({ ...deps, label: () => Promise.reject(new Error("disk full")) }));
    broken.name("ada", "lamp", "Plan");
    await broken.settled();
    expect(warned.mock.calls.at(-1)?.[0]).toBe("shore: thread lamp of ada was left unnamed: Error: disk full");
  } finally {
    warned.mockRestore();
  }
});

interface Script {
  calls: SidecarRequest[];
  title: string | Error;
}

function provider(script: Script): SidecarProvider {
  const respond = (request: SidecarRequest, text: string, refused = false): GenerateResponse => ({
    model: request.model,
    content: text,
    content_blocks: [{ type: "text", text }],
    finish_reason: refused ? "refusal" : "end_turn",
    usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 },
    timing: { total_ms: 1, time_to_first_token_ms: 1 },
  });
  const answer = async (request: SidecarRequest): Promise<GenerateResponse> => {
    script.calls.push(structuredClone(request));
    if (request.context?.call_type !== "label") return respond(request, "The lamp is lit.");
    if (script.title instanceof Error) throw script.title;
    return script.title === "refuse" ? respond(request, "I can't.", true) : respond(request, script.title);
  };
  return {
    generate: answer,
    stream: async function* (request) { yield* eventsForResponse(await answer(request)); },
  };
}

async function world(run: (chat: ChatWorld, script: Script) => Promise<void>): Promise<void> {
  const script: Script = { calls: [], title: "“Lamp trip plans.”" };
  await afterFirstChat({
    name: "thread-titles", keyEnv: KEY_ENV, provider: provider(script), tools: [],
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

test("the first message in a thread made to be named is sent to its chat model, without thinking, for a title that becomes its label, while the character's overview names the thread as it was when the overview was written", async () => {
  await world(async (chat, script) => {
    await chat.runtime.registry.createThread("ada", "lamp", { auto_label: true });
    expect(record(chat, "lamp")).toMatchObject({ id: "lamp", auto_label: true });
    await chat.say("Can we plan the lamp trip for Saturday?", "lamp");
    expect(await named(chat, "lamp")).toBe("Lamp trip plans");
    expect(record(chat, "lamp")?.auto_label).toBe(true);
    expect(asked(script).map(texts)).toEqual([["Can we plan the lamp trip for Saturday?", ASK]]);
    expect(asked(script)[0]?.provider_options).toEqual({ thinking_enabled: false, cache_ttl: "5m" });

    await chat.say("And Sunday?", "lamp");
    expect(asked(script).length, "a later message names nothing").toBe(1);
    const prompt = systemToText(chats(script).at(-1)?.system);
    expect([prompt.includes("You're in \"lamp\"."), prompt.includes("Lamp trip plans")]).toEqual([true, false]);

    await chat.runtime.registry.setThreadLabel("ada", "lamp", "Saturday");
    expect(record(chat, "lamp")?.auto_label).toBeUndefined();
    await chat.say("Or Monday?", "lamp");
    expect(systemToText(chats(script).at(-1)?.system)).toContain("You're in \"lamp\".");
  });
});

test("a long first message is cut at 2,000 bytes for its title, and the model is told so", async () => {
  await world(async (chat, script) => {
    await chat.runtime.registry.createThread("ada", "long", { auto_label: true });
    await chat.say(`${"é".repeat(1_001)} end`, "long");
    await named(chat, "long");
    expect(texts(asked(script)[0])).toEqual([`${"é".repeat(1_000)}…`, ASK.replace("in a new thread.", "in a new thread, cut short.")]);
    for (const [thread, text] of [["whole", "é".repeat(1_000)], ["over", `${"é".repeat(1_000)}e`]] as const) {
      await chat.runtime.registry.createThread("ada", thread, { auto_label: true });
      await chat.say(text, thread);
      await named(chat, thread);
    }
    expect(asked(script).slice(1).map(texts), "exactly 2,000 bytes is sent whole, and a byte more is cut").toEqual([
      ["é".repeat(1_000), ASK], [`${"é".repeat(1_000)}…`, ASK.replace("in a new thread.", "in a new thread, cut short.")],
    ]);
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
  });
});
