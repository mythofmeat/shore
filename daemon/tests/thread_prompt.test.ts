import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";
import { refreshThreadPrompt, threadPrompt } from "../src/commands/thread_prompt.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { serializeMessages } from "../src/engine/message_store.ts";
import { NO_PRIOR_CONTEXT } from "../src/engine/segments.ts";
import { readProjects, withNewProject, writeProjects } from "../src/engine/projects.ts";
import { createThread, readThreadsIndex, setThreadProject } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import { afterCommand, type DispatchContext } from "../src/handler/command_dispatch.ts";
import { dispatchCommand } from "../src/handler/commands.ts";
import { buildCommandPathDeps } from "../src/handler/deps.ts";
import { buildGenerationRequest } from "../src/handler/setup.ts";
import { Diagnostics } from "../src/diagnostics.ts";
import { systemToText, type GenerateResponse, type SidecarProvider, type SidecarRequest } from "../src/llm/types.ts";
import type { ThreadPromptView } from "../src/protocol/operations.ts";
import { DEFAULT_HANDSHAKE } from "../src/swp/handshake.ts";
import { SessionRouter } from "../src/swp/session.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { withStorage } from "../src/storage/store.ts";
import { characterWorkspace } from "../src/tools/character_workspace.ts";
import { required } from "../src/util/required.ts";
import { at, withCharacter } from "./support/character_world.ts";
import { afterFirstChat } from "./support/chat_world.ts";
import { restoreTestEnv } from "./support/env.ts";
import { outcomeOf } from "./support/outcome.ts";
import { eventsForResponse } from "./support/stream.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { testTmp } from "./support/tmp.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";

const NOW = "2026-11-27T10:00:00Z";

afterEach(() => {
  setSystemTime();
  restoreTestEnv();
});

const messages: Message[] = [{
  msg_id: "u1",
  role: "user",
  content: "where were we?",
  images: [],
  content_blocks: [{ type: "text", text: "where were we?" }],
  timestamp: NOW,
}];

const FILES = "The project's files and command output follow. Later changes reach you after a long pause, or when this thread is compacted.";
const HEADER = `This thread belongs to project "Story".\n\n${FILES}`;

async function setup(files: Record<string, string> = {}, cacheTtl?: string) {
  const root = testTmp(`thread-prompt-${crypto.randomUUID()}`);
  const dirs = { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "run") };
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
  await mkdir(join(dirs.data, "frank"), { recursive: true });
  initializeDatabase(dirs.data);
  await writeFile(join(dirs.config, "system.md"), "{{char}} talks with {{user}}.");
  const app = promptedAppConfig();
  app.chat.display_name = "Sam";
  app.chat.model = "fixture";
  app.prompt.unshift({ file: "system.md" });
  const models = emptyCatalog();
  models.chat.set("chat.fixture", {
    name: "fixture", qualifiedName: "chat.fixture", category: "chat", providerKey: "anthropic", sdk: "anthropic",
    modelId: "claude-fixture", apiKeyEnv: "SHORE_THREAD_PROMPT_KEY", maxContextTokens: 200_000, maxOutputTokens: 4096,
    ...(cacheTtl === undefined ? {} : { cacheTtl }),
  });
  const config: LoadedConfig = { app, models, providers: ProviderRegistry.empty(), dirs, rawTable: undefined };
  const workspace = characterWorkspace(config, "frank").dir;
  for (const [path, content] of Object.entries({ "SOUL.md": "Frank keeps the lighthouse.", ...files })) {
    await mkdir(join(workspace, path, ".."), { recursive: true });
    await writeFile(join(workspace, path), content);
  }
  const clock = { now: Date.parse(NOW) + 60_000 };
  const warmed: Record<string, number> = {};
  const context = async () => {
    const index = required(await readThreadsIndex(dirs.data, "frank"));
    return { config, dataDir: dirs.data, character: "frank", threads: index.threads, warmedAt: (thread: string) => warmed[thread], now: () => clock.now };
  };
  const view = async (name = "story") => await threadPrompt(await context(), { name });
  const refresh = async (name = "story") => await refreshThreadPrompt(await context(), { name });
  const sent = async (thread = "story") => (await buildGenerationRequest({
    engine: { thread, messages: () => messages, messagesThroughLastUserTurn: () => messages, priorContext: () => NO_PRIOR_CONTEXT },
    dataDir: dirs.data,
    charName: "frank",
    config,
    resolved: required(models.chat.get("chat.fixture")),
    regen: false,
    mcpRegistry: { toolDefsFiltered: () => [] },
  })).request.system?.map(({ label, text }) => ({ label, text }));
  const talking = (thread = "story") => { writeConversation(conversationOf(dirs.data, "frank", thread), serializeMessages(messages)); };
  const stored = () => withStorage(dirs.data, (db) => db.query("SELECT thread, name, hex(content) AS content FROM prompt_snapshots ORDER BY thread, name").all());
  const story = async (pinned: string[], options: { instructions?: string; label?: string } = {}) => {
    writeProjects(dirs.data, "frank", withNewProject(readProjects(dirs.data, "frank"), { name: "Story", instructions: options.instructions, files: pinned, by: "user" }, NOW).index);
    await createThread(dirs.data, "frank", "story", NOW, { project: "story", ...(options.label === undefined ? {} : { label: options.label }) });
  };
  return { dirs, workspace, view, refresh, sent, talking, stored, clock, warmed, story };
}

