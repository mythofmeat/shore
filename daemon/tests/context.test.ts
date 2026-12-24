import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { AppConfig, PromptPart } from "../src/config/app.ts";
import { characterDataDir } from "../src/config/dirs.ts";
import { findEffectiveModel } from "../src/config/effective_catalog.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog, type ResolvedModel } from "../src/config/models.ts";
import { configView } from "../src/config/preferences.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { formatWallClock } from "../src/engine/wall_clock.ts";
import { Texts } from "../src/texts/texts.ts";
import { NO_PRIOR_CONTEXT } from "../src/engine/segments.ts";
import type { Message } from "../src/engine/types.ts";
import { buildChatShapeRequestFromDisk } from "../src/handler/context.ts";
import { hostZone } from "../src/ledger/zoned.ts";
import { KEPT_PROMPTS, readPromptSnapshot } from "../src/memory/deferred_edits.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { ConfigDuration } from "../src/config/duration.ts";
import { outcomeOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { required } from "../src/util/required.ts";
import { promptedAppConfig } from "./support/prompt_list.ts";

const KEY_ENV = "SHORE_CONTEXT_TEST_KEY";
const AT = Date.UTC(2026, 9, 30, 12);

function said(text: string): Message {
  return { msg_id: "m_1", role: "user", content: text, images: [], content_blocks: [{ type: "text", text }], alternatives: [], timestamp: new Date(AT).toISOString() };
}

interface World {
  configDir: string;
  workspace: string;
  sent: (messages: Message[], options?: { activeConversation?: boolean; timeZone?: string }) => Promise<string>;
  system: () => Promise<string[]>;
  request: (messages: Message[]) => Promise<SidecarRequest>;
}

async function world(prompt?: PromptPart[], tune: (app: AppConfig, model: Record<string, unknown>) => void = () => {}, providers = ProviderRegistry.empty()): Promise<World> {
  const root = await mkdtemp(testTmp("shore-context-"));
  const app = promptedAppConfig();
  if (prompt !== undefined) app.prompt = prompt;
  app.chat.model = "fixture";
  app.chat.user_timestamps = "always";
  app.chat.display_name = "eve";
  app.tools.enabled = [];
  const models = emptyCatalog();
  const model: Record<string, unknown> = {
    name: "fixture", qualifiedName: "chat.fixture", category: "chat", providerKey: "anthropic",
    sdk: "anthropic", modelId: "claude-fixture", apiKeyEnv: KEY_ENV, maxContextTokens: 200_000, maxOutputTokens: 4096,
  };
  tune(app, model);
  models.chat.set("chat.fixture", model as unknown as ResolvedModel);
  const config: LoadedConfig = {
    app, models, providers, rawTable: undefined,
    dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "runtime") },
  };
  const resolved = findEffectiveModel(configView(config), config.dirs.cache, "fixture", true);
  const built = async (messages: Message[], options = {}) => (await buildChatShapeRequestFromDisk(
    "ada", characterDataDir(config.dirs.data, "ada"), config, resolved, messages, NO_PRIOR_CONTEXT, { ...options, env: { [KEY_ENV]: "key" } },
  )).request;
  return {
    configDir: config.dirs.config,
    workspace: join(config.dirs.config, "characters", "ada", "workspace"),
    sent: async (messages, options = {}) => JSON.stringify(await built(messages, options)),
    system: async () => ((await built([said("hello")])).system ?? []).map((block) => block.text),
    request: async (messages) => await built(messages),
  };
}

test("a conversation under way keeps the workspace files it started with, and one with nothing in it yet starts from them as they are now", async () => {
  const { workspace, sent } = await world();
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "SOUL.md"), "Ada, first draft.");
  const hello = said("hello");
  expect(await sent([hello])).toContain("Ada, first draft.");

  await writeFile(join(workspace, "SOUL.md"), "Ada, second draft.");
  expect(await sent([hello])).toContain("Ada, first draft.");
  expect(await sent([], { activeConversation: true })).toContain("Ada, first draft.");
  expect(await sent([])).toContain("Ada, second draft.");
  expect(await sent([hello])).toContain("Ada, second draft.");

  await writeFile(join(workspace, "SOUL.md"), "Ada, third draft.");
  expect(await sent([hello], { activeConversation: false })).toContain("Ada, third draft.");
});

