import type { ThreadView } from "../../protocol/operations.ts";
import { openThreadDialog } from "../app/intents.ts";
import { markDone, pinThread, unarchiveThread } from "../chat/actions.ts";
import { IconButton, PointMenu, type MenuItem } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { threadLabel, type Doing } from "./order.ts";
import { useRowMenu } from "./row_menu.ts";
import { sentenceCase } from "../ui/words.ts";

export function threadMenuItems(thread: ThreadView, ready: boolean, waiting = false): MenuItem[] {
  if (thread.archived !== undefined) return [{ label: "Unarchive", icon: "unarchive", onSelect: () => void unarchiveThread(thread), disabled: !ready }];
  const pinned = thread.pinned !== undefined;
  return [
    ...(waiting ? [{ label: "Done", icon: "check" as const, onSelect: () => void markDone(thread), disabled: !ready }] : []),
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
  return <span className="sidebar-replying" title={sentenceCase(says)}><span className="spinner" aria-hidden="true" /><span className="sr-only">{`(${says})`}</span></span>;
}

export function Mark({ unread, waiting }: { unread: number; waiting: boolean }) {
  if (unread > 0) return <><span className="unread-dot" aria-hidden="true" /><span className="sr-only">{unreadSays(unread)}</span></>;
  return waiting ? <><span className="waiting-ring" title="Waiting for you" aria-hidden="true" /><span className="sr-only">(waiting for you)</span></> : null;
}

export function Pinned({ end = false }: { end?: boolean }) {
  return <span className={`sidebar-icon ${end ? "row-end" : ""}`} aria-hidden="true"><Icon name="pin" size={14} /></span>;
}

const lastMessage = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function rowTitle(thread: ThreadView, project: string | undefined): string {
  const when = thread.last_active === undefined ? "No messages yet" : `Last message ${lastMessage.format(Date.parse(thread.last_active))}`;
  return [threadLabel(thread), ...(project === undefined ? [] : [`In ${project}`]), when].join("\n");
}

export interface ThreadRowLook {
  thread: ThreadView;
  project: string | undefined;
  current: boolean;
  unread: number;
  waiting: boolean;
  drafted: boolean;
  doing: Doing | undefined;
  opening: boolean;
  ready: boolean;
  select: () => void;
}

export function ThreadRow({ thread, project, current, unread, waiting, drafted, doing, opening, ready, select, name = threadLabel(thread), detail, time, folder = false, finish = false, pinned = thread.pinned !== undefined, more = [] }: ThreadRowLook & {
  name?: string; detail?: string; time?: string; folder?: boolean; finish?: boolean; pinned?: boolean; more?: readonly MenuItem[];
}) {
  const menu = useRowMenu();
  const open = () => { if (ready && !menu.swallowClick()) select(); };
  const words = <span className="sidebar-name">{name}</span>;
  return <div className={`menu-row thread-row ${menu.at === null ? "" : "menu-open"}`} {...menu.handlers}>
    <div role="button" tabIndex={ready ? 0 : -1} className={`sidebar-item thread ${current ? "on" : ""} ${unread > 0 ? "unread" : ""}`} aria-current={current ? "page" : undefined} aria-busy={opening} aria-disabled={!ready} onClick={open}
      title={rowTitle(thread, project)}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } }}>
      {folder ? <span className="sidebar-icon" aria-hidden="true"><Icon name="folder" size={14} /></span> : null}
      {detail === undefined ? words : <span className="row-words">{words}<span className="row-detail">{detail}</span></span>}
      {drafted ? <span className="sidebar-draft" title="Unsent draft in this tab"><Icon name="edit" size={12} /><span className="sr-only">(unsent message)</span></span> : null}
      <Working says={opening ? "opening" : doing} />
      <Mark unread={unread} waiting={waiting && !finish} />
      {pinned && !finish ? <Pinned end={time === undefined} /> : null}
      {time === undefined ? null : <span className="row-time row-end">{time}</span>}
    </div>
    {finish ? <IconButton icon="check" size={16} className="waiting-done" label={`Done with ${name}`} disabled={!ready} onClick={() => void markDone(thread)} />
      : <IconButton icon="more" size={16} className="thread-more" label={`Options for ${name}`} aria-haspopup="menu" aria-expanded={menu.at !== null} onClick={menu.openFrom} />}
    {menu.at === null ? null : <PointMenu label={`Options for ${name}`} items={[...more, ...threadMenuItems(thread, ready, waiting)]} at={menu.at} close={menu.close} />}
  </div>;
}
