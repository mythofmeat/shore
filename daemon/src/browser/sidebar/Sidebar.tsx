import { useEffect, useState, type DragEvent, type ReactNode } from "react";
import { chordParts } from "../app/shortcuts.ts";
import { useKeyBindings } from "../app/key_bindings.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import type { ThreadView } from "../../protocol/operations.ts";
import { Avatar } from "../ui/avatar.tsx";
import { IconButton, PointMenu, type MenuItem } from "../ui/controls.tsx";
import { Icon, type IconName } from "../ui/icons.tsx";
import { navigate, openSettings } from "../app/route.ts";
import { collapsedFolders, conversation, errorText, perform, useActiveRequests, useCollapsedFolders, usePinnedCharacters, workspace } from "../app/state.ts";
import { openFolderDialog } from "../app/intents.ts";
import { moveFolderTo, moveThreadTo } from "../chat/actions.ts";
import { toasts } from "../ui/toast.tsx";
import { unsentConversations, watchUnsent } from "../drafts.ts";
import { pinnedAmong, sidebarCharacters } from "./characters.ts";
import { FolderRow } from "./FolderRow.tsx";
import { PresenceStore, StatusPicker } from "./StatusPicker.tsx";
import { ARCHIVED_GROUP, heldApart, heldGroup, laterIn, shownUnread, staysInView, threadSections, threadsByCharacter, totalUnread, unreadIn, type CharacterThreadsView } from "./order.ts";
import { useWindowFocused } from "../ui/hooks.ts";
import { useRowMenu } from "./row_menu.ts";
import { LaterCount, THREAD_DRAG_TYPE, ThreadRow, UnreadBadge, type ThreadNeighbours } from "./ThreadRow.tsx";

export function threadLabel(thread: Pick<ThreadView, "id" | "label">): string {
  return thread.label !== undefined && thread.label !== "" ? thread.label : thread.id;
}

function neighboursIn(ids: readonly string[], id: string, byActivity: boolean): ThreadNeighbours {
  const at = ids.indexOf(id);
  return { up: ids[at - 1], down: ids[at + 2], atEnd: at === ids.length - 1, byActivity };
}

function useUnsentDrafts(): ReadonlySet<string> {
  const [unsent, setUnsent] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const refresh = () => { void unsentConversations().then(setUnsent, () => {}); };
    refresh();
    return watchUnsent(refresh);
  }, []);
  return unsent;
}

