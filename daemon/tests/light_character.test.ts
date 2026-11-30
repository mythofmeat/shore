import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CharacterRegistry } from "../src/characters.ts";
import { loadConfig, type LoadedConfig } from "../src/config/loader.ts";
import { withWorkspaceDir } from "../src/llm/generate.ts";
import type { GenerateResponse, SidecarProvider, SidecarRequest } from "../src/llm/types.ts";
import { handleApplyPatch } from "../src/tools/apply_patch.ts";
import { handleBash } from "../src/tools/bash.ts";
import { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import { afterFirstChat } from "./support/chat_world.ts";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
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

test("a Claude Agent call for a character with no workspace yet runs outside it, and inside it once it exists", () => {
  const root = testTmp(`light-agent-${crypto.randomUUID()}`);
  const config = { dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "run") } } as LoadedConfig;
  const request = { sdk: "claude_agent", model: "claude-fixture", messages: [], context: { character: "Ada", thinking_enabled: false, call_type: "message" } } as unknown as SidecarRequest;
  expect(withWorkspaceDir(request, config).context?.workspace_dir).toBeUndefined();
  const workspace = join(root, "config", "characters", "Ada", "workspace");
  mkdirSync(workspace, { recursive: true });
  expect(withWorkspaceDir(request, config).context?.workspace_dir).toBe(workspace);
});

test("bash and apply_patch make a workspace that isn't there yet before running in it", async () => {
  const forBash = new CharacterWorkspace(testTmp(`light-bash-${crypto.randomUUID()}`));
  expect((await handleBash({ command: "pwd" }, forBash, "Ada")).stdout.trim()).toBe(forBash.dir);
  setTestEnv("SHORE_APPLY_PATCH_PATH", "/bin/cat");
  const forPatch = new CharacterWorkspace(testTmp(`light-patch-${crypto.randomUUID()}`));
  expect(await handleApplyPatch({ patch: "*** Begin Patch" }, forPatch)).toEqual({ workdir: forPatch.dir, exit_code: 0, stdout: "*** Begin Patch", stderr: "" });
});

test("a workspace that can't be made stops bash and apply_patch with where, as whom, and why", async () => {
  setTestEnv("SHORE_APPLY_PATCH_PATH", "/bin/cat");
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
