import { required } from "../util/required.ts";

import type { ContentBlock, Message } from "./types";

function isToolLoopAssistant(msg: Message): boolean {
  return msg.role === "assistant" && msg.content_blocks.some((b) => b.type === "tool_use");
}

function isToolResultOnly(msg: Message): boolean {
  return (
    msg.role === "user" &&
    msg.content_blocks.length > 0 &&
    msg.content_blocks.every((b) => b.type === "tool_result")
  );
}

function deriveContentTextOnly(blocks: ContentBlock[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.type !== "text") continue;
    const trimmed = block.text.trim();
    if (trimmed !== "") parts.push(trimmed);
  }
  return parts.join("\n");
}

function collectRound(
  assistant: Message,
  results: Message | undefined,
  out: ContentBlock[],
): void {
  for (const block of assistant.content_blocks) {
    if (block.type === "tool_use") {
      out.push(block);
      const match = results?.content_blocks.find(
        (b) => b.type === "tool_result" && b.tool_use_id === block.id,
      );
      if (match !== undefined) out.push(match);
      continue;
    }
    if (block.type === "text" && block.text.trim() === "") continue;
    out.push(block);
  }
}

export function toolLoopGroups(messages: readonly Message[]): Message[][] {
  const groups: Message[][] = [];
  let i = 0;

  while (i < messages.length) {
    const msg = required(messages[i]);

    if (msg.role !== "assistant") {
      if (!isToolResultOnly(msg)) groups.push([msg]);
      i += 1;
      continue;
    }

    if (!isToolLoopAssistant(msg)) {
      groups.push([msg]);
      i += 1;
      continue;
    }

    const group: Message[] = [];

    for (;;) {
      const current = required(messages[i]);
      const next = messages[i + 1];
      const results = next !== undefined && isToolResultOnly(next) ? next : undefined;

      group.push(current);
      if (results !== undefined) group.push(results);
      i += results !== undefined ? 2 : 1;

      if (i >= messages.length) break;

      const following = required(messages[i]);
      if (following.role === "assistant" && isToolLoopAssistant(following)) {
        continue;
      }
      if (following.role === "assistant") {
        group.push(following);
        i += 1;
      }
      break;
    }

    groups.push(group);
  }

  return groups;
}

export function turnMsgIds(messages: readonly Message[], msgId: string): string[] {
  for (const group of toolLoopGroups(messages)) {
    if (group.some((m) => m.msg_id === msgId)) return group.map((m) => m.msg_id);
  }
  return [msgId];
}

function mergeGroup(group: Message[]): Message {
  const first = required(group[0]);
  if (!isToolLoopAssistant(first)) return first;

  const mergedBlocks: ContentBlock[] = [];
  let lastAssistant = first;

  for (let i = 0; i < group.length; i += 1) {
    const current = required(group[i]);
    if (current.role !== "assistant") continue;

    if (!isToolLoopAssistant(current)) {
      mergedBlocks.push(...current.content_blocks);
      lastAssistant = current;
      continue;
    }

    const next = group[i + 1];
    collectRound(current, next !== undefined && isToolResultOnly(next) ? next : undefined, mergedBlocks);
    lastAssistant = current;
  }

  return {
    msg_id: lastAssistant.msg_id,
    role: "assistant",
    content: deriveContentTextOnly(mergedBlocks),
    images: [...new Map(group.filter((message) => message.role === "assistant")
      .flatMap((message) => message.images).map((image) => [`${image.embed ?? ""}\0${image.path}`, image])).values()],
    content_blocks: mergedBlocks,
    ...(lastAssistant.alt_index !== undefined ? { alt_index: lastAssistant.alt_index } : {}),
    ...(lastAssistant.alt_count !== undefined ? { alt_count: lastAssistant.alt_count } : {}),
    ...(lastAssistant.alternatives !== undefined ? { alternatives: lastAssistant.alternatives } : {}),
    timestamp: lastAssistant.timestamp,
    ...(lastAssistant.provider_key !== undefined ? { provider_key: lastAssistant.provider_key } : {}),
    ...(lastAssistant.model !== undefined ? { model: lastAssistant.model } : {}),
    ...(lastAssistant.origin !== undefined ? { origin: lastAssistant.origin } : {}),
    ...(lastAssistant.version !== undefined ? { version: lastAssistant.version } : {}),
    ...(lastAssistant.attempt !== undefined ? { attempt: lastAssistant.attempt } : {}),
    ...(lastAssistant.failed !== undefined ? { failed: lastAssistant.failed } : {}),
    ...(lastAssistant.cut_off !== undefined ? { cut_off: lastAssistant.cut_off } : {}),
  };
}

export function mergeToolLoopMessages(messages: Message[]): Message[] {
  return toolLoopGroups(messages).map((group) => withGroupNotes(mergeGroup(group), group));
}

function withGroupNotes(merged: Message, group: readonly Message[]): Message {
  const notes = group.flatMap((message) => message.notes ?? []);
  return notes.length === 0 ? merged : { ...merged, notes };
}
