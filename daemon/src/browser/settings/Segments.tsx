import { useEffect, useState } from "react";
import type { SegmentInspection, SegmentSummary, ThreadView } from "../../protocol/operations.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { Markdown } from "../markdown.tsx";
import { Spinner } from "../ui/controls.tsx";
import { errorText, perform, workspace } from "../app/state.ts";
import { navigate } from "../app/route.ts";
import { SettingsSection } from "./layout.tsx";
import { turnCount } from "../chat/transcript.ts";
import { threadLabel } from "../sidebar/Sidebar.tsx";
import { formatTime, Loading, NeedsCharacter, useAction } from "./shared.tsx";
import { Form, useSubmit } from "../chat/dialogs.tsx";
import { askPurge, PURGED_EVENT } from "../chat/purge.tsx";

function TextEdit({ label, value, save, busy }: { label: string; value: string | null; save: (value: string) => void; busy: boolean }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value ?? "");
  if (!editing) return <button type="button" className="button ghost" onClick={() => { setText(value ?? ""); setEditing(true); }}>{value === null ? `Add ${label.toLowerCase()}` : `Edit ${label.toLowerCase()}`}</button>;
  return <form className="inline-form" onSubmit={(event) => { event.preventDefault(); save(text); setEditing(false); }}>
    <input className="input" aria-label={label} autoFocus value={text} onChange={(event) => setText(event.target.value)} />
    <button type="button" className="button" onClick={() => setEditing(false)}>Cancel</button><button type="submit" className="button primary" disabled={busy}>Save</button>
  </form>;
}

interface Listed { thread: string; name: string; segment: SegmentSummary }

const ALL_THREADS = "";

function newestFirst(a: Listed, b: Listed): number {
  const ended = (listed: Listed) => listed.segment.last_message_at ?? listed.segment.compacted_at;
  return ended(b).localeCompare(ended(a)) || b.segment.index - a.segment.index;
}

interface Loaded { listed: Listed[]; failed: Map<string, string> }

function useSegments(state: ChromeSnapshot) {
  const [loaded, setLoaded] = useState<Loaded>();
  const [version, setVersion] = useState({});
  const wanted = JSON.stringify(state.threads.map((thread) => [thread.id, threadLabel(thread)]));
  useEffect(() => {
    if (state.character === null || state.status !== "ready") return;
    let alive = true;
    const threads = JSON.parse(wanted) as [string, string][];
    void Promise.all(threads.map(async ([thread, name]): Promise<{ listed: Listed[]; failed?: [string, string] }> => {
      try {
        const result = await workspace.actions.run("segments", { thread });
        return { listed: "segments" in result ? result.segments.map((segment) => ({ thread, name, segment })) : [] };
      } catch (failure) {
        return { listed: [], failed: [thread, errorText(failure)] };
      }
    })).then((outcomes) => {
      if (alive) setLoaded({ listed: outcomes.flatMap((outcome) => outcome.listed).sort(newestFirst), failed: new Map(outcomes.flatMap((outcome) => outcome.failed === undefined ? [] : [outcome.failed])) });
    });
    return () => { alive = false; };
  }, [state.status, state.character, wanted, version]);
  useEffect(() => {
    const purged = () => { setVersion({}); };
    addEventListener(PURGED_EVENT, purged);
    return () => removeEventListener(PURGED_EVENT, purged);
  }, []);
  return { loaded, refresh: () => { setVersion({}); } };
}