function ThreadList({ state, shownThread, ready, select }: { state: ChromeSnapshot; shownThread: string | null; ready: boolean; select: (name: string) => void }) {
  const character = state.character ?? "";
  const collapsed = useCollapsedFolders(character);
  const unsent = useUnsentDrafts();
  const focused = useWindowFocused();
  const sections = threadSections(state.threads, state.folders);
  const looseByActivity = !state.manualOrder;
  const unreadOf = (thread: ThreadView) => shownUnread(thread, state.thread, focused);
  const replyingIn = (thread: ThreadView) => thread.id !== state.thread && conversation.activeIn({ character: state.character, thread: thread.id });
  const kept = (group: readonly ThreadView[]) => group.filter((thread) => staysInView(thread, state.thread));
  const hidden = (group: readonly ThreadView[]) => group.filter((thread) => !staysInView(thread, state.thread));
  const row = (thread: ThreadView, ids: readonly string[], byActivity: boolean, folder?: string) => <ThreadRow key={thread.id} thread={thread} label={threadLabel(thread)} current={thread.id === shownThread} unread={unreadOf(thread)} drafted={thread.id !== shownThread && unsent.has(JSON.stringify([state.character, thread.id]))} replying={replyingIn(thread)}
    opening={state.opening?.thread === thread.id && thread.id !== state.thread} ready={ready} select={() => select(thread.id)} neighbours={neighboursIn(ids, thread.id, byActivity)}
    drop={(id, after) => { void moveThreadTo(id, { folder: folder ?? "", ...(heldAlike(id, thread) ? placeRelative(ids, thread.id, id, after) : {}) }); }} />;
  const heldAlike = (id: string, thread: ThreadView) => (state.threads.find((each) => each.id === id)?.on_hold === true) === (thread.on_hold === true);
  const section = (threads: readonly ThreadView[], byActivity: boolean, folder?: string, shut = false) => {
    const { active, held } = heldApart(threads);
    const rows = (group: readonly ThreadView[], shown: readonly ThreadView[]) => shown.map((thread) => row(thread, group.map((each) => each.id), byActivity, folder));
    if (shut) return <>{rows(active, kept(active))}{rows(held, kept(held))}</>;
    const key = heldGroup(folder);
    return <>
      {rows(active, active)}
      {held.length === 0 ? null : <SystemGroup label="On hold" icon="pause" open={collapsed.has(key)} count={held.length} unread={unreadIn(hidden(held), state.thread, focused)}
        toggle={() => collapsedFolders.toggle(character, key)} drop={(id) => { void moveThreadTo(id, { folder: folder ?? "" }); }}>
        {rows(held, collapsed.has(key) ? held : kept(held))}
      </SystemGroup>}
    </>;
  };
  return <div className="sidebar-threads" role="group" aria-label={`${character} threads`}
    onDragOver={(event) => { if (event.dataTransfer.types.includes(THREAD_DRAG_TYPE)) event.preventDefault(); }}
    onDrop={(event) => { const id = event.dataTransfer.getData(THREAD_DRAG_TYPE); if (id !== "") { event.preventDefault(); void moveThreadTo(id, { folder: "" }); } }}>
    {sections.pinned.map((thread) => row(thread, [], looseByActivity))}
    {section(sections.loose, looseByActivity)}
    {sections.folders.map((folder, index) => {
      const shut = collapsed.has(folder.name);
      return <div key={folder.name} className="thread-folder" role="group" aria-label={`Folder ${folder.name}`}>
        <FolderRow character={character} folder={folder} collapsed={shut} ready={ready} unread={unreadIn(hidden(folder.threads), state.thread, focused)} replying={hidden(folder.threads).some(replyingIn)}
          neighbours={{ up: sections.folders[index - 1]?.name, down: sections.folders[index + 2]?.name, atEnd: index === sections.folders.length - 1 }}
          drop={(id) => { void moveThreadTo(id, { folder: folder.name }); }}
          dropFolder={(name, after) => { void moveFolderTo(name, placeRelative(sections.folders.map((each) => each.name), folder.name, name, after).before); }} />
        {section(folder.threads, folder.byActivity, folder.name, shut)}
      </div>;
    })}
    {sections.wakes.length === 0 && sections.archived.length === 0 ? null : <hr className="sidebar-divider" />}
    {sections.wakes.map((thread) => row(thread, [], looseByActivity))}
    {sections.archived.length === 0 ? null : <SystemGroup label="Archived" icon="archive" open={collapsed.has(ARCHIVED_GROUP)} count={sections.archived.length} unread={0} toggle={() => collapsedFolders.toggle(character, ARCHIVED_GROUP)}>
      {(collapsed.has(ARCHIVED_GROUP) ? sections.archived : sections.archived.filter((thread) => thread.id === state.thread)).map((thread) => row(thread, [], looseByActivity))}
    </SystemGroup>}
  </div>;
}

