import { useState } from "react";
import type { ProjectChangeView, ProjectView } from "../../protocol/operations.ts";
import { navigate } from "../app/route.ts";
import { pinnedProjects, usePinnedProjects, workspace } from "../app/state.ts";
import { Form, useSubmit } from "../chat/dialogs.tsx";
import { useModelEffort } from "../chat/effort.tsx";
import { ModelPicker, shortModel, useModelListing } from "../chat/models.tsx";
import { PinsField, threadPinList } from "../chat/thread_prompt.tsx";
import { useAction } from "../settings/shared.tsx";
import { folderNames, threadsInProject } from "../sidebar/order.ts";
import { useNow } from "../sidebar/row_time.ts";
import { IconButton } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { counted, listed } from "../ui/words.ts";
import { ReminderRow } from "./ActivityPage.tsx";
import { Page, PageTitle, Section, shortDay, type Frame } from "./Page.tsx";
import { ProjectThreads } from "./ProjectThreads.tsx";
import { ArchiveProjectDialog, FolderField, unarchiveProject } from "./project_dialogs.tsx";
import { quietIn, wakesOf } from "./wakes.ts";
import type { ChromeSnapshot } from "../workspace.ts";

export function changeWords(change: ProjectChangeView, character: string): string {
  const who = change.by === "user" ? "You" : character;
  if (change.made === true) return `${who} created the project`;
  if (change.renamed !== undefined) return `${who} renamed it “${change.renamed}”`;
  if (change.instructions !== undefined) return `${who} ${{ set: "added", changed: "changed", cleared: "cleared" }[change.instructions]} the instructions`;
  if (change.archived !== undefined) return `${who} ${change.archived ? "archived" : "unarchived"} it`;
  if (change.folder !== undefined) return change.folder === "" ? `${who} removed it from its folder` : `${who} moved it to ${change.folder}`;
  if (change.model !== undefined) return change.model === "" ? `${who} cleared the model` : `${who} set the model to ${shortModel(change.model)}`;
  if (change.effort !== undefined) return change.effort === "" ? `${who} cleared the reasoning effort` : `${who} set the reasoning effort to ${change.effort}`;
  const added = change.added ?? [];
  const removed = change.removed ?? [];
  const parts = [added.length === 0 ? [] : [`added ${listed(added)}`], removed.length === 0 ? [] : [`removed ${listed(removed)}`]].flat();
  return parts.length === 0 ? `${who} reordered the files` : `${who} ${parts.join(" and ")}`;
}