test("a thread on a Claude model with nothing in it yet has no prompt kept for it", async () => {
  const { configDir, workspace, sent } = await world(undefined, (_app, model) => { model["modelId"] = "claude-opus-5-5"; });
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "SOUL.md"), "Ada.");
  const names = () => [...readPromptSnapshot(join(configDir, "..", "data", "ada")).keys()].filter((name) => name.startsWith(KEPT_PROMPTS));
  await sent([], { activeConversation: false });
  expect(names()).toEqual([]);
  await sent([said("hello")]);
  expect(names()).toEqual([`${KEPT_PROMPTS}anthropic`]);
});

test("the system prompt is the listed parts in the listed order: config files as templates, and workspace files under any name as written", async () => {
  const { configDir, workspace, system } = await world([
    { workspace: "notes/MAP.md" },
    { file: "prompts/opening.md" },
    { workspace: "SOUL.md" },
    { file: "prompts/closing.md" },
    { workspace: "absent.md" },
  ]);
  await mkdir(join(configDir, "prompts"), { recursive: true });
  await writeFile(join(configDir, "prompts", "opening.md"), "You are {{char}}, with {{user}}.");
  await writeFile(join(configDir, "prompts", "closing.md"), "That is all.");
  await mkdir(join(workspace, "notes"), { recursive: true });
  await writeFile(join(workspace, "notes", "MAP.md"), "- {{char}}'s places");
  await writeFile(join(workspace, "SOUL.md"), "Ada.");

  expect(await system()).toEqual(["- {{char}}'s places", "You are ada, with eve.", "Ada.", "That is all."]);
  expect((await readdir(workspace)).sort()).toEqual(["SOUL.md", "notes"]);
});

test("a listed config file that can't be read stops the request and names the path", async () => {
  const { configDir, system } = await world([{ file: "prompts/gone.md" }]);
  expect(await outcomeOf(system())).toThrow(`prompt file "prompts/gone.md" could not be read at ${join(configDir, "prompts", "gone.md")}`);
});

test("a config with no prompt list stops the request rather than sending no system prompt", async () => {
  const { system } = await world([]);
  expect(await outcomeOf(system())).toThrow("the config has no [[prompt]] list");
});

test("a part with a model pattern is sent only to models whose provider:model_id it matches somewhere, or that of the model a shorthand stands for, and its file is not read for the others", async () => {
  const parts: PromptPart[] = [
    { file: "prompts/opus.md", model: "claude-opus-5" },
    { file: "prompts/gemini.md", model: "gemini-4" },
    { file: "prompts/agy.md", model: "^agy:" },
    { file: "prompts/gone.md", model: "^nobody:" },
    { workspace: "SOUL.md", model: "carbon$" },
    { file: "prompts/all.md" },
  ];
  const as = async (qualifiedName: string, upstreamModelId?: string): Promise<string[]> => {
    const { configDir, workspace, system } = await world(parts, (_, model) => {
      model["qualifiedName"] = qualifiedName;
      model["providerKey"] = qualifiedName.split(":")[0];
      if (upstreamModelId !== undefined) model["upstreamModelId"] = upstreamModelId;
    });
    await mkdir(join(configDir, "prompts"), { recursive: true });
    await mkdir(workspace, { recursive: true });
    for (const name of ["opus", "gemini", "agy", "all"]) await writeFile(join(configDir, "prompts", `${name}.md`), `${name} for {{char}}`);
    await writeFile(join(workspace, "SOUL.md"), "soul");
    return await system();
  };
  expect(await as("claude_agent:claude-opus-5-5[1m]")).toEqual(["opus for ada", "all for ada"]);
  expect(await as("anthropic:claude-opus-5-2")).toEqual(["opus for ada", "all for ada"]);
  expect(await as("agy:gemini-4-neon")).toEqual(["gemini for ada", "agy for ada", "all for ada"]);
  expect(await as("gemini:gemini-4-carbon")).toEqual(["gemini for ada", "soul", "all for ada"]);
  expect(await as("anthropic:claude-fable-5-2")).toEqual(["all for ada"]);
  expect(await as("claude_agent:opus", "claude-opus-5-5")).toEqual(["opus for ada", "all for ada"]);
  expect(await as("agy:opus", "claude-opus-5-5")).toEqual(["opus for ada", "agy for ada", "all for ada"]);
});

