import type { LoadedConfig } from "../config/loader.ts";
import type { ResolvedModel } from "../config/models.ts";
import { characterDataDir } from "../config/dirs.ts";
import { estimateHistoryTokens, messageBudgetFor, NEARLY_FULL_FRACTION, threadOpening } from "../engine/prompt.ts";
import { estimateTokens } from "../engine/tokens.ts";
import type { Message } from "../engine/types.ts";
import { imageTierForModel } from "../llm/image_tokens.ts";
import { priorContext } from "../memory/compaction/archive.ts";
import { canArchiveTurns } from "../memory/compaction/plan.ts";
import type { ThreadRoomLeft } from "../protocol/operations.ts";
import { Texts } from "../texts/texts.ts";
import { previewThreadPrompt } from "./context.ts";
import type { ErrorCode } from "../protocol/types.ts";
import type { TurnBody } from "./turn.ts";

export class FullThreadError extends Error {
  readonly code: ErrorCode = "invalid_request";

  constructor(regen: boolean) {
    super(`This thread is full, so ${regen ? "the reply wasn't written again" : "your message wasn't sent"}. Compact the thread to go on: the character writes a handover, which opens the thread in place of the older turns.`);
    this.name = "FullThreadError";
  }
}

export interface ThreadRoomParams {
  character: string;
  dataDir: string;
  config: LoadedConfig;
  resolved: ResolvedModel;
  thread: string;
  messages: readonly Message[];
}

export interface ThreadRoom {
  messageTokens: number;
  messageBudget: number;
}

export async function threadRoom(params: ThreadRoomParams): Promise<ThreadRoom> {
  const { character, config, resolved, thread } = params;
  const { system } = await previewThreadPrompt({ character, characterDataDir: characterDataDir(params.dataDir, character), config, resolved, thread, refreshing: false });
  const opening = threadOpening(Texts.of(config), priorContext(params.dataDir, character, thread).handover);
  return {
    messageTokens: estimateHistoryTokens(params.messages, imageTierForModel(resolved.modelId)),
    messageBudget: messageBudgetFor(system, resolved.maxContextTokens, resolved.maxOutputTokens, opening),
  };
}

export function roomLeft({ messageTokens, messageBudget }: ThreadRoom, messages: readonly Message[]): ThreadRoomLeft {
  if (!canArchiveTurns(messages, 0)) return "enough";
  if (messageTokens > messageBudget) return "none";
  return messageTokens >= messageBudget * NEARLY_FULL_FRACTION ? "little" : "enough";
}

export async function refuseWhenFull(params: ThreadRoomParams, body: TurnBody, regen: boolean): Promise<void> {
  if (!canArchiveTurns(params.messages, regen ? 1 : 0)) return;
  const { messageTokens, messageBudget } = await threadRoom(params);
  const added = regen ? 0 : estimateTokens(body.text) + (body.images.length + body.image_data.length) * imageTierForModel(params.resolved.modelId).maxTokens;
  if (messageTokens + added > messageBudget) throw new FullThreadError(regen);
}
