import { useId, useState } from "react";
import type { ProjectView } from "../../protocol/operations.ts";
import { selectedIn, stopSelecting } from "../app/selection.ts";
import { workspace } from "../app/state.ts";
import { Form, useSubmit } from "../chat/dialogs.tsx";
import { threadsInProject } from "../sidebar/order.ts";
import { counted } from "../ui/words.ts";
import type { ChromeSnapshot } from "../workspace.ts";

function cleaned(folder: string): string | null {
  const name = folder.trim().replace(/\s+/g, " ");
  return name === "" ? null : name;
}

export function FolderField({ value, change, folders, autofocus = false }: { value: string; change: (value: string) => void; folders: readonly string[]; autofocus?: boolean }) {
  const id = useId();
  return <label className="field"><span>Folder <span className="muted">(optional)</span></span>
    <input className="input" list={id} value={value} placeholder="No folder" autoComplete="off" data-autofocus={autofocus ? true : undefined} onChange={(event) => change(event.target.value)} />
    <datalist id={id}>{folders.map((name) => <option key={name} value={name} />)}</datalist>
  </label>;
}

export function MoveProjectDialog({ project, folders, close }: { project: ProjectView; folders: readonly string[]; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [folder, setFolder] = useState(project.folder ?? "");
  const unchanged = (cleaned(folder) ?? "").toLowerCase() === (project.folder ?? "").toLowerCase();
  return <Form title={`Move ${project.name}`} close={close} busy={busy} error={error} action="Move" disabled={unchanged} submit={() => run(async () => {
    const listing = await workspace.actions.run("edit_project", { id: project.id, folder: cleaned(folder) });
    workspace.noteProjects(listing.projects);
    const moved = listing.projects.find((each) => each.id === project.id)?.folder;
    return moved === undefined ? `Removed ${project.name} from its folder` : `Moved ${project.name} to ${moved}`;
  })}>
    <FolderField value={folder} change={setFolder} folders={folders} autofocus />
    <p className="form-hint">Select an existing folder or enter a new name. Leave empty to take the project out of its folder. Folders only sort the Projects page.</p>
  </Form>;
}

export function RenameFolderDialog({ folder, renamed, close }: { folder: string; renamed: (to: string) => void; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [name, setName] = useState(folder);
  const to = cleaned(name);
  return <Form title={`Rename ${folder}`} close={close} busy={busy} error={error} action="Rename" disabled={to === null || to === folder} submit={() => run(async () => {
    const listing = await workspace.actions.run("rename_project_folder", { from: folder, to });
    workspace.noteProjects(listing.projects);
    const now = listing.projects.find((each) => each.folder?.toLowerCase() === to?.toLowerCase())?.folder ?? to ?? folder;
    renamed(now);
    return `Renamed ${folder} to ${now}`;
  })}>
    <label className="field"><span>Name</span><input className="input" data-autofocus value={name} onChange={(event) => setName(event.target.value)} /></label>
    <p className="form-hint">Entering an existing folder name merges the two folders.</p>
  </Form>;
}

export async function removeFolder(folder: string, count: number): Promise<string> {
  workspace.noteProjects((await workspace.actions.run("rename_project_folder", { from: folder, to: null })).projects);
  return `Removed folder ${folder} and kept its ${count === 1 ? "project" : counted(count, "project")}`;
}

export function ArchiveProjectDialog({ state, project, close }: { state: ChromeSnapshot; project: ProjectView; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const { heard, quiet } = threadsInProject(state.threads, project);
  const its = heard.length === 0 ? "" : heard.length === 1 ? "thread" : counted(heard.length, "thread");
  const reminders = state.reminders.filter((reminder) => reminder.project === project.id).length;
  const character = state.character ?? "The character";
  return <Form title={`Archive ${project.name}?`} close={close} busy={busy} error={error} action="Archive" danger submit={() => run(async () => {
    workspace.noteProjects((await workspace.actions.run("edit_project", { id: project.id, archived: true })).projects);
    if (selectedIn(state.character, project.id) !== undefined) stopSelecting();
    await workspace.refreshThreads();
    return its === "" ? `Archived ${project.name}` : `Archived ${project.name} and its ${its}`;
  })}>
    <p className="form-text">
      {its === "" ? "This project will move to Archived." : `This project and its ${its} will move to Archived. Unarchiving the project brings them back.`}
      {[...heard, ...quiet].some((thread) => thread.id === state.thread) ? " Shore will switch to your most recently active thread." : ""}
    </p>
    <p className="form-text">{character} will no longer see {its === "" ? "it" : "them"} in its overview, though all messages remain searchable.</p>
    {reminders === 0 ? null : <p className="form-text">{reminders === 1 ? "Its reminder still goes off, in a thread outside the project." : `Its ${String(reminders)} reminders still go off, in threads outside the project.`} Cancel {reminders === 1 ? "it" : "them"} on the project’s page first if you don’t want that.</p>}
  </Form>;
}

export async function unarchiveProject(project: Pick<ProjectView, "id" | "name">): Promise<string> {
  const { projects, threads = [] } = await workspace.actions.run("edit_project", { id: project.id, archived: false });
  workspace.noteProjects(projects);
  await workspace.refreshThreads();
  const back = workspace.getSnapshot().threads.filter((thread) => threads.includes(thread.id) && thread.quiet !== true).length;
  return back === 0 ? `Unarchived ${project.name}` : `Unarchived ${project.name} with ${counted(back, "thread")}`;
}
