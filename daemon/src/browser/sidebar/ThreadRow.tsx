import type { ThreadView } from "../../protocol/operations.ts";
import { openThreadDialog } from "../app/intents.ts";
import { favoriteThread, holdThread, markRead, makeHome, unarchiveThread } from "../chat/actions.ts";
import { IconButton, PointMenu, type MenuItem } from "../ui/controls.tsx";
import { Icon, type IconName } from "../ui/icons.tsx";
import { hasTag, type ThreadFilter } from "./order.ts";
import { useRowMenu } from "./row_menu.ts";

export function holdItem(thread: ThreadView, ready: boolean): MenuItem[] {
  if (thread.on_hold === true) return [{ label: "Resume", icon: "play", onSelect: () => void holdThread(thread, false), disabled: !ready }];
  if (thread.home || thread.wakes === true) return [];
  return [{ label: "Put on hold", icon: "pause", onSelect: () => void holdThread(thread, true), disabled: !ready }];
}

export function listedItems(thread: ThreadView, ready: boolean): MenuItem[] {
  if (thread.home || thread.wakes === true || thread.feed === true || thread.archived !== undefined) return [];
  const favorite = thread.favorite === undefined;
  return [
    { label: favorite ? "Add to favorites" : "Remove from favorites", icon: "star", onSelect: () => void favoriteThread(thread, favorite), disabled: !ready },
    { label: "Tags…", icon: "label", onSelect: () => openThreadDialog("tags", thread.id), disabled: !ready },
  ];
}

export function threadMenuItems(thread: ThreadView, ready: boolean): MenuItem[] {
  if (thread.archived !== undefined) return [{ label: "Unarchive", icon: "archive", onSelect: () => void unarchiveThread(thread), disabled: !ready }];
  const homeable = !thread.home && thread.wakes !== true && thread.feed !== true;
  return [
    { label: "Thread settings…", icon: "settings", onSelect: () => openThreadDialog("settings", thread.id), disabled: !ready },
    ...(thread.feed === true ? [] : [{ label: "Fork…", icon: "branch" as const, onSelect: () => openThreadDialog("fork", thread.id), disabled: !ready }]),
    { label: "Mark as read", icon: "check", onSelect: () => void markRead(thread), disabled: !ready || (thread.unread ?? 0) === 0 },
    ...listedItems(thread, ready),
    ...holdItem(thread, ready),
    ...(homeable ? [{ label: "Make home", icon: "home" as const, onSelect: () => void makeHome(thread), disabled: !ready }] : []),
    "separator",
    { label: "Archive…", icon: "archive", onSelect: () => openThreadDialog("archive", thread.id), disabled: !ready || thread.home, danger: true },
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

export function rowIcon(thread: ThreadView, unread: boolean): { name: IconName | null; says: string | undefined } {
  if (thread.home) return { name: "home", says: "home" };
  if (thread.wakes === true) return { name: "clock", says: "where wakes are kept" };
  if (thread.feed === true && thread.archived === undefined) return { name: thread.on_hold === true ? "pause" : unread ? "dot" : "calendar", says: thread.on_hold === true ? "a scheduled conversation, on hold" : "a scheduled conversation" };
  if (thread.archived !== undefined) return { name: "archive", says: "archived" };
  if (thread.on_hold === true) return { name: "pause", says: "on hold" };
  if (thread.favorite !== undefined) return { name: "star", says: "a favorite" };
  return { name: unread ? "dot" : null, says: undefined };
}

export function rowTags(thread: ThreadView, filter: ThreadFilter): string[] {
  const [only, ...more] = filter.show;
  return (thread.tags ?? []).filter((tag) => only === undefined || more.length > 0 || !hasTag({ tags: [tag] }, only));
}

const lastMessage = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function rowTitle(thread: ThreadView, label: string): string {
  const purpose = thread.purpose === undefined || thread.purpose === "" ? [] : [thread.purpose];
  const when = thread.last_active === undefined ? "No messages yet" : `Last message ${lastMessage.format(Date.parse(thread.last_active))}`;
  return [label, ...purpose, when].join("\n");
}

export function ThreadRow({ thread, label, filter, current, unread, drafted, replying, opening, ready, select }: {
  thread: ThreadView; label: string; filter: ThreadFilter; current: boolean; unread: number; drafted: boolean; replying: boolean; opening: boolean; ready: boolean; select: () => void;
}) {
  const menu = useRowMenu();
  const icon = rowIcon(thread, unread > 0);
  const tags = rowTags(thread, filter);
  const open = () => { if (ready && !menu.swallowClick()) select(); };
  return <div className={`thread-row ${menu.at === null ? "" : "menu-open"}`} {...menu.handlers}>
    <div role="button" tabIndex={ready ? 0 : -1} className={`sidebar-item thread ${current ? "on" : ""} ${unread > 0 ? "unread" : ""} ${thread.on_hold === true ? "held" : ""}`} aria-current={current ? "page" : undefined} aria-busy={opening} aria-disabled={!ready} onClick={open}
      title={rowTitle(thread, label)} aria-description={icon.says}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } }}>
      <span className="sidebar-icon" aria-hidden="true">{icon.name === null ? null : <Icon name={icon.name} size={14} />}</span>
      <span className="sidebar-name">{label}</span>
      {tags.length === 0 ? null : <span className="sidebar-tags"><span className="sr-only">(tagged </span>{tags.join(" · ")}<span className="sr-only">)</span></span>}
      {thread.locked === true ? <span className="sidebar-locked" title="Locked: only you change its label, purpose, prompt files and tags"><Icon name="lock" size={12} /><span className="sr-only">(locked)</span></span> : null}
      {drafted ? <span className="sidebar-draft" title="An unsent message in this tab"><Icon name="edit" size={12} /><span className="sr-only">(unsent message)</span></span> : null}
      {replying || opening ? <span className="sidebar-replying"><span className="spinner" aria-hidden="true" /><span className="sr-only">{opening ? "(opening)" : "(replying)"}</span></span> : null}
      {unread > 0 ? <span className="sr-only">{unreadSays(unread)}</span> : null}
    </div>
    <IconButton icon="more" size={16} className="thread-more" label={`Options for ${label}`} aria-haspopup="menu" aria-expanded={menu.at !== null} onClick={menu.openFrom} />
    {menu.at === null ? null : <PointMenu label={`Options for ${label}`} items={threadMenuItems(thread, ready)} at={menu.at} close={menu.close} />}
  </div>;
}
