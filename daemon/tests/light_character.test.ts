import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CharacterRegistry } from "../src/characters.ts";
import { defaultAppConfig } from "../src/config/app.ts";
import { loadConfig, type LoadedConfig } from "../src/config/loader.ts";
import { emptyCatalog } from "../src/config/models.ts";
import { ProviderRegistry } from "../src/config/providers.ts";
import { runGeneration, withWorkspaceDir, type GenerateDeps } from "../src/llm/generate.ts";
import type { GenerateResponse, SidecarProvider, SidecarRequest } from "../src/llm/types.ts";
import { handleApplyPatch } from "../src/tools/apply_patch.ts";
import { handleBash } from "../src/tools/bash.ts";
import { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import { afterFirstChat } from "./support/chat_world.ts";
import { restoreTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { StandInWorkspace } from "./support/stand_in_workspace.ts";
import { eventsForResponse } from "./support/stream.ts";
import { testTmp } from "./support/tmp.ts";

const KEY_ENV = "SHORE_TEST_LIGHT_CHARACTER_KEY";

afterEach(() => {
  restoreTestEnv();
});

function replying(calls: SidecarRequest[]): SidecarProvider {
  const answer = async (request: SidecarRequest): Promise<GenerateResponse> => {
    calls.push(structuredClone(request));
    return {
      model: request.model,
      content: "The lamp is lit.",
      content_blocks: [{ type: "text", text: "The lamp is lit." }],
      finish_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 },
      timing: { total_ms: 1, time_to_first_token_ms: 1 },
    };
  };
  return { generate: answer, stream: async function* (request) { yield* eventsForResponse(await answer(request)); } };
}

function tree(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();
}

test("starting up writes nothing for a character nobody has talked to, and lists its home thread anyway", async () => {
  const root = testTmp(`light-start-${crypto.randomUUID()}`);
  const configDir = join(root, "config");
  const dataDir = join(root, "data");
  mkdirSync(join(configDir, "characters", "Ada"), { recursive: true });
  writeFileSync(join(configDir, "config.toml"), "\n");
  writeFileSync(join(configDir, "characters", "Ada", "prompt.md"), "Ada");
  const before = tree(configDir);
  const registry = await CharacterRegistry.create(configDir, dataDir, loadConfig(join(configDir, "config.toml"), { onWarn: () => {} }));
  expect(registry.availableCharacters()).toEqual(["Ada"]);
  expect(registry.listThreads("Ada").map((thread) => thread.id)).toEqual(["main"]);
  expect(registry.homeThread("Ada")).toBe("main");
  expect(tree(configDir)).toEqual(before);
  expect(existsSync(join(dataDir, "Ada"))).toBe(false);
});

test("a character that is only a prompt answers without ever getting a workspace", async () => {
  const calls: SidecarRequest[] = [];
  await afterFirstChat({
    name: "light-character", keyEnv: KEY_ENV, provider: replying(calls), tools: ["chat_logs", "threads", "send_message"], light: true,
  }, async ({ workspace, say }) => {
    await say("and again");
    expect(calls.filter((call) => call.context?.call_type === "message")).toHaveLength(2);
    expect(JSON.stringify(calls[0]?.system)).toContain("Ada");
    expect(existsSync(workspace)).toBe(false);
  });
});

test("a call Claude Code or agy runs for a character with no workspace yet runs outside it, and inside it once it exists, unless it already says where", () => {
  const root = testTmp(`light-agent-${crypto.randomUUID()}`);
  const config = { dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "run") } } as LoadedConfig;
  const request = { sdk: "claude_agent", model: "claude-fixture", messages: [], context: { character: "Ada", thinking_enabled: false, call_type: "message" } } as unknown as SidecarRequest;
  expect(withWorkspaceDir(request, config).context?.workspace_dir).toBeUndefined();
  const workspace = join(root, "config", "characters", "Ada", "workspace");
  mkdirSync(workspace, { recursive: true });
  expect(withWorkspaceDir(request, config).context?.workspace_dir).toBe(workspace);
  expect(withWorkspaceDir({ ...request, sdk: "agy" }, config).context?.workspace_dir).toBe(workspace);
  const placed = { ...request, context: { ...request.context, workspace_dir: "/elsewhere" } } as SidecarRequest;
  expect(withWorkspaceDir(placed, config).context?.workspace_dir).toBe("/elsewhere");
  const other = { ...request, sdk: "anthropic" } as SidecarRequest;
  expect(withWorkspaceDir(other, config)).toBe(other);
  const bare = { ...request, context: undefined } as unknown as SidecarRequest;
  expect(withWorkspaceDir(bare, config)).toBe(bare);
});