const LISTS = ["current_thread", "recent_threads", "project_list"];

const shownParts = (view: Awaited<ReturnType<typeof threadPrompt>>) => view.parts.map(({ label, text }) => ({ label, text }));

describe("a thread's prompt", () => {
  test("is shown part by part as the thread's next request sends it, before its first turn and after it", async () => {
    const { view, sent, talking, story } = await setup({ "notes/plan.md": "Chapter three next." });
    await story(["notes/plan.md"], { label: "The story", instructions: "Mara's winter." });

    const before = await view();
    expect(before.thread).toBe("story");
    expect(before.parts.map(({ label }) => label)).toEqual(["system.md", "SOUL.md", ...LISTS, "project"]);
    expect(before.parts[0]?.text).toBe("frank talks with Sam.");
    expect(before.parts.at(-1)?.text).toBe(`This thread belongs to project "Story".\n\nMara's winter.\n\n${FILES}\n\n## notes/plan.md\n\nChapter three next.`);
    expect(before.pins).toEqual([{ pin: "notes/plan.md", bytes: 19, shown: "whole", changed: false }]);
    talking();
    expect(shownParts(before)).toEqual(required(await sent()));

    const after = await view();
    expect(shownParts(after)).toEqual(shownParts(before));
    expect(shownParts(after)).toEqual(required(await sent()));
  });

  test("runs no pinned command and writes nothing, and shows a command's output once a turn has run it", async () => {
    const { workspace, view, sent, talking, stored , story } = await setup();
    await story(["!echo run >> runs.log; wc -l < runs.log"]);
    talking();
    const untouched = stored();

    const fresh = await view();
    expect(fresh.pins).toEqual([{ pin: "!echo run >> runs.log; wc -l < runs.log", bytes: 0, shown: "nothing", changed: false }]);
    expect(fresh.parts.at(-1)?.text).toBe(`${HEADER}\n\n## $ echo run >> runs.log; wc -l < runs.log\n\n(Command has not run yet.)`);
    expect(await Bun.file(join(workspace, "runs.log")).exists()).toBe(false);
    expect(stored()).toEqual(untouched);

    const request = required(await sent());
    const ran = await view();
    expect(shownParts(ran)).toEqual(request);
    expect(ran.pins).toEqual([{ pin: "!echo run >> runs.log; wc -l < runs.log", bytes: 1, shown: "whole", changed: false }]);
    expect(await Bun.file(join(workspace, "runs.log")).text()).toBe("run\n");
  });

  test("keeps showing what a changed file said until it is refreshed, and says which files changed", async () => {
    const { workspace, view, refresh, sent, talking , story } = await setup({ "notes/plan.md": "Chapter three next." });
    await story(["notes/plan.md", "!echo printed"]);
    talking();
    await sent();
    await writeFile(join(workspace, "notes", "plan.md"), "Chapter four.");
    await writeFile(join(workspace, "SOUL.md"), "Frank sails.");

    const waiting = await view();
    expect(waiting.parts.map(({ label, changed }) => [label, changed])).toEqual([["system.md", false], ["SOUL.md", true], ...LISTS.map((label) => [label, false]), ["project", false]]);
    expect(waiting.parts[1]?.text).toBe("Frank keeps the lighthouse.");
    expect(waiting.parts.at(-1)?.text).toContain("## notes/plan.md\n\nChapter three next.");
    expect(waiting.pins).toEqual([{ pin: "notes/plan.md", bytes: 19, shown: "whole", changed: true }, { pin: "!echo printed", bytes: 7, shown: "whole", changed: false }]);

    const fresh = await refresh();
    expect(fresh.parts.filter(({ changed }) => changed)).toEqual([]);
    expect(fresh.parts[1]?.text).toBe("Frank sails.");
    expect(fresh.pins[0]).toEqual({ pin: "notes/plan.md", bytes: 13, shown: "whole", changed: false });
    expect(shownParts(fresh)).toEqual(required(await sent()));
  });

  test("marks a file gone from the workspace as changed while the prompt still shows it, and as showing nothing once refreshed", async () => {
    const { workspace, view, refresh, sent, talking , story } = await setup({ "notes/plan.md": "Chapter three next." });
    await story(["notes/plan.md"]);
    talking();
    await sent();
    await Bun.file(join(workspace, "notes", "plan.md")).delete();

    expect((await view()).pins).toEqual([{ pin: "notes/plan.md", bytes: 19, shown: "whole", changed: true }]);
    expect((await refresh()).pins).toEqual([{ pin: "notes/plan.md", bytes: 0, shown: "nothing", changed: false }]);
  });

  test("marks the pins that don't fit in what a thread's pins can take together as cut or left out", async () => {
    const { view, sent, talking, story } = await setup();
    const printing = (bytes: number, letter: string) => `!head -c ${String(bytes)} /dev/zero | tr '\\0' ${letter}`;
    await story([printing(32 * 1024, "a"), printing(30 * 1024, "b"), printing(30 * 1024, "c"), printing(30 * 1024, "d"), printing(30 * 1024, "e"), printing(10, "f")]);
    talking();
    await sent();

    expect((await view()).pins.map(({ bytes, shown }) => [bytes, shown])).toEqual([
      [32 * 1024, "whole"], [30 * 1024, "whole"], [30 * 1024, "whole"], [30 * 1024, "whole"], [30 * 1024, "cut"], [10, "left_out"],
    ]);
  });

  test("once a thread has been quiet for the model's cache time, an hour unless the model says otherwise, shows what the next message refreshes it to", async () => {
    for (const [cacheTtl, quiet] of [[undefined, 60], ["5m", 5]] as const) {
      const { workspace, view, sent, talking, clock , story } = await setup({ "notes/plan.md": "Chapter three next." }, cacheTtl);
      await story(["notes/plan.md", "!echo printed"]);
      talking();
      await sent();
      await writeFile(join(workspace, "notes", "plan.md"), "Chapter four.");
      await writeFile(join(workspace, "SOUL.md"), "Frank sails.");

      clock.now = Date.parse(NOW) + quiet * 60_000 - 1;
      const waiting = await view();
      expect(waiting.pins.map(({ bytes, shown, changed }) => [bytes, shown, changed])).toEqual([[19, "whole", true], [7, "whole", false]]);
      expect(waiting.parts.find(({ label }) => label === "SOUL.md")).toEqual({ label: "SOUL.md", text: "Frank keeps the lighthouse.", changed: true });
      clock.now += 1;
      const refreshing = await view();
      expect(refreshing.pins.map(({ bytes, shown, changed }) => [bytes, shown, changed])).toEqual([[13, "whole", false], [0, "nothing", false]]);
      expect(refreshing.parts.find(({ label }) => label === "SOUL.md")).toEqual({ label: "SOUL.md", text: "Frank sails.", changed: false });
      expect(refreshing.parts.at(-1)?.text).toBe(`${HEADER}\n\n## notes/plan.md\n\nChapter four.\n\n## $ echo printed\n\n(Command has not run yet.)`);
    }
  });

  test("leaves out a prompt file that was blank when it went in, as the request does, even once the file has text", async () => {
    const { dirs, workspace, view, sent, talking } = await setup({ "SOUL.md": "  \n" });
    await createThread(dirs.data, "frank", "story", NOW);
    talking();
    expect(required(await sent()).map(({ label }) => label)).toEqual(["system.md", "current_thread", "recent_threads"]);
    await writeFile(join(workspace, "SOUL.md"), "Frank.");

    const shown = await view();
    expect(shown.parts.map(({ label }) => label)).toEqual(["system.md", "current_thread", "recent_threads"]);
    expect(shownParts(shown)).toEqual(required(await sent()));
  });

  test("of a thread that doesn't exist, or that isn't named, is refused", async () => {
    const { dirs, view } = await setup();
    await createThread(dirs.data, "frank", "story", NOW);
    expect(await outcomeOf(view("nowhere"))).toThrow("Thread not found: nowhere");
    expect(await outcomeOf(threadPrompt({ config: {} as LoadedConfig, dataDir: "", character: "frank", threads: [], now: Date.now }, {}))).toThrow("Missing required argument: name");
  });
});

