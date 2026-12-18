import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { shoreLog } from "../log.ts";

import { MAIN_THREAD } from "../config/dirs.ts";
import type { LoadedConfig } from "../config/loader.ts";
import { resolveDisplayName } from "../config/app.ts";
import { anyToolEnabled, promptPartsFor } from "../config/app.ts";
import {
  modelNames,
  resolvedReasoningReplay,
  toRequestModel,
  type ResolvedModel,
} from "../config/models.ts";
import { assemblePrompt, buildSystemBlocks, type AssembledPrompt, type PromptSection, type ThreadPrompt } from "../engine/prompt.ts";
import type { PriorContext } from "../engine/segments.ts";
import type { Message } from "../engine/types.ts";
import {
  ensureActivePromptSnapshot,
  loadOverview,
  loadPromptFile,
  loadThreadPins,
  previewPromptFile,
  previewThreadPins,
  readPromptSnapshot,
  resetActivePromptSnapshot,
  SNAPSHOT_MARK,
  type PinPreview,
  type ThreadPin,
} from "../memory/deferred_edits.ts";
import type { CharacterWorkspace } from "../tools/character_workspace.ts";
import { buildRequestWithProviderKeys, type BuiltRequest } from "../llm/request.ts";
import { summarizesTextBeforeTools } from "../llm/claude_version.ts";
import { imageTierForModel } from "../llm/image_tokens.ts";
import { isHarness } from "../llm/harness.ts";
import type { Sdk, SystemBlock, ToolDefinition, WireMessage } from "../llm/types.ts";
import { resultCharsFor, timeoutFor, toolLimitsFrom, type ToolLimitsView } from "../tools/dispatch.ts";
import { toCredentialsEntry } from "../config/providers.ts";
import { characterWorkspace } from "../tools/character_workspace.ts";
import { assembleToolSurface, renderToolDefs, shellText, toolEnabled } from "../tools/registry.ts";
import { buildLlmMessages, type SentMessage } from "./wire_messages.ts";
import { Texts } from "../texts/texts.ts";

export interface PrepareChatContextParams {
  thread?: string;
  character: string;
  characterDataDir: string;
  config: LoadedConfig;
  resolved: ResolvedModel;
  messages: Message[];
  prior: PriorContext;
  activeConversation?: boolean;
  mcpToolDefs: readonly ToolDefinition[];
  timeZone?: string;
}

export interface PreparedChatContext {
  llmMessages: WireMessage[];
  system: SystemBlock[];
  toolDefs: ToolDefinition[] | undefined;
  prompt: AssembledPrompt;
  sent: SentMessage[];
}

async function configFile(config: LoadedConfig, file: string, setting: string): Promise<string> {
  const path = resolve(config.dirs.config, file);
  try {
    return await readFile(path, "utf8");
  } catch (e) {
    throw new Error(`${setting} could not be read at ${path}: ${(e as Error).message}`, { cause: e });
  }
}

async function promptSections(
  config: LoadedConfig,
  resolved: ResolvedModel,
  workspaceFile: (path: string) => Promise<string | undefined>,
): Promise<PromptSection[]> {
  if (config.app.prompt.length === 0) {
    throw new Error("the config has no [[prompt]] list, so there is no system prompt: add [[prompt]] parts to config.toml");
  }
  return await Promise.all(promptPartsFor(config.app.prompt, modelNames(resolved)).map(async (part): Promise<PromptSection> => {
    if ("file" in part) return { label: part.file, text: await configFile(config, part.file, `prompt file "${part.file}"`), template: true };
    if ("workspace" in part) return { label: part.workspace, text: await workspaceFile(part.workspace), template: false };
    return { shore: part.shore };
  }));
}

type PinLoader<P extends ThreadPin> = (texts: Texts, characterDataDir: string, workspace: CharacterWorkspace, thread: string, pins: readonly string[]) => Promise<P[]>;

