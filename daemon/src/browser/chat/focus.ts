import type { Message } from "../../protocol/types.ts";
import { navigate } from "../app/route.ts";
import { perform, workspace } from "../app/state.ts";

export type FocusTarget =
  | { thread: string; msgId: string }
  | { thread: string; wakeAt: string }
  | { thread: string; askedAt: string };

const KEPT_MS = 15_000;

let pending: { target: FocusTarget; until: number } | null = null;

export function focusedId(target: FocusTarget, messages: readonly Message[]): string | undefined {
  if ("msgId" in target) return messages.some((message) => message.msg_id === target.msgId) ? target.msgId : undefined;
  if ("wakeAt" in target) return messages.find((message) => message.wake?.at === target.wakeAt)?.msg_id;
  const asked = Date.parse(target.askedAt);
  return messages.findLast((message) => message.role === "user" && message.origin !== "autonomous" && Date.parse(message.timestamp) <= asked)?.msg_id;
}

export function pendingFocus(thread: string | null, now = Date.now()): FocusTarget | undefined {
  if (pending !== null && pending.until < now) pending = null;
  return pending === null || pending.target.thread !== thread ? undefined : pending.target;
}

export function focusDone(): void {
  pending = null;
}

export function openMessage(target: FocusTarget, now = Date.now()): void {
  pending = { target, until: now + KEPT_MS };
  navigate({ view: "chat" });
  perform(() => workspace.openThread(target.thread));
}
