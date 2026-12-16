import { useState } from "react";
import type { ProjectChangeView, ProjectView } from "../../protocol/operations.ts";
import { navigate } from "../app/route.ts";
import { workspace } from "../app/state.ts";
import { Form, useSubmit } from "../chat/dialogs.tsx";
import { ModelPicker, shortModel } from "../chat/models.tsx";
import { PinsField, threadPinList } from "../chat/thread_prompt.tsx";
import { useAction } from "../settings/shared.tsx";
import { FolderField } from "../sidebar/folders.tsx";
import { folderNames, projectThreads, runningIn, threadLabel } from "../sidebar/order.ts";
import { Replying } from "../sidebar/ThreadRow.tsx";
import { useNow } from "../sidebar/row_time.ts";
import { Icon } from "../ui/icons.tsx";
import { ReminderRow } from "./ActivityPage.tsx";
import { openThreadNamed, Page, PageTitle, Section, shortDay, type Frame } from "./Page.tsx";
import type { ChromeSnapshot } from "../workspace.ts";

function listed(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

export function changeWords(change: ProjectChangeView, character: string): string {
  const who = change.by === "user" ? "You" : character;
  if (change.made === true) return `${who} created the project`;
  if (change.renamed !== undefined) return `${who} renamed it “${change.renamed}”`;
  if (change.instructions !== undefined) return `${who} ${{ set: "added", changed: "changed", cleared: "cleared" }[change.instructions]} the instructions`;
  if (change.archived !== undefined) return `${who} ${change.archived ? "archived" : "unarchived"} it`;
  if (change.folder !== undefined) return change.folder === "" ? `${who} removed it from its folder` : `${who} moved it to ${change.folder}`;
  if (change.model !== undefined) return change.model === "" ? `${who} cleared the model` : `${who} set the model to ${shortModel(change.model)}`;
  const added = change.added ?? [];
  const removed = change.removed ?? [];
  const parts = [added.length === 0 ? [] : [`added ${listed(added)}`], removed.length === 0 ? [] : [`removed ${listed(removed)}`]].flat();
  return parts.length === 0 ? `${who} reordered the files` : `${who} ${parts.join(" and ")}`;
}

export function ProjectDialog({ state, project, folder: startIn, folders = [], close }: { state: ChromeSnapshot; project?: ProjectView; folder?: string | undefined; folders?: readonly string[]; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [model, setModel] = useState<string | null>(project?.chat_model ?? null);
  const [picking, setPicking] = useState(false);
  const character = state.character ?? "the character";
  const [name, setName] = useState(project?.name ?? "");
  const [folder, setFolder] = useState(project?.folder ?? startIn ?? "");
  const filed = folder.trim() === "" ? null : folder.trim();
  const [instructions, setInstructions] = useState(project?.instructions ?? "");
  const [files, setFiles] = useState((project?.files ?? []).join("\n"));
  return <Form title={project === undefined ? "New project" : `Edit ${project.name}`} close={close} busy={busy} error={error} action={project === undefined ? "Create" : "Save"} disabled={name.trim() === ""} submit={() => run(async () => {
    const listing = project === undefined
      ? await workspace.actions.run("create_project", { name: name.trim(), ...(filed === null ? {} : { folder: filed }), instructions: instructions.trim(), files: threadPinList(files), ...(model === null ? {} : { model }) })
      : await workspace.actions.run("edit_project", { id: project.id, name: name.trim(), folder: filed, instructions: instructions.trim() === "" ? null : instructions.trim(), files: threadPinList(files), ...(model === (project.chat_model ?? null) ? {} : { model }) });
    workspace.noteProjects(listing.projects);
    if (project === undefined) {
      const made = listing.projects.find((each) => each.name === name.trim());
      if (made !== undefined) navigate({ view: "project", id: made.id });
    }
    return undefined;
  })}>
    <label className="field"><span>Name</span><input className="input" data-autofocus value={name} onChange={(event) => setName(event.target.value)} /></label>
    <FolderField value={folder} change={setFolder} folders={folders} />
    <label className="field"><span>Instructions <span className="muted">(optional)</span></span><textarea className="input textarea" rows={4} value={instructions} placeholder="Instructions shared across all threads in this project" onChange={(event) => setInstructions(event.target.value)} /></label>
    <PinsField label="Files" value={files} change={setFiles} note="optional, one per line" hint="Included in every thread in this project: workspace paths, [[links]], or !commands (whose output is included)." />
    <div className="field">
      <span>Model</span>
      <button type="button" className="button thread-model" aria-label={`Model: ${model ?? `${character}’s default`}. Change model`} onClick={() => setPicking(true)}><span className="mono">{model === null ? `${character}’s default` : shortModel(model)}</span></button>
    </div>
    <p className="form-hint">Default model for all threads and wakes in this project, unless a thread overrides it.</p>
    {picking ? <ModelPicker state={state} close={() => setPicking(false)} target={{ kind: "project", id: project?.id ?? "", name: name.trim() }} scopes={false} current={model} pick={setModel} title="Project model" /> : null}
  </Form>;
}

export function ProjectPage({ frame, id }: { frame: Frame; id: string }) {
  const { state } = frame;
  const now = useNow();
  const [editing, setEditing] = useState(false);
  const { busy, run } = useAction();
  const ready = state.status === "ready";
  const project = state.projects.find((each) => each.id === id);
  const character = state.character ?? "The character";
  if (project === undefined) return <Page frame={frame} label="Project" crumbs={[{ label: "Project" }]}><p className="pg-none">{state.projects.length === 0 ? "Loading…" : "Project not found."}</p></Page>;
  const archived = project.archived !== undefined;
  const threads = projectThreads(state.threads, project.id);
  const running = runningIn(state.running, state.character);
  const reminders = state.reminders.filter((reminder) => reminder.project === project.id);
  const archive = (on: boolean) => void run(async () => {
    workspace.noteProjects((await workspace.actions.run("edit_project", { id: project.id, archived: on })).projects);
    return on ? `Archived ${project.name}` : `Unarchived ${project.name}`;
  });
  return <Page frame={frame} label={project.name} crumbs={[...(project.folder === undefined ? [] : [{ label: project.folder }]), { label: project.name }]} actions={archived ? undefined
    : <button type="button" className="button primary small" aria-label={`New thread in ${project.name}`} disabled={!ready} onClick={() => navigate({ view: "new", project: project.id })}><Icon name="plus" size={15} /><span className="pg-action-label">{frame.mobile ? "New thread" : `New thread in ${project.name}`}</span></button>}>
    <PageTitle icon="folder" title={project.name} action={archived ? undefined : <button type="button" className="button small" disabled={!ready} onClick={() => setEditing(true)}><Icon name="edit" size={14} />Edit project</button>}>Created {shortDay(project.created_at, now)}{project.created_by === "character" ? ` by ${character}` : ""}.{project.chat_model === undefined ? "" : ` Default model: ${shortModel(project.chat_model)}.`}{archived ? " Archived (existing threads are unchanged)." : ""}</PageTitle>
    <div className="pg-grid">
      <div>
        <Section title="Threads" count={String(threads.length)}>
          {threads.length === 0 ? <p className="pg-card pg-empty">No threads yet.</p> : <ul className="pg-card pg-rows" aria-label="Threads">
            {threads.map((thread) => <li key={thread.id}><button type="button" className="pg-row" onClick={() => openThreadNamed(thread.id)}>
              <Icon name="chat" size={16} /><span className="pg-row-name">{threadLabel(thread)}</span>
              <span className="pg-row-meta">{thread.last_active === undefined ? "No messages yet" : shortDay(thread.last_active, now)}{thread.turns === undefined ? "" : ` · ${String(thread.turns)} ${thread.turns === 1 ? "turn" : "turns"}`}</span>
              {running.has(thread.id) ? <Replying /> : null}
              {(thread.unread ?? 0) > 0 ? <><span className="unread-dot" aria-hidden="true" /><span className="sr-only">(unread)</span></> : null}
            </button></li>)}
          </ul>}
        </Section>
        <Section title="Reminders">
          {reminders.length === 0 ? <p className="pg-card pg-empty">No reminders scheduled for this project.</p>
            : <ul className="pg-card pg-rows" aria-label="Reminders">{reminders.map((reminder) => <ReminderRow key={reminder.id} reminder={reminder} state={state} ready={ready} now={now} inProject />)}</ul>}
        </Section>
      </div>
      <div>
        <Section title="Project context">
          <div className="pg-card pg-rows">
            {project.instructions === undefined ? <p className="pg-empty">No instructions.</p> : <div className="pg-instructions"><div className="pg-kv"><Icon name="info" size={14} />Instructions</div>{project.instructions}</div>}
            {project.files.map((file) => <div key={file} className="pg-file"><Icon name={file.startsWith("!") ? "terminal" : "edit"} size={14} /><span className="mono">{file}</span></div>)}
            <div className="pg-history">{project.history.toReversed().slice(0, 6).map((change, index) => <div key={`${change.at}-${String(index)}`}>{changeWords(change, character)} · {shortDay(change.at, now)}</div>)}</div>
          </div>
        </Section>
        <p className="pg-aside"><button type="button" className="link-button" disabled={!ready || busy} onClick={() => archive(!archived)}>{archived ? "Unarchive project" : "Archive project"}</button></p>
      </div>
    </div>
    {editing ? <ProjectDialog state={state} project={project} folders={folderNames(state.projects)} close={() => setEditing(false)} /> : null}
  </Page>;
}
