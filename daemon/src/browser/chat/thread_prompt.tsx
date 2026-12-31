import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ThreadPinStatus, ThreadPromptView } from "../../protocol/operations.ts";
import { errorText, workspace } from "../app/state.ts";
import { Dialog, Spinner } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";

const SHOWN_FILES = 100;

export function threadPinList(text: string): string[] {
  return text.split("\n").map((line) => line.trim()).filter((line) => line !== "");
}

export function pinSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  const tenths = Math.floor(bytes * 10 / 1024);
  return tenths % 10 === 0 ? `${String(tenths / 10)} KB` : `${(tenths / 10).toFixed(1)} KB`;
}

const OVER = "exceeds the project file size limit";

function pinState(pin: ThreadPinStatus): { text: string; tone: "" | "warn" | "danger" | "quiet" } {
  if (pin.shown === "nothing") {
    return pin.pin.startsWith("!") ? { text: "runs on next message", tone: "quiet" } : { text: "empty or not found in workspace", tone: "danger" };
  }
  const size = pinSize(pin.bytes);
  if (pin.shown === "cut") return { text: `${size} · truncated (${OVER})`, tone: "warn" };
  if (pin.shown === "left_out") return { text: `${size} · omitted (${OVER})`, tone: "danger" };
  return pin.changed ? { text: `${size} · modified (refresh to update)`, tone: "warn" } : { text: size, tone: "" };
}

export function SavedPins({ pins }: { pins: readonly ThreadPinStatus[] }) {
  return <ul className="pin-status" aria-label="Project files">
    {pins.map((pin) => {
      const state = pinState(pin);
      return <li key={pin.pin} className="pin-status-row"><span className="pin-path mono">{pin.pin}</span><span className={`pin-state ${state.tone}`}>{state.text}</span></li>;
    })}
  </ul>;
}

function FilePicker({ pinned, pick, close }: { pinned: readonly string[]; pick: (path: string) => void; close: () => void }) {
  const [files, setFiles] = useState<readonly string[]>();
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    workspace.actions.run("workspace_files", {})
      .then((listing) => { setFiles(listing.files); })
      .catch((failure: unknown) => { setError(errorText(failure)); });
  }, []);
  const needle = query.trim().toLowerCase();
  const matching = useMemo(() => (files ?? []).filter((file) => file.toLowerCase().includes(needle)), [files, needle]);
  return <Dialog title="Add file" close={close} wide>
    <p className="form-text">Hidden files, images, and videos are omitted. Any path, [[link]], or !command can still be entered manually.</p>
    <div className="picker-tools">
      <label className="sidebar-search picker-search"><Icon name="search" size={16} /><input type="search" data-autofocus aria-label="Search workspace files" placeholder="Search workspace files" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
    </div>
    {error === "" ? null : <p className="form-error" role="alert">{error}</p>}
    <div className="picker-list" role="listbox" aria-label="Workspace files">
      {files === undefined ? error === "" ? <div className="picker-empty"><Spinner label="Loading files" /></div> : null
        : matching.length === 0 ? <p className="picker-empty">No files match.</p>
        : matching.slice(0, SHOWN_FILES).map((file) => {
          const on = pinned.includes(file);
          return <button key={file} type="button" role="option" aria-selected={on} className="picker-item" disabled={on} onClick={() => { pick(file); close(); }}>
            <span className="picker-name mono">{file}</span>
            {on ? <Icon name="check" size={16} className="picker-check" /> : null}
          </button>;
        })}
      {matching.length > SHOWN_FILES ? <p className="picker-empty">{matching.length - SHOWN_FILES} more; type to filter.</p> : null}
    </div>
  </Dialog>;
}

export function PinsField({ label, value, change, note, hint, children }: { label: string; value: string; change: (value: string) => void; note: string; hint?: string; children?: ReactNode }) {
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<{ file: string }>();
  const box = useRef<HTMLTextAreaElement>(null);
  const pinned = threadPinList(value);
  useEffect(() => {
    if (picked !== undefined) box.current?.focus();
  }, [picked]);
  return <>
    <label className="field"><span>{label} <span className="muted">({note})</span></span><textarea ref={box} className="input textarea mono" rows={3} wrap="off" placeholder={"stories/lighthouse.md\n!git log --oneline -5\n[[lighthouse/]]"} value={value} onChange={(event) => change(event.target.value)} /></label>
    {hint === undefined ? null : <p className="form-hint">{hint}</p>}
    <div className="pin-actions">
      <button type="button" className="button" onClick={() => setPicking(true)}>Add file…</button>
      {children}
    </div>
    {picking ? <FilePicker pinned={pinned} close={() => setPicking(false)} pick={(file) => { change([...pinned, file].join("\n")); setPicked({ file }); }} /> : null}
  </>;
}

const OPEN_PARTS = new Set(["current_thread", "pinned_threads", "recent_threads", "project_list", "reminders", "project", "shell", "text_before_tools"]);

export function ThreadPromptDialog({ label, view, replying, refresh, close }: {
  label: string; view: ThreadPromptView; replying: boolean; refresh: () => Promise<void>; close: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refreshNow = () => {
    setBusy(true); setError("");
    void refresh().catch((failure: unknown) => setError(errorText(failure))).finally(() => setBusy(false));
  };
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  return <Dialog title={`System prompt for “${label}”`} close={close} wide footer={<div className="prompt-refresh">
    <p className="form-hint">{view.kept === true
      ? "Refreshes automatically when compacting this thread. Changes after the prompt cache expires are sent as a note with the next message. Refreshing now re-reads files and re-runs commands, which invalidates the prompt cache and earlier thinking on the next message."
      : "Refreshes automatically after the prompt cache expires and when compacting this thread. Refreshing now re-reads files and re-runs commands, which invalidates the prompt cache on the next message."}</p>
    {error === "" ? null : <p className="form-error" role="alert">{error}</p>}
    <button type="button" className="button" disabled={busy || replying} onClick={refreshNow}>{busy ? "Refreshing…" : "Refresh now"}</button>
  </div>}>
    <p className="form-text">The system prompt sent with the next message in this thread. Per-message notes and tool schemas are excluded.</p>
    {view.pins.length === 0 ? null : <SavedPins pins={view.pins} />}
    {view.parts.length === 0 ? <p className="form-text">This thread has no system prompt.</p> : view.parts.map((part) =>
      <details key={part.label} className="disclosure payload prompt-part" open={OPEN_PARTS.has(part.label)}>
        <summary><span className="mono">{part.label}</span> <span className="muted">{pinSize(bytes(part.text))}</span>{part.changed ? <span className="tag">modified (refresh to update)</span> : null}</summary>
        <pre className="readout">{part.text}</pre>
      </details>)}
    {view.handover === null ? null : <>
      <p className="form-text">The conversation begins with this handover in place of compacted turns:</p>
      <details className="disclosure payload prompt-part">
        <summary><span className="mono">handover</span> <span className="muted">{pinSize(bytes(view.handover))}</span></summary>
        <pre className="readout">{view.handover}</pre>
      </details>
    </>}
  </Dialog>;
}
