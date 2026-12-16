import { useId, useState, type ReactNode } from "react";
import type { ProjectView } from "../../protocol/operations.ts";
import { openFolders, workspace } from "../app/state.ts";
import { Form, useSubmit } from "../chat/dialogs.tsx";
import { useAction } from "../settings/shared.tsx";
import { IconButton, PointMenu, type MenuItem } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import type { Doing, ProjectFolder, ProjectRow } from "./order.ts";
import { useRowMenu } from "./row_menu.ts";
import { Working } from "./ThreadRow.tsx";

export type FolderDialogKind = { kind: "move"; project: ProjectView } | { kind: "rename"; folder: string };

function cleaned(folder: string): string | null {
  const name = folder.trim().replace(/\s+/g, " ");
  return name === "" ? null : name;
}

function projectsIn(count: number): string {
  return count === 1 ? "1 project" : `${String(count)} projects`;
}

export function FolderField({ value, change, folders, autofocus = false }: { value: string; change: (value: string) => void; folders: readonly string[]; autofocus?: boolean }) {
  const id = useId();
  return <label className="field"><span>Folder <span className="muted">(optional)</span></span>
    <input className="input" list={id} value={value} placeholder="No folder" autoComplete="off" data-autofocus={autofocus ? true : undefined} onChange={(event) => change(event.target.value)} />
    <datalist id={id}>{folders.map((name) => <option key={name} value={name} />)}</datalist>
  </label>;
}

function MoveDialog({ project, folders, close }: { project: ProjectView; folders: readonly string[]; close: () => void }) {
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
    <p className="form-hint">Select an existing folder or enter a new name. Leave empty to move the project to the top level. Folders only organize the sidebar.</p>
  </Form>;
}

