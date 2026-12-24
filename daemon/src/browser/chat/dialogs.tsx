import { useEffect, useState, type ReactNode } from "react";
import type { ChromeSnapshot } from "../workspace.ts";
import { Dialog } from "../ui/controls.tsx";
import { toasts } from "../ui/toast.tsx";
import { conversation, errorText, replyMarks, streamReplies, useConversationActive, workspace } from "../app/state.ts";
import { useReplyMarks } from "./marks.tsx";
import { threadLabel } from "../sidebar/order.ts";
import { compactionSummary } from "./transcript.ts";
import { ContextLimits } from "./context_use.tsx";
import { useCompacting, whileCompacting } from "./compacting.ts";

export type ConversationDialog = "compact" | "take" | "system";

export function useSubmit(close: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = (work: () => Promise<string | undefined>) => {
    setBusy(true); setError("");
    void work().then((message) => { if (message !== undefined) toasts.show(message); close(); }).catch((failure: unknown) => setError(errorText(failure))).finally(() => setBusy(false));
  };
  return { busy, error, run };
}

export function Form({ title, close, submit, busy, error, action, danger = false, disabled = false, children }: {
  title: string; close: () => void; submit: () => void; busy: boolean; error: string; action: string; danger?: boolean; disabled?: boolean; children: ReactNode;
}) {
  return <Dialog title={title} close={close}>
    <form className="form" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      {children}
      {error === "" ? null : <p className="form-error" role="alert">{error}</p>}
      <div className="form-actions"><button type="button" className="button" onClick={close}>Cancel</button><button type="submit" className={`button ${danger ? "danger" : "primary"}`} disabled={busy || disabled}>{busy ? "Working…" : action}</button></div>
    </form>
  </Dialog>;
}


function TakeForm({ close, busy, error }: { close: () => void; busy: boolean; error: string }) {
  useReplyMarks();
  const [text, setText] = useState("");
  const [tags, setTags] = useState<readonly string[]>([]);
  useEffect(() => { void replyMarks.loadTags().catch(() => {}); }, []);
  const offered = replyMarks.tags("dislike");
  return <Form title="Another take" close={close} busy={busy} error={error} action="Generate another take" submit={() => {
    close();
    void conversation.regenerate({ anotherTake: true, reason: text, tags }, streamReplies()).catch((failure: unknown) => toasts.show(errorText(failure), "error"));
  }}>
    <p className="form-text">Generates a new response while showing previous attempts so the model avoids repeating them. Providing feedback marks the current response as disliked.</p>
    <p className="form-hint">To regenerate from scratch without previous attempts, use the Regenerate button on the last response.</p>
    {offered.length === 0 ? null : <div className="mark-tags" role="group" aria-label="Reasons">
      {offered.map((tag) => <button key={tag} type="button" className={`mark-tag ${tags.includes(tag) ? "on" : ""}`} aria-pressed={tags.includes(tag)} onClick={() => setTags(tags.includes(tag) ? tags.filter((item) => item !== tag) : [...tags, tag])}>{tag}</button>)}
    </div>}
    <label className="field"><span>Feedback on current response <span className="muted">(optional)</span></span><textarea className="input textarea" data-autofocus rows={4} value={text} onChange={(event) => setText(event.target.value)} /></label>
  </Form>;
}

async function resync(state: ChromeSnapshot): Promise<void> {
  await workspace.refreshThreads();
  if (state.thread !== null) await workspace.actions.run("switch_thread", { name: state.thread, resync: true });
}

function viewing(state: ChromeSnapshot): boolean {
  const now = workspace.getSnapshot();
  return now.character === state.character && now.thread === state.thread;
}

async function compactInBackground(state: ChromeSnapshot, label: string, work: () => Promise<string>): Promise<void> {
  try {
    const message = await whileCompacting({ character: state.character, thread: state.thread }, work);
    toasts.show(viewing(state) ? message : `“${label}”: ${message}`);
  } catch (failure) { toasts.show(errorText(failure), "error"); }
}

export function ConversationDialogs({ dialog, state, close }: { dialog: ConversationDialog; state: ChromeSnapshot; close: () => void }) {
  const thread = state.threads.find((item) => item.id === state.thread);
  const { busy, error, run } = useSubmit(close);
  const replying = useConversationActive({ character: state.character, thread: state.thread });
  const [text, setText] = useState("");
  const [turns, setTurns] = useState("");
  const [handover, setHandover] = useState(true);
  const compacting = useCompacting(state);
  const label = thread === undefined ? state.thread ?? "" : threadLabel(thread);
  switch (dialog) {
    case "compact": return <Form title="Compact thread" close={close} busy={busy} error={error} action="Compact" disabled={replying || compacting || state.status !== "ready"} submit={() => {
      const work = async () => {
        const focus = text.trim();
        const report = await workspace.actions.run("compact", { ...(turns === "" ? {} : { keep_turns: Number(turns) }), ...(!handover ? { handover } : focus === "" ? {} : { focus }) });
        if (viewing(state)) await resync(state);
        return compactionSummary(report);
      };
      if (!handover) { run(work); return; }
      close();
      void compactInBackground(state, label, work);
    }}>
      <ContextLimits state={state} />
      <p className="form-text">{handover
        ? `${state.character ?? ""} will summarize the thread into a handover (this may take a minute). Older turns move into a segment accessible at the top of the thread, replaced in context by an editable handover.`
        : `Older turns ${state.handover === null ? "" : "and the current handover "}move into a segment accessible at the top of the thread.`} Unread replies and subsequent turns are preserved.</p>
      <label className="check"><input type="checkbox" checked={handover} onChange={(event) => setHandover(event.target.checked)} />Generate handover</label>
      {handover ? <label className="field"><span>Focus <span className="muted">(optional)</span></span><textarea className="input textarea" rows={2} placeholder="Topics or details the handover should emphasize" value={text} onChange={(event) => setText(event.target.value)} /></label> : null}
      <label className="field"><span>Turns to keep <span className="muted">(optional)</span></span><input className="input" inputMode="numeric" placeholder="Configured default" value={turns} onChange={(event) => setTurns(event.target.value.replace(/\D/g, ""))} /></label>
    </Form>;
    case "take": return <TakeForm close={close} busy={busy} error={error} />;
    case "system": return <Form title="Add system message" close={close} busy={busy} error={error} action="Add" disabled={text.trim() === ""} submit={() => run(async () => {
      await workspace.actions.run("inject_system", { text: text.trim() }); return undefined;
    })}>
      <label className="field"><span>Message</span><textarea className="input textarea" data-autofocus rows={4} value={text} onChange={(event) => setText(event.target.value)} /></label>
      <p className="form-hint">Appends a system message to the thread without triggering a reply.</p>
    </Form>;
  }
}
