import { useEffect, useId, useState } from "react";
import { chordParts } from "../app/shortcuts.ts";
import { useKeyBindings } from "../app/key_bindings.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import type { ThreadView } from "../../protocol/operations.ts";
import { Avatar } from "../ui/avatar.tsx";
import { IconButton, Menu, type MenuItem } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { navigate, openSettings, useRoute } from "../app/route.ts";
import { conversation, errorText, openGroups, perform, threadFilters, useActiveRequests, useOpenGroups, usePinnedCharacters, useThreadFilter, workspace } from "../app/state.ts";
import { toasts } from "../ui/toast.tsx";
import { unsentConversations, watchUnsent } from "../drafts.ts";
import { pinnedAmong, sidebarCharacters } from "./characters.ts";
import { PresenceStore, StatusPicker } from "./StatusPicker.tsx";
import { ARCHIVED_GROUP, filterOptions, filtering, matches, shownFilter, shownUnread, threadSections, threadsByCharacter, totalUnread, unreadHidden, type ThreadFilter } from "./order.ts";
import { useNow } from "./row_time.ts";
import { useWindowFocused } from "../ui/hooks.ts";
import { ActiveFilters, ThreadFilterButton } from "./ThreadFilter.tsx";
import { ThreadRow, UnreadBadge } from "./ThreadRow.tsx";
import { useWakes } from "../wakes/store.ts";

export function threadLabel(thread: Pick<ThreadView, "id" | "label">): string {
  return thread.label !== undefined && thread.label !== "" ? thread.label : thread.id;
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

function emptyFor(filter: ThreadFilter): string {
  return filtering(filter) ? "No threads match these filters." : "No other threads yet.";
}

function useShownFilter(state: ChromeSnapshot): ThreadFilter {
  return shownFilter(state.threads, useThreadFilter(state.character));
}

function FilterTool({ state, shownThread, ready }: { state: ChromeSnapshot; shownThread: string | null; ready: boolean }) {
  const character = state.character ?? "";
  const filter = useShownFilter(state);
  const focused = useWindowFocused();
  const unreadOf = (thread: ThreadView) => shownUnread(thread, state.thread, focused);
  const options = filterOptions(state.threads, unreadOf);
  if (options.length === 0) return null;
  return <ThreadFilterButton options={options} filter={filter} ready={ready} hiddenUnread={unreadHidden(state.threads, filter, shownThread, unreadOf)} change={(next) => threadFilters.choose(character, next)} />;
}

export const WAKES_DOT_EVERY_MS = 60_000;

function WakesRow({ state, working, open }: { state: ChromeSnapshot; working: boolean; open: () => void }) {
  const route = useRoute();
  const { view } = useWakes(state, WAKES_DOT_EVERY_MS);
  const current = route.view === "wakes" || (route.view === "chat" && working);
  const says = view === undefined ? undefined : view.attention ? "something there needs a look" : view.running !== null ? "a wake is running" : undefined;
  return <div className="thread-row">
    <div role="button" tabIndex={0} className={`sidebar-item thread system ${current ? "on" : ""}`} aria-current={current ? "page" : undefined} title="Schedules, and what each wake did" onClick={open}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } }}>
      <span className="sidebar-icon" aria-hidden="true"><Icon name="clock" size={14} /></span><span className="sidebar-name">Wakes</span>
      {view?.attention === true ? <span className="wk-side-dot" aria-hidden="true" /> : view !== undefined && view.running !== null ? <span className="spinner wk-side-spinner" aria-hidden="true" /> : null}
      {says === undefined ? null : <span className="sr-only">({says})</span>}
    </div>
  </div>;
}

function AllScheduledRow({ unread, open }: { unread: number; open: () => void }) {
  const current = useRoute().view === "scheduled";
  return <div className="thread-row">
    <div role="button" tabIndex={0} className={`sidebar-item thread system ${current ? "on" : ""}`} aria-current={current ? "page" : undefined} title="Every run of every scheduled conversation, newest first" onClick={open}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } }}>
      <span className="sidebar-icon" aria-hidden="true"><Icon name="calendar" size={14} /></span><span className="sidebar-name">All scheduled</span>
      {unread === 0 ? null : <UnreadBadge count={unread} />}
    </div>
  </div>;
}

