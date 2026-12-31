import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { chatLogsPath } from "../src/config/dirs.ts";
import { join } from "node:path";

import { CharacterRegistry } from "../src/characters.ts";
import { createProject, editProject, type ProjectsContext } from "../src/commands/projects.ts";
import { characterDataDir } from "../src/config/dirs.ts";
import { ConfigDuration } from "../src/config/duration.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog, type ResolvedModel } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { forkThread } from "../src/engine/fork.ts";
import { serializeMessages } from "../src/engine/message_store.ts";
import { assemblePrompt } from "../src/engine/prompt.ts";
import { NO_PRIOR_CONTEXT } from "../src/engine/segments.ts";
import { projectFiles, readProjects, withNewProject, writeProjects } from "../src/engine/projects.ts";
import { createThread } from "../src/engine/threads.ts";
import type { Message } from "../src/engine/types.ts";
import { buildChatShapeRequestFromDisk, loadThreadSystem, previewThreadPrompt } from "../src/handler/context.ts";
import { selfActions } from "../src/handler/self_actions.ts";
import { buildGenerationRequest } from "../src/handler/setup.ts";
import { buildToolContext } from "../src/handler/tool_context.ts";
import { systemToText } from "../src/llm/types.ts";
import { applyDeferredEdits } from "../src/memory/deferred_edits.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { CharacterWorkspace, characterWorkspace } from "../src/tools/character_workspace.ts";
import { exactLength } from "../src/tools/pinned_command.ts";
import { selfLauncherDir } from "../src/tools/self_desk.ts";
import { selfCommand } from "./support/self.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { sizedImage } from "./support/sized_image.ts";
import { testTmp } from "./support/tmp.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";
import { Texts } from "../src/texts/texts.ts";
import { conversationOf, writeConversation } from "../src/storage/conversations.ts";

const NOW = "2026-11-21T10:00:00Z";

const messages: Message[] = [{
  msg_id: "u1",
  role: "user",
  content: "where were we?",
  images: [],
  content_blocks: [{ type: "text", text: "where were we?" }],
  timestamp: NOW,
}];

const resolved = {
  name: "fixture",
  qualifiedName: "chat.fixture",
  category: "chat",
  providerKey: "anthropic",
  sdk: "anthropic",
  modelId: "claude-fixture",
  apiKeyEnv: "SHORE_THREAD_PINS_KEY",
  maxContextTokens: 200_000,
  maxOutputTokens: 4096,
} as unknown as ResolvedModel;

async function setup(options: { files?: Record<string, string>; tools?: string[]; checkLimitMs?: number } = {}) {
  const root = testTmp(`thread-pins-${crypto.randomUUID()}`);
  const dirs = { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "run") };
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
  await mkdir(join(dirs.data, "frank"), { recursive: true });
  initializeDatabase(dirs.data);
  const app = promptedAppConfig();
  app.chat.display_name = "Sam";
  app.tools.enabled = options.tools ?? [];
  if (options.checkLimitMs !== undefined) app.wakes.check_time_limit = ConfigDuration.fromMillis(options.checkLimitMs);
  const config: LoadedConfig = { app, models: emptyCatalog(), providers: ProviderRegistry.empty(), dirs, rawTable: undefined };
  const workspace = characterWorkspace(config, "frank").dir;
  for (const [path, content] of Object.entries({ "SOUL.md": "Frank", ...options.files })) {
    await mkdir(join(workspace, path, ".."), { recursive: true });
    await writeFile(join(workspace, path), content);
  }
  const system = async (thread = "story"): Promise<string> => systemToText((await buildGenerationRequest({
    engine: { thread, messages: () => messages, messagesThroughLastUserTurn: () => messages, priorContext: () => NO_PRIOR_CONTEXT },
    dataDir: dirs.data,
    charName: "frank",
    config,
    resolved,
    regen: false,
    mcpRegistry: { toolDefsFiltered: () => [] },
  })).request.system);
  const talking = (thread = "story") => { writeConversation(conversationOf(dirs.data, "frank", thread), serializeMessages(messages)); };
  const refresh = async (thread = "story") => { await applyDeferredEdits(characterDataDir(dirs.data, "frank"), characterWorkspace(config, "frank"), thread); };
  return { config, dirs, workspace, system, talking, refresh };
}

