import type { Message } from "../../protocol/types.ts";
import type { SegmentView } from "../workspace.ts";
import { navigate } from "../app/route.ts";
import { perform, workspace } from "../app/state.ts";

export type FocusTarget =
  | { thread: string; msgId: string }
  | { thread: string; wakeAt: string }
  | { thread: string; askedAt: string };

const KEPT_MS = 15_000;

let pending: { target: FocusTarget; until: number } | null = null;
let seeking = false;
let lastLook: object = {};
const lookers = new Set<() => void>();

export function subscribeLooks(listener: () => void): () => void {
  lookers.add(listener);
  return () => { lookers.delete(listener); };
}

export function looks(): object {
  return lastLook;
}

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

async function segmentOf(target: FocusTarget): Promise<number | undefined> {
  if ("msgId" in target) {
    const result = await workspace.actions.run("segments", { action: "find", msg_ids: [target.msgId] });
    const copies = "found" in result ? result.found.flatMap((found) => found.copies) : [];
    return copies.find((copy) => copy.thread === target.thread && copy.segment !== null)?.segment ?? undefined;
  }
  const at = Date.parse("wakeAt" in target ? target.wakeAt : target.askedAt);
  const result = await workspace.actions.run("segments", { thread: target.thread });
  const segments = "segments" in result ? result.segments : [];
  return segments.filter((segment) => Date.parse(segment.first_message_at ?? "") <= at).sort((a, b) => b.index - a.index)[0]?.index;
}

export function lookFurther(target: FocusTarget, view: SegmentView | null): void {
  if (seeking) return;
  seeking = true;
  perform(async () => {
    try {
      if (view !== null) {
        if (view.hasEarlier) await workspace.loadEarlierInSegment();
        else focusDone();
        return;
      }
      const index = await segmentOf(target);
      if (index === undefined) focusDone();
      else await workspace.openSegment(index);
    } catch (error) {
      focusDone();
      throw error;
    } finally {
      seeking = false;
      lastLook = {};
      for (const listener of lookers) listener();
    }
  });
}

export function openMessage(target: FocusTarget, now = Date.now()): void {
  pending = { target, until: now + KEPT_MS };
  navigate({ view: "chat" });
  perform(() => workspace.openThread(target.thread));
}
