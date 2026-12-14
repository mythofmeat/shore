import { useEffect, useState } from "react";
import type { Purged, PurgeCommit, PurgeReader } from "../../protocol/operations.ts";
import { pushUndo } from "../../commands/purge_undo.ts";
import { Dialog } from "../ui/controls.tsx";
import { errorText, perform, workspace } from "../app/state.ts";
import { Form } from "./dialogs.tsx";
import { showWorkspaceNote } from "./actions.ts";
import { timeLabel } from "./transcript.ts";

export type PurgeRequest =
  | { kind: "reply" | "message"; ref: string }
  | { kind: "segment"; thread: string; index: number }
  | { kind: "rollback" };

export const PURGE_EVENT = "shore:purge";
export const PURGED_EVENT = "shore:purged";

export function askPurge(request: PurgeRequest): void {
  dispatchEvent(new CustomEvent<PurgeRequest>(PURGE_EVENT, { detail: request }));
}

const LEFT_BEHIND = "what it posted in other threads, the commits it made that weren't pushed, the model sessions that held it, Claude Code's files for them, the calls captured from then on in its thread, sent pictures nothing else shows, and its lines in the chat log database. Freed space is wiped, and this can't be undone.";

const ASKED: Readonly<Record<Exclude<PurgeRequest["kind"], "rollback" | "segment">, { title: string; text: string }>> = {
  reply: { title: "Purge this reply?", text: `The reply goes with its tool calls and everything it left behind: ${LEFT_BEHIND}` },
  message: { title: "Purge your message and the replies to it?", text: `Your message goes with the replies to it, up to your next message, and everything they left behind: ${LEFT_BEHIND}` },
};

const REMOVED: readonly (readonly [keyof Omit<Purged["removed"], "messages">, string, string])[] = [
  ["sessions", "model session", "model sessions"],
  ["transcript_entries", "stored transcript entry", "stored transcript entries"],
  ["claude_code_files", "Claude Code file", "Claude Code files"],
  ["captures", "captured call", "captured calls"],
  ["pictures", "sent picture", "sent pictures"],
  ["commits", "commit", "commits"],
];

const MATCHED: Readonly<Record<PurgeReader["matched"], string>> = { id: "names a purged message", time: "looked at the purged time", text: "quotes purged words" };

function many(count: number, one: string, more: string): string {
  return `${String(count)} ${count === 1 ? one : more}`;
}

function RollbackFields({ value, change }: { value: string; change: (value: string) => void }) {
  return <>
    <p className="form-text">{`Every reply and wake that began at or after this time goes, in every thread and compacted segment, with your messages among them and everything they left behind: ${LEFT_BEHIND}`}</p>
    <label className="field"><span>From</span><input className="input" type="datetime-local" data-autofocus value={value} onChange={(event) => change(event.target.value)} /></label>
  </>;
}

function argsOf(request: PurgeRequest, since: string) {
  if (request.kind === "segment") return { segment: request.index, thread: request.thread };
  if (request.kind === "rollback") return { since: new Date(since).toISOString() };
  return { refs: [request.ref] };
}

function PurgeForm({ request, close, done }: { request: PurgeRequest; close: () => void; done: (result: Purged) => void }) {
  const [since, setSince] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = () => {
    setBusy(true); setError("");
    void (async () => {
      try { done(await workspace.actions.run("purge", argsOf(request, since))); }
      catch (failure) { setError(errorText(failure)); setBusy(false); }
    })();
  };
  const rollback = request.kind === "rollback";
  const title = rollback ? "Roll back to a time" : request.kind === "segment" ? `Purge segment ${String(request.index)}?` : ASKED[request.kind].title;
  return <Form title={title} close={close} submit={submit} busy={busy} error={error} action={rollback ? "Roll back" : "Purge"} danger disabled={rollback && Number.isNaN(Date.parse(since))}>
    {rollback ? <RollbackFields value={since} change={setSince} />
      : <p className="form-text">{request.kind === "segment" ? `Every message in it goes, with everything they left behind: ${LEFT_BEHIND} The segment stays in the list, empty, without its handover and excluded from search.` : ASKED[request.kind].text}</p>}
  </Form>;
}