async function story(data: string, files: string[], instructions?: string): Promise<void> {
  writeProjects(data, "frank", withNewProject(readProjects(data, "frank"), { name: "Story", instructions, files, by: "user" }, NOW).index);
  await createThread(data, "frank", "story", NOW, { project: "story" });
}

const HEADER = "This thread belongs to project \"Story\".\n\nThe project's files and command output follow. Later changes reach you after a long pause, or when this thread is compacted.";

describe("a command in a project's files", () => {
  test("runs in the workspace as the thread's prompt is made, and what it printed is shown under the command, after the files before it", async () => {
    const { dirs, system } = await setup({ files: { "notes/plan.md": "Chapter three next." } });
    await story(dirs.data, ["notes/plan.md", "!cat notes/plan.md | tr a-z A-Z; echo done >&2"]);

    expect(await system()).toContain(`${HEADER}\n\n## notes/plan.md\n\nChapter three next.\n\n## $ cat notes/plan.md | tr a-z A-Z; echo done >&2\n\nCHAPTER THREE NEXT.\ndone`);
  });

  test("can read the character's chat logs", async () => {
    const { config, dirs, system } = await setup();
    await story(dirs.data, ["!echo \"$SHORE_CHAT_LOGS\""]);
    expect(await system()).toContain(`## $ echo "$SHORE_CHAT_LOGS"\n\n${chatLogsPath(config.dirs.cache, "frank")}`);
  });

  test("has no turn of the character's to act for, so shore self fails in it", async () => {
    const { config, dirs, system } = await setup();
    const command = `'${selfLauncherDir(config.dirs.cache)}/shore' self project list`;
    await story(dirs.data, [`!${command}`]);
    expect(await system()).toContain(`## $ ${command}\n\nerror: shore self can only be run inside a character command shell (SHORE_TURN is not set)\n\n(Exited with status 1.)`);
  });

  test("runs for a thread with nothing in it yet, but not just to measure its prompt", async () => {
    const { config, dirs, workspace } = await setup();
    await story(dirs.data, ["!echo run | tee -a runs.log", "notes.md"]);
    await writeFile(join(workspace, "notes.md"), "Chapter three next.");
    const place = { character: "frank", characterDataDir: characterDataDir(dirs.data, "frank"), config, resolved, thread: "story" };
    const measured = (await loadThreadSystem(place)).find((block) => block.label === "project")?.content;
    expect([measured, existsSync(join(workspace, "runs.log"))]).toEqual([`${HEADER}\n\n## $ echo run | tee -a runs.log\n\n(Command has not run yet.)\n\n## notes.md\n\nChapter three next.`, false]);
    const { request } = await buildChatShapeRequestFromDisk("frank", place.characterDataDir, config, resolved, [], NO_PRIOR_CONTEXT, { thread: "story", env: { SHORE_THREAD_PINS_KEY: "key" } });
    expect(systemToText(request.system)).toContain("## $ echo run | tee -a runs.log\n\nrun\n\n");
  });

  test("keeps what it printed until the thread's prompt is refreshed, and then runs again", async () => {
    const { dirs, system, talking, refresh } = await setup();
    await story(dirs.data, ["!echo run >> runs.log; wc -l < runs.log"]);
    talking();

    const first = await system();
    expect(first).toContain("## $ echo run >> runs.log; wc -l < runs.log\n\n1");
    expect(await system()).toBe(first);

    await refresh();
    expect(await system()).toContain("## $ echo run >> runs.log; wc -l < runs.log\n\n2");
  });

  test("says how it ended when it fails, is killed, prints nothing, or runs past the time limit", async () => {
    const { dirs, system } = await setup({ checkLimitMs: 1000 });
    await story(dirs.data, ["!echo half; exit 3", "!true", "!kill -9 $$", "!sleep 5"]);

    const shown = await system();
    expect(shown).toContain("## $ echo half; exit 3\n\nhalf\n\n(Exited with status 3.)");
    expect(shown).toContain("## $ true\n\n(No output.)");
    expect(shown).toContain("## $ kill -9 $$\n\n(Killed before completion.)");
    expect(shown).toContain("## $ sleep 5\n\n(Timed out after 1 second.)");
  });

  test("a time limit is said in the largest unit it is a whole number of, or in minutes, and in seconds under a minute", () => {
    const said = [1_500, 30_000, 59_999, 60_000, 90_000, 150_000, 3_600_000, 5_400_000, 7_200_000].map((ms) => exactLength(new Texts(), ms));
    expect(said).toEqual(["1 second", "30 seconds", "59 seconds", "1 minute", "1 minute", "2 minutes", "1 hour", "90 minutes", "2 hours"]);
  });

  test("runs alongside the project's other files, so one waiting on another doesn't sit out the time limit", async () => {
    const { dirs, system } = await setup({ checkLimitMs: 5000 });
    await story(dirs.data, ["!until [ -e ready ]; do sleep 0.05; done; echo saw it", "!touch ready; echo made it"]);

    const shown = await system();
    expect(shown).toContain("## $ until [ -e ready ]; do sleep 0.05; done; echo saw it\n\nsaw it");
    expect(shown).toContain("## $ touch ready; echo made it\n\nmade it");
  });

  describe("that can't be started", () => {
    afterEach(() => { spyOn(CharacterWorkspace.prototype, "run").mockRestore(); });

    test("says why", async () => {
      const { dirs, system } = await setup();
      await story(dirs.data, ["!date"]);
      spyOn(CharacterWorkspace.prototype, "run").mockRejectedValue(new Error("no shell on this host"));

      expect(await system()).toContain("## $ date\n\n(Failed to run: no shell on this host.)");
    });
  });

  test("printing more than a file holds is cut, and files past the thread's total are cut or left out, without pointing at a file to read", async () => {
    const { dirs, system } = await setup();
    const printing = (bytes: number, letter: string) => `!head -c ${String(bytes)} /dev/zero | tr '\\0' ${letter}`;
    await story(dirs.data, [printing(40 * 1024, "a"), printing(30 * 1024, "b"), printing(30 * 1024, "c"), printing(30 * 1024, "d"), printing(30 * 1024, "e"), printing(10, "f")]);

    const first = `${"a".repeat(32 * 1024)}\n\n[Truncated at 32 KB of 40 KB.]`;
    const room = 128 * 1024 - first.length - 3 * 30 * 1024;
    const shown = await system();
    expect(shown).toContain(`## ${printing(40 * 1024, "a").replace("!", "$ ")}\n\n${first}\n\n## `);
    expect(shown).toContain(`## ${printing(30 * 1024, "e").replace("!", "$ ")}\n\n${"e".repeat(room)}\n\n[Truncated: project files limit is 128 KB total.]`);
    expect(shown).toContain(`## ${printing(10, "f").replace("!", "$ ")}\n\n[Omitted: project files limit is 128 KB total.]`);
  });

  test("printing exactly as much as a file holds is shown whole, and files that exactly fill the thread's total are all shown whole", async () => {
    const { dirs, system } = await setup();
    const full = (letter: string) => `!head -c 32768 /dev/zero | tr '\\0' ${letter}`;
    await story(dirs.data, [full("w"), full("x"), full("y"), full("z")]);

    const shown = await system();
    for (const letter of ["w", "x", "y"]) expect(shown).toContain(`$ ${full(letter).slice(1)}\n\n${letter.repeat(32 * 1024)}\n\n## `);
    expect(shown).toEndWith(`## $ ${full("z").slice(1)}\n\n${"z".repeat(32 * 1024)}`);
  });

  test("that hasn't run yet says so rather than calling itself a missing file", () => {
    const { system } = assemblePrompt({
      texts: new Texts(),
      thread: {
        overview: { written: NOW, here: { id: "story", project: { id: "story", name: "Story", files: ["!date", "notes.md"] } }, pinned: [], projects: [], threads: [], more_threads: 0, reminders: [], more_reminders: 0 },
        pins: [{ pin: "!date", content: undefined }, { pin: "notes.md", content: undefined }],
      },
      character_name: "frank",
      display_name: "Sam",
      sections: [{ shore: "project" }],
      has_prior_context: false,
      messages,
      max_context_tokens: 40_000,
      max_output_tokens: 1_000,
      user_timestamp_mode: "never",
    }, "UTC");

    expect(system.find((block) => block.label === "project")?.content).toBe(`${HEADER}\n\n## $ date\n\n(Command has not run yet.)\n\n## notes.md\n\n(Empty or missing from workspace.)`);
  });
});