function ThreadList({ state, shownThread, ready, select, openWakes, openScheduled }: { state: ChromeSnapshot; shownThread: string | null; ready: boolean; select: (name: string) => void; openWakes: () => void; openScheduled: () => void }) {
  const character = state.character ?? "";
  const groupId = useId();
  const open = useOpenGroups(character);
  const filter = useShownFilter(state);
  const unsent = useUnsentDrafts();
  const focused = useWindowFocused();
  const now = useNow();
  const view = useRoute().view;
  const chatShown = view !== "wakes" && view !== "scheduled";
  const sections = threadSections(state.threads, filter, shownThread, now);
  const unreadOf = (thread: ThreadView) => shownUnread(thread, state.thread, focused);
  const replyingIn = (thread: ThreadView) => thread.id !== state.thread && conversation.activeIn({ character: state.character, thread: thread.id });
  const row = (thread: ThreadView) => <ThreadRow key={thread.id} thread={thread} label={threadLabel(thread)} filter={filter} current={chatShown && thread.id === shownThread} unread={unreadOf(thread)} drafted={thread.id !== shownThread && unsent.has(JSON.stringify([state.character, thread.id]))} replying={replyingIn(thread)}
    opening={state.opening?.thread === thread.id && thread.id !== state.thread} ready={ready} select={() => select(thread.id)} />;
  const archivedOpen = open.has(ARCHIVED_GROUP);
  const archived = archivedOpen ? sections.archived : sections.archived.filter((thread) => thread.id === shownThread);
  return <>
    <ActiveFilters filter={filter} change={(next) => threadFilters.choose(character, next)} />
    <nav className="sidebar-list" aria-label={`${character} threads`}>
      {sections.home.map(row)}
      {sections.favorites.length === 0 ? null : <div className="thread-group" role="group" aria-label="Favorites">{sections.favorites.map(row)}</div>}
      {sections.groups.map((group, index) => <div key={group.name} className="thread-group" role="group" aria-labelledby={`${groupId}-${String(index)}`}>
        <h3 className="thread-group-name" id={`${groupId}-${String(index)}`}>{group.name}</h3>
        {group.threads.map(row)}
      </div>)}
      {sections.groups.length === 0 && !sections.favorites.some((thread) => matches(thread, filter)) ? <p className="sidebar-empty">{emptyFor(filter)}</p> : null}
      <hr className="sidebar-divider" />
      {sections.scheduled.length === 0 ? null : <div className="thread-group" role="group" aria-labelledby={`${groupId}-scheduled`}>
        <h3 className="thread-group-name" id={`${groupId}-scheduled`}>Scheduled</h3>
        <AllScheduledRow unread={sections.scheduled.reduce((sum, thread) => sum + unreadOf(thread), 0)} open={openScheduled} />
        {sections.scheduled.map(row)}
      </div>}
      <WakesRow state={state} working={sections.wakes.some((thread) => thread.id === shownThread)} open={openWakes} />
      {sections.archived.length === 0 ? null : <div className="thread-group" role="group" aria-label="Archived">
        <button type="button" className="sidebar-item thread system" aria-expanded={archivedOpen} onClick={() => openGroups.toggle(character, ARCHIVED_GROUP)}>
          <span className="sidebar-icon" aria-hidden="true"><Icon name="archive" size={14} /></span><span className="sidebar-name">Archived</span>
          <span className="sidebar-count" aria-hidden="true">{String(sections.archived.length)}</span><span className="sr-only">{sections.archived.length === 1 ? "(1 thread)" : `(${String(sections.archived.length)} threads)`}</span>
        </button>
        {archived.map(row)}
      </div>}
    </nav>
  </>;
}

function CharacterHeader({ state, mobile, ready, close, collapse, newThread, newCharacter, openCharacters, selectCharacter }: {
  state: ChromeSnapshot; mobile: boolean; ready: boolean; close: () => void; collapse: () => void; newThread: () => void; newCharacter: () => void; openCharacters: () => void; selectCharacter: (name: string) => void;
}) {
  const opening = state.opening;
  const shown = opening?.character ?? state.character;
  const threadsOf = new Map(threadsByCharacter(state).map((each) => [each.character, each.threads]));
  const { shown: listed, hidden } = sidebarCharacters(state.characters, pinnedAmong(state.characters, usePinnedCharacters()), shown);
  const unreadOf = (name: string) => name === state.character ? 0 : totalUnread(threadsOf.get(name) ?? []);
  const hiddenUnread = hidden.reduce((total, character) => total + unreadOf(character.name), 0);
  const elsewhere = state.characters.some((character) => character.name !== shown && unreadOf(character.name) > 0);
  const unreadWords = (count: number) => count > 0 ? `${String(count)} unread` : undefined;
  const items: MenuItem[] = [
    ...listed.map((character): MenuItem => {
      const detail = unreadWords(unreadOf(character.name));
      return { label: character.name, lead: <Avatar name={character.name} avatar={character.avatar} size={22} />, current: character.name === shown, ...(detail === undefined ? {} : { detail }), onSelect: () => selectCharacter(character.name), disabled: !ready };
    }),
    ...(listed.length === 0 ? [] : ["separator" as const]),
    { label: "All characters…", icon: "people", ...(hiddenUnread > 0 ? { detail: `${String(hiddenUnread)} unread` } : {}), onSelect: openCharacters, disabled: !ready },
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
  const pickCharacters = () => { if (mobile) close(); openCharacters(); };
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
    <CharacterHeader state={state} mobile={mobile} ready={ready} close={close} collapse={collapse} newThread={newThread} newCharacter={newCharacter} openCharacters={pickCharacters} selectCharacter={selectCharacter} />
    <div className="sidebar-tools">
      <button type="button" className="sidebar-search" onClick={() => { if (mobile) close(); openSwitcher(); }}>
        <Icon name="search" size={16} /><span className="sidebar-search-text">Find a thread or command</span>{mobile || palette === undefined ? null : <kbd>{chordParts(palette).join(" ")}</kbd>}
      </button>
      {state.character === null ? null : <FilterTool state={state} shownThread={shownThread} ready={ready} />}
    </div>
    {state.character === null ? <div className="sidebar-list">{state.characters.length === 0 && ready ? <>
      <p className="sidebar-empty">No characters yet.</p>
      <button type="button" className="sidebar-item" onClick={newCharacter}><Icon name="plus" /><span className="sidebar-name">New character</span></button>
    </> : null}</div>
      : <ThreadList state={state} shownThread={shownThread} ready={ready} select={selectThread} openWakes={() => { navigate({ view: "wakes" }); if (mobile) close(); }} openScheduled={() => { navigate({ view: "scheduled" }); if (mobile) close(); }} />}
    <div className="sidebar-footer">
      <StatusPicker ready={ready} store={presence} />
      <button type="button" className="sidebar-item" onClick={() => { openSettings(); if (mobile) close(); }}><Icon name="settings" /><span className="sidebar-name">Settings</span></button>
      <ConnectionStatus status={state.status} />
    </div>
  </aside>;
}
