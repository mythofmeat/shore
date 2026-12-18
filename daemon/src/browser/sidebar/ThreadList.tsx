import { useEffect, useId, useState, type ReactNode } from "react";
import type { ThreadView } from "../../protocol/operations.ts";
import { useRoute, type Route } from "../app/route.ts";
import { collapsedProjects, conversation, RECENT_COLLAPSED_KEY, useCollapsedProjects, usePinnedProjects, WAITING_COLLAPSED_KEY } from "../app/state.ts";
import { unsentConversations, watchUnsent } from "../drafts.ts";
import { IconButton, PointMenu, type MenuItem } from "../ui/controls.tsx";
import { useStoredFlag, useWindowFocused } from "../ui/hooks.ts";
import { Icon, type IconName } from "../ui/icons.tsx";
import { useKeptRow } from "../ui/rows.ts";
import { counted } from "../ui/words.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { archivedAlone, foremost, groupName, hiddenOf, NO_PROJECT, oneList, projectGroups, runningIn, shownUnread, unreadIn, waitingInSidebar, waitingOf, type Doing, type Looking, type ProjectGroup } from "./order.ts";
import { useProjectMenu, type ProjectMenu } from "./project_menu.tsx";
import { useRowMenu } from "./row_menu.ts";
import { rowTime, useNow } from "./row_time.ts";
import { Mark, Pinned, ProjectPath, ThreadRow, Working, type ThreadRowLook } from "./ThreadRow.tsx";

function useUnsentDrafts(): ReadonlySet<string> {
  const [unsent, setUnsent] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const refresh = () => { void unsentConversations().then(setUnsent, () => {}); };
    refresh();
    return watchUnsent(refresh);
  }, []);
  return unsent;
}

interface Place {
  state: ChromeSnapshot;
  character: string;
  ready: boolean;
  route: Route;
  looking: Looking;
  waiting: readonly ThreadView[];
  pinned: readonly string[];
  menu: ProjectMenu;
  time: (thread: ThreadView) => string;
  look: (thread: ThreadView) => ThreadRowLook & { key: string };
  doingIn: (threads: readonly ThreadView[]) => Doing | undefined;
  openPage: (route: Route) => void;
}

function NavItem({ icon, name, title, current = false, page = true, pressed, count = 0, working, disabled = false, open }: {
  icon: IconName; name: string; title?: string; current?: boolean; page?: boolean; pressed?: boolean; count?: number; working?: string | undefined; disabled?: boolean; open: () => void;
}) {
  return <button type="button" data-row className={`sidebar-item sidebar-nav-item ${current || pressed === true ? "on" : ""}`} aria-current={current ? page ? "page" : "true" : undefined} aria-pressed={pressed} title={title} disabled={disabled} onClick={open}>
    <Icon name={icon} size={16} /><span className="sidebar-name">{name}</span><Working says={working} />{count === 0 ? null : <span className="sidebar-count">{String(count)}</span>}
  </button>;
}

function Activity({ place: { state, route, openPage } }: { place: Place }) {
  const waking = state.running.some((work) => work.kind === "wake" && work.character === state.character);
  return <NavItem icon="activity" name="Activity" title="Autonomous wakes and scheduled reminders" current={route.view === "activity"} working={waking ? "a wake is running" : undefined} open={() => openPage({ view: "activity" })} />;
}

function Group({ name, fold, end, children }: { name: string; fold?: { collapsed: boolean; toggle: () => void }; end?: ReactNode; children: ReactNode }) {
  const id = useId();
  return <div className="thread-group" role="group" aria-labelledby={id}>
    <div className="side-label">
      <h3 className="thread-group-name" id={id}>{fold === undefined ? name : <button type="button" data-row className="thread-group-toggle" aria-expanded={!fold.collapsed} onClick={fold.toggle}>{name}<Icon name={fold.collapsed ? "chevronRight" : "chevronDown"} size={14} /></button>}</h3>
      {end}
    </div>
    {fold?.collapsed === true ? null : children}
  </div>;
}

function FoldingGroup({ name, keptAs, counts = false, threads, place: { looking, doingIn }, children }: { name: string; keptAs: string; counts?: boolean; threads: readonly ThreadView[]; place: Place; children: ReactNode }) {
  const [collapsed, setCollapsed] = useStoredFlag(keptAs, false);
  if (threads.length === 0) return null;
  return <Group name={name} fold={{ collapsed, toggle: () => setCollapsed(!collapsed) }} end={<>
    {collapsed ? <><Working says={doingIn(threads)} /><Mark unread={unreadIn(threads, looking.open, looking.focused)} waiting={false} /></> : null}
    {collapsed || counts ? <span className="sidebar-count group-count">{String(threads.length)}</span> : null}
  </>}>{children}</Group>;
}

