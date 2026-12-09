import { describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { CharacterRegistry } from "../src/characters.ts";
import { threadLock } from "../src/commands/threads.ts";

import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog, type ResolvedModel } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { NO_PRIOR_CONTEXT } from "../src/engine/segments.ts";
import { readThreadsIndex, type ThreadRecord } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import { editCharacterThread } from "../src/handler/edit_thread.ts";
import { buildGenerationRequest } from "../src/handler/setup.ts";
import { buildToolContext } from "../src/handler/tool_context.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { characterWorkspace } from "../src/tools/character_workspace.ts";
import { editThreadRequest, handleEditThread } from "../src/tools/edit_thread.ts";
import { chatLogRows } from "./support/chat_logs.ts";
import { handleStartThread, startThreadRequest } from "../src/tools/start_thread.ts";
import { selfCommand } from "./support/self.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { Texts } from "../src/texts/texts.ts";

const NOW = "2026-11-01T10:00:00Z";

const resolved = {
  name: "fixture",
  qualifiedName: "chat.fixture",
  category: "chat",
  providerKey: "anthropic",
  sdk: "anthropic",
  modelId: "claude-fixture",
  apiKeyEnv: "SHORE_EDIT_THREAD_KEY",
  maxContextTokens: 200_000,
  maxOutputTokens: 4096,
} as unknown as ResolvedModel;

const messages: Message[] = [{
  msg_id: "u1",
  role: "user",
  content: "chapter two?",
  images: [],
  content_blocks: [{ type: "text", text: "chapter two?" }],
  timestamp: NOW,
}];

async function setup(files: Record<string, string>, texts: Record<string, string> = {}) {
  const root = testTmp(`edit-thread-${crypto.randomUUID()}`);
  const dirs = { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "run") };
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
  initializeDatabase(dirs.data);
  const app = promptedAppConfig();
  app.chat.display_name = "Sam";
  for (const [name, wording] of Object.entries(texts)) await writeFile(join(dirs.config, `${name}.md`), wording);
  app.texts = Object.fromEntries(Object.keys(texts).map((name) => [name, `${name}.md`]));
  const config: LoadedConfig = { app, models: emptyCatalog(), providers: ProviderRegistry.empty(), dirs, rawTable: undefined };
  const workspace = characterWorkspace(config, "frank").dir;
  for (const [path, content] of Object.entries({ "SOUL.md": "Frank", ...files })) {
    await mkdir(join(workspace, path, ".."), { recursive: true });
    await writeFile(join(workspace, path), content);
  }
  const registry = await CharacterRegistry.create(dirs.config, dirs.data, config);
  const events: ServerMessage[] = [];
  const edit = async (input: Record<string, unknown>): Promise<unknown> =>
    await selfCommand("thread", { action: "edit", ...input }, await buildToolContext(config, dirs.data, "frank", {
      editThread: (character, request) => editCharacterThread({ registry, emitEvent: (event) => events.push(event) }, character, request),
    }));
  const stored = async (id: string): Promise<ThreadRecord | undefined> =>
    (await readThreadsIndex(dirs.data, "frank"))?.threads.find((thread) => thread.id === id);
  const system = async (thread: string): Promise<string> => JSON.stringify((await buildGenerationRequest({
    engine: { thread, messages: () => messages, messagesThroughLastUserTurn: () => messages, priorContext: () => NO_PRIOR_CONTEXT },
    dataDir: dirs.data,
    charName: "frank",
    config,
    resolved,
    regen: false,
    mcpRegistry: { toolDefsFiltered: () => [] },
  })).request.system);
  return { dirs, registry, events, edit, stored, system };
}

