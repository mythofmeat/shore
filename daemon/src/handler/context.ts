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
  applyDeferredEdits,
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
import { keepPrompt, keepsItsPrompt, keptPromptIn, type PromptPartText } from "../memory/kept_prompt.ts";
import { buildRequestWithProviderKeys, type BuiltRequest } from "../llm/request.ts";
import { summarizesTextBeforeTools } from "../llm/claude_version.ts";
import { imageTierForModel } from "../llm/image_tokens.ts";
import { isHarness } from "../llm/harness.ts";
import type { SystemBlock, ToolDefinition, WireMessage } from "../llm/types.ts";
import { resultCharsFor, timeoutFor, toolLimitsFrom, type ToolLimitsView } from "../tools/dispatch.ts";
import { toCredentialsEntry } from "../config/providers.ts";
import { characterWorkspace } from "../tools/character_workspace.ts";
import { assembleToolSurface, renderToolDefs, shellText, toolEnabled } from "../tools/registry.ts";
import { buildLlmMessages, type SentMessage } from "./wire_messages.ts";
import { Texts } from "../texts/texts.ts";
import { lineChanges } from "../util/line_changes.ts";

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

async function threadPrompt<P extends ThreadPin>(
  characterDataDir: string,
  thread: string,
  snapshot: ReadonlyMap<string, string>,
  loadPins: (pins: readonly string[]) => Promise<P[]>,
  written?: string,
): Promise<ThreadPrompt & { pins: P[] }> {
  const loaded = await loadOverview(characterDataDir, thread, snapshot);
  const overview = { ...loaded, written: written ?? loaded.written };
  return { overview, pins: await loadPins(overview.here.project?.files ?? []) };
}

function nonBlank(content: string | undefined): string | undefined {
  return content?.trim() === "" ? undefined : content;
}

interface ThreadSystemParams {
  character: string;
  characterDataDir: string;
  config: LoadedConfig;
  resolved: ResolvedModel;
  thread: string;
}

export async function loadThreadSystem(params: ThreadSystemParams): Promise<AssembledPrompt["system"]> {
  const snapshot = readPromptSnapshot(params.characterDataDir, params.thread);
  return keptPromptIn(snapshot, params.resolved)?.parts ?? await snapshotSystem(params, snapshot);
}

async function snapshotSystem(params: ThreadSystemParams, snapshot: ReadonlyMap<string, string>, written?: string): Promise<AssembledPrompt["system"]> {
  const { character, characterDataDir, config, resolved, thread } = params;
  const workspace = characterWorkspace(config, character);
  const texts = Texts.of(config);
  const hasSnapshot = snapshot.has(SNAPSHOT_MARK);
  const sections = await promptSections(config, resolved, async (path) => hasSnapshot
    ? nonBlank(snapshot.get(path))
    : await loadPromptFile(characterDataDir, workspace, path, thread));
  const prompt = await threadPrompt(characterDataDir, thread, snapshot, async (pins) => await loadThreadPins(texts, characterDataDir, workspace, pins, snapshot, false), written);
  return buildSystemBlocks({ thread: prompt, character_name: character, display_name: resolveDisplayName(config.app.chat), sections, has_bash: toolEnabled(config.app.tools, "bash"), texts });
}

function changesBetween(before: readonly PromptPartText[], after: readonly PromptPartText[], labels: ReadonlySet<string>): string {
  const old = new Map(before.map(({ label, content }) => [label, content]));
  const now = new Map(after.map(({ label, content }) => [label, content]));
  return [...labels].flatMap((label) => {
    const changes = lineChanges(old.get(label) ?? "", now.get(label) ?? "");
    return changes === undefined ? [] : [`${label}:\n${changes}`];
  }).join("\n\n");
}

export async function tellPromptChanges(params: ThreadSystemParams & { messages: readonly Message[] }): Promise<{ kept: boolean; note?: string }> {
  const { character, characterDataDir, config, resolved, thread, messages } = params;
  const kept = keptPromptIn(readPromptSnapshot(characterDataDir, thread), resolved);
  if (kept === undefined || messages.length === 0) return { kept: false };
  const lastNote = messages.findLast((message) => message.prompt_changes !== undefined)?.prompt_changes;
  const before = kept.told !== undefined && kept.told.note === lastNote ? kept.told.parts : kept.parts;
  await applyDeferredEdits(characterDataDir, characterWorkspace(config, character), thread, true);
  const parts = await snapshotSystem(params, readPromptSnapshot(characterDataDir, thread), kept.written);
  const refreshed = new Set(config.app.prompt.flatMap((part) => "file" in part ? [] : ["workspace" in part ? part.workspace : part.shore]));
  const changes = changesBetween(before, parts, refreshed);
  const note = changes === "" ? undefined : Texts.of(config).render("prompt_changes", { changes });
  if (note === undefined) return { kept: true };
  keepPrompt(characterDataDir, thread, resolved, { ...kept, told: { note, parts } });
  return { kept: true, note };
}

