import { deriveContentFromBlocks } from "../engine/message_store.ts";
import type { ContentBlock, Message } from "../engine/types.ts";

export function failedReplyBlocks(streamed: readonly ContentBlock[], rounds: readonly Message[]): ContentBlock[] {
  const kept = new Set(rounds.flatMap((message) => message.content_blocks.flatMap((block) => block.type === "tool_use" ? [block.id] : [])));
  const after = streamed.findLastIndex((block) => block.type === "tool_use" && kept.has(block.id));
  return streamed.slice(after + 1).filter((block) => block.type !== "tool_use" && !(block.type === "text" && block.text.trim() === ""));
}

export function unansweredToolResults(rounds: readonly Message[], why: string, message: Pick<Message, "msg_id" | "timestamp">): Message[] {
  const answered = new Set(rounds.flatMap((round) => round.content_blocks.flatMap((block) => block.type === "tool_result" ? [block.tool_use_id] : [])));
  const blocks = rounds.flatMap((round) => round.content_blocks.flatMap((block): ContentBlock[] =>
    block.type === "tool_use" && !answered.has(block.id) ? [{ type: "tool_result", tool_use_id: block.id, content: why, is_error: true }] : []));
  if (blocks.length === 0) return [];
  return [{ ...message, role: "user", content: deriveContentFromBlocks(blocks, true), images: [], content_blocks: blocks }];
}
