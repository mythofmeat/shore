import { useEffect, useId, useState, type ReactNode } from "react";
import { chordParts } from "../app/shortcuts.ts";
import { useKeyBindings } from "../app/key_bindings.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import type { ThreadView } from "../../protocol/operations.ts";
import { Avatar } from "../ui/avatar.tsx";
import { IconButton, Menu, type MenuItem } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { navigate, openSettings, useRoute, type Route } from "../app/route.ts";
import { threadPath } from "../app/thread_url.ts";
import { collapsedProjects, conversation, GROUP_BY_PROJECT_KEY, perform, useActiveRequests, useCollapsedProjects, useOpenFolders, usePinnedCharacters, workspace } from "../app/state.ts";
import { unsentConversations, watchUnsent } from "../drafts.ts";
import { pinnedAmong, sidebarCharacters } from "./characters.ts";
import { FolderDialogs, FolderItem, ProjectItem, type FolderDialogKind } from "./folders.tsx";
import { folderNames, foremost, runningIn, shownUnread, threadLabel, threadSections, threadsByCharacter, totalUnread, type ProjectRow } from "./order.ts";
import { useNow } from "./row_time.ts";
import { useStoredFlag, useWindowFocused } from "../ui/hooks.ts";
import { ThreadRow, Working } from "./ThreadRow.tsx";
import { Waiting } from "./Waiting.tsx";

function useUnsentDrafts(): ReadonlySet<string> {
  const [unsent, setUnsent] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const refresh = () => { void unsentConversations().then(setUnsent, () => {}); };
    refresh();
    return watchUnsent(refresh);
  }, []);
  return unsent;
}

function SideLabel({ id, children, action }: { id: string; children: string; action?: ReactNode }) {
  return <div className="side-label"><h3 className="thread-group-name" id={id}>{children}</h3>{action}</div>;
}

function ActivityNav({ waking, open }: { waking: boolean; open: () => void }) {
  const current = useRoute().view === "activity";
  return <nav className="sidebar-nav" aria-label="Sections">
    <button type="button" className={`sidebar-item sidebar-nav-item ${current ? "on" : ""}`} aria-current={current ? "page" : undefined} title="Autonomous wakes and scheduled reminders" onClick={open}>
      <Icon name="activity" size={16} /><span className="sidebar-name">Activity</span><Working says={waking ? "a wake is running" : undefined} />
    </button>
  </nav>;
}