describe("the character editing a thread", () => {
  test("sets and clears a side thread's label, purpose and pins, and that thread's next turn shows them", async () => {
    const { registry, events, edit, stored, system } = await setup({
      "stories/lighthouse.md": "Mara keeps the light.",
      "cast/mara.md": "Mara, the keeper.",
    });
    await registry.createThread("frank", "story", { label: "Lighthouse", purpose: "A story.", pins: ["stories/lighthouse.md"] });
    expect(await system("story")).not.toContain("Mara, the keeper.");

    expect(await edit({ name: "story", label: "The lighthouse at Brae", purpose: "Mara's winter, a chapter at a time.", pins: ["stories/lighthouse.md", "[[mara]]"] }))
      .toBe('Changed the thread "story": label "The lighthouse at Brae"; purpose set; prompt files stories/lighthouse.md, cast/mara.md. You\'ll see the change from that thread\'s next turn, the same as when Sam changes it.');
    const changed = await system("story");
    expect(changed).toContain('\\"The lighthouse at Brae\\"');
    expect(changed).toContain("Mara's winter, a chapter at a time.");
    expect(changed).toContain("Mara, the keeper.");
    expect(events).toEqual([{ type: "threads_changed", character: "frank", thread: "story" }]);

    expect(await edit({ name: "story", label: "", purpose: "", pins: [] })).toContain("label cleared; purpose cleared; prompt files cleared");
    const cleared = await system("story");
    for (const gone of ["Brae", "Mara's winter", "Mara keeps the light.", "Mara, the keeper."]) expect(cleared).not.toContain(gone);
    const record = await stored("story");
    expect([record?.label, record?.purpose, record?.pins]).toEqual([undefined, undefined, undefined]);
  });

  test("sets and clears a thread's tags, in the spelling another thread already has, and says what they are now", async () => {
    const { registry, events, edit, stored } = await setup({});
    await registry.createThread("frank", "story", { label: "Lighthouse", tags: ["Stories"] });
    await registry.createThread("frank", "other", { label: "Other" });
    expect(await edit({ name: "other", tags: ["stories", "sea", "SEA"] })).toBe('Changed the thread "other": tags Stories, sea. You\'ll see the change from that thread\'s next turn, the same as when Sam changes it.');
    expect((await stored("other"))?.tags).toEqual(["Stories", "sea"]);
    expect(await edit({ name: "other", tags: [] })).toContain(": tags cleared.");
    expect(await stored("other")).not.toHaveProperty("tags");
    expect(await outcomeOf(edit({ name: "other", tags: ["a", "b", "c", "d", "e", "f", "g", "h", "i"] }))).toThrow("a thread can have at most 8 tags");
    expect(events).toEqual([{ type: "threads_changed", character: "frank", thread: "other" }, { type: "threads_changed", character: "frank", thread: "other" }]);
  });

  test("a file that can't be loaded changes nothing, the label and purpose included, and the result says which and why", async () => {
    const { registry, events, edit, stored } = await setup({ "stories/lighthouse.md": "Mara keeps the light." });
    await registry.createThread("frank", "story", { label: "Lighthouse", purpose: "A story.", pins: ["stories/lighthouse.md"] });
    const before = await stored("story");

    const refused = await outcomeOf(edit({ name: "story", label: "Renamed", purpose: "Something else", pins: ["stories/lighthouse.md", "stories/lighthose.md"] }));
    expect(refused).toThrow("nothing changed, because a prompt file can't be loaded:\n- stories/lighthose.md does not exist");
    expect(await stored("story")).toEqual(before);
    expect(registry.listThreads("frank").find((thread) => thread.id === "story")).toEqual(before);
    expect(events).toEqual([]);
  });

  test("the home thread and a thread that doesn't exist are refused, and the result says why", async () => {
    const { edit, stored } = await setup({});
    const home = await stored("main");
    expect(await outcomeOf(edit({ name: "main", label: "Home", purpose: "Everything" }))).toThrow(`thread "main" is the home thread for frank, so only the user changes its label and prompt files, and its prompt shows no purpose`);
    expect(await outcomeOf(edit({ name: "nowhere", label: "Somewhere" }))).toThrow(`no thread "nowhere" for frank`);
    expect(await stored("main")).toEqual(home);
    expect(await stored("nowhere")).toBeUndefined();
  });

  test("the character is refused in the character's own words for them, while the thread's own error keeps Shore's", async () => {
    const { registry, edit } = await setup({}, {
      threads_home_edit: "{{thread}} is home, {{character}}.",
      threads_pins_unloadable: "{{#if one}}one pin{{else}}pins{{/if}} won't load:\n{{problems}}",
      threads_pin_leaves: "{{pin}} is outside.",
      threads_pin_in_prompt: "{{path}} is always there.",
    });
    await registry.createThread("frank", "story", { label: "Lighthouse" });
    expect(await outcomeOf(edit({ name: "main", label: "Home" }))).toThrow('"main" is home, frank.');
    expect(await outcomeOf(registry.editThreadAsCharacter("frank", "main", { label: "Home" }))).toThrow('thread "main" is the home thread for frank, so only the user');
    expect(await outcomeOf(edit({ name: "story", pins: ["../away.md"] }))).toThrow('one pin won\'t load:\n- "../away.md" is outside.');
    expect(await outcomeOf(edit({ name: "story", pins: ["../away.md", "SOUL.md"] }))).toThrow('pins won\'t load:\n- "../away.md" is outside.\n- SOUL.md is always there.');
    expect(await outcomeOf(registry.setThreadPins("frank", "story", ["../away.md"]))).toThrow('nothing changed, because a prompt file can\'t be loaded:\n- the prompt file "../away.md" leaves the workspace');
    expect(await outcomeOf(registry.createThread("frank", "user-made", { label: "Mine", pins: ["../away.md"] }))).toThrow("nothing changed, because a prompt file can't be loaded");
    expect(await outcomeOf(registry.createThread("frank", "its-own", { label: "Its", pins: ["../away.md"], created_by: "character" }))).toThrow('one pin won\'t load:\n- "../away.md" is outside.');
  });

  test("a thread the user locks refuses her and says so, while the user can still change it, until it's unlocked", async () => {
    const { dirs, registry, edit, stored } = await setup({});
    await registry.createThread("frank", "story", { label: "Lighthouse", purpose: "A story.", created_by: "character" });
    const user = { registry, character: "frank", current: "main" };

    expect((await threadLock(user, { name: "story", locked: true })).threads.find((thread) => thread.id === "story")?.locked).toBe(true);
    expect(await outcomeOf(edit({ name: "story", purpose: "Mine now" })))
      .toThrow('Nothing changed: Sam locked the thread "story", so its label, purpose, prompt files and tags change only when Sam changes them.');
    expect((await stored("story"))?.purpose).toBe("A story.");
    expect(await chatLogRows(dirs.data, "frank", "SELECT label, locked FROM threads WHERE id = 'story'")).toEqual([{ label: "Lighthouse", locked: 1 }]);

    await registry.setThreadPurpose("frank", "story", "Sam's call");
    expect(await stored("story")).toMatchObject({ purpose: "Sam's call", locked: true });

    await threadLock(user, { name: "story", locked: false });
    expect(await edit({ name: "story", purpose: "Hers again" })).toContain('Changed the thread "story": purpose set.');
    const record = await stored("story");
    expect([record?.purpose, record?.locked]).toEqual(["Hers again", undefined]);
  });

  test("a locked thread, or the home thread, is refused before any of the new pins is looked for", async () => {
    const { registry, edit } = await setup({});
    await registry.createThread("frank", "story", { label: "Lighthouse", created_by: "character" });
    await threadLock({ registry, character: "frank", current: "main" }, { name: "story", locked: true });

    expect(await outcomeOf(edit({ name: "story", pins: ["stories/missing.md"] })))
      .toThrow('Nothing changed: Sam locked the thread "story", so its label, purpose, prompt files and tags change only when Sam changes them.');
    expect(await outcomeOf(edit({ name: "main", pins: ["stories/missing.md"] })))
      .toThrow(`thread "main" is the home thread for frank, so only the user changes its label and prompt files, and its prompt shows no purpose`);
  });
});

