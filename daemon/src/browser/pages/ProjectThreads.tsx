import { useEffect } from "react";
import type { ProjectView, ThreadView } from "../../protocol/operations.ts";
import { openThreadDialog } from "../app/intents.ts";
import { leaveSelection, selectIn, stopSelecting, useSelectedIn } from "../app/selection.ts";
import { runningIn, shownUnread, threadLabel, waitingOf, type Doing } from "../sidebar/order.ts";
import { useRowMenu } from "../sidebar/row_menu.ts";
import { rowTime } from "../sidebar/row_time.ts";
import { Mark, threadMenuItems, Working } from "../sidebar/ThreadRow.tsx";
import { IconButton, PointMenu } from "../ui/controls.tsx";
import { useWindowFocused } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";
import { useKeptRow } from "../ui/rows.ts";
import { counted } from "../ui/words.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { openThreadNamed, Section } from "./Page.tsx";

function Tick({ on }: { on: boolean | "mixed" }) {
  return <span className="tick" aria-hidden="true">{on === false ? null : <Icon name={on === "mixed" ? "some" : "check"} size={12} />}</span>;
}

function Line({ thread, now, ready, doing, unread, waiting, selected, toggle }: {
  thread: ThreadView; now: number; ready: boolean; doing: Doing | undefined; unread: number; waiting: boolean; selected: boolean | undefined; toggle: () => void;
}) {
  const menu = useRowMenu();
  const label = threadLabel(thread);
  const when = rowTime(thread.last_active, now);
  const facts = [
    thread.last_active === undefined ? when.title : when.text,
    ...(thread.turns === undefined || thread.turns === 0 ? [] : [counted(thread.turns, "turn")]),
    ...(thread.hidden === undefined ? [] : ["Hidden"]),
  ];
  const press = selected === undefined ? { onClick: () => { if (!menu.swallowClick()) openThreadNamed(thread.id); } } : { role: "checkbox", "aria-checked": selected, onClick: toggle };
  return <li className={`pg-row pg-thread ${menu.at === null ? "" : "menu-open"}`} data-thread={thread.id} {...(selected === undefined ? menu.handlers : {})}>
    <button type="button" data-row className="pg-open" title={when.title} {...press}>
      {selected === undefined ? <Icon name={thread.archived === undefined ? "chat" : "archive"} size={16} /> : <Tick on={selected} />}
      <span className="pg-words"><span className="pg-name">{label}</span><span className="pg-facts">{facts.join(" · ")}</span></span>
      <Working says={doing} />
      <Mark unread={unread} waiting={waiting} />
    </button>
    {selected === undefined
      ? <IconButton icon="more" size={16} label={`Options for ${label}`} aria-haspopup="menu" aria-expanded={menu.at !== null} onClick={menu.openFrom} />
      : <button type="button" className="button small ghost" aria-label={`Open ${label}`} onClick={() => openThreadNamed(thread.id)}>Open</button>}
    {menu.at === null ? null : <PointMenu label={`Options for ${label}`} items={threadMenuItems(thread, ready, waiting)} at={menu.at} close={menu.close} />}
  </li>;
}

export function ProjectThreads({ state, project, threads, now }: { state: ChromeSnapshot; project: ProjectView; threads: readonly ThreadView[]; now: number }) {
  const focused = useWindowFocused();
  const { character } = state;
  const ready = state.status === "ready";
  const kept = useSelectedIn(character, project.id);
  const selecting = kept !== undefined && project.archived === undefined;
  const selected = threads.flatMap(({ id }) => kept?.includes(id) === true ? [id] : []);
  const every = selected.length === threads.length;
  const ticked = every ? true : selected.length === 0 ? false : "mixed";
  const waiting = waitingOf(threads, state.thread, focused);
  const running = runningIn(state.running, character);
  const choose = (next: readonly string[]) => selectIn(character, project.id, next);
  useEffect(() => leaveSelection, [project.id]);
  useKeptRow(".pg-scroll");
  return <Section title="Threads" count={String(threads.length)} action={project.archived !== undefined || threads.length === 0 ? undefined
    : <button type="button" className="button small" aria-label={selecting ? "Cancel selecting" : "Select threads"} disabled={!ready && !selecting} onClick={() => { if (selecting) stopSelecting(); else choose([]); }}>{selecting ? "Cancel" : "Select"}</button>}>
    {threads.length === 0 ? <p className="pg-card pg-empty">No threads.</p> : <div className="pg-card">
      {selecting ? <div className="pg-row pg-selection">
        <button type="button" role="checkbox" data-row className="pg-open" aria-checked={ticked} aria-label={selected.length === 0 ? undefined : `${String(selected.length)} selected. Select every thread`} onClick={() => choose(every ? [] : threads.map(({ id }) => id))}>
          <Tick on={ticked} /><span>{selected.length === 0 ? "Select all" : `${String(selected.length)} selected`}</span>
        </button>
        <button type="button" className="button small primary" disabled={!ready || selected.length === 0} onClick={() => openThreadDialog("archive", ...selected)}><Icon name="archive" size={14} />{selected.length === 0 ? "Archive" : `Archive ${counted(selected.length, "thread")}`}</button>
      </div> : null}
      <ul className="pg-rows" aria-label="Threads">
        {threads.map((thread) => <Line key={thread.id} thread={thread} now={now} ready={ready} doing={running.get(thread.id)} unread={shownUnread(thread, state.thread, focused)} waiting={waiting.includes(thread)}
          selected={selecting ? selected.includes(thread.id) : undefined} toggle={() => choose(selected.includes(thread.id) ? selected.filter((id) => id !== thread.id) : [...selected, thread.id])} />)}
      </ul>
    </div>}
  </Section>;
}