function ThreadList({ state, grouped, shownThread, ready, select, openPage, newProject }: { state: ChromeSnapshot; grouped: boolean; shownThread: string | null; ready: boolean; select: (name: string) => void; openPage: (route: Route) => void; newProject: (folder?: string) => void }) {
  const character = state.character ?? "";
  const groupId = useId();
  const open = useOpenFolders(character);
  const collapsed = useCollapsedProjects(character);
  const [dialog, setDialog] = useState<FolderDialogKind | null>(null);
  const unsent = useUnsentDrafts();
  const focused = useWindowFocused();
  const now = useNow();
  const route = useRoute();
  const chatShown = route.view === "chat";
  const sections = threadSections(state.threads, state.projects, shownThread, now, grouped);
  const unreadOf = (thread: ThreadView) => shownUnread(thread, state.thread, focused);
  const running = runningIn(state.running, state.character);
  const doingIn = (thread: ThreadView) => conversation.activeIn({ character: state.character, thread: thread.id }) ? "replying" : running.get(thread.id);
  const doingUnder = (each: ProjectRow, shown: readonly ThreadView[]) => foremost(state.threads.filter((thread) => thread.project === each.project.id && !shown.includes(thread)).map(doingIn));
  const row = (thread: ThreadView) => <ThreadRow key={thread.id} thread={thread} label={threadLabel(thread)} project={grouped ? undefined : state.projects.find((project) => project.id === thread.project)?.name} current={chatShown && thread.id === shownThread} unread={unreadOf(thread)} drafted={thread.id !== shownThread && unsent.has(JSON.stringify([state.character, thread.id]))} doing={doingIn(thread)}
    opening={state.opening?.thread === thread.id && thread.id !== state.thread} ready={ready} select={() => select(thread.id)} />;
  const openThread = state.threads.find((thread) => thread.id === shownThread);
  const projectShown = (id: string) => route.view === "project" ? route.id === id : route.view === "new" ? route.project === id : chatShown && openThread?.project === id;
  const projectUnread = (each: ProjectRow) => each.threads.some((thread) => unreadOf(thread) > 0);
  const projectItem = (each: ProjectRow) => {
    const expanded = !collapsed.includes(each.project.id);
    return <ProjectItem key={each.project.id} row={each} current={projectShown(each.project.id)} ready={ready} unread={projectUnread(each)} doing={doingUnder(each, expanded ? each.threads : [])}
      expanded={expanded} toggle={() => collapsedProjects.set(character, each.project.id, expanded)}
      open={() => openPage({ view: "project", id: each.project.id })} move={() => setDialog({ kind: "move", project: each.project })}>
      {each.threads.map(row)}
    </ProjectItem>;
  };
  return <nav className="sidebar-list" aria-label={`${character} threads`}>
    <Waiting key={character} threads={state.threads} projects={state.projects} open={state.thread} shown={chatShown ? shownThread : null} focused={focused} doingIn={doingIn} ready={ready} now={now} select={select} />
    {!grouped ? null : <div className="thread-group" role="group" aria-labelledby={`${groupId}-projects`}>
      <SideLabel id={`${groupId}-projects`} action={<IconButton icon="plus" size={14} className="side-label-action" label="New project" disabled={!ready} onClick={() => newProject()} />}>Projects</SideLabel>
      {sections.folders.map((folder) => <FolderItem key={folder.name} character={character} folder={folder} open={open.includes(folder.name.toLowerCase())} ready={ready}
        holdsCurrent={folder.rows.some((each) => projectShown(each.project.id))} unread={folder.rows.some(projectUnread)} doing={foremost(folder.rows.map((each) => doingUnder(each, [])))}
        rename={() => setDialog({ kind: "rename", folder: folder.name })} newProject={() => newProject(folder.name)}>{folder.rows.map(projectItem)}</FolderItem>)}
      {sections.projects.map(projectItem)}
      {sections.folders.length === 0 && sections.projects.length === 0 ? <p className="sidebar-empty">No projects yet.</p> : null}
    </div>}
    {sections.pinned.length === 0 ? null : <div className="thread-group" role="group" aria-labelledby={`${groupId}-pinned`}>
      <SideLabel id={`${groupId}-pinned`}>Pinned</SideLabel>
      {sections.pinned.map(row)}
    </div>}
    <FolderDialogs dialog={dialog} character={character} projects={state.projects} folders={folderNames(state.projects)} close={() => setDialog(null)} />
    {sections.groups.map((group, index) => <div key={group.name} className="thread-group" role="group" aria-labelledby={`${groupId}-${String(index)}`}>
      <SideLabel id={`${groupId}-${String(index)}`}>{group.name}</SideLabel>
      {group.threads.map(row)}
    </div>)}
    {sections.pinned.length === 0 && sections.groups.length === 0 ? <p className="sidebar-empty">{grouped ? "No other threads yet." : "No threads yet."}</p> : null}
    {sections.archived === 0 ? null : <button type="button" className={`sidebar-item thread system ${route.view === "archived" ? "on" : ""}`} aria-current={route.view === "archived" ? "page" : undefined} onClick={() => openPage({ view: "archived" })}>
      <span className="sidebar-icon" aria-hidden="true"><Icon name="archive" size={14} /></span><span className="sidebar-name">Archived</span>
      <span className="sidebar-count" aria-hidden="true">{String(sections.archived)}</span><span className="sr-only">{`(${String(sections.archived)} archived)`}</span>
    </button>}
  </nav>;
}

function CharacterHeader({ state, mobile, ready, close, collapse, newThread, newCharacter, openCharacters, selectCharacter }: {
  state: ChromeSnapshot; mobile: boolean; ready: boolean; close: () => void; collapse: () => void; newThread: () => void; newCharacter: () => void; openCharacters: () => void; selectCharacter: (name: string) => void;
}) {
  const opening = state.opening;
  const shown = opening?.character ?? state.character;
  const threadsOf = new Map(threadsByCharacter(state).map((each) => [each.character, each.threads]));
  const { pinned: first, others } = sidebarCharacters(state.characters, pinnedAmong(state.characters, usePinnedCharacters()));
  const unreadOf = (name: string) => name === state.character ? 0 : totalUnread(threadsOf.get(name) ?? []);
  const elsewhere = state.characters.some((character) => character.name !== shown && unreadOf(character.name) > 0);
  const detailOf = (name: string) => [unreadOf(name) > 0 ? `${String(unreadOf(name))} unread` : undefined, foremost([...runningIn(state.running, name).values()])].filter((each) => each !== undefined).join(" · ");
  const entry = (character: ChromeSnapshot["characters"][number]): MenuItem => {
    const detail = detailOf(character.name);
    return { label: character.name, lead: <Avatar name={character.name} avatar={character.avatar} size={22} />, current: character.name === shown, ...(detail === "" ? {} : { detail }), onSelect: () => selectCharacter(character.name), disabled: !ready };
  };
  const items: MenuItem[] = [
    ...first.map(entry),
    ...(first.length > 0 && others.length > 0 ? ["separator" as const] : []),
    ...others.map(entry),
    ...(first.length === 0 && others.length === 0 ? [] : ["separator" as const]),
    { label: "All characters…", icon: "people", onSelect: openCharacters, disabled: !ready },
    { label: "New character…", icon: "plus", onSelect: newCharacter, disabled: !ready },
  ];
  const avatar = state.characters.find((character) => character.name === shown)?.avatar;
  const openingOther = opening !== null && opening.character !== state.character;
  return <div className="sidebar-header">
    <Menu label="Characters" align="start" triggerClassName="sidebar-character" items={items} trigger={<>
      {shown === null ? <span className="character-more-icon"><Icon name="people" size={18} /></span> : <Avatar name={shown} avatar={avatar} size={28} />}
      <span className="sidebar-character-name">{shown ?? "Shore"}</span>
      <span className="sr-only">{shown === null ? " (choose a character)" : " (switch character)"}</span>
      {openingOther ? <span className="sidebar-replying"><span className="spinner" aria-hidden="true" /><span className="sr-only">(opening)</span></span> : null}
      <span className="sidebar-character-chevron"><Icon name="chevronDown" size={14} />{elsewhere ? <><span className="unread-dot" aria-hidden="true" /><span className="sr-only">(unread messages from other characters)</span></> : null}</span>
    </>} />
    {state.character === null ? null : <IconButton icon="plus" label="New thread" disabled={!ready} onClick={newThread} />}
    {mobile ? <IconButton icon="close" label="Close sidebar" onClick={close} /> : <IconButton icon="panel" label="Collapse sidebar" onClick={collapse} />}
  </div>;
}