test("a generation Claude Code or agy runs is in its character's workspace once there is one, and any other generation stays where it was", async () => {
  const root = testTmp(`light-generation-${crypto.randomUUID()}`);
  const workspace = join(root, "config", "characters", "Ada", "workspace");
  mkdirSync(workspace, { recursive: true });
  const refusing: SidecarProvider = {
    generate: async () => { throw new Error("no reply here"); },
    stream: async function* () { yield* []; throw new Error("no reply here"); },
  };
  const deps: GenerateDeps = {
    config: {
      app: defaultAppConfig(), models: emptyCatalog(), providers: ProviderRegistry.empty(), rawTable: undefined,
      dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "run") },
    },
    providers: { claude_agent: refusing, anthropic: refusing, agy: refusing },
    retry: { maxRetries: 0, backoffBaseMs: 0 },
  };
  const placed = async (sdk: string, context?: Record<string, unknown>): Promise<unknown> => {
    const request = { sdk, model: "fixture", api_key: "", messages: [], max_tokens: 16, reasoning_replay: "off", ...(context === undefined ? {} : { context }) } as unknown as SidecarRequest;
    await runGeneration(request, { providerKey: sdk }, deps).catch(() => undefined);
    return request.context?.workspace_dir;
  };
  const about = (character: string, more: Record<string, unknown> = {}) => ({ character, thinking_enabled: false, call_type: "message", ...more });
  expect(await placed("claude_agent", about("Ada"))).toBe(workspace);
  expect(await placed("agy", about("Ada"))).toBe(workspace);
  expect(await placed("claude_agent", about("Bo"))).toBeUndefined();
  expect(await placed("claude_agent", about("Ada", { workspace_dir: "/elsewhere" }))).toBe("/elsewhere");
  expect(await placed("anthropic", about("Ada"))).toBeUndefined();
  expect(await placed("claude_agent")).toBeUndefined();
});

test("bash and apply_patch make a workspace that isn't there yet before running in it", async () => {
  const forBash = new CharacterWorkspace(testTmp(`light-bash-${crypto.randomUUID()}`));
  expect((await handleBash({ command: "pwd" }, forBash, "Ada")).stdout.trim()).toBe(forBash.dir);
  const forPatch = new CharacterWorkspace(testTmp(`light-patch-${crypto.randomUUID()}`));
  expect(await handleApplyPatch({ patch: "*** Begin Patch\n*** Add File: made.txt\n+here\n*** End Patch" }, forPatch)).toEqual({ workdir: forPatch.dir, exit_code: 0, stdout: "Success. Updated the following files:\nA made.txt\n", stderr: "" });
  expect(readFileSync(join(forPatch.dir, "made.txt"), "utf8")).toBe("here\n");
});

test("a workspace that can't be made stops bash and apply_patch with where, as whom, and why", async () => {
  const refusing = <W extends CharacterWorkspace>(workspace: W): W => Object.assign(workspace, { call: async () => { throw new Error("EACCES: permission denied"); } });
  const own = refusing(new CharacterWorkspace(testTmp(`light-own-${crypto.randomUUID()}`)));
  const ownWords = `ToolIoError: io: Could not make the workspace at ${own.dir}: EACCES: permission denied.`;
  expect(String(await rejectionOf(handleBash({ command: "pwd" }, own, "Ada")))).toBe(ownWords);
  expect(String(await rejectionOf(handleApplyPatch({ patch: "*** Begin Patch" }, own)))).toBe(ownWords);
  const root = testTmp(`light-isolated-${crypto.randomUUID()}`);
  const isolated = refusing(new StandInWorkspace(join(root, "Ada"), root));
  const isolatedWords = `ToolIoError: io: Could not make the workspace at ${isolated.dir} as stand-in, the user the tools run as: EACCES: permission denied. Make that folder owned by stand-in first.`;
  expect(String(await rejectionOf(handleBash({ command: "pwd" }, isolated, "Ada")))).toBe(isolatedWords);
  expect(String(await rejectionOf(handleApplyPatch({ patch: "*** Begin Patch" }, isolated)))).toBe(isolatedWords);
});

test("a workspace whose making was stopped says it was stopped, not that it couldn't be made", async () => {
  const stopping = new AbortController();
  const workspace = Object.assign(new CharacterWorkspace(testTmp(`light-stopped-${crypto.randomUUID()}`)), {
    call: async () => { stopping.abort(); throw new Error("interrupted"); },
  });
  expect(await rejectionOf(workspace.make(stopping.signal))).toBe(stopping.signal.reason);
});
