import { isWakeOpener } from "./threads.ts";
import type { Message } from "./types.ts";

export type WakeEnd =
  | { kind: "over" }
  | { kind: "out_of_time" }
  | { kind: "failed"; problem: string };

export type WakeStanding = "unopened" | "unanswered" | "cut_off" | "answered";

function finished(message: Message): boolean {
  return message.role === "assistant" && message.failed === undefined && !message.content_blocks.some((block) => block.type === "tool_use");
}

export function wakeStanding(messages: readonly Message[]): WakeStanding {
  const last = messages.findLast((message) => message.role !== "system");
  if (last !== undefined && finished(last)) return "answered";
  if (messages.some((message) => message.role === "assistant")) return "cut_off";
  return messages.some(isWakeOpener) ? "unanswered" : "unopened";
}
