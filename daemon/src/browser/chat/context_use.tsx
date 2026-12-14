import { useEffect, useState } from "react";
import type { ThreadContextUse } from "../../protocol/operations.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { openConversationDialog } from "../app/intents.ts";
import { useConversationActive, workspace } from "../app/state.ts";
import { Spinner } from "../ui/controls.tsx";
import { useCompacting } from "./compacting.ts";

export function shortTokens(tokens: number): string {
  return tokens < 1000 ? String(tokens) : `${String(Math.round(tokens / 1000))}k`;
}

export function contextPercent({ message_tokens, message_budget }: Pick<ThreadContextUse, "message_tokens" | "message_budget">): number {
  return message_budget === 0 ? 100 : Math.min(100, Math.floor(message_tokens / message_budget * 100));
}

export function useContextUse(state: ChromeSnapshot, wanted = true): ThreadContextUse | undefined {
  const busy = useConversationActive({ character: state.character, thread: state.thread });
  const lastActive = state.threads.find((thread) => thread.id === state.thread)?.last_active;
  const segment = state.previousSegment?.index;
  const [use, setUse] = useState<ThreadContextUse>();
  useEffect(() => {
    if (!wanted || busy || state.status !== "ready" || state.character === null) return;
    workspace.actions.run("context_use", {}).then(setUse, () => {});
  }, [wanted, busy, state.status, state.character, state.thread, lastActive, segment, state.handover]);
  return use?.thread === state.thread ? use : undefined;
}

function Bar({ percent }: { percent: number }) {
  return <span className="budget-chip-bar" aria-hidden="true"><span style={{ width: `${String(percent)}%` }} /></span>;
}

export function ContextChip({ use, open }: { use: ThreadContextUse | undefined; open: () => void }) {
  if (use === undefined) return null;
  const percent = contextPercent(use);
  return <button type="button" className="budget-chip" title={`The thread is ${String(percent)}% full. Compact it…`} onClick={open}>
    <Bar percent={percent} />
    <span>Context {percent}%</span>
  </button>;
}

export function ContextLimits({ state }: { state: ChromeSnapshot }) {
  const use = useContextUse(state);
  if (use === undefined) return null;
  return <dl className="context-limit-list">
    <div className="context-limit">
      <dt>Messages</dt>
      <dd><span>{shortTokens(use.message_tokens)} of {shortTokens(use.message_budget)} tokens</span><Bar percent={contextPercent(use)} /></dd>
    </div>
    <div className="context-limit"><dt>Your turns</dt><dd>{use.turns}</dd></div>
    {use.context_tokens === undefined ? null : <div className="context-limit"><dt>Everything sent last time</dt><dd>{shortTokens(use.context_tokens)} tokens</dd></div>}
  </dl>;
}

const ROOM_NOTES = {
  little: "This thread is nearly full. Compact it to make room: the character writes a handover, and the older turns move out.",
  none: "This thread is full. A new message won’t be sent until you compact it.",
} as const;

export function CompactBanner({ state, use }: { state: ChromeSnapshot; use: ThreadContextUse | undefined }) {
  const compacting = useCompacting({ character: state.character, thread: state.thread });
  const busy = useConversationActive({ character: state.character, thread: state.thread });
  if (compacting) return <div className="banner" role="status"><Spinner label="Compacting" />{state.character} is writing the handover. The older turns move out once it’s done.</div>;
  if (use === undefined || use.room === "enough") return null;
  return <div className={`banner ${use.room === "none" ? "halted" : ""}`} role={use.room === "none" ? "alert" : "status"}>{ROOM_NOTES[use.room]}
    <button type="button" className="button" disabled={busy || state.status !== "ready"} onClick={() => openConversationDialog("compact")}>Compact…</button></div>;
}