function Segment({ listed: { thread, name, segment }, named, open: openInChat, changed }: { listed: Listed; named: boolean; open: () => Promise<void>; changed: () => void }) {
  const [open, setOpen] = useState(false);
  const [inspection, setInspection] = useState<SegmentInspection>();
  const { busy, run } = useAction();
  const writing = useAction();
  const [replacing, setReplacing] = useState(false);
  const replace = useSubmit(() => setReplacing(false));
  const autoLabel = async () => {
    await workspace.actions.run("segments", { action: "label", index: segment.index, thread, auto: true, replace: segment.label !== null });
    changed();
    return undefined;
  };
  const act = (action: "exclude" | "include" | "label" | "note", value?: string) => void run(async () => {
    await workspace.actions.run("segments", { action, index: segment.index, thread, ...(value === undefined ? {} : { value }) });
    changed();
    return action === "exclude" ? `Segment ${String(segment.index)} excluded from search` : action === "include" ? `Segment ${String(segment.index)} included in search` : undefined;
  });
  const show = () => {
    setOpen(!open);
    if (!open && inspection === undefined) void run(async () => {
      const result = await workspace.actions.run("segments", { action: "show", index: segment.index, thread });
      if ("messages" in result) setInspection(result);
      return undefined;
    });
  };
  return <div className={`segment ${segment.excluded ? "excluded" : ""}`}>
    <div className="segment-head">
      <div>
        <div className="setting-label">{segment.label ?? `Segment ${String(segment.index)}`}{segment.excluded ? <span className="tag muted-tag">excluded</span> : null}</div>
        <div className="setting-description">{named ? `${name} · ` : ""}{turnCount(segment.turn_count)} · {formatTime(segment.first_message_at)} – {formatTime(segment.last_message_at)} · compacted {formatTime(segment.compacted_at)}</div>
        {segment.note === null ? null : <div className="setting-description">Note: {segment.note}</div>}
      </div>
    </div>
    <div className="actions-row tight">
      <button type="button" className="button" aria-expanded={open} onClick={show}>{open ? "Hide" : "View"}</button>
      <button type="button" className="button ghost" onClick={() => perform(async () => { await openInChat(); navigate({ view: "chat" }); })}>Open in chat</button>
      <button type="button" className="button ghost" disabled={busy} onClick={() => act(segment.excluded ? "include" : "exclude")}>{segment.excluded ? "Include in search" : "Exclude from search"}</button>
      <TextEdit label="Label" value={segment.label} busy={busy} save={(value) => act("label", value)} />
      <button type="button" className="button ghost" disabled={writing.busy} onClick={() => { if (segment.label === null) void writing.run(autoLabel); else setReplacing(true); }}>{writing.busy ? "Labelling…" : "Auto-label"}</button>
      <TextEdit label="Note" value={segment.note} busy={busy} save={(value) => act("note", value)} />
      <button type="button" className="button ghost" onClick={() => askPurge({ kind: "segment", thread, index: segment.index })}>Purge…</button>
    </div>
    {replacing ? <Form title="Replace this label?" close={() => setReplacing(false)} action="Replace" busy={replace.busy} error={replace.error} submit={() => replace.run(autoLabel)}>
      <p className="form-text">The chat model will read the segment and write a new label in place of “{segment.label}”.</p>
    </Form> : null}
    {open ? <div className="segment-body">
      {segment.memory_after === null ? null : <><div className="tool-label">Memory after this segment</div><div className="readout prose-readout"><Markdown text={segment.memory_after} /></div></>}
      {inspection === undefined ? <Spinner label="Loading messages" /> : <div className="segment-messages">{inspection.messages.map((message) => <div key={message.msg_id} className="segment-message"><span className="setting-label">{message.role === "user" ? "You" : message.role === "assistant" ? inspection.character : "System"}</span><Markdown text={message.content} /></div>)}</div>}
    </div> : null}
  </div>;
}

export function SegmentsPage({ state }: { state: ChromeSnapshot }) {
  const [picked, setPicked] = useState<string>();
  const current = state.thread ?? "main";
  const shown = picked ?? current;
  const { loaded, refresh } = useSegments(state);
  if (state.character === null) return <NeedsCharacter />;
  const listed = loaded?.listed;
  const error = loaded === undefined ? "" : shown === ALL_THREADS ? [...loaded.failed.values()][0] ?? "" : loaded.failed.get(shown) ?? "";
  const compacted = new Set(listed?.map((item) => item.thread));
  const offered = state.threads.filter((thread) => thread.id === current || compacted.has(thread.id));
  const archived = offered.filter((thread) => thread.archived !== undefined);
  const option = (thread: ThreadView) => <option key={thread.id} value={thread.id}>{threadLabel(thread)}</option>;
  const visible = shown === ALL_THREADS ? listed : listed?.filter((item) => item.thread === shown);
  const openIn = (thread: string, index: number) => async () => {
    if (thread !== current) await workspace.openThread(thread);
    await workspace.openSegment(index);
  };
  const picker = <select className="select" aria-label="Thread" value={shown} onChange={(event) => setPicked(event.target.value)}>
    <option value={ALL_THREADS}>All threads</option>
    {offered.filter((thread) => thread.archived === undefined).map(option)}
    {archived.length === 0 ? null : <optgroup label="Archived">{archived.map(option)}</optgroup>}
  </select>;
  return <>
    <p className="settings-description">When a thread is compacted, its older turns become a segment. The character can search segments for past conversations, unless you exclude one from search.</p>
    <SettingsSection title={`Segments in ${state.character}`} actions={picker}>
      <Loading error={error} ready={visible !== undefined}>
        {visible?.length === 0 ? <p className="settings-empty">No segments yet. They appear when a thread is compacted.</p> : null}
        <div className="segment-list">{visible?.map((item) => <Segment key={`${item.thread}/${String(item.segment.index)}`} listed={item} named={shown === ALL_THREADS} open={openIn(item.thread, item.segment.index)} changed={refresh} />)}</div>
      </Loading>
    </SettingsSection>
  </>;
}
