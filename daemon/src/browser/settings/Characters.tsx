import { useEffect, useState } from "react";
import type { ChromeSnapshot } from "../workspace.ts";
import { Avatar } from "../ui/avatar.tsx";
import { Dialog, Spinner } from "../ui/controls.tsx";
import { navigate } from "../app/route.ts";
import { perform, workspace } from "../app/state.ts";
import { NewCharacterDialog } from "../sidebar/dialogs.tsx";
import { SettingsSection } from "./layout.tsx";
import { useAction, useOperation } from "./shared.tsx";

function DeleteCharacterDialog({ name, close }: { name: string; close: () => void }) {
  const [confirm, setConfirm] = useState("");
  const [archive, setArchive] = useState("");
  const { busy, run } = useAction();
  return <Dialog title={`Delete ${name}?`} close={close}>
    <form className="form" onSubmit={(event) => { event.preventDefault(); void run(async () => {
      const result = await workspace.actions.run("delete_character", { character: name, confirm, ...(archive.trim() === "" ? {} : { archive: archive.trim() }) });
      await workspace.refreshNavigation();
      close();
      return result.archive === null ? `Deleted ${name}` : `Deleted ${name}; exported to ${result.archive} first`;
    }); }}>
      <p className="form-text">Permanently deletes {name}’s configuration, threads, and memory from the daemon. This cannot be undone unless you export an archive first.</p>
      <label className="field"><span>Export archive first <span className="muted">(optional path on daemon host)</span></span><input className="input mono" value={archive} placeholder="e.g. ~/backups/nova.shore" onChange={(event) => setArchive(event.target.value)} /></label>
      <label className="field"><span>Type <strong>{name}</strong> to confirm</span><input className="input" autoComplete="off" value={confirm} onChange={(event) => setConfirm(event.target.value)} /></label>
      <div className="form-actions"><button type="button" className="button" onClick={close}>Cancel</button><button type="submit" className="button danger" disabled={busy || confirm !== name}>{busy ? "Deleting…" : "Delete character"}</button></div>
    </form>
  </Dialog>;
}

function PromptEditor({ state, name }: { state: ChromeSnapshot; name: string }) {
  const loaded = useOperation(state, "character_prompt", { name }, [name]);
  const [draft, setDraft] = useState<string>();
  const { busy, run } = useAction();
  useEffect(() => { setDraft(undefined); }, [name]);
  if (loaded.error !== "") return null;
  const saved = loaded.data?.content ?? "";
  const value = draft ?? saved;
  const dirty = draft !== undefined && draft !== saved;
  return <div className="form">
    <label className="field">
      <span>System prompt {loaded.data === undefined ? null : <span className="muted mono">({loaded.data.file})</span>}</span>
      <textarea className="input textarea" rows={6} disabled={loaded.data === undefined || busy} placeholder="Write this character’s instructions and personality…" value={value} onChange={(event) => setDraft(event.target.value)} />
    </label>
    <div className="actions-row tight">
      <button type="button" className="button primary" disabled={!dirty || busy} onClick={() => void run(async () => {
        await workspace.actions.run("character_prompt", { name, content: value });
        setDraft(undefined);
        loaded.refresh();
        return `Saved prompt for ${name}`;
      })}>{busy ? "Saving…" : "Save prompt"}</button>
      {dirty ? <button type="button" className="button" disabled={busy} onClick={() => setDraft(undefined)}>Discard</button> : null}
    </div>
  </div>;
}

function CharacterDetails({ state, name }: { state: ChromeSnapshot; name: string }) {
  const info = useOperation(state, "character_info", { name }, [name]);
  const [deleting, setDeleting] = useState(false);
  const details = info.data;
  return <div className="rows padded">
    {info.error === "" ? null : <p className="form-error" role="alert">{info.error}</p>}
    {details === undefined ? info.error === "" ? <Spinner label="Loading character" /> : null : <>
      <PromptEditor state={state} name={name} />
      <dl className="kv">
        <div className="kv-row"><dt>Configuration</dt><dd>{details.has_config_override ? "Custom overrides" : "Shared configuration"}</dd></div>
        <div className="kv-row"><dt>Workspace</dt><dd className="mono">{details.workspace_dir}</dd></div>
        <div className="kv-row"><dt>Config folder</dt><dd className="mono">{details.config_dir}</dd></div>
        <div className="kv-row"><dt>Data folder</dt><dd className="mono">{details.has_data ? details.data_dir : "No data yet"}</dd></div>
        <div className="kv-row"><dt>Prompt files</dt>{details.prompt_files.length === 0 ? <dd>None in workspace</dd> : <dd className="mono">{details.prompt_files.join(", ")}</dd>}</div>
        {details.pending_deferred_edits.length === 0 ? null : <div className="kv-row"><dt>Pending edits</dt><dd className="mono">{details.pending_deferred_edits.join(", ")}</dd></div>}
      </dl>
      <div className="actions-row">
        {state.character === name ? null : <button type="button" className="button" onClick={() => { navigate({ view: "chat" }); perform(() => workspace.openCharacter(name)); }}>Open threads</button>}
        <button type="button" className="button danger-outline" onClick={() => setDeleting(true)}>Delete…</button>
      </div>
    </>}
    {deleting ? <DeleteCharacterDialog name={name} close={() => setDeleting(false)} /> : null}
  </div>;
}

export function CharactersPage({ state }: { state: ChromeSnapshot }) {
  const [selected, setSelected] = useState(state.character ?? state.characters[0]?.name ?? null);
  const [creating, setCreating] = useState(false);
  const current = state.characters.some((item) => item.name === selected) ? selected : state.characters[0]?.name ?? null;
  return <>
    <p className="settings-description">Create characters, edit their system prompts, or remove them.</p>
    <SettingsSection title="All characters" actions={<button type="button" className="button" onClick={() => setCreating(true)}>New character</button>}>
      <div className="character-grid" role="listbox" aria-label="Characters">
        {state.characters.map((character) => <button key={character.name} type="button" role="option" aria-selected={character.name === current} className={`character-card ${character.name === current ? "on" : ""}`} onClick={() => setSelected(character.name)}>
          <Avatar name={character.name} avatar={character.avatar} size={40} /><span>{character.name}</span>{character.name === state.character ? <span className="tag">active</span> : null}
        </button>)}
      </div>
      {state.characters.length === 0 ? <p className="settings-empty">No characters yet.</p> : null}
    </SettingsSection>
    {current === null ? null : <SettingsSection title={current}><CharacterDetails key={current} state={state} name={current} /></SettingsSection>}
    {creating ? <NewCharacterDialog close={() => setCreating(false)} /> : null}
  </>;
}
