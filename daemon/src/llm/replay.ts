import { shoreLog } from "../log.ts";

import type { ContentBlock } from "../engine/types.ts";
import { readsThinkingOf } from "./thinking_readers.ts";
import type { SidecarRequest, WireMessage } from "./types.ts";

function isThinking(block: ContentBlock): boolean {
  return block.type === "thinking" || block.type === "redacted_thinking";
}

type ThinkingBlock = Extract<ContentBlock, { type: "thinking" | "redacted_thinking" }>;

function isThinkingBlock(block: ContentBlock): block is ThinkingBlock {
  return isThinking(block);
}

export function isBoundThinking(block: ContentBlock): boolean {
  return isThinkingBlock(block) && carriesOpaqueData(block);
}

function carriesOpaqueData(block: ThinkingBlock): boolean {
  return block.type === "redacted_thinking" ||
    block.signature !== undefined ||
    block.reasoning_details !== undefined ||
    block.reasoning_content !== undefined;
}

function hasForeignCarrier(block: ThinkingBlock): boolean {
  return block.type === "thinking" && (block.reasoning_details !== undefined || block.reasoning_content !== undefined);
}

function mintedByTheActiveModel(
  block: ThinkingBlock,
  mintingProvider: string | undefined,
  mintingModel: string | undefined,
  activeProvider: string,
  activeModel: string,
): boolean {
  if (!carriesOpaqueData(block)) return true;

  if (hasForeignCarrier(block) && mintingModel !== activeModel) return false;

  if (mintingProvider !== undefined && mintingModel !== undefined) {
    return readsThinkingOf({ provider: activeProvider, model: activeModel }, { provider: mintingProvider, model: mintingModel });
  }
  if (mintingProvider !== undefined) {
    return mintingProvider === activeProvider;
  }
  if (block.type === "redacted_thinking" && block.data.startsWith("openrouter.reasoning:")) {
    return activeProvider.includes("openrouter");
  }
  return false;
}

export interface ThinkingDrops {
  strippedByPolicy: number;
  unportable: number;
}

export function replayableMessagesWithDrops(req: SidecarRequest): {
  messages: WireMessage[];
  drops: ThinkingDrops;
} {
  const activeProvider = req.provider_key ?? "";
  const activeModel = req.model;
  const stripPrior = req.reasoning_replay === "none";

  const drops: ThinkingDrops = { strippedByPolicy: 0, unportable: 0 };

  const out: WireMessage[] = [];
  for (const msg of req.messages) {
    const accompaniesToolUse =
      msg.role === "assistant" && msg.content.some((block) => block.type === "tool_use");

    const reason = thinkingDropReason(msg, {
      stripPrior: stripPrior && !accompaniesToolUse,
      activeProvider,
      activeModel,
    });

    const tail = msg.transient_tail;
    let transientTail = 0;
    const kept = msg.content.filter((block, index) => {
      if (block.type === "text" && block.text.trim() === "") return false;
      if (isThinking(block) && reason !== undefined) {
        drops[reason] += 1;
        return false;
      }
      if (tail !== undefined && index >= msg.content.length - tail) transientTail += 1;
      return true;
    });
    if (kept.length === 0) continue;
    out.push({
      ...msg,
      content: kept,
      ...(tail === undefined ? {} : { transient_tail: transientTail }),
    });
  }
  return { messages: out, drops };
}

interface DropRules {
  stripPrior: boolean;
  activeProvider: string;
  activeModel: string;
}

function thinkingDropReason(msg: WireMessage, rules: DropRules): keyof ThinkingDrops | undefined {
  const thinking = msg.content.filter(isThinkingBlock);
  if (rules.stripPrior && msg.role === "assistant") return "strippedByPolicy";

  const portable = thinking.every((block) =>
    mintedByTheActiveModel(
      block,
      msg.provider_key,
      msg.model,
      rules.activeProvider,
      rules.activeModel,
    ),
  );
  return portable ? undefined : "unportable";
}

export function totalThinkingDrops(drops: ThinkingDrops): number {
  return drops.strippedByPolicy + drops.unportable;
}

export function replayableMessages(req: SidecarRequest): WireMessage[] {
  const { messages, drops } = replayableMessagesWithDrops(req);

  if (req.context !== undefined) req.context.thinking_dropped = totalThinkingDrops(drops);

  if (drops.unportable > 0) {
    shoreLog.warn(
      `shore: ${String(drops.unportable)} thinking block(s) were minted by another ` +
        `provider or model and could not travel to ${req.provider_key ?? req.sdk}/${req.model}; ` +
        `the turn goes over the wire stripped`,
    );
  }
  return messages;
}

export function recordTurnThinkingDrops(req: SidecarRequest, dropped: number): void {
  if (req.context === undefined) return;
  req.context.thinking_dropped = Math.max(req.context.thinking_dropped ?? 0, dropped);
}

export function recordExtraThinkingDrops(req: SidecarRequest, dropped: number): void {
  if (dropped === 0 || req.context === undefined) return;
  req.context.thinking_dropped = (req.context.thinking_dropped ?? 0) + dropped;
}
