import type { LoadedConfig } from "../config/loader.ts";
import type { ErrorCode } from "../protocol/types.ts";
import { findEffectiveModel } from "../config/effective_catalog.ts";
import {
  firstChatModel,
  NO_CHAT_MODELS_MESSAGE,
  toRequestModel,
  type ResolvedModel,
} from "../config/models.ts";
import {
  applySamplerOverlay,
  configView,
  resolveActiveModelAndOverlay,
  samplerIsEmpty,
  type SamplerSettings,
  type ThreadChoice,
} from "../config/preferences.ts";
import { toolGrants } from "../config/app.ts";
import { characterDataDir } from "../config/dirs.ts";
import { resolvedReasoningReplay } from "../config/models.ts";
import type { PriorContext } from "../engine/segments.ts";
import type { Message } from "../engine/types.ts";
import { withLearnedContextSize } from "../llm/context_sizes.ts";
import { buildRequestWithResolvedKey, type BuiltRequest } from "../llm/request.ts";
import type { McpTools } from "../tools/mcp_holder.ts";
import { prepareChatContext } from "./context.ts";
import type { SentMessage } from "./wire_messages.ts";
import { Texts } from "../texts/texts.ts";

export interface SetupEngine {
  readonly thread?: string;
  messages(): readonly Message[];
  messagesThroughLastUserTurn(): Message[];
  priorContext(): PriorContext;
}

export class NoModelError extends Error {
  readonly code: ErrorCode = "invalid_request";

  constructor(message: string) {
    super(message);
    this.name = "NoModelError";
  }
}

export class ImagesUnsupportedError extends Error {
  readonly code: ErrorCode = "invalid_request";

  constructor(qualifiedName: string, count: number) {
    super(
      `${qualifiedName} does not accept images, so the ${
        count === 1 ? "attachment was" : `${String(count)} attachments were`
      } not sent. Switch to a vision-capable model and send again.`,
    );
    this.name = "ImagesUnsupportedError";
  }
}

export class ArchivedThreadError extends Error {
  readonly code: ErrorCode = "invalid_request";

  constructor(character: string, thread: string) {
    super(`"${thread}" is archived, so you can read it but not write there. Unarchive it to write to ${character} there again.`);
    this.name = "ArchivedThreadError";
  }
}

export function resolveGenerationModel(
  activeModel: ResolvedModel | undefined,
  config: LoadedConfig,
  overlay: SamplerSettings,
): ResolvedModel {
  let base: ResolvedModel;
  if (activeModel !== undefined) {
    base = activeModel;
  } else {
    const name = config.app.chat.model;
    if (name !== undefined) {
      base = findEffectiveModel(configView(config), config.dirs.cache, name, true);
    } else {
      const first = firstChatModel(config.models);
      if (first === undefined) throw new NoModelError(NO_CHAT_MODELS_MESSAGE);
      base = withLearnedContextSize(config.dirs.cache, first);
    }
  }

  return samplerIsEmpty(overlay) ? base : applySamplerOverlay(base, overlay);
}

export function modelFor(config: LoadedConfig, character: string, choice: ThreadChoice): ResolvedModel {
  const { model, overlay } = resolveActiveModelAndOverlay(configView(config), character, findEffectiveModel, choice);
  return resolveGenerationModel(model, config, overlay);
}

export interface BuildGenerationRequestParams {
  engine: SetupEngine;
  dataDir: string;
  charName: string;
  config: LoadedConfig;
  resolved: ResolvedModel;
  regen: boolean;
  mcpRegistry: Pick<McpTools, "toolDefsFiltered">;
  timeZone?: string;
}

export interface GenerationRequest extends BuiltRequest {
  sent: SentMessage[];
}

export async function buildGenerationRequest(
  params: BuildGenerationRequestParams,
): Promise<GenerationRequest> {
  const { engine, config, resolved, charName } = params;

  const messages = params.regen
    ? engine.messagesThroughLastUserTurn()
    : [...engine.messages()];

  const mcpToolDefs = params.mcpRegistry.toolDefsFiltered(toolGrants(config.app.tools), config.app.mcp);

  const prepared = await prepareChatContext({
    ...(engine.thread === undefined ? {} : { thread: engine.thread }),
    character: charName,
    characterDataDir: characterDataDir(params.dataDir, charName),
    config,
    resolved,
    messages,
    prior: engine.priorContext(),
    mcpToolDefs,
    ...(params.timeZone === undefined ? {} : { timeZone: params.timeZone }),
  });

  return {
    ...buildRequestWithResolvedKey(toRequestModel(resolved), "", {
      texts: Texts.of(config),
      messages: prepared.llmMessages,
      system: prepared.system,
      ...(prepared.toolDefs === undefined ? {} : { tools: prepared.toolDefs }),
      replay: resolvedReasoningReplay(resolved, config.app.chat.reasoning_replay),
    }),
    sent: prepared.sent,
  };
}