function ConnectionStatus({ status }: { status: ChromeSnapshot["status"] }) {
  const [text, tone] = status === "ready" ? ["Connected", "ok"] : status === "error" ? ["Offline", "bad"] : status === "reload_required" ? ["Update ready", "bad"] : ["Reconnecting…", "wait"];
  return <span className="connection" data-tone={tone} title={text}><span className="connection-dot" />{text}</span>;
}

export function Sidebar({ state, mobile, close, collapse, newCharacter, newThread, newProject, openSwitcher, openCharacters, resizer = null }: {
  state: ChromeSnapshot; mobile: boolean; close: () => void; collapse: () => void; newCharacter: () => void; newThread: () => void; newProject: (folder?: string) => void; openSwitcher: () => void; openCharacters: () => void; resizer?: ReactNode;
}) {
  useActiveRequests();
  const [bindings] = useKeyBindings();
  const [grouped, setGrouped] = useStoredFlag(GROUP_BY_PROJECT_KEY, true);
  const palette = bindings.palette[0];
  const ready = state.status === "ready";
  const opening = state.opening;
  const shownCharacter = opening?.character ?? state.character;
  const shownThread = opening === null ? state.thread : opening.thread;
  const pickCharacters = () => { if (mobile) close(); openCharacters(); };
  const selectCharacter = (name: string) => {
    navigate({ view: "chat" });
    if (mobile) close();
    if (name !== shownCharacter) perform(() => workspace.openCharacter(name));
  };
  const selectThread = (name: string) => {
    navigate({ view: "chat" }, state.character === null ? location.pathname : threadPath(state.character, name));
    if (mobile) close();
    if (name !== shownThread) perform(() => workspace.openThread(name));
  };
  const openPage = (route: Route) => { navigate(route); if (mobile) close(); };
  return <aside className="sidebar" aria-label="Characters and threads">
    <CharacterHeader state={state} mobile={mobile} ready={ready} close={close} collapse={collapse} newThread={newThread} newCharacter={newCharacter} openCharacters={pickCharacters} selectCharacter={selectCharacter} />
    <div className="sidebar-tools">
      <button type="button" className="sidebar-search" onClick={() => { if (mobile) close(); openSwitcher(); }}>
        <Icon name="search" size={16} /><span className="sidebar-search-text">Search threads or commands</span>{mobile || palette === undefined ? null : <kbd>{chordParts(palette).join(" ")}</kbd>}
      </button>
      {state.character === null ? null : <Menu label="Sidebar view" icon="filter" items={[{ label: "Group by project", checked: grouped, onSelect: () => setGrouped(!grouped) }]} />}
    </div>
    {state.character === null ? null : <ActivityNav waking={state.running.some((work) => work.kind === "wake" && work.character === state.character)} open={() => openPage({ view: "activity" })} />}
    {state.character === null ? <div className="sidebar-list">{state.characters.length === 0 && ready ? <>
      <p className="sidebar-empty">No characters yet.</p>
      <button type="button" className="sidebar-item" onClick={newCharacter}><Icon name="plus" /><span className="sidebar-name">New character</span></button>
    </> : null}</div>
      : <ThreadList state={state} grouped={grouped} shownThread={shownThread} ready={ready} select={selectThread} openPage={openPage} newProject={(folder) => { if (mobile) close(); newProject(folder); }} />}
    <div className="sidebar-footer">
      <button type="button" className="sidebar-item" onClick={() => { openSettings(state.character !== null); if (mobile) close(); }}><Icon name="settings" /><span className="sidebar-name">Settings</span></button>
      <ConnectionStatus status={state.status} />
    </div>
    {resizer}
  </aside>;
}