async function threadPrompt<P extends ThreadPin>(
  texts: Texts,
  characterDataDir: string,
  workspace: CharacterWorkspace,
  thread: string,
  refreshing: boolean,
  loadPins: PinLoader<P>,
  snapshot?: ReadonlyMap<string, string>,
): Promise<ThreadPrompt & { pins: P[] }> {
  const overview = await loadOverview(characterDataDir, thread, refreshing, snapshot);
  return { overview, pins: await loadPins(texts, characterDataDir, workspace, thread, overview.here.project?.files ?? []) };
}

function nonBlank(content: string | undefined): string | undefined {
  return content?.trim() === "" ? undefined : content;
}

export async function loadThreadSystem(params: {
  character: string;
  characterDataDir: string;
  config: LoadedConfig;
  resolved: ResolvedModel;
  thread: string;
}): Promise<AssembledPrompt["system"]> {
  const { character, characterDataDir, config, resolved, thread } = params;
  const workspace = characterWorkspace(config, character);
  const texts = Texts.of(config);
  const snapshot = readPromptSnapshot(characterDataDir, thread);
  const hasSnapshot = snapshot.has(SNAPSHOT_MARK);
  const sections = await promptSections(config, resolved, async (path) => hasSnapshot
    ? nonBlank(snapshot.get(path))
    : await loadPromptFile(characterDataDir, workspace, path, thread));
  const prompt = await threadPrompt(
    texts,
    characterDataDir,
    workspace,
    thread,
    false,
    async (...args) => await loadThreadPins(...args, snapshot, false),
    snapshot,
  );
  return buildSystemBlocks({ thread: prompt, character_name: character, display_name: resolveDisplayName(config.app.chat), sections, has_bash: toolEnabled(config.app.tools, "bash"), texts });
}

export interface ThreadPromptPreview {
  system: AssembledPrompt["system"];
  changed: ReadonlySet<string>;
  pins: PinPreview[];
}

export async function previewThreadPrompt(params: {
  character: string;
  characterDataDir: string;
  config: LoadedConfig;
  resolved: ResolvedModel;
  thread: string;
  refreshing: boolean;
}): Promise<ThreadPromptPreview> {
  const { character, characterDataDir, config, thread, refreshing } = params;
  const workspace = characterWorkspace(config, character);
  const texts = Texts.of(config);
  const changed = new Set<string>();
  const sections = await promptSections(config, params.resolved, async (path) => {
    const file = await previewPromptFile(characterDataDir, workspace, path, thread, refreshing);
    if (file.changed) changed.add(path);
    return file.content;
  });
  const prompt = await threadPrompt(texts, characterDataDir, workspace, thread, refreshing, async (...args) => await previewThreadPins(...args, refreshing));
  const system = buildSystemBlocks({ thread: prompt, character_name: character, display_name: resolveDisplayName(config.app.chat), sections, has_bash: toolEnabled(config.app.tools, "bash"), texts });
  return { system, changed, pins: prompt.pins };
}

function withShellLimits(sdk: Sdk, defs: ToolDefinition[], limits: ToolLimitsView): ToolDefinition[] {
  if (!isHarness(sdk)) return defs;
  const timeout = timeoutFor(limits, "bash");
  const chars = resultCharsFor(limits, "bash");
  return defs.map((def) => def.name !== "bash" ? def : {
    ...def,
    shell: { ...(timeout === undefined ? {} : { timeout_ms: timeout }), ...(chars > 0 ? { output_chars: chars } : {}) },
  });
}