function RenameDialog({ character, folder, close }: { character: string; folder: string; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [name, setName] = useState(folder);
  const to = cleaned(name);
  return <Form title={`Rename ${folder}`} close={close} busy={busy} error={error} action="Rename" disabled={to === null || to === folder} submit={() => run(async () => {
    const wasOpen = openFolders.isOpen(character, folder);
    const listing = await workspace.actions.run("rename_project_folder", { from: folder, to });
    workspace.noteProjects(listing.projects);
    const now = listing.projects.find((each) => each.folder?.toLowerCase() === to?.toLowerCase())?.folder ?? to ?? folder;
    if (wasOpen) { openFolders.set(character, folder, false); openFolders.set(character, now, true); }
    return `Renamed ${folder} to ${now}`;
  })}>
    <label className="field"><span>Name</span><input className="input" data-autofocus value={name} onChange={(event) => setName(event.target.value)} /></label>
    <p className="form-hint">Entering an existing folder name merges the two folders.</p>
  </Form>;
}

export function FolderDialogs({ dialog, character, projects, folders, close }: { dialog: FolderDialogKind | null; character: string; projects: readonly ProjectView[]; folders: readonly string[]; close: () => void }) {
  if (dialog === null) return null;
  if (dialog.kind === "rename") return <RenameDialog character={character} folder={dialog.folder} close={close} />;
  const project = projects.find((each) => each.id === dialog.project.id) ?? dialog.project;
  return <MoveDialog project={project} folders={folders} close={close} />;
}

export function ProjectItem({ row, current, unread, doing, ready, open, move, expanded = false, toggle, children }: {
  row: ProjectRow; current: boolean; unread: boolean; doing: Doing | undefined; ready: boolean; open: () => void; move: () => void; expanded?: boolean; toggle?: () => void; children?: ReactNode;
}) {
  const menu = useRowMenu();
  const name = row.project.name;
  const hasThreads = row.threads.length > 0;
  const items: MenuItem[] = [{ label: row.project.folder === undefined ? "Move to folder…" : "Move to another folder…", icon: "move", onSelect: move, disabled: !ready }];
  return <div className="project-branch">
    <div className={`menu-row project-row ${menu.at === null ? "" : "menu-open"}`} {...menu.handlers}>
      {hasThreads && toggle !== undefined ? <button type="button" className="project-toggle" aria-expanded={expanded} aria-label={`${expanded ? "Collapse" : "Expand"} ${name} threads`} onClick={toggle}>
        <Icon name={expanded ? "chevronDown" : "chevronRight"} size={14} />
      </button> : null}
      <button type="button" className={`sidebar-item thread project-item ${current ? "on" : ""} ${unread ? "unread" : ""}`} aria-current={current ? "page" : undefined} disabled={!ready} onClick={() => { if (!menu.swallowClick()) open(); }}>
        <span className="sidebar-icon" aria-hidden="true"><Icon name="folder" size={14} /></span>
        <span className="sidebar-name">{name}</span>
        <Working says={doing} />
        {!expanded && unread ? <><span className="unread-dot" aria-hidden="true" /><span className="sr-only">(unread messages)</span></> : null}
      </button>
      <IconButton icon="more" size={16} className="thread-more" label={`Options for ${name}`} aria-haspopup="menu" aria-expanded={menu.at !== null} onClick={menu.openFrom} />
      {menu.at === null ? null : <PointMenu label={`Options for ${name}`} items={items} at={menu.at} close={menu.close} />}
    </div>
    {hasThreads && expanded ? <div className="project-threads" role="group" aria-label={`${name} threads`}>{children}</div> : null}
  </div>;
}

export function FolderItem({ character, folder, open, holdsCurrent, unread, doing, ready, rename, newProject, children }: {
  character: string; folder: ProjectFolder; open: boolean; holdsCurrent: boolean; unread: boolean; doing: Doing | undefined; ready: boolean; rename: () => void; newProject: () => void; children: ReactNode;
}) {
  const menu = useRowMenu();
  const { busy, run } = useAction();
  const count = folder.rows.length;
  const empty = () => void run(async () => {
    const listing = await workspace.actions.run("rename_project_folder", { from: folder.name, to: null });
    workspace.noteProjects(listing.projects);
    openFolders.set(character, folder.name, false);
    return `Removed folder ${folder.name} (${projectsIn(count)} moved to top level)`;
  });
  const items: MenuItem[] = [
    { label: "New project here…", icon: "plus", onSelect: newProject, disabled: !ready },
    { label: "Rename folder…", icon: "edit", onSelect: rename, disabled: !ready },
    "separator",
    { label: "Remove folder", icon: "close", onSelect: empty, disabled: !ready || busy },
  ];
  return <div className="project-folder">
    <div className={`menu-row folder-row ${menu.at === null ? "" : "menu-open"}`} {...menu.handlers}>
      <button type="button" className={`sidebar-item thread folder-item ${!open && holdsCurrent ? "on" : ""} ${!open && unread ? "unread" : ""}`} aria-expanded={open}
        title={`${folder.name}: ${projectsIn(count)}`} onClick={() => { if (!menu.swallowClick()) openFolders.set(character, folder.name, !open); }}>
        <span className="sidebar-icon" aria-hidden="true"><Icon name={open ? "chevronDown" : "chevronRight"} size={14} /></span>
        <span className="sidebar-name">{folder.name}</span>
        {open ? null : <span className="sr-only">{`(${projectsIn(count)})`}</span>}
        <Working says={open ? undefined : doing} />
        {!open && unread ? <><span className="unread-dot" aria-hidden="true" /><span className="sr-only">(unread messages)</span></> : null}
        {open ? null : <span className="sidebar-count" aria-hidden="true">{String(count)}</span>}
      </button>
      <IconButton icon="more" size={16} className="thread-more" label={`Options for folder ${folder.name}`} aria-haspopup="menu" aria-expanded={menu.at !== null} onClick={menu.openFrom} />
      {menu.at === null ? null : <PointMenu label={`Options for folder ${folder.name}`} items={items} at={menu.at} close={menu.close} />}
    </div>
    {open ? <div className="folder-projects" role="group" aria-label={folder.name}>{children}</div> : null}
  </div>;
}
