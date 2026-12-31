import { deriveContentFromBlocks } from "../engine/message_store.ts";
import type { ContentBlock, Message } from "../engine/types.ts";
import type { StreamResult, WrittenCall } from "../llm/stream.ts";

function callsIn(rounds: readonly Message[]): Set<string> {
  return new Set(rounds.flatMap((message) => message.content_blocks.flatMap((block) => block.type === "tool_use" ? [block.id] : [])));
}

export function neverRan(written: readonly WrittenCall[], rounds: readonly Message[]): WrittenCall[] {
  const kept = callsIn(rounds);
  return written.filter((call) => !kept.has(call.id));
}

export function withoutCallsLeft(result: StreamResult): StreamResult {
  const left = result.content_blocks.flatMap((block) => block.type === "tool_use" ? [{ name: block.name, input: block.input }] : []);
  if (left.length === 0) return result;
  return {
    ...result,
    content_blocks: result.content_blocks.filter((block) => block.type !== "tool_use"),
    cut_off: [...left, ...result.cut_off ?? []],
  };
}

export function failedReplyBlocks(streamed: readonly ContentBlock[], rounds: readonly Message[]): ContentBlock[] {
  const kept = callsIn(rounds);
  const after = streamed.findLastIndex((block) => block.type === "tool_use" && kept.has(block.id));
  return streamed.slice(after + 1).filter((block) => block.type !== "tool_use" && !(block.type === "text" && block.text.trim() === ""));
}

function answeredBy(rounds: readonly Message[]): string[] {
  return rounds.flatMap((round) => round.content_blocks.flatMap((block) => block.type === "tool_result" ? [block.tool_use_id] : []));
}

function unansweredCalls(rounds: readonly Message[]): string[] {
  const answered = new Set(answeredBy(rounds));
  return [...callsIn(rounds)].filter((id) => !answered.has(id));
}

export function answersOpenCalls(message: Message, rounds: readonly Message[]): boolean {
  const open = unansweredCalls(rounds);
  const answered = answeredBy([message]);
  return answered.length > 0 && answered.every((id) => open.includes(id));
}

export function unansweredToolResults(rounds: readonly Message[], why: string, message: Pick<Message, "msg_id" | "timestamp">): Message[] {
  const blocks = unansweredCalls(rounds).map((id): ContentBlock => ({ type: "tool_result", tool_use_id: id, content: why, is_error: true }));
  if (blocks.length === 0) return [];
  return [{ ...message, role: "user", content: deriveContentFromBlocks(blocks, true), images: [], content_blocks: blocks }];
}
