import { useEffect, useId, useState, type ReactNode } from "react";
import type { ThreadView } from "../../protocol/operations.ts";
import { useRoute, type Route } from "../app/route.ts";
import { collapsedProjects, conversation, RECENT_COLLAPSED_KEY, useCollapsedProjects, usePinnedFolders, usePinnedProjects } from "../app/state.ts";
import { unsentConversations, watchUnsent } from "../drafts.ts";
import { IconButton, PointMenu, type MenuItem } from "../ui/controls.tsx";
import { useStoredFlag, useWindowFocused } from "../ui/hooks.ts";
import { Icon, type IconName } from "../ui/icons.tsx";
import { useKeptRow } from "../ui/rows.ts";
import { counted } from "../ui/words.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { useFolderMenu, type FolderMenu } from "./folder_menu.tsx";
import { archivedAlone, folderKey, foldersPinned, foremost, groupName, hiddenOf, isFolderRoute, NO_PROJECT, oneList, projectGroups, runningIn, shownUnread, unreadIn, type Doing, type Folder, type Looking, type ProjectGroup } from "./order.ts";
import { openFolder, useProjectMenu, type ProjectMenu } from "./project_menu.tsx";
import { useRowMenu } from "./row_menu.ts";
import { rowTime, useNow } from "./row_time.ts";
import { Mark, Pinned, ProjectPath, ThreadRow, TwoLines, Working, type ThreadRowLook } from "./ThreadRow.tsx";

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
  pinned: readonly string[];
  menu: ProjectMenu;
  folders: readonly Folder[];
  folderMenu: FolderMenu;
  time: (thread: ThreadView) => string;
  look: (thread: ThreadView) => ThreadRowLook & { key: string };
  doingIn: (threads: readonly ThreadView[]) => Doing | undefined;
  openPage: (route: Route) => void;
}