function inArchived({ state, route }: Place): boolean {
  return route.view === "archived" || (route.view === "project" && state.projects.some((project) => project.id === route.id && project.archived !== undefined));
}

function PutAway({ icon, name, count, current, page, marks, open }: { icon: IconName; name: string; count: number; current: boolean; page: boolean; marks?: ReactNode; open: () => void }) {
  return <button type="button" data-row className={`sidebar-item thread system ${current ? "on" : ""}`} aria-current={current ? page ? "page" : "true" : undefined} onClick={open}>
    <span className="sidebar-icon" aria-hidden="true"><Icon name={icon} size={14} /></span><span className="sidebar-name">{name}</span>
    {marks}<span className="sidebar-count" aria-hidden="true">{String(count)}</span><span className="sr-only">{`(${String(count)} ${name.toLowerCase()})`}</span>
  </button>;
}

function Archived({ place }: { place: Place }) {
  const { state, route, openPage } = place;
  const count = archivedAlone(state.threads, state.projects).length + state.projects.filter((project) => project.archived !== undefined).length;
  if (count === 0) return null;
  return <PutAway icon="archive" name="Archived" count={count} current={inArchived(place)} page={route.view === "archived"} open={() => openPage({ view: "archived" })} />;
}

function Hidden({ place: { state, route, looking, doingIn, openPage } }: { place: Place }) {
  const threads = hiddenOf(state.threads);
  if (threads.length === 0) return null;
  const page = route.view === "hidden";
  return <PutAway icon="hide" name="Hidden" count={threads.length} current={page || (route.view === "chat" && threads.some((thread) => thread.id === looking.shown))} page={page} open={() => openPage({ view: "hidden" })}
    marks={<><Working says={doingIn(threads)} /><Mark unread={unreadIn(threads, looking.open, looking.focused)} waiting={waitingOf(threads, looking.open, looking.focused).length > 0} /></>} />;
}

function ProjectRow({ name, folder, icon, current, ready, items, open, toggle, expanded, detail, end, marks, children }: {
  name: string; folder?: string | undefined; icon: IconName; current: boolean; ready: boolean; items: readonly MenuItem[]; open?: (() => void) | undefined; toggle?: (() => void) | undefined; expanded?: boolean; detail?: string; end?: string | undefined; marks: ReactNode; children?: ReactNode;
}) {
  const menu = useRowMenu();
  const picture = (className: string) => <span className={`sidebar-icon ${className}`} aria-hidden="true"><Icon name={icon} size={14} /></span>;
  return <div className="project-branch">
    <div className={`menu-row project-row ${menu.at === null ? "" : "menu-open"}`} {...(items.length === 0 ? {} : menu.handlers)}>
      {toggle === undefined ? null : <button type="button" className="project-toggle" aria-expanded={expanded} aria-label={`${expanded ? "Collapse" : "Expand"} ${name} threads`} onClick={toggle}><Icon name={expanded ? "chevronDown" : "chevronRight"} size={14} /></button>}
      <button type="button" data-row className={`sidebar-item thread project-item ${current ? "on" : ""}`} aria-current={current ? "page" : undefined} disabled={!ready || open === undefined} onClick={() => { if (!menu.swallowClick()) open?.(); }}>
        {detail === undefined ? <>{picture("")}<ProjectPath project={{ name, folder }} /></> : <span className="row-words"><span className="sidebar-name">{name}</span><span className="row-detail">{detail}</span></span>}
        {marks}
        {detail === undefined ? null : picture("row-end")}
        {end === undefined ? null : <span className="row-time row-end">{end}</span>}
      </button>
      {items.length === 0 ? null : <IconButton icon="more" size={16} className="thread-more" label={`Options for ${name}`} aria-haspopup="menu" aria-expanded={menu.at !== null} onClick={menu.openFrom} />}
      {menu.at === null ? null : <PointMenu label={`Options for ${name}`} items={items} at={menu.at} close={menu.close} />}
    </div>
    {children}
  </div>;
}