function SystemGroup({ label, icon, open, count, unread, toggle, drop, children }: {
  label: string; icon: IconName; open: boolean; count: number; unread: number; toggle: () => void; drop?: (dragged: string) => void; children: ReactNode;
}) {
  const [target, setTarget] = useState(false);
  const takes = drop === undefined ? {} : {
    onDragOver: (event: DragEvent<HTMLDivElement>) => {
      if (!event.dataTransfer.types.includes(THREAD_DRAG_TYPE)) return;
      event.dataTransfer.dropEffect = "move";
      setTarget(true);
    },
    onDragLeave: () => setTarget(false),
    onDrop: (event: DragEvent<HTMLDivElement>) => {
      const dragged = event.dataTransfer.getData(THREAD_DRAG_TYPE);
      setTarget(false);
      if (dragged === "") return;
      event.preventDefault();
      event.stopPropagation();
      drop(dragged);
    },
  };
  return <div className="thread-folder" role="group" aria-label={label}>
    <div className={`thread-row folder-row ${target ? "drop-into" : ""}`} {...takes}>
      <button type="button" className="sidebar-item thread folder system" aria-expanded={open} onClick={toggle}>
        <Icon name={icon} size={14} /><span className="sidebar-name">{label}</span>
        {open ? null : <><span className="sidebar-time" aria-hidden="true">{String(count)}</span><span className="sr-only">{count === 1 ? "(1 thread)" : `(${String(count)} threads)`}</span></>}
        {open || unread === 0 ? null : <UnreadBadge count={unread} />}
      </button>
    </div>
    {children}
  </div>;
}

function placeRelative(ids: readonly string[], onto: string, dragged: string, after: boolean): { before?: string } {
  const rest = ids.filter((id) => id !== dragged);
  const at = rest.indexOf(onto);
  const before = rest[after ? at + 1 : at];
  return before === undefined ? {} : { before };
}

function CharacterRow({ state, character, threads, selected, openingThis, ready, select, newThread }: { state: ChromeSnapshot; character: ChromeSnapshot["characters"][number]; threads: CharacterThreadsView["threads"] | null; selected: boolean; openingThis: boolean; ready: boolean; select: () => void; newThread: () => void }) {
  const menu = useRowMenu();
  const items: MenuItem[] = [
    { label: "New folder…", icon: "folder", onSelect: () => openFolderDialog({ kind: "new" }), disabled: !ready },
    { label: "Sort threads by activity", icon: "refresh", ...(state.manualOrder ? {} : { detail: "On" }), onSelect: () => { void workspace.actions.run("thread_sort", { by_activity: state.manualOrder }).then((listing) => workspace.applyThreadListing(listing)).catch((error: unknown) => toasts.show(errorText(error), "error")); }, disabled: !ready },
  ];
  const openable = character.name === state.character;
  return <div className={`thread-row character-row ${menu.at === null ? "" : "menu-open"}`} {...(openable ? menu.handlers : {})}>
    <button type="button" className={`sidebar-item character ${selected ? "on" : ""}`} aria-current={selected ? "true" : undefined} aria-busy={openingThis} disabled={!ready} onClick={() => { if (!menu.swallowClick()) select(); }}>
      <Avatar name={character.name} avatar={character.avatar} size={30} selected={selected} /><span className="sidebar-name">{character.name}</span>
      {openingThis ? <span className="sidebar-replying"><span className="spinner" aria-hidden="true" /><span className="sr-only">(opening)</span></span> : null}
      {threads !== null && laterIn(threads) > 0 ? <LaterCount count={laterIn(threads)} /> : null}
      {threads !== null && totalUnread(threads) > 0 ? <UnreadBadge count={totalUnread(threads)} /> : null}
    </button>
    {openable ? <IconButton icon="plus" size={16} className="character-new-thread" label="New thread" disabled={!ready} onClick={newThread} /> : null}
    {openable ? <IconButton icon="more" size={16} className="thread-more" label={`Options for ${character.name}’s threads`} aria-haspopup="menu" aria-expanded={menu.at !== null} onClick={menu.openFrom} /> : null}
    {menu.at === null ? null : <PointMenu label={`Options for ${character.name}’s threads`} items={items} at={menu.at} close={menu.close} />}
  </div>;
}

const presence = new PresenceStore(async (args) => await workspace.actions.run("presence", args), (error) => toasts.show(errorText(error), "error"), () => workspace.connection.live());

function ConnectionStatus({ status }: { status: ChromeSnapshot["status"] }) {
  const [text, tone] = status === "ready" ? ["Connected", "ok"] : status === "error" ? ["Offline", "bad"] : status === "reload_required" ? ["Update ready", "bad"] : ["Reconnecting…", "wait"];
  return <span className="connection" data-tone={tone} title={text}><span className="connection-dot" />{text}</span>;
}