describe("a project's files", () => {
  test("a file gone from the workspace when the prompt is refreshed is shown as missing, and a thread in no project shows none at all", async () => {
    const { dirs, workspace, system, talking, refresh } = await setup({ files: { "notes/plan.md": "Chapter three next." } });
    await story(dirs.data, ["notes/plan.md"]);
    await createThread(dirs.data, "frank", "bare", NOW);
    talking();
    expect(await system()).toContain("## notes/plan.md\n\nChapter three next.");

    await Bun.file(join(workspace, "notes", "plan.md")).delete();
    await refresh();
    expect(await system()).toContain("## notes/plan.md\n\n(Empty or missing from workspace.)");
    expect(await system("bare")).not.toContain(HEADER);
  });
});

describe("a forked thread's prompt", () => {
  test("is in the source's project, with its files as the source last showed them, a missing file included, until the fork's own prompt is refreshed", async () => {
    const { dirs, workspace, system, talking, refresh } = await setup({ files: { "notes/plan.md": "Chapter three next." } });
    await story(dirs.data, ["notes/plan.md", "notes/cast.md", "!echo run >> runs.log; wc -l < runs.log"], "Writing the novel together.");
    talking();
    const source = await system();
    expect(source).toContain("## notes/plan.md\n\nChapter three next.");
    expect(source).toContain("## notes/cast.md\n\n(Empty or missing from workspace.)");
    expect(source).toContain("## $ echo run >> runs.log; wc -l < runs.log\n\n1");

    await writeFile(join(workspace, "notes", "plan.md"), "Chapter four next.");
    await forkThread(dirs.data, "frank", "story", "branch", { now: () => NOW });
    const branch = await system("branch");
    expect(branch).toContain("This thread belongs to project \"Story\".\n\nWriting the novel together.");
    expect(branch.slice(branch.indexOf(HEADER))).toBe(source.slice(source.indexOf(HEADER)));

    await refresh("branch");
    const refreshed = await system("branch");
    expect(refreshed).toContain("## notes/plan.md\n\nChapter four next.");
    expect(refreshed).toContain("## $ echo run >> runs.log; wc -l < runs.log\n\n2");
    expect(await system()).toContain("## notes/plan.md\n\nChapter three next.");
  });
});