function OneList({ place }: { place: Place }) {
  const { state, character, ready, route, looking, pinned: pins, menu, time, look, doingIn, openPage } = place;
  const { pinned, waiting, recent } = oneList(state.threads, looking);
  const projects = pins.flatMap((id) => state.projects.filter((project) => project.id === id && project.archived === undefined));
  const row = (thread: ThreadView, finish = false) => {
    const { key, ...rest } = look(thread);
    return <ThreadRow key={key} {...rest} filed time={time(thread)} finish={finish} />;
  };
  const onProject = route.view === "project" && !inArchived(place) && !projects.some((project) => project.id === route.id);
  return <>
    <nav className="sidebar-nav" aria-label="Sections">
      <NavItem icon="folder" name="Projects" current={route.view === "projects" || onProject} page={!onProject} open={() => openPage({ view: "projects" })} />
      <Activity place={place} />
    </nav>
    <nav className="sidebar-list" aria-label={`${character} threads`}>
      {pinned.length + projects.length === 0 ? null : <Group name="Pinned">
        {projects.map((project) => {
          const inside = state.threads.filter((thread) => thread.project === project.id && thread.archived === undefined);
          return <ProjectRow key={project.id} name={project.name} icon="folder" current={route.view === "project" && route.id === project.id} ready={ready} items={menu.items(project)} open={() => openPage({ view: "project", id: project.id })}
            detail={`${project.folder === undefined ? "Project" : `Project in ${project.folder}`} · ${counted(inside.filter((thread) => thread.quiet !== true).length, "thread")}`} marks={<Working says={doingIn(inside)} />} />;
        })}
        {pinned.map((thread) => row(thread))}
      </Group>}
      <FoldingGroup name="Waiting for you" keptAs={WAITING_COLLAPSED_KEY} counts threads={waiting} place={place}>{waiting.map((thread) => row(thread, true))}</FoldingGroup>
      <FoldingGroup name="Recent" keptAs={RECENT_COLLAPSED_KEY} threads={recent} place={place}>{recent.map((thread) => row(thread))}</FoldingGroup>
      {[pinned, projects, waiting, recent].every((each) => each.length === 0) && hiddenOf(state.threads).length === 0 ? <p className="sidebar-empty">No threads yet.</p> : null}
      <Hidden place={place} />
      <Archived place={place} />
    </nav>
  </>;
}

function ProjectBranch({ group, only, place }: { group: ProjectGroup; only: boolean; place: Place }) {
  const { state, character, ready, route, looking, waiting, pinned: pins, menu, time, look, doingIn, openPage } = place;
  const folded = useCollapsedProjects(character).includes(group.id);
  const collapsed = folded && !only;
  const name = groupName(group);
  const { project } = group;
  const pinned = pins.includes(group.id);
  const threads = only ? group.threads.filter((thread) => waiting.includes(thread)) : group.threads;
  const inside = state.threads.filter((thread) => (thread.project ?? NO_PROJECT) === group.id && thread.archived === undefined);
  const [first] = threads;
  if (project !== undefined && group.threads.length === 1 && first !== undefined) {
    const { key, ...rest } = look(first);
    const more: MenuItem[] = [
      { label: "Open project", icon: "folder", onSelect: () => openPage({ view: "project", id: project.id }) },
      { label: "New thread in project", icon: "plus", onSelect: () => openPage({ view: "new", project: project.id }), disabled: !ready },
      menu.edit(project),
      "separator",
    ];
    return <ThreadRow key={key} {...rest} doing={doingIn(inside)} name={name} time={time(first)} folder pinned={pinned || first.pinned !== undefined} more={more} />;
  }
  const onIt = route.view === "project" ? route.id === group.id : route.view === "new" ? route.project === group.id : collapsed && route.view === "chat" && threads.some((thread) => thread.id === looking.shown);
  const unread = unreadIn(threads, looking.open, looking.focused);
  const toggle = only || threads.length === 0 ? undefined : () => collapsedProjects.set(character, group.id, !folded);
  const end = collapsed || threads.length === 0 ? counted(threads.length, "thread") : undefined;
  const marks = <><Working says={doingIn(collapsed ? inside : inside.filter((thread) => !threads.includes(thread)))} />{collapsed ? <Mark unread={unread} waiting={threads.some((thread) => waiting.includes(thread))} /> : null}{pinned ? <Pinned end={end === undefined} /> : null}</>;
  return <ProjectRow name={name} folder={project?.folder} icon={group.id === NO_PROJECT ? "chat" : "folder"} current={onIt} ready={ready} items={project === undefined ? [] : menu.items(project)} marks={marks}
    open={project === undefined ? toggle : () => openPage({ view: "project", id: project.id })} toggle={toggle} expanded={!collapsed} end={end}>
    {end === undefined ? <div className="project-threads" role="group" aria-label={`${name} threads`}>
      {threads.map((thread) => { const { key, ...rest } = look(thread); return <ThreadRow key={key} {...rest} time={time(thread)} />; })}
    </div> : null}
  </ProjectRow>;
}

