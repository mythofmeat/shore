import type { ThreadView } from "../../protocol/operations.ts";
import { openThreadDialog } from "../app/intents.ts";
import { pinThread, unarchiveThread } from "../chat/actions.ts";
import { IconButton, PointMenu, type MenuItem } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import type { Doing } from "./order.ts";
import { useRowMenu } from "./row_menu.ts";

export function threadMenuItems(thread: ThreadView, ready: boolean): MenuItem[] {
  if (thread.archived !== undefined) return [{ label: "Unarchive", icon: "unarchive", onSelect: () => void unarchiveThread(thread), disabled: !ready }];
  const pinned = thread.pinned !== undefined;
  return [
    { label: pinned ? "Unpin" : "Pin", icon: "pin", onSelect: () => void pinThread(thread, !pinned), disabled: !ready },
    { label: "Rename", icon: "edit", onSelect: () => openThreadDialog("rename", thread.id), disabled: !ready },
    { label: "Move to project…", icon: "move", onSelect: () => openThreadDialog("move", thread.id), disabled: !ready },
    "separator",
    { label: "Archive", icon: "archive", onSelect: () => openThreadDialog("archive", thread.id), disabled: !ready, danger: true },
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
  return <span className="sidebar-replying" title={`${says.charAt(0).toUpperCase()}${says.slice(1)}`}><span className="spinner" aria-hidden="true" /><span className="sr-only">{`(${says})`}</span></span>;
}

const lastMessage = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function rowTitle(thread: ThreadView, label: string, project: string | undefined): string {
  const when = thread.last_active === undefined ? "No messages yet" : `Last message ${lastMessage.format(Date.parse(thread.last_active))}`;
  return [label, ...(project === undefined ? [] : [`In ${project}`]), when].join("\n");
}

export function ThreadRow({ thread, label, project, current, unread, drafted, doing, opening, ready, select }: {
  thread: ThreadView; label: string; project?: string | undefined; current: boolean; unread: number; drafted: boolean; doing: Doing | undefined; opening: boolean; ready: boolean; select: () => void;
}) {
  const menu = useRowMenu();
  const open = () => { if (ready && !menu.swallowClick()) select(); };
  return <div className={`menu-row thread-row ${menu.at === null ? "" : "menu-open"}`} {...menu.handlers}>
    <div role="button" tabIndex={ready ? 0 : -1} className={`sidebar-item thread ${current ? "on" : ""} ${unread > 0 ? "unread" : ""}`} aria-current={current ? "page" : undefined} aria-busy={opening} aria-disabled={!ready} onClick={open}
      title={rowTitle(thread, label, project)}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } }}>
      {thread.pinned === undefined ? null : <span className="sidebar-icon" aria-hidden="true"><Icon name="pin" size={14} /></span>}
      <span className="sidebar-name">{label}</span>
      {drafted ? <span className="sidebar-draft" title="Unsent draft in this tab"><Icon name="edit" size={12} /><span className="sr-only">(unsent message)</span></span> : null}
      <Working says={opening ? "opening" : doing} />
      {unread > 0 ? <><span className="unread-dot" aria-hidden="true" /><span className="sr-only">{unreadSays(unread)}</span></> : null}
    </div>
    <IconButton icon="more" size={16} className="thread-more" label={`Options for ${label}`} aria-haspopup="menu" aria-expanded={menu.at !== null} onClick={menu.openFrom} />
    {menu.at === null ? null : <PointMenu label={`Options for ${label}`} items={threadMenuItems(thread, ready)} at={menu.at} close={menu.close} />}
  </div>;
}
