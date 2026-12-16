import { useId, useState } from "react";
import type { ProjectView, ThreadView } from "../../protocol/operations.ts";
import { markDone } from "../chat/actions.ts";
import { IconButton, PointMenu } from "../ui/controls.tsx";
import { recency, shownUnread, threadLabel, waitingOf, type Doing } from "./order.ts";
import { useRowMenu } from "./row_menu.ts";
import { rowTime } from "./row_time.ts";
import { threadMenuItems, unreadSays, Working } from "./ThreadRow.tsx";

const FIRST = 5;

function WaitingRow({ thread, project, current, unread, doing, ready, now, select }: {
  thread: ThreadView; project: string | undefined; current: boolean; unread: number; doing: Doing | undefined; ready: boolean; now: number; select: () => void;
}) {
  const menu = useRowMenu();
  const label = threadLabel(thread);
  const time = rowTime(recency(thread), now);
  return <li className={`menu-row waiting-row ${menu.at === null ? "" : "menu-open"}`} {...menu.handlers}>
    <button type="button" className={`sidebar-item thread ${current ? "on" : ""} ${unread > 0 ? "unread" : ""}`} aria-current={current ? "page" : undefined} disabled={!ready} title={`${label}\n${time.title}`} onClick={() => { if (!menu.swallowClick()) select(); }}>
      <span className="waiting-words">
        <span className="sidebar-name">{label}</span>
        <span className="waiting-detail">{project === undefined ? time.text : `${project} · ${time.text}`}</span>
      </span>
      <Working says={doing} />
      {unread > 0 ? <><span className="unread-dot" aria-hidden="true" /><span className="sr-only">{unreadSays(unread)}</span></> : null}
    </button>
    <IconButton icon="check" size={16} className="waiting-done" label={`Done with ${label}`} disabled={!ready} onClick={() => void markDone(thread)} />
    {menu.at === null ? null : <PointMenu label={`Options for ${label}`} items={threadMenuItems(thread, ready)} at={menu.at} close={menu.close} />}
  </li>;
}

export function Waiting({ threads, projects, open, shown, focused, doingIn, ready, now, select }: {
  threads: readonly ThreadView[]; projects: readonly ProjectView[]; open: string | null; shown: string | null; focused: boolean; doingIn: (thread: ThreadView) => Doing | undefined; ready: boolean; now: number; select: (id: string) => void;
}) {
  const heading = useId();
  const [all, setAll] = useState(false);
  const waiting = waitingOf(threads, open, focused);
  if (waiting.length === 0) return null;
  const more = waiting.length - FIRST;
  return <section className="thread-group waiting" aria-labelledby={heading}>
    <div className="side-label"><h3 className="thread-group-name" id={heading}>Waiting for you</h3><span className="sidebar-count waiting-count">{String(waiting.length)}</span></div>
    <ul className="waiting-list">{(all ? waiting : waiting.slice(0, FIRST)).map((thread) => <WaitingRow key={thread.id} thread={thread} project={projects.find((project) => project.id === thread.project)?.name}
      current={thread.id === shown} unread={shownUnread(thread, open, focused)} doing={doingIn(thread)} ready={ready} now={now} select={() => select(thread.id)} />)}</ul>
    {more <= 0 ? null : <button type="button" className="link-button waiting-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${String(more)} more`}</button>}
  </section>;
}