function ByProject({ place, newProject }: { place: Place; newProject: () => void }) {
  const { state, character, ready, route, looking, waiting, pinned, openPage } = place;
  const [only, setOnly] = useState(false);
  if (only && waiting.length === 0) setOnly(false);
  const groups = projectGroups(state.threads, state.projects, pinned, looking);
  const shown = only ? groups.filter((group) => group.threads.some((thread) => waiting.includes(thread))) : groups;
  const live = state.projects.filter((project) => project.archived === undefined);
  const idle = live.filter((project) => !groups.some((group) => group.id === project.id)).length;
  const onAll = route.view === "projects";
  return <>
    <nav className="sidebar-nav" aria-label="Sections">
      <NavItem icon="flag" name={only ? "Waiting for you (show all)" : "Waiting for you"} title={waiting.length === 0 ? "Nothing is waiting for you" : only ? "Show every thread" : "Show only the threads waiting for you"} pressed={only} count={waiting.length} disabled={waiting.length === 0} open={() => setOnly(!only)} />
      <Activity place={place} />
    </nav>
    <nav className="sidebar-list" aria-label={`${character} threads`}>
      <Group name="Projects" end={<IconButton icon="plus" size={14} className="side-label-action" label="New project" disabled={!ready} onClick={newProject} />}>
        {shown.map((group) => <ProjectBranch key={group.id} group={group} only={only} place={place} />)}
        {only || live.length === 0 ? null : <button type="button" data-row className={`sidebar-item thread system ${onAll ? "on" : ""}`} aria-current={onAll ? "page" : undefined} onClick={() => openPage({ view: "projects" })}>
          <span className="sidebar-icon" aria-hidden="true"><Icon name="more" size={14} /></span><span className="sidebar-name">{idle === 0 ? "All projects" : `${String(idle)} more, nothing to open`}</span>
        </button>}
        {groups.length === 0 && live.length === 0 && hiddenOf(state.threads).length === 0 ? <p className="sidebar-empty">No threads yet.</p> : null}
      </Group>
      {only ? null : <><Hidden place={place} /><Archived place={place} /></>}
    </nav>
  </>;
}

export function ThreadList({ state, grouped, shownThread, ready, select, openPage, newProject }: {
  state: ChromeSnapshot; grouped: boolean; shownThread: string | null; ready: boolean; select: (name: string) => void; openPage: (route: Route) => void; newProject: () => void;
}) {
  const character = state.character ?? "";
  const unsent = useUnsentDrafts();
  useKeptRow(".sidebar");
  const focused = useWindowFocused();
  const now = useNow();
  const route = useRoute();
  const pinned = usePinnedProjects(character);
  const menu = useProjectMenu(state, openPage);
  const looking = { open: state.thread, shown: shownThread, focused };
  const waiting = waitingInSidebar(state.threads, looking);
  const running = runningIn(state.running, state.character);
  const doing = (thread: ThreadView): Doing | undefined => conversation.activeIn({ character: state.character, thread: thread.id }) ? "replying" : running.get(thread.id);
  const place: Place = {
    state, character, ready, route, looking, waiting, pinned, menu, openPage,
    time: (thread) => rowTime(thread.last_active, now).text,
    doingIn: (threads) => foremost(threads.map(doing)),
    look: (thread) => ({
      key: thread.id, thread, ready,
      project: state.projects.find((project) => project.id === thread.project),
      current: route.view === "chat" && thread.id === shownThread,
      unread: shownUnread(thread, state.thread, focused),
      waiting: waiting.includes(thread),
      drafted: thread.id !== shownThread && unsent.has(JSON.stringify([state.character, thread.id])),
      doing: doing(thread),
      opening: state.opening?.thread === thread.id && thread.id !== state.thread,
      select: () => select(thread.id),
    }),
  };
  return <>
    {grouped ? <ByProject key={character} place={place} newProject={newProject} /> : <OneList place={place} />}
    {menu.dialog}
  </>;
}