export function ProjectDialog({ state, project, folder: startIn, folders = [], close }: { state: ChromeSnapshot; project?: ProjectView; folder?: string | undefined; folders?: readonly string[]; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [model, setModel] = useState<string | null>(project?.chat_model ?? null);
  const [picking, setPicking] = useState(false);
  const { listing: models } = useModelListing(state);
  const offered = useModelEffort(state, model ?? models?.character_default);
  const [wanted, setWanted] = useState<string | null>(project?.reasoning_effort ?? null);
  const effort = wanted !== null && offered.known && !offered.fits(wanted) ? null : wanted;
  const character = state.character ?? "the character";
  const [name, setName] = useState(project?.name ?? "");
  const [folder, setFolder] = useState(project?.folder ?? startIn ?? "");
  const filed = folder.trim() === "" ? null : folder.trim();
  const [instructions, setInstructions] = useState(project?.instructions ?? "");
  const [files, setFiles] = useState((project?.files ?? []).join("\n"));
  return <Form title={project === undefined ? "New project" : `Edit ${project.name}`} close={close} busy={busy} error={error} action={project === undefined ? "Create" : "Save"} disabled={name.trim() === ""} submit={() => run(async () => {
    const listing = project === undefined
      ? await workspace.actions.run("create_project", { name: name.trim(), ...(filed === null ? {} : { folder: filed }), instructions: instructions.trim(), files: threadPinList(files), ...(model === null ? {} : { model }), ...(effort === null ? {} : { effort }) })
      : await workspace.actions.run("edit_project", { id: project.id, name: name.trim(), folder: filed, instructions: instructions.trim() === "" ? null : instructions.trim(), files: threadPinList(files), ...(model === (project.chat_model ?? null) ? {} : { model }), ...(effort === (project.reasoning_effort ?? null) ? {} : { effort }) });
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
    <label className="field"><span>Reasoning effort</span><select className="select" value={effort ?? ""} disabled={offered.levels.length === 0} onChange={(event) => setWanted(event.target.value === "" ? null : event.target.value)}>
      <option value="">{`${character}’s default${offered.usual === undefined ? "" : ` (${offered.usual})`}`}</option>
      {[...offered.levels, ...(effort === null || offered.levels.includes(effort) ? [] : [effort])].map((level) => <option key={level} value={level}>{level}</option>)}
    </select></label>
    <p className="form-hint">{offered.known && offered.levels.length === 0 ? "This model does not support reasoning effort. " : ""}Default model and reasoning effort for all threads and wakes in this project, unless a thread overrides them.</p>
    {picking ? <ModelPicker state={state} close={() => setPicking(false)} target={{ kind: "project", id: project?.id ?? "", name: name.trim() }} scopes={false} current={model} pick={setModel} title="Project model" /> : null}
  </Form>;
}

export function ProjectPage({ frame, id }: { frame: Frame; id: string }) {
  const { state } = frame;
  const now = useNow();
  const pinned = usePinnedProjects(state.character ?? "").includes(id);
  const [dialog, setDialog] = useState<"edit" | "archive" | null>(null);
  const { busy, run } = useAction();
  const ready = state.status === "ready";
  const project = state.projects.find((each) => each.id === id);
  const character = state.character ?? "The character";
  if (project === undefined) return <Page frame={frame} label="Project" crumbs={[{ label: "Projects", route: { view: "projects" } }, { label: "Project" }]}><p className="pg-none">{state.projects.length === 0 ? "Loading…" : "Project not found."}</p></Page>;
  const { archived, folder } = project;
  const { heard } = threadsInProject(state.threads, project);
  const quiet = quietIn(wakesOf(state), project.id);
  const reminders = state.reminders.filter((reminder) => reminder.project === project.id);
  const live = archived === undefined;
  return <Page frame={frame} label={project.name} crumbs={[live ? { label: "Projects", route: { view: "projects" } } : { label: "Archived", route: { view: "archived" } }, { label: project.name }]} actions={live
    ? <button type="button" className="button primary small" aria-label={`New thread in ${project.name}`} disabled={!ready} onClick={() => navigate({ view: "new", project: project.id })}><Icon name="plus" size={15} /><span className="pg-action-label">{frame.mobile ? "New thread" : `New thread in ${project.name}`}</span></button> : undefined}>
    <PageTitle icon="folder" title={project.name} action={live ? <div className="pg-title-actions">
      <IconButton icon="pin" size={16} label={pinned ? `Unpin ${project.name}` : `Pin ${project.name} to the sidebar`} aria-pressed={pinned} onClick={() => pinnedProjects.set(state.character ?? "", id, !pinned)} />
      <button type="button" className="button small" disabled={!ready} onClick={() => setDialog("edit")}><Icon name="edit" size={14} />Edit project</button>
    </div> : undefined}>
      {folder === undefined ? null : <>In {live ? <button type="button" className="link-button" onClick={() => navigate({ view: "projects", folder })}>{folder}</button> : folder}. </>}
      Created {shortDay(project.created_at, now)}{project.created_by === "character" ? ` by ${character}` : ""}.{project.chat_model === undefined ? "" : ` Default model: ${shortModel(project.chat_model)}.`}{project.reasoning_effort === undefined ? "" : ` Default reasoning effort: ${project.reasoning_effort}.`}{archived === undefined ? "" : ` Archived ${shortDay(archived, now)}.`}
    </PageTitle>
    <div className="pg-grid">
      <div>
        <ProjectThreads state={state} project={project} threads={heard} now={now} />
        <Section title="Reminders">
          {reminders.length === 0 ? <p className="pg-card pg-empty">No reminders scheduled for this project.</p>
            : <ul className="pg-card pg-rows" aria-label="Reminders">{reminders.map((reminder) => <ReminderRow key={reminder.id} reminder={reminder} state={state} ready={ready} now={now} inProject />)}</ul>}
          {quiet === 0 ? null : <p className="pg-aside"><button type="button" className="link-button" onClick={() => navigate({ view: "activity", list: "quiet", project: project.id })}>{counted(quiet, "quiet wake")}</button></p>}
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
        <p className="pg-aside"><button type="button" className="link-button" disabled={!ready || busy} onClick={live ? () => setDialog("archive") : () => void run(async () => await unarchiveProject(project))}>{live ? "Archive project…" : "Unarchive project"}</button></p>
      </div>
    </div>
    {dialog === "edit" ? <ProjectDialog state={state} project={project} folders={folderNames(state.projects)} close={() => setDialog(null)} /> : null}
    {dialog === "archive" ? <ArchiveProjectDialog state={state} project={project} close={() => setDialog(null)} /> : null}
  </Page>;
}