describe("the main thread's prompt", () => {
  test("is refreshed by a long pause like any other's, but not while keepalive holds its cache warm, when a file changed since stays marked changed", async () => {
    const { dirs, workspace, view, sent, talking, clock, warmed } = await setup({ "notes/plan.md": "Chapter three next." });
    writeProjects(dirs.data, "frank", withNewProject(readProjects(dirs.data, "frank"), { name: "Story", files: ["notes/plan.md"], by: "user" }, NOW).index);
    await setThreadProject(dirs.data, "frank", "main", "story", NOW);
    talking("main");

    const request = required(await sent("main"));
    expect(request.map(({ label }) => label)).toEqual(["system.md", "SOUL.md", "current_thread", "project_list", "project"]);
    expect(request.at(-1)?.text).toBe(`${HEADER}\n\n## notes/plan.md\n\nChapter three next.`);
    expect(shownParts(await view("main"))).toEqual(request);
    await createThread(dirs.data, "frank", "aside", NOW, { label: "Lamp oil" });
    expect(shownParts(await view("main")), "a thread made since isn't in the overview it sends").toEqual(request);

    await writeFile(join(workspace, "notes", "plan.md"), "Chapter four.");
    clock.now = Date.parse(NOW) + 2 * 60 * 60_000;
    warmed["main"] = clock.now - 50 * 60_000;
    expect((await view("main")).pins).toEqual([{ pin: "notes/plan.md", bytes: 19, shown: "whole", changed: true }]);
    warmed["main"] = clock.now - 60 * 60_000;
    const refreshed = await view("main");
    expect(refreshed.pins).toEqual([{ pin: "notes/plan.md", bytes: 13, shown: "whole", changed: false }]);
    expect(refreshed.parts.find(({ label }) => label === "recent_threads")?.text).toContain("Lamp oil");
  });
});