export function Sidebar({ state, mobile, close, collapse, newCharacter, newThread, openSwitcher, openCharacters }: {
  state: ChromeSnapshot; mobile: boolean; close: () => void; collapse: () => void; newCharacter: () => void; newThread: () => void; openSwitcher: () => void; openCharacters: () => void;
}) {
  useActiveRequests();
  const [bindings] = useKeyBindings();
  const palette = bindings.palette[0];
  const ready = state.status === "ready";
  const opening = state.opening;
  const shownCharacter = opening?.character ?? state.character;
  const shownThread = opening === null ? state.thread : opening.thread;
  const threadsOf = new Map(threadsByCharacter(state).map((each) => [each.character, each.threads]));
  const { shown, hidden } = sidebarCharacters(state.characters, pinnedAmong(state.characters, usePinnedCharacters()), shownCharacter);
  const hiddenUnread = hidden.reduce((total, character) => total + totalUnread(threadsOf.get(character.name) ?? []), 0);
  const pickCharacter = () => { if (mobile) close(); openCharacters(); };
  const selectCharacter = (name: string) => {
    navigate({ view: "chat" });
    if (mobile) close();
    if (name !== shownCharacter) perform(() => workspace.openCharacter(name));
  };
  const selectThread = (name: string) => {
    navigate({ view: "chat" });
    if (mobile) close();
    if (name !== shownThread) perform(() => workspace.openThread(name));
  };
  return <aside className="sidebar" aria-label="Characters and threads">
    <div className="sidebar-header">
      <span className="wordmark">shore</span>
      <div className="sidebar-header-actions">
        <IconButton icon="people" label="All characters" disabled={!ready} onClick={pickCharacter} />
        <IconButton icon="plus" label="New character" disabled={!ready} onClick={newCharacter} />
        {mobile ? <IconButton icon="close" label="Close sidebar" onClick={close} /> : <IconButton icon="panel" label="Collapse sidebar" onClick={collapse} />}
      </div>
    </div>
    <button type="button" className="sidebar-search" onClick={() => { if (mobile) close(); openSwitcher(); }}>
      <Icon name="search" size={16} /><span className="sidebar-search-text">Find a thread or command</span>{mobile || palette === undefined ? null : <kbd>{chordParts(palette).join(" ")}</kbd>}
    </button>
    <nav className="sidebar-list" aria-label="Characters">
      {shown.map((character) => {
        const selected = character.name === shownCharacter;
        const openingThis = opening !== null && opening.character === character.name && character.name !== state.character;
        return <div key={character.name} className="sidebar-group">
          <CharacterRow state={state} character={character} threads={character.name === state.character ? null : threadsOf.get(character.name) ?? []} selected={selected} openingThis={openingThis} ready={ready} select={() => selectCharacter(character.name)} newThread={newThread} />
          {character.name === state.character ? <ThreadList state={state} shownThread={shownThread} ready={ready} select={selectThread} /> : null}
        </div>;
      })}
      {hidden.length === 0 ? null : <button type="button" className="sidebar-item character-more" disabled={!ready} onClick={pickCharacter}>
        <span className="character-more-icon"><Icon name="people" size={18} /></span><span className="sidebar-name">All characters</span>
        <span className="character-more-count">{`${String(hidden.length)} more`}</span>
        {hiddenUnread > 0 ? <UnreadBadge count={hiddenUnread} /> : null}
      </button>}
      {state.characters.length === 0 && ready ? <p className="sidebar-empty">No characters yet.</p> : null}
    </nav>
    <div className="sidebar-footer">
      <StatusPicker ready={ready} store={presence} />
      <button type="button" className="sidebar-item" onClick={() => { openSettings(); if (mobile) close(); }}><Icon name="settings" /><span className="sidebar-name">Settings</span></button>
      <ConnectionStatus status={state.status} />
    </div>
  </aside>;
}