function CommitRow({ commit }: { commit: PurgeCommit }) {
  const undo = pushUndo(commit);
  return <li className="purge-commit">
    <span>{commit.repo} · {commit.ref.replace(/^refs\/(heads|remotes)\//, "")} · {commit.from.slice(0, 12)}..{commit.to.slice(0, 12)}</span>
    {undo === undefined ? null : <code className="purge-undo">{undo}</code>}
  </li>;
}

function PurgedDialog({ result, close }: { result: Purged; close: () => void }) {
  const lines = result.threads.filter((each) => each.deleted.length > 0).map((each) => `${many(each.deleted.length, "message", "messages")} from ${each.segment === null ? `“${each.thread}”` : `segment ${String(each.segment)} of “${each.thread}”`}`);
  const elsewhere = result.removed.messages - result.threads.reduce((sum, each) => sum + each.deleted.length, 0);
  if (elsewhere > 0) lines.push(`${many(elsewhere, "message", "messages")} it posted in other threads`);
  const also = REMOVED.filter(([key]) => result.removed[key] > 0).map(([key, one, more]) => many(result.removed[key], one, more));
  const open = (thread: string) => { close(); perform(() => workspace.openThread(thread)); };
  return <Dialog title="Purged" close={close} wide footer={<button type="button" className="button primary" data-autofocus onClick={close}>Done</button>}>
    <div className="purge-result">
      <ul className="purge-list">{lines.map((line) => <li key={line}>{line}</li>)}</ul>
      {also.length === 0 ? null : <p className="form-text">Also removed {also.join(", ")}.</p>}
      {result.pushed.length === 0 ? null : <section aria-label="Pushed commits">
        <h3 className="purge-heading">Pushed, so left in place</h3>
        <p className="form-text">The command under each takes it back off the remote.</p>
        <ul className="purge-list">{result.pushed.map((commit) => <CommitRow key={`${commit.repo} ${commit.ref}`} commit={commit} />)}</ul>
      </section>}
      {result.moved.length === 0 ? null : <section aria-label="Changed branches">
        <h3 className="purge-heading">Changed since, so left in place</h3>
        <ul className="purge-list">{result.moved.map((commit) => <CommitRow key={`${commit.repo} ${commit.ref}`} commit={commit} />)}</ul>
      </section>}
      {result.readers.length === 0 ? null : <section aria-label="Later turns that read it">
        <h3 className="purge-heading">Later turns that read it</h3>
        <p className="form-text">These may still carry some of what was purged.</p>
        <ul className="purge-list">{result.readers.map((reader) => <li key={`${reader.thread} ${reader.msg_id} ${reader.tool}`}>
          <button type="button" className="link-button" onClick={() => open(reader.thread)}>“{reader.thread}”</button> · <time dateTime={reader.at}>{timeLabel(reader.at)}</time> · {reader.tool}, {MATCHED[reader.matched]}
        </li>)}</ul>
      </section>}
      {result.handovers.length === 0 ? null : <section aria-label="Handovers written since">
        <h3 className="purge-heading">Handovers written since</h3>
        <p className="form-text">These may still tell of what was purged. The latest can be edited at the top of its thread.</p>
        <ul className="purge-list">{result.handovers.map(({ thread, segment }) => <li key={`${thread} ${String(segment)}`}>
          <button type="button" className="link-button" onClick={() => open(thread)}>“{thread}”</button> · segment {segment}
        </li>)}</ul>
      </section>}
    </div>
  </Dialog>;
}

export function PurgeDialogs() {
  const [request, setRequest] = useState<PurgeRequest | null>(null);
  const [result, setResult] = useState<Purged | null>(null);
  useEffect(() => {
    const ask = (event: Event) => { setResult(null); setRequest((event as CustomEvent<PurgeRequest>).detail); };
    addEventListener(PURGE_EVENT, ask);
    return () => removeEventListener(PURGE_EVENT, ask);
  }, []);
  const done = (purged: Purged) => {
    setRequest(null);
    setResult(purged);
    for (const each of purged.threads) showWorkspaceNote(each.workspace);
    dispatchEvent(new Event(PURGED_EVENT));
    void workspace.refreshThreads();
  };
  if (result !== null) return <PurgedDialog result={result} close={() => setResult(null)} />;
  return request === null ? null : <PurgeForm request={request} close={() => setRequest(null)} done={done} />;
}