describe("what the threads tool is given", () => {
  test("an edit needs the thread's name and something to change, and pins given as a list of text", () => {
    expect(() => editThreadRequest(new Texts(), { label: "Lighthouse" })).toThrow("the thread to change is required, by its id");
    expect(() => editThreadRequest(new Texts(), { name: "story" })).toThrow("give at least one of --label, --purpose, --file or --tag to change, or --no-label, --no-purpose, --no-files or --no-tags to clear one");
    for (const pins of ["notes.md", [1]]) {
      expect(() => editThreadRequest(new Texts(), { name: "story", pins })).toThrow("--file takes a workspace path or a !command");
    }
  });

  test("a new thread needs a name it can be stored under and a label, and pins given as a list of text", () => {
    const named = "a thread's id must be letters, digits, dot, dash or underscore, starting with a letter or digit, at most";
    expect(() => startThreadRequest(new Texts(), { label: "Lighthouse" })).toThrow(named);
    expect(() => startThreadRequest(new Texts(), { name: "../story", label: "Lighthouse" })).toThrow(named);
    expect(() => startThreadRequest(new Texts(), { name: "story" })).toThrow("--label is required");
    for (const pins of ["notes.md", [1]]) {
      expect(() => startThreadRequest(new Texts(), { name: "story", label: "Lighthouse", pins })).toThrow("--file takes a workspace path or a !command");
    }
  });

  test("a new thread's tags are trimmed, and a list that isn't text or a tag too long, with a control character or named like a filter is refused in the character's words for it", () => {
    const long = "x".repeat(65);
    const start = (texts: Texts, tags: unknown) => () => startThreadRequest(texts, { name: "story", label: "Lighthouse", tags });
    expect(start(new Texts(), [long])).toThrow("a tag can be at most 64 characters");
    expect(start(new Texts(), ["a\u0007b"])).toThrow("a tag can't contain control characters");
    expect(start(new Texts(), ["On hold"])).toThrow('"On hold" can\'t be a tag, because the thread list uses that name itself');
    expect(start(new Texts(), "Stories")).toThrow("tags must be a list of names");
    const mine = Texts.from({ threads_tag_long: "TAG {{max}}", threads_tag_control: "CONTROL", threads_tag_reserved: "MINE {{tag}}", threads_tags_form: "FORM" });
    expect(start(mine, [long])).toThrow(/^TAG 64$/);
    expect(start(mine, ["a\u0007b"])).toThrow(/^CONTROL$/);
    expect(start(mine, ["All"])).toThrow(/^MINE All$/);
    expect(start(mine, ["Stories", 3])).toThrow(/^invalid args: FORM$/);
    expect(startThreadRequest(mine, { name: "story", label: "Lighthouse", tags: [" Stories ", long.slice(1)] })).toMatchObject({ tags: ["Stories", long.slice(1)] });
    expect(startThreadRequest(mine, { name: "story", label: "Lighthouse", tags: null })).not.toHaveProperty("tags");
  });

  test("an edit or a new thread where threads can't be changed says so, and a failure that isn't about the thread is passed on as it is", async () => {
    expect(await outcomeOf(handleEditThread(new Texts(), { name: "story", label: "Lighthouse" }, undefined, "Sam"))).toThrow("threads can't be edited from here");
    expect(await outcomeOf(handleStartThread(new Texts(), { name: "story", label: "Lighthouse" }, undefined, "Sam"))).toThrow("threads can't be started from here");
    const failure = new Error("the disk is full");
    expect(await rejectionOf(handleEditThread(new Texts(), { name: "story", label: "Lighthouse" }, async () => await Promise.reject(failure), "Sam"))).toBe(failure);
    expect(await rejectionOf(handleStartThread(new Texts(), { name: "story", label: "Lighthouse" }, async () => await Promise.reject(failure), "Sam"))).toBe(failure);
  });
});