export async function prepareChatContext(
  params: PrepareChatContextParams,
): Promise<PreparedChatContext> {
  const { character, characterDataDir, config, resolved, messages, mcpToolDefs } = params;
  const displayName = resolveDisplayName(config.app.chat);

  const workspace = characterWorkspace(config, character);
  const activeConversation = params.activeConversation ?? messages.length > 0;
  if (activeConversation) {
    try {
      await ensureActivePromptSnapshot(
        characterDataDir,
        workspace,
        params.thread,
      );
    } catch (e) {
      shoreLog.warn(`shore: failed to prepare active prompt snapshot for ${character}: ${String(e)}`);
    }
  } else {
    try {
      await resetActivePromptSnapshot(characterDataDir, params.thread);
    } catch (e) {
      shoreLog.warn(`shore: failed to reset the prompt snapshot for ${character}: ${String(e)}`);
    }
  }

  const thread = params.thread ?? MAIN_THREAD;
  const snapshot = readPromptSnapshot(characterDataDir, thread);
  const hasSnapshot = snapshot.has(SNAPSHOT_MARK);
  const texts = Texts.of(config);
  const sections = await promptSections(config, resolved, async (path) => hasSnapshot
    ? nonBlank(snapshot.get(path))
    : await loadPromptFile(
        characterDataDir,
        workspace,
        path,
        params.thread,
      ));

  const promptParams = {
    thread: await threadPrompt(
      texts,
      characterDataDir,
      workspace,
      thread,
      false,
      async (...args) => await loadThreadPins(...args, snapshot),
      snapshot,
    ),
    character_name: character,
    display_name: displayName,
    sections,
    has_prior_context: params.prior.archived,
    archived_last_at: params.prior.lastAt,
    handover: params.prior.handover,
    messages,
    max_context_tokens: resolved.maxContextTokens,
    max_output_tokens: resolved.maxOutputTokens,
    user_timestamp_mode: config.app.chat.user_timestamps,
    image_tier: imageTierForModel(resolved.modelId),
    has_bash: toolEnabled(config.app.tools, "bash"),
    texts,
  };
  const prompt =
    params.timeZone === undefined
      ? assemblePrompt(promptParams)
      : assemblePrompt(promptParams, params.timeZone);

  const toolsAvailable = anyToolEnabled(config.app) || mcpToolDefs.length > 0;

  const { messages: llmMessages, system: built, sent } = await buildLlmMessages(prompt, texts);
  const shell = isHarness(resolved.sdk) && toolEnabled(config.app.tools, "bash")
    ? shellText(texts, { user: displayName, char: character })
    : undefined;
  const beforeTools = toolsAvailable && summarizesTextBeforeTools(resolved.modelId)
    ? texts.render("text_before_tools", { user: displayName })
    : undefined;
  const system = [
    ...built,
    ...(shell === undefined ? [] : [{ text: shell, label: "shell" }]),
    ...(beforeTools === undefined ? [] : [{ text: beforeTools, label: "text_before_tools" }]),
  ];

  const toolDefs = toolsAvailable
    ? assembleToolSurface(
        withShellLimits(resolved.sdk, renderToolDefs(texts, config.app.tools, character, displayName), toolLimitsFrom(config.app.tools)),
        mcpToolDefs,
      )
    : undefined;

  return { llmMessages, system, toolDefs, prompt, sent };
}

export async function buildChatShapeRequestFromDisk(
  character: string,
  characterDataDir: string,
  config: LoadedConfig,
  resolved: ResolvedModel,
  messages: Message[],
  prior: PriorContext,
  options: {
    thread?: string;
    mcpToolDefs?: readonly ToolDefinition[];
    timeZone?: string;
    activeConversation?: boolean;
    env?: NodeJS.ProcessEnv;
  } = {},
): Promise<BuiltRequest & { sent: SentMessage[] }> {
  const prepared = await prepareChatContext({
    ...(options.thread === undefined ? {} : { thread: options.thread }),
    character,
    characterDataDir,
    config,
    resolved,
    messages,
    prior,
    mcpToolDefs: options.mcpToolDefs ?? [],
    ...(options.activeConversation === undefined
      ? {}
      : { activeConversation: options.activeConversation }),
    ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
  });

  const entry = config.providers.get(resolved.providerKey);
  return {
    ...buildRequestWithProviderKeys(
      toRequestModel(resolved),
      entry === undefined ? undefined : toCredentialsEntry(entry),
      {
        texts: Texts.of(config),
        messages: prepared.llmMessages,
        system: prepared.system,
        ...(prepared.toolDefs === undefined ? {} : { tools: prepared.toolDefs }),
        replay: resolvedReasoningReplay(
          resolved,
          config.app.chat.reasoning_replay,
        ),
      },
      options.env,
    ),
    sent: prepared.sent,
  };
}
