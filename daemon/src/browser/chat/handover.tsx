import { useState } from "react";
import { workspace } from "../app/state.ts";
import { Markdown } from "../markdown.tsx";
import { Icon } from "../ui/icons.tsx";
import { Form, useSubmit } from "./dialogs.tsx";

function HandoverDialog({ text, close }: { text: string; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [draft, setDraft] = useState(text);
  return <Form title={text === "" ? "Add a handover" : "Edit the handover"} close={close} busy={busy} error={error} action="Save" disabled={draft.trim() === text.trim()} submit={() => run(async () => {
    await workspace.actions.run("segments", { action: "handover", value: draft.trim() === "" ? null : draft.trim() });
    return undefined;
  })}>
    <label className="field"><span>Handover</span><textarea className="input textarea handover-text" data-autofocus rows={16} value={draft} onChange={(event) => setDraft(event.target.value)} /></label>
    <p className="form-hint">The thread opens with this in place of the turns that were compacted. A change counts from the next message, which misses the prompt cache. Leave it empty to remove it.</p>
  </Form>;
}

export function HandoverCard({ title, detail, text, open = false, edit }: { title: string; detail: string; text: string; open?: boolean; edit?: { ready: boolean } }) {
  const [editing, setEditing] = useState(false);
  return <>
    <div className="handover-card">
      <details open={open}>
        <summary>
          <Icon name="compact" size={18} />
          <span className="handover-card-text"><b>{title}</b><span className="handover-card-detail">{detail}</span></span>
        </summary>
        <div className="handover-card-body prose"><Markdown text={text} /></div>
      </details>
      {edit === undefined ? null : <button type="button" className="button ghost" disabled={!edit.ready} onClick={() => setEditing(true)}>Edit</button>}
    </div>
    {editing ? <HandoverDialog text={text} close={() => setEditing(false)} /> : null}
  </>;
}

export function AddHandover({ ready }: { ready: boolean }) {
  const [editing, setEditing] = useState(false);
  return <>
    <button type="button" className="button ghost handover-add" disabled={!ready} onClick={() => setEditing(true)}>Add a handover</button>
    {editing ? <HandoverDialog text="" close={() => setEditing(false)} /> : null}
  </>;
}
