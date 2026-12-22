import type { ThreadView } from "../../protocol/operations.ts";
import type { ReactNode } from "react";
import { openThreadDialog } from "../app/intents.ts";
import { currentBindings } from "../app/shortcuts.ts";
import { hideThread, pinThread, unarchiveThread } from "../chat/actions.ts";
import { IconButton, PointMenu, type MenuItem } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { threadLabel, type Doing } from "./order.ts";
import { useRowMenu } from "./row_menu.ts";
import { sentenceCase } from "../ui/words.ts";

export function threadMenuItems(thread: ThreadView, ready: boolean): MenuItem[] {
  const { "edit-thread": [editing], pin: [pinning], archive: [archiving] } = currentBindings();
  const edit: MenuItem = { label: "Edit thread…", icon: "edit", onSelect: () => openThreadDialog("edit", thread.id), disabled: !ready, keys: editing };
  const fork: MenuItem = { label: "Fork…", icon: "branch", onSelect: () => openThreadDialog("fork", thread.id), disabled: !ready };
  if (thread.archived !== undefined) return [edit, fork, { label: "Unarchive", icon: "unarchive", onSelect: () => void unarchiveThread(thread), disabled: !ready, keys: archiving }];
  const pinned = thread.pinned !== undefined;
  const hidden = thread.hidden !== undefined;
  return [
    edit,
    fork,
    { label: pinned ? "Unpin" : "Pin", icon: "pin", onSelect: () => void pinThread(thread, !pinned), disabled: !ready, keys: pinning },
    { label: "Move to project…", icon: "move", onSelect: () => openThreadDialog("move", thread.id), disabled: !ready },
    { label: hidden ? "Show in sidebar" : "Hide from sidebar", icon: hidden ? "show" : "hide", onSelect: () => void hideThread(thread, !hidden), disabled: !ready },
    "separator",
    { label: "Archive…", icon: "archive", onSelect: () => openThreadDialog("archive", thread.id), disabled: !ready, danger: true, keys: archiving },
  ];
}

export function unreadSays(count: number): string {
  return count === 1 ? "(1 unread message)" : `(${String(count)} unread messages)`;
}

export function UnreadBadge({ count }: { count: number }) {
  return <span className="sidebar-unread">
    <span aria-hidden="true">{count > 99 ? "99+" : String(count)}</span>
    <span className="sr-only">{unreadSays(count)}</span>
  </span>;
}

export function Working({ says }: { says: string | undefined }) {
  if (says === undefined) return null;
  return <span className="sidebar-replying" title={sentenceCase(says)}><span className="spinner" aria-hidden="true" /><span className="sr-only">{`(${says})`}</span></span>;
}

export function Mark({ unread }: { unread: number }) {
  return unread > 0 ? <><span className="unread-dot" aria-hidden="true" /><span className="sr-only">{unreadSays(unread)}</span></> : null;
}

export function Pinned({ end }: { end: boolean }) {
  return <span className={`sidebar-icon ${end ? "row-end" : ""}`} aria-hidden="true"><Icon name="pin" size={14} /></span>;
}

interface RowProject { name: string; folder?: string | undefined }

export function ProjectPath({ project: { name, folder }, className = "sidebar-name" }: { project: RowProject; className?: string }) {
  return <span className="project-path">{folder === undefined ? null : <><span className="project-folder">{folder}</span><span className="project-slash">{" / "}</span></>}<span className={className}>{name}</span></span>;
}

export function TwoLines({ detail, children }: { detail: ReactNode; children: ReactNode }) {
  return <span className="row-lines"><span className="row-line">{children}</span><span className="row-detail">{detail}</span></span>;
}

const lastMessage = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function rowTitle(thread: ThreadView, project: RowProject | undefined): string {
  const when = thread.last_active === undefined ? "No messages yet" : `Last message ${lastMessage.format(Date.parse(thread.last_active))}`;
  return [threadLabel(thread), ...(project === undefined ? [] : [`In ${project.folder === undefined ? "" : `${project.folder} / `}${project.name}`]), when].join("\n");
}

export interface ThreadRowLook {
  thread: ThreadView;
  project: RowProject | undefined;
  current: boolean;
  unread: number;
  drafted: boolean;
  doing: Doing | undefined;
  opening: boolean;
  ready: boolean;
  select: () => void;
}

export function ThreadRow({ thread, project, current, unread, drafted, doing, opening, ready, select, openProject, time, twoLines = false }: ThreadRowLook & {
  openProject?: (() => void) | undefined; time: string; twoLines?: boolean;
}) {
  const menu = useRowMenu();
  const name = threadLabel(thread);
  const open = () => { if (ready && !menu.swallowClick()) select(); };
  const more: MenuItem[] = openProject === undefined ? [] : [{ label: "Open project", icon: "folder", onSelect: openProject }];
  const line = <>
    <span className="sidebar-name">{name}</span>
    {drafted ? <span className="sidebar-draft" title="Unsent draft in this tab"><Icon name="edit" size={12} /><span className="sr-only">(unsent message)</span></span> : null}
    <Working says={opening ? "opening" : doing} />
    <Mark unread={unread} />
    {thread.pinned === undefined ? null : <Pinned end={false} />}
  </>;
  return <div className={`menu-row thread-row ${menu.at === null ? "" : "menu-open"}`} data-thread={thread.id} {...menu.handlers}>
    <div role="button" data-row tabIndex={ready ? 0 : -1} className={`sidebar-item thread ${current ? "on" : ""} ${unread > 0 ? "unread" : ""}`} aria-current={current ? "page" : undefined} aria-busy={opening} aria-disabled={!ready} onClick={open}
      title={rowTitle(thread, project)}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } }}>
      {twoLines ? <TwoLines detail={<>
        <span className="row-time">{time}</span>
        {project === undefined || openProject === undefined ? null : <span className="row-project" title={`Open ${project.name}`} onClick={(event) => { event.stopPropagation(); if (!menu.swallowClick()) openProject(); }}><Icon name="folder" size={12} /><span className="sr-only">In </span><ProjectPath project={project} className="row-project-name" /></span>}
      </>}>{line}</TwoLines> : <>{line}<span className="row-time row-end">{time}</span></>}
    </div>
    <IconButton icon="more" size={16} className="thread-more" label={`Options for ${name}`} aria-haspopup="menu" aria-expanded={menu.at !== null} onClick={menu.openFrom} />
    {menu.at === null ? null : <PointMenu label={`Options for ${name}`} items={[...more, ...threadMenuItems(thread, ready)]} at={menu.at} close={menu.close} />}
  </div>;
}