test("the times on the user's messages are given in the zone asked for", async () => {
  const { sent } = await world();
  const zone = hostZone() === "Pacific/Chatham" ? "Asia/Kolkata" : "Pacific/Chatham";
  const shown = await sent([said("hello")], { timeZone: zone });
  expect(shown).toContain(formatWallClock(new Texts(), AT, zone));
  expect(shown).not.toContain(formatWallClock(new Texts(), AT, hostZone()));
});

for (const [sdk, providerKey] of [["claude_agent", "claude-code"], ["agy", "agy"]] as const) {
  const harness = (tune: (app: AppConfig, model: Record<string, unknown>) => void, providers?: ProviderRegistry) => world(undefined, (app, model) => {
    model["sdk"] = sdk;
    model["providerKey"] = providerKey;
    tune(app, model);
  }, providers);

  test(`under ${sdk}, a harness, the system prompt ends with what the shell offers when bash is on, and bash carries its limits for the harness's own tool`, async () => {
    const shell = required(new Texts().render("shell", { user: "eve", char: "ada" }));
    const agent = await harness((app) => {
      app.tools.enabled = ["bash", "read"];
      app.tools.max_result_chars = 9000;
      app.tools.per_tool.set("bash", { max_result_chars: undefined, timeout: ConfigDuration.fromSecs(90) });
    });
    const request = await agent.request([said("hello")]);
    expect(request.system?.at(-1)).toEqual({ label: "shell", text: shell });
    expect(request.tools?.map((tool) => [tool.name, tool.shell])).toEqual([["read", undefined], ["bash", { timeout_ms: 90_000, output_chars: 9000 }]]);

    const without = await harness((app) => { app.tools.enabled = ["read"]; });
    expect((await without.request([said("hello")])).system?.map((block) => block.label)).not.toContain("shell");
  });

  test(`under ${sdk}, bash with no output limit carries none, and the smallest one is kept`, async () => {
    const limitOf = async (chars: number): Promise<unknown> => {
      const agent = await harness((app) => {
        app.tools.enabled = ["bash"];
        app.tools.max_result_chars = chars;
      });
      return (await agent.request([said("hello")])).tools?.find((tool) => tool.name === "bash")?.shell;
    };
    expect(await limitOf(0)).toStrictEqual({ timeout_ms: 300_000 });
    expect(await limitOf(1)).toStrictEqual({ timeout_ms: 300_000, output_chars: 1 });
  });

  test(`under ${sdk}, a provider set to use Shore's bash gets it as Shore describes it, with the shell explained there and not in the system prompt, and read stays the harness's; another provider's setting changes nothing`, async () => {
    const shell = required(new Texts().render("shell", { user: "eve", char: "ada" }));
    const asked = async (section: Record<string, unknown>) => {
      const agent = await harness((app) => { app.tools.enabled = ["bash", "read"]; }, ProviderRegistry.fromSection(section));
      const { system, tools } = await agent.request([said("hello")]);
      return { labels: system?.map((block) => block.label), bash: tools?.find((tool) => tool.name === "bash"), read: tools?.find((tool) => tool.name === "read") };
    };
    const shores = await asked({ [providerKey]: { sdk, shore_bash: true } });
    expect(shores.labels).not.toContain("shell");
    expect([shores.bash?.shore_runs, shores.bash?.description.endsWith(shell)]).toEqual([true, true]);
    expect(shores.bash).not.toHaveProperty("shell");
    expect(shores.read).not.toHaveProperty("shore_runs");
    for (const section of [{ [providerKey]: { sdk, shore_bash: false } }, { [providerKey]: { sdk }, other: { sdk, shore_bash: true } }]) {
      const own = await asked(section);
      expect(own.labels).toContain("shell");
      expect(own.bash).not.toHaveProperty("shore_runs");
      expect(own.bash?.shell).toEqual({ timeout_ms: 300_000, output_chars: 50_000 });
    }
  });

  test(`under ${sdk}, a thread that keeps its prompt loses the shell's explanation when its provider turns to Shore's bash, and has it again, once, when it turns back`, async () => {
    const providers = ProviderRegistry.fromSection({ [providerKey]: { sdk } });
    const entry = required(providers.get(providerKey));
    const agent = await harness((app, model) => {
      app.tools.enabled = ["bash"];
      model["modelId"] = "claude-opus-5-5";
    }, providers);
    const labels = async (shoreBash: boolean) => {
      entry.shoreBash = shoreBash;
      return (await agent.request([said("hello")])).system?.map((block) => block.label).slice(-2);
    };
    const before = await labels(false);
    expect(before).toEqual(["shell", "text_before_tools"]);
    expect(await labels(false)).toEqual(before);
    expect(await labels(true)).not.toContain("shell");
    expect(await labels(false)).toEqual(before);

    entry.shoreBash = true;
    const begun = await harness((app, model) => {
      app.tools.enabled = ["bash"];
      model["modelId"] = "claude-opus-5-5";
    }, providers);
    expect((await begun.request([said("hello")])).system?.map((block) => block.label)).not.toContain("shell");
    entry.shoreBash = false;
    expect((await begun.request([said("hello")])).system?.map((block) => block.label).slice(-2)).toEqual(before);
  });
}