describe("through the daemon", () => {
  const blocks = (system: SidecarRequest["system"]) => (system ?? []).map(({ label, text }) => ({ label, text }));

  test("a thread's prompt is what its next message sends, and after a long pause it is the prompt that message refreshes to", async () => {
    const sent: ReturnType<typeof blocks>[] = [];
    const respond = (request: SidecarRequest): GenerateResponse => {
      sent.push(blocks(request.system));
      return {
        model: request.model, content: "Noted.", content_blocks: [{ type: "text", text: "Noted." }], finish_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 },
      };
    };
    const provider: SidecarProvider = { generate: async (request) => respond(request), stream: async function* (request) { yield* eventsForResponse(respond(request)); } };
    setSystemTime(new Date(NOW));
    await afterFirstChat({
      name: "thread-prompt", keyEnv: "SHORE_TEST_THREAD_PROMPT_KEY", provider, tools: [],
      prepare: async (workspace) => { await mkdir(join(workspace, "notes")); await writeFile(join(workspace, "notes", "plan.md"), "Chapter three next."); },
    }, async ({ runtime, workspace, say }) => {
      const deps = buildCommandPathDeps({
        runtime, autonomy: new TurnAutonomyBridge(runtime.autonomy), diagnostics: new Diagnostics(), router: new SessionRouter(),
        handshake: DEFAULT_HANDSHAKE, providers: runtime.providers, env: { SHORE_TEST_THREAD_PROMPT_KEY: "fixture-key" },
      });
      const command = async (name: string, args: Record<string, unknown>) => await dispatchCommand(deps, { name, args }, {
        session: { sessionId: 1, clientId: 1, clientType: "test", clientName: "test", capabilities: [], selectedCharacter: "ada", selectedThread: "story" },
        rid: name, kind: "command",
      });
      const shown = async () => {
        const frame = await command("thread_prompt", { name: "story" });
        expect(frame).toMatchObject({ type: "command_output", name: "thread_prompt" });
        return (frame as { data: ThreadPromptView }).data;
      };
      expect(await command("create_project", { name: "Story", files: ["[[plan]]"] })).toMatchObject({ type: "command_output" });
      expect(await command("create_thread", { name: "story", project: "story" })).toMatchObject({ type: "command_output" });
      await say("where were we?", "story");
      expect(shownParts(await shown())).toEqual(required(sent.at(-1)));

      await writeFile(join(workspace, "notes", "plan.md"), "Chapter four.");
      expect((await shown()).pins).toEqual([{ pin: "notes/plan.md", bytes: 19, shown: "whole", changed: true }]);

      setSystemTime(new Date(Date.parse(NOW) + 2 * 60 * 60_000));
      const later = await shown();
      expect(later.pins).toEqual([{ pin: "notes/plan.md", bytes: 13, shown: "whole", changed: false }]);
      await say("and now?", "story");
      expect(shownParts(later)).toEqual(required(sent.at(-1)));
      expect(await command("thread_prompt_refresh", { name: "story" })).toMatchObject({ type: "command_output", name: "thread_prompt_refresh", data: { thread: "story" } });
    });
  });

  test("moving a thread in use into a project, or changing its project's instructions or files, leaves the prompt it is sent with until it is refreshed or has been quiet for long", async () => {
    await withCharacter(async ({ command, say, script, workspace }) => {
      await writeFile(join(workspace, "beds.md"), "Beans along the fence.");
      let minutes = 0;
      const catchUps: [string, () => Promise<unknown>][] = [
        ["garden", async () => await command("thread_prompt_refresh", { name: "garden" })],
        ["roof", async () => { minutes += 120; at(minutes); await Promise.resolve(); }],
      ];
      for (const [thread, catchUp] of catchUps) {
        const project = `${thread}-house`;
        await command("create_project", { name: project });
        await command("create_thread", { name: thread });
        const next = async (): Promise<string> => {
          await say("what goes in first?", thread);
          return systemToText(script.replies.at(-1)?.system);
        };
        let before = await next();
        const changes: [change: () => Promise<unknown>, shows: string][] = [
          [async () => await command("thread_project", { name: thread, project }), `This thread belongs to project "${project}".`],
          [async () => await command("edit_project", { id: project, instructions: "One bed at a time." }), "One bed at a time."],
          [async () => await command("edit_project", { id: project, files: ["beds.md"] }), "## beds.md\n\nBeans along the fence."],
        ];
        for (const [change, shows] of changes) {
          expect(await change()).toMatchObject({ type: "command_output" });
          expect([await next() === before, before.includes(shows)], `${thread}, before it catches up: ${shows}`).toEqual([true, false]);
          await catchUp();
          before = await next();
          expect(before.includes(shows), `${thread}, once it has: ${shows}`).toBe(true);
        }
      }
    });
  });

  test("refreshing the prompt of the thread the keepalive is warming rebuilds that thread's cached request, and of any other thread leaves it alone", async () => {
    const refreshed: unknown[][] = [];
    const context = (warm: string | undefined) => ({
      character: "ada", runtime: { warmThread: () => warm, refreshCachedRequest: (...args: unknown[]) => { refreshed.push(args); } },
    }) as unknown as DispatchContext;

    await afterCommand("thread_prompt_refresh", { name: "story" }, {}, context("story"));
    await afterCommand("thread_prompt_refresh", { name: "side" }, {}, context("story"));
    await afterCommand("thread_prompt_refresh", {}, {}, context(undefined));
    await afterCommand("thread_prompt_refresh", "story", {}, context("story"));

    expect(refreshed).toEqual([["ada", "prompt_reload", "story"]]);
  });

  test("so does changing its handover, and no other change to a segment does", async () => {
    const refreshed: unknown[][] = [];
    const changed = async (data: unknown) => await afterCommand("segments", {}, data, {
      character: "ada", runtime: { warmThread: () => "story", refreshCachedRequest: (...args: unknown[]) => { refreshed.push(args); } },
    } as unknown as DispatchContext);
    await changed({ character: "ada", thread: "story", action: "handover", index: 0, handover: "x" });
    await changed({ character: "ada", thread: "side", action: "handover", index: 0, handover: "x" });
    await changed({ character: "ada", thread: "story", action: "label" });
    await changed({ character: "ada", thread: "story", action: "note" });
    await changed({ action: "handover" });
    await changed(undefined);
    expect(refreshed).toEqual([["ada", "handover_edit", "story"]]);
  });
});