describe("a project's files at their limits", () => {
  test("one of exactly 32 KB can be added and is shown whole, and four that come to exactly 128 KB can be added together", async () => {
    const full = (letter: string) => letter.repeat(32 * 1024);
    const { config, dirs, system, talking } = await setup({ files: { "a.md": full("a"), "b.md": full("b"), "c.md": full("c"), "d.md": full("d") } });
    const registry = await CharacterRegistry.create(config.dirs.config, config.dirs.data, config);
    await story(dirs.data, await registry.resolveProjectFiles("frank", ["a.md", "b.md", "c.md", "d.md"], false));
    talking();

    const shown = await system();
    for (const letter of ["a", "b", "c"]) expect(shown).toContain(`## ${letter}.md\n\n${full(letter)}\n\n## `);
    expect(shown).toEndWith(`## d.md\n\n${full("d")}`);
  });

  test("ones that come to more than 128 KB together are refused with the limit, and the project keeps the files it had", async () => {
    const full = "a".repeat(32 * 1024);
    const { config, dirs } = await setup({ files: { "a.md": full, "b.md": full, "c.md": full, "d.md": full, "e.md": "e" } });
    const registry = await CharacterRegistry.create(config.dirs.config, config.dirs.data, config);
    await story(dirs.data, ["a.md"]);
    const user: ProjectsContext = { data: dirs.data, character: "frank", resolveFiles: async (files) => await registry.resolveProjectFiles("frank", files, false), threads: { listed: () => registry.listThreads("frank"), archive: async () => [], unarchive: async () => [] }, now: () => Date.parse(NOW) };
    expect(await outcomeOf(editProject(user, { id: "story", files: ["a.md", "b.md", "c.md", "d.md", "e.md"] }))).toThrow("total size is 129 KB (max 128 KB for all project files)");
    expect(readProjects(dirs.data, "frank").projects[0]?.files).toEqual(["a.md"]);
  });

  test("ones that have grown past 128 KB together are shown up to it, and the character is told which file to read for the rest and which was left out", async () => {
    const grown = (letter: string) => letter.repeat(30 * 1024);
    const { dirs, system } = await setup({ files: { "a.md": grown("a"), "b.md": grown("b"), "c.md": grown("c"), "d.md": grown("d"), "e.md": grown("e"), "f.md": "f" } });
    await story(dirs.data, ["a.md", "b.md", "c.md", "d.md", "e.md", "f.md"]);

    const shown = await system();
    for (const letter of ["a", "b", "c", "d"]) expect(shown).toContain(`## ${letter}.md\n\n${grown(letter)}\n\n## `);
    expect(shown).toContain(`## e.md\n\n${"e".repeat(8 * 1024)}\n\n[Truncated: project files limit is 128 KB total; use \`read\` on e.md for the rest.]\n\n## f.md\n\n[Omitted: project files limit is 128 KB total; use \`read\` on f.md to view it.]`);
  });

  test("setting them stops when the request is cancelled, rather than reporting the files it couldn't look for", async () => {
    const { config } = await setup();
    const registry = await CharacterRegistry.create(config.dirs.config, config.dirs.data, config);
    const cancelled = new AbortController();
    cancelled.abort();

    expect(await rejectionOf(registry.resolveProjectFiles("frank", ["notes/missing.md"], false, [], cancelled.signal))).toBe(cancelled.signal.reason);
  });
});