test("a provider that is no harness runs Shore's own bash, so its system prompt has no word of a harness's shell and its bash carries no limits for one", async () => {
  const elsewhere = await world(undefined, (app) => { app.tools.enabled = ["bash", "read"]; });
  const sent = await elsewhere.request([said("hello")]);
  expect(sent.system?.map((block) => block.label)).not.toContain("shell");
  expect(sent.tools?.find((tool) => tool.name === "bash")).not.toHaveProperty("shell");
  expect(sent.tools?.find((tool) => tool.name === "bash")).not.toHaveProperty("shore_runs");
});

test("a character with tools, on a model that only summarizes text written before a tool call, is told last of all to put what the user should read after its last one", async () => {
  const note = { label: "text_before_tools", text: required(new Texts().render("text_before_tools", { user: "eve" })) };
  const labels = async (modelId: string, enabled: string[], tune: (app: AppConfig, model: Record<string, unknown>) => void = () => {}) => {
    const { request } = await world(undefined, (app, model) => {
      model["modelId"] = modelId;
      app.tools.enabled = enabled;
      tune(app, model);
    });
    return (await request([said("hello")])).system ?? [];
  };
  expect(note.text).toContain("summarized or hidden from eve");
  expect((await labels("claude-fable-5-2", ["read"])).at(-1)).toEqual(note);
  const harness = await labels("claude-opus-5-5", ["bash"], (_, model) => { model["sdk"] = "claude_agent"; });
  expect(harness.slice(-2).map((block) => block.label)).toEqual(["shell", "text_before_tools"]);
  expect(harness.at(-1)).toEqual(note);

  expect(await labels("claude-opus-5", ["read"])).not.toContainEqual(note);
  expect(await labels("claude-fable-5-2", [])).not.toContainEqual(note);
  const off = await labels("claude-fable-5-2", ["read"], (app) => { app.texts = { text_before_tools: false }; });
  expect(off.map((block) => block.label)).not.toContain("text_before_tools");
});