function NavItem({ icon, name, title, current = false, page = true, working, open }: {
  icon: IconName; name: string; title?: string; current?: boolean; page?: boolean; working?: string | undefined; open: () => void;
}) {
  return <button type="button" data-row className={`sidebar-item sidebar-nav-item ${current ? "on" : ""}`} aria-current={current ? page ? "page" : "true" : undefined} title={title} onClick={open}>
    <Icon name={icon} size={16} /><span className="sidebar-name">{name}</span><Working says={working} />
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

function Recent({ threads, place: { looking, doingIn }, children }: { threads: readonly ThreadView[]; place: Place; children: ReactNode }) {
  const [collapsed, setCollapsed] = useStoredFlag(RECENT_COLLAPSED_KEY, false);
  if (threads.length === 0) return null;
  return <Group name="Recent" fold={{ collapsed, toggle: () => setCollapsed(!collapsed) }} end={collapsed ? <>
    <Working says={doingIn(threads)} /><Mark unread={unreadIn(threads, looking.open, looking.focused)} />
    <span className="sidebar-count group-count">{String(threads.length)}</span>
  </> : undefined}>{children}</Group>;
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
    marks={<><Working says={doingIn(threads)} /><Mark unread={unreadIn(threads, looking.open, looking.focused)} /></>} />;
}

function ProjectRow({ name, called = name, folder, icon, current, ready, items, open, toggle, expanded, end, twoLines = false, marks, children }: {
  name: string; called?: string; folder?: string | undefined; icon: IconName; current: boolean; ready: boolean; items: readonly MenuItem[]; open?: (() => void) | undefined; toggle?: (() => void) | undefined; expanded?: boolean; end?: string | undefined; twoLines?: boolean; marks: ReactNode; children?: ReactNode;
}) {
  const menu = useRowMenu();
  const line = <><span className="sidebar-icon" aria-hidden="true"><Icon name={icon} size={14} /></span><ProjectPath project={{ name, folder }} />{marks}</>;
  return <div className="project-branch">
    <div className={`menu-row project-row ${menu.at === null ? "" : "menu-open"}`} {...(items.length === 0 ? {} : menu.handlers)}>
      {toggle === undefined ? null : <button type="button" className="project-toggle" aria-expanded={expanded} aria-label={`${expanded ? "Collapse" : "Expand"} ${name} threads`} onClick={toggle}><Icon name={expanded ? "chevronDown" : "chevronRight"} size={14} /></button>}
      <button type="button" data-row className={`sidebar-item thread project-item ${current ? "on" : ""}`} aria-current={current ? "page" : undefined} disabled={!ready || open === undefined} onClick={() => { if (!menu.swallowClick()) open?.(); }}>
        {twoLines ? <TwoLines detail={<span className="row-time">{end}</span>}>{line}</TwoLines> : <>{line}{end === undefined ? null : <span className="row-time row-end">{end}</span>}</>}
      </button>
      {items.length === 0 ? null : <IconButton icon="more" size={16} className="thread-more" label={`Options for ${called}`} aria-haspopup="menu" aria-expanded={menu.at !== null} onClick={menu.openFrom} />}
      {menu.at === null ? null : <PointMenu label={`Options for ${called}`} items={items} at={menu.at} close={menu.close} />}
    </div>
    {children}
  </div>;
}

function PinnedFolders({ place: { state, ready, route, folders, folderMenu, doingIn, openPage }, twoLines = false }: { place: Place; twoLines?: boolean }) {
  return folders.map(({ name, projects }) => {
    const inside = state.threads.filter((thread) => thread.archived === undefined && projects.some((project) => project.id === thread.project));
    return <ProjectRow key={folderKey(name)} name={name} called={`folder ${name}`} icon="folders" current={isFolderRoute(route, name)} ready={ready} items={folderMenu.items(name)} open={() => openPage({ view: "projects", folder: name })}
      end={counted(projects.length, "project")} twoLines={twoLines} marks={<><Working says={doingIn(inside)} />{twoLines ? null : <Pinned end={false} />}</>} />;
  });
}

function onAllProjects({ route, folders }: Place): boolean {
  return route.view === "projects" && !folders.some(({ name }) => isFolderRoute(route, name));
}

function OneList({ place }: { place: Place }) {
  const { state, character, ready, route, looking, pinned: pins, menu, folders, time, look, doingIn, openPage } = place;
  const { pinned, recent } = oneList(state.threads, looking);
  const projects = pins.flatMap((id) => state.projects.filter((project) => project.id === id && project.archived === undefined));
  const row = (thread: ThreadView) => {
    const { key, ...rest } = look(thread);
    const { project: id } = thread;
    const folder = rest.project?.folder;
    const places: MenuItem[] = id === undefined ? [] : [
      { label: "Open project", icon: "folder", onSelect: () => openPage({ view: "project", id }) },
      ...(folder === undefined ? [] : [openFolder(folder, openPage)]),
    ];
    return <ThreadRow key={key} {...rest} places={places} time={time(thread)} twoLines />;
  };
  const onProject = route.view === "project" && !inArchived(place) && !projects.some((project) => project.id === route.id);
  return <>
    <nav className="sidebar-nav" aria-label="Sections">
      <NavItem icon="folder" name="Projects" current={onAllProjects(place) || onProject} page={!onProject} open={() => openPage({ view: "projects" })} />
      <Activity place={place} />
    </nav>
    <nav className="sidebar-list" aria-label={`${character} threads`}>
      {pinned.length + projects.length + folders.length === 0 ? null : <Group name="Pinned">
        <PinnedFolders place={place} twoLines />
        {projects.map((project) => {
          const inside = state.threads.filter((thread) => thread.project === project.id && thread.archived === undefined);
          return <ProjectRow key={project.id} name={project.name} folder={project.folder} icon="folder" current={route.view === "project" && route.id === project.id} ready={ready} items={menu.items(project)} open={() => openPage({ view: "project", id: project.id })}
            end={counted(inside.filter((thread) => thread.quiet !== true).length, "thread")} twoLines marks={<Working says={doingIn(inside)} />} />;
        })}
        {pinned.map(row)}
      </Group>}
      <Recent threads={recent} place={place}>{recent.map(row)}</Recent>
      {[pinned, projects, folders, recent].every((each) => each.length === 0) && hiddenOf(state.threads).length === 0 ? <p className="sidebar-empty">No threads yet.</p> : null}
      <Hidden place={place} />
      <Archived place={place} />
    </nav>
  </>;
}

function ProjectBranch({ group, place }: { group: ProjectGroup; place: Place }) {
  const { state, character, ready, route, looking, pinned: pins, menu, time, look, doingIn, openPage } = place;
  const collapsed = useCollapsedProjects(character).includes(group.id);
  const name = groupName(group);
  const { project, threads } = group;
  const pinned = pins.includes(group.id);
  const inside = state.threads.filter((thread) => (thread.project ?? NO_PROJECT) === group.id && thread.archived === undefined);
  const onIt = route.view === "project" ? route.id === group.id : route.view === "new" ? route.project === group.id : collapsed && route.view === "chat" && threads.some((thread) => thread.id === looking.shown);
  const unread = unreadIn(threads, looking.open, looking.focused);
  const toggle = threads.length === 0 ? undefined : () => collapsedProjects.set(character, group.id, !collapsed);
  const end = collapsed || threads.length === 0 ? counted(threads.length, "thread") : undefined;
  const marks = <><Working says={doingIn(collapsed ? inside : inside.filter((thread) => !threads.includes(thread)))} />{collapsed ? <Mark unread={unread} /> : null}{pinned ? <Pinned end={end === undefined} /> : null}</>;
  return <ProjectRow name={name} folder={project?.folder} icon={group.id === NO_PROJECT ? "chat" : "folder"} current={onIt} ready={ready} items={project === undefined ? [] : menu.items(project)} marks={marks}
    open={project === undefined ? toggle : () => openPage({ view: "project", id: project.id })} toggle={toggle} expanded={!collapsed} end={end}>
    {end === undefined ? <div className="project-threads" role="group" aria-label={`${name} threads`}>
      {threads.map((thread) => { const { key, ...rest } = look(thread); return <ThreadRow key={key} {...rest} time={time(thread)} />; })}
    </div> : null}
  </ProjectRow>;
}

function ByProject({ place, newProject }: { place: Place; newProject: () => void }) {
  const { state, character, ready, looking, pinned, openPage } = place;
  const groups = projectGroups(state.threads, state.projects, pinned, looking);
  const live = state.projects.filter((project) => project.archived === undefined);
  const idle = live.filter((project) => !groups.some((group) => group.id === project.id)).length;
  const onAll = onAllProjects(place);
  return <>
    <nav className="sidebar-nav" aria-label="Sections">
      <Activity place={place} />
    </nav>
    <nav className="sidebar-list" aria-label={`${character} threads`}>
      <Group name="Projects" end={<IconButton icon="plus" size={14} className="side-label-action" label="New project" disabled={!ready} onClick={newProject} />}>
        <PinnedFolders place={place} />
        {groups.map((group) => <ProjectBranch key={group.id} group={group} place={place} />)}
        {live.length === 0 ? null : <button type="button" data-row className={`sidebar-item thread system ${onAll ? "on" : ""}`} aria-current={onAll ? "page" : undefined} onClick={() => openPage({ view: "projects" })}>
          <span className="sidebar-icon" aria-hidden="true"><Icon name="more" size={14} /></span><span className="sidebar-name">{idle === 0 ? "All projects" : `${String(idle)} more, nothing to open`}</span>
        </button>}
        {groups.length === 0 && live.length === 0 && hiddenOf(state.threads).length === 0 ? <p className="sidebar-empty">No threads yet.</p> : null}
      </Group>
      <Hidden place={place} />
      <Archived place={place} />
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
  const folders = foldersPinned(state.projects, usePinnedFolders(character));
  const folderMenu = useFolderMenu(state);
  const looking = { open: state.thread, shown: shownThread, focused };
  const running = runningIn(state.running, state.character);
  const doing = (thread: ThreadView): Doing | undefined => conversation.activeIn({ character: state.character, thread: thread.id }) ? "replying" : running.get(thread.id);
  const place: Place = {
    state, character, ready, route, looking, pinned, menu, folders, folderMenu, openPage,
    time: (thread) => rowTime(thread.last_active, now).text,
    doingIn: (threads) => foremost(threads.map(doing)),
    look: (thread) => ({
      key: thread.id, thread, ready,
      project: state.projects.find((project) => project.id === thread.project),
      current: route.view === "chat" && thread.id === shownThread,
      unread: shownUnread(thread, state.thread, focused),
      drafted: thread.id !== shownThread && unsent.has(JSON.stringify([state.character, thread.id])),
      doing: doing(thread),
      opening: state.opening?.thread === thread.id && thread.id !== state.thread,
      select: () => select(thread.id),
    }),
  };
  return <>
    {grouped ? <ByProject key={character} place={place} newProject={newProject} /> : <OneList place={place} />}
    {menu.dialog}
    {folderMenu.dialog}
  </>;
}