describe("a file that can't be in a project", () => {
  test("is refused with what is wrong with it, and one byte over 32 KB is too many", async () => {
    const { config, workspace } = await setup({ files: { "notes/plan.md": "Chapter three next.", "big.md": "b".repeat(32 * 1024 + 1), "nul.md": "a\0b", "drawn.png": "not really a picture" } });
    await writeFile(join(workspace, "lamp.md"), await sizedImage(4, 4));
    await writeFile(join(workspace, "latin.md"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    const registry = await CharacterRegistry.create(config.dirs.config, config.dirs.data, config);
    const refused = async (file: string): Promise<string> => String(await rejectionOf(registry.resolveProjectFiles("frank", [file], false))).split("\n- ").slice(1).join("\n- ");
    expect(await refused("gone.md")).toStartWith("gone.md");
    expect(await refused("notes")).toBe("notes is a directory");
    expect(await refused("lamp.md")).toBe("lamp.md is an image; project files must be text");
    expect(await refused("drawn.png")).toBe("drawn.png is an image; project files must be text");
    expect(await refused("latin.md")).toBe("latin.md is not valid UTF-8; project files must be text");
    expect(await refused("nul.md")).toBe("nul.md is not valid UTF-8; project files must be text");
    expect(await refused("big.md")).toBe("big.md is 33 KB (max 32 KB per project file)");
    expect(await refused("SOUL.md")).toBe("SOUL.md is already in the system prompt");
    expect(await registry.resolveProjectFiles("frank", ["notes/plan.md"], false)).toEqual(["notes/plan.md"]);
  });
});

describe("the user's project commands", () => {
  async function commands(): Promise<ProjectsContext & { registry: CharacterRegistry }> {
    const { config } = await setup({ files: { "notes.md": "Notes." } });
    const registry = await CharacterRegistry.create(config.dirs.config, config.dirs.data, config);
    return { registry, data: config.dirs.data, character: "frank", resolveFiles: async (files) => await registry.resolveProjectFiles("frank", files, false), threads: { listed: () => registry.listThreads("frank"), archive: async (project) => await registry.archiveProjectThreads("frank", [project]), unarchive: async (project, archived) => await registry.unarchiveProjectThreads("frank", project, archived) }, now: () => Date.parse(NOW) };
  }

  test("make a project with its files, set them, clear them when given none, and say when the project doesn't exist", async () => {
    const user = await commands();
    const made = await createProject(user, { name: "Lamp", files: [" notes.md ", "!date"] });
    expect(made.projects).toMatchObject([{ id: "lamp", name: "Lamp", files: ["notes.md", "!date"] }]);

    expect((await editProject(user, { id: "lamp", files: ["!date"] })).projects[0]?.files).toEqual(["!date"]);
    expect((await editProject(user, { id: "lamp", files: [] })).projects[0]?.files).toEqual([]);
    expect(await outcomeOf(editProject(user, { id: "nowhere", files: [] }))).toThrow('Project not found: "nowhere".');
    await editProject(user, { id: "lamp", archived: true });
    expect(await outcomeOf(editProject(user, { id: "lamp", name: "Torch" }))).toThrow('"Lamp" is archived. Unarchive it before editing.');
    expect((await editProject(user, { id: "lamp", archived: false, name: "Torch" })).projects[0]).toMatchObject({ name: "Torch" });
  });

  test("refuse files that can't be loaded, and change nothing", async () => {
    const user = await commands();
    await createProject(user, { name: "Lamp" });
    expect(await outcomeOf(editProject(user, { id: "lamp", files: ["../secret.md", "!date", "./!odd.md", "notes.md"] })))
      .toThrow('unchanged: failed to load files:\n- "../secret.md" is outside the workspace\n- !odd.md starts with !, which is reserved for commands');
    expect((await editProject(user, { id: "lamp" })).projects[0]?.files).toEqual([]);
  });
});

describe("a thread's prompt snapshot", () => {
  test("taken by a refresh before the thread's prompt was first made counts, so a prompt file changed after it is reported as waiting", async () => {
    const { config, dirs, workspace, talking, refresh } = await setup();
    await createThread(dirs.data, "frank", "story", NOW);
    talking();
    await refresh();
    await writeFile(join(workspace, "SOUL.md"), "Frank, changed.");

    const preview = await previewThreadPrompt({ character: "frank", characterDataDir: characterDataDir(dirs.data, "frank"), config, resolved, thread: "story", refreshing: false });
    expect(preview.editedFiles).toEqual(["SOUL.md"]);
  });
});

describe("setting a project's files", () => {
  test("a ! with nothing after it, a command over more than one line, or a file named with a leading ! is refused", () => {
    expect(() => projectFiles(["!  "])).toThrow("empty command after !");
    expect(() => projectFiles(["!echo one\necho two"])).toThrow('command "!echo one\\necho two" must be a single line');
    expect(() => projectFiles(["./!odd.md"])).toThrow("!odd.md starts with !, which is reserved for commands");
  });

  test("a command is stored without the space after its !, a repeat counts once, and commands count toward the 20", () => {
    expect(projectFiles(["! git log", "!git log", "notes.md"])).toEqual(["!git log", "notes.md"]);
    const many = Array.from({ length: 21 }, (_, at) => `!echo ${String(at)}`);
    expect(projectFiles(many.slice(1))).toHaveLength(20);
    expect(() => projectFiles(many)).toThrow("project can have at most 20 files");
  });

  test("commands keep their places among files whose links are resolved", async () => {
    const { config } = await setup({ files: { "stories/lighthouse.md": "Mara keeps the light.", "world/INDEX.md": "The coast." } });
    const registry = await CharacterRegistry.create(config.dirs.config, config.dirs.data, config);

    expect(await registry.resolveProjectFiles("frank", ["!date", "[[lighthouse]]", "!uptime", "[[world/]]"], false)).toEqual(["!date", "stories/lighthouse.md", "!uptime", "world/INDEX.md"]);
  });

  test("a character without the bash tool can't add a command, but keeps the ones the user added", async () => {
    const { config, dirs } = await setup({ files: { "notes.md": "Notes." }, tools: ["read"] });
    const registry = await CharacterRegistry.create(config.dirs.config, config.dirs.data, config);
    const self = async (input: Record<string, unknown>): Promise<string> =>
      await selfCommand("project", input, await buildToolContext(config, dirs.data, "frank", { self: (character, from) => selfActions({ registry, dataDir: dirs.data }, character, from) }));
    await story(dirs.data, ["!date"]);

    expect(await self({ action: "edit", project: "Story", add: ["notes.md"] })).toContain("!date, notes.md");
    expect(await outcomeOf(self({ action: "edit", project: "Story", add: ["!uptime"] }))).toThrow("unchanged: project commands require bash (!uptime)");
    expect(await outcomeOf(self({ action: "new", name: "More", files: ["!uptime"] }))).toThrow("project commands require bash (!uptime)");
    expect(readProjects(dirs.data, "frank").projects.map((project) => [project.id, project.files])).toEqual([["story", ["!date", "notes.md"]]]);
  });

  test("a character with the bash tool can add a command", async () => {
    const { config, dirs } = await setup({ tools: ["bash"] });
    const registry = await CharacterRegistry.create(config.dirs.config, config.dirs.data, config);
    await selfActions({ registry, dataDir: dirs.data }, "frank", "main").newProject({ name: "Story", files: ["!date", "!uptime"] });
    expect(readProjects(dirs.data, "frank").projects[0]?.files).toEqual(["!date", "!uptime"]);
  });
});
