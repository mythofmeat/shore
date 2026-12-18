import type { ThreadView } from "../../protocol/operations.ts";
import { openThreadDialog } from "../app/intents.ts";
import { currentBindings } from "../app/shortcuts.ts";
import { hideThread, markDone, markWaiting, pinThread, unarchiveThread } from "../chat/actions.ts";
import { IconButton, PointMenu, type MenuItem } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { threadLabel, type Doing } from "./order.ts";
import { useRowMenu } from "./row_menu.ts";
import { sentenceCase } from "../ui/words.ts";

function waitingItem(thread: ThreadView, ready: boolean, waiting: boolean, keys: string | undefined): MenuItem {
  return waiting ? { label: "Done", icon: "check", onSelect: () => void markDone(thread), disabled: !ready, keys }
    : { label: "Mark as waiting", icon: "flag", onSelect: () => void markWaiting(thread), disabled: !ready, keys };
}

export function threadMenuItems(thread: ThreadView, ready: boolean, waiting = false): MenuItem[] {
  const { "edit-thread": [editing], waiting: [marking], pin: [pinning], archive: [archiving] } = currentBindings();
  const edit: MenuItem = { label: "Edit thread…", icon: "edit", onSelect: () => openThreadDialog("edit", thread.id), disabled: !ready, keys: editing };
  if (thread.archived !== undefined) return [edit, { label: "Unarchive", icon: "unarchive", onSelect: () => void unarchiveThread(thread), disabled: !ready, keys: archiving }];
  const pinned = thread.pinned !== undefined;
  const hidden = thread.hidden !== undefined;
  return [
    waitingItem(thread, ready, waiting, marking),
    edit,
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

export function Mark({ unread, waiting }: { unread: number; waiting: boolean }) {
  if (unread > 0) return <><span className="unread-dot" aria-hidden="true" /><span className="sr-only">{unreadSays(unread)}</span></>;
  return waiting ? <><span className="waiting-ring" title="Waiting for you" aria-hidden="true" /><span className="sr-only">(waiting for you)</span></> : null;
}

export function Pinned({ end }: { end: boolean }) {
  return <span className={`sidebar-icon ${end ? "row-end" : ""}`} aria-hidden="true"><Icon name="pin" size={14} /></span>;
}

interface RowProject { name: string; folder?: string | undefined }

export function ProjectPath({ project: { name, folder }, className = "sidebar-name" }: { project: RowProject; className?: string }) {
  return <span className="project-path">{folder === undefined ? null : <><span className="project-folder">{folder}</span><span className="project-slash">{" / "}</span></>}<span className={className}>{name}</span></span>;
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
  waiting: boolean;
  drafted: boolean;
  doing: Doing | undefined;
  opening: boolean;
  ready: boolean;
  select: () => void;
}

export function ThreadRow({ thread, project, current, unread, waiting, drafted, doing, opening, ready, select, name = threadLabel(thread), filed = false, time, folder = false, finish = false, pinned = thread.pinned !== undefined, more = [] }: ThreadRowLook & {
  name?: string; filed?: boolean; time?: string; folder?: boolean; finish?: boolean; pinned?: boolean; more?: readonly MenuItem[];
}) {
  const menu = useRowMenu();
  const open = () => { if (ready && !menu.swallowClick()) select(); };
  const words = folder && project !== undefined ? <ProjectPath project={project} /> : <span className="sidebar-name">{name}</span>;
  return <div className={`menu-row thread-row ${menu.at === null ? "" : "menu-open"}`} data-thread={thread.id} {...menu.handlers}>
    <div role="button" data-row tabIndex={ready ? 0 : -1} className={`sidebar-item thread ${current ? "on" : ""} ${unread > 0 ? "unread" : ""}`} aria-current={current ? "page" : undefined} aria-busy={opening} aria-disabled={!ready} onClick={open}
      title={rowTitle(thread, project)}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } }}>
      {folder ? <span className="sidebar-icon" aria-hidden="true"><Icon name="folder" size={14} /></span> : null}
      {!filed || project === undefined ? words : <span className="row-words">{words}<span className="row-detail row-project"><Icon name="folder" size={12} /><span className="sr-only">In </span><ProjectPath project={project} className="row-project-name" /></span></span>}
      {drafted ? <span className="sidebar-draft" title="Unsent draft in this tab"><Icon name="edit" size={12} /><span className="sr-only">(unsent message)</span></span> : null}
      <Working says={opening ? "opening" : doing} />
      <Mark unread={unread} waiting={waiting && !finish} />
      {pinned && !finish ? <Pinned end={time === undefined} /> : null}
      {time === undefined ? null : <span className={`row-time ${finish ? "" : "row-end"}`}>{time}</span>}
    </div>
    {finish ? <IconButton icon="check" size={16} className="waiting-done" label={`Done with ${name}`} disabled={!ready} onClick={() => void markDone(thread)} />
      : <IconButton icon="more" size={16} className="thread-more" label={`Options for ${name}`} aria-haspopup="menu" aria-expanded={menu.at !== null} onClick={menu.openFrom} />}
    {menu.at === null ? null : <PointMenu label={`Options for ${name}`} items={[...more, ...threadMenuItems(thread, ready, waiting)]} at={menu.at} close={menu.close} />}
  </div>;
}