export interface ThreadPromptPreview {
  kept: boolean;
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
  const { character, characterDataDir, config, thread } = params;
  const workspace = characterWorkspace(config, character);
  const texts = Texts.of(config);
  const changed = new Set<string>();
  const snapshot = readPromptSnapshot(characterDataDir, thread);
  const kept = keptPromptIn(snapshot, params.resolved);
  const refreshing = params.refreshing && kept === undefined;
  const sections = await promptSections(config, params.resolved, async (path) => {
    const file = await previewPromptFile(characterDataDir, workspace, path, thread, refreshing || kept !== undefined);
    if (file.changed) changed.add(path);
    return file.content;
  });
  const prompt = await threadPrompt(
    characterDataDir,
    thread,
    refreshing ? new Map() : snapshot,
    async (pins) => await previewThreadPins(texts, characterDataDir, workspace, thread, pins, refreshing),
    kept?.written,
  );
  const system = buildSystemBlocks({ thread: prompt, character_name: character, display_name: resolveDisplayName(config.app.chat), sections, has_bash: toolEnabled(config.app.tools, "bash"), texts });
  if (kept === undefined) return { kept: keepsItsPrompt(params.resolved), system, changed, pins: prompt.pins };
  const now = new Map(system.map(({ label, content }) => [label, content]));
  return { kept: true, system: kept.parts, changed: new Set(kept.parts.flatMap(({ label, content }) => now.get(label) === content ? [] : [label])), pins: prompt.pins };
}

function harnessRunsBash(config: LoadedConfig, resolved: Pick<ResolvedModel, "sdk" | "providerKey">): boolean {
  return isHarness(resolved.sdk) && config.providers.get(resolved.providerKey)?.shoreBash !== true;
}

function shellExplained(extra: SystemBlock[], harnessRuns: boolean, shell: string | undefined): SystemBlock[] {
  if (!harnessRuns) return extra.filter(({ label }) => label !== "shell");
  return shell === undefined || extra.some(({ label }) => label === "shell") ? extra : [{ text: shell, label: "shell" }, ...extra];
}

function withBashRunner(defs: ToolDefinition[], harnessRuns: boolean, limits: ToolLimitsView): ToolDefinition[] {
  if (!harnessRuns) return defs.map((def) => def.name === "bash" ? { ...def, shore_runs: true } : def);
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
  const kept = activeConversation ? keptPromptIn(snapshot, resolved) : undefined;
  const sections = kept !== undefined ? [] : await promptSections(config, resolved, async (path) => hasSnapshot
    ? nonBlank(snapshot.get(path))
    : await loadPromptFile(
        characterDataDir,
        workspace,
        path,
        params.thread,
      ));

  const shown = kept !== undefined ? undefined : await threadPrompt(
    characterDataDir, thread, snapshot, async (pins) => await loadThreadPins(texts, characterDataDir, workspace, pins, snapshot, true),
  );
  const promptParams = {
    thread: shown,
    kept_system: kept?.parts,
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
  const harnessRuns = harnessRunsBash(config, resolved);
  const shell = harnessRuns && toolEnabled(config.app.tools, "bash")
    ? shellText(texts, { user: displayName, char: character })
    : undefined;
  const beforeTools = toolsAvailable && summarizesTextBeforeTools(resolved.modelId)
    ? texts.render("text_before_tools", { user: displayName })
    : undefined;
  const extra = shellExplained(kept?.extra ?? (beforeTools === undefined ? [] : [{ text: beforeTools, label: "text_before_tools" }]), harnessRuns, shell);
  const system = [...built, ...extra];
  if (shown !== undefined && hasSnapshot && keepsItsPrompt(resolved)) {
    try {
      keepPrompt(characterDataDir, thread, resolved, { written: shown.overview.written, parts: prompt.system, extra });
    } catch (e) {
      shoreLog.warn(`shore: could not keep the prompt of ${character}/${thread}: ${String(e)}`);
    }
  }

  const ownDefs = renderToolDefs(texts, config.app.tools, character, displayName);
  const toolDefs = toolsAvailable
    ? assembleToolSurface(
        isHarness(resolved.sdk) ? withBashRunner(ownDefs, harnessRuns, toolLimitsFrom(config.app.tools)) : ownDefs,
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
