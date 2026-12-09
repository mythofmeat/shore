import { useEffect, useId, useState } from "react";
import { chordParts } from "../app/shortcuts.ts";
import { useKeyBindings } from "../app/key_bindings.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import type { ThreadView } from "../../protocol/operations.ts";
import { Avatar } from "../ui/avatar.tsx";
import { IconButton, Menu, type MenuItem } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { navigate, openSettings } from "../app/route.ts";
import { conversation, errorText, openGroups, perform, threadFilters, useActiveRequests, useOpenGroups, usePinnedCharacters, useThreadFilter, workspace } from "../app/state.ts";
import { toasts } from "../ui/toast.tsx";
import { unsentConversations, watchUnsent } from "../drafts.ts";
import { pinnedAmong, sidebarCharacters } from "./characters.ts";
import { PresenceStore, StatusPicker } from "./StatusPicker.tsx";
import { ARCHIVED_GROUP, CHIPS_GROUP, matches, ON_HOLD, shownFilter, shownUnread, tagsOf, threadSections, threadsByCharacter, totalUnread, type ThreadFilter } from "./order.ts";
import { useNow } from "./row_time.ts";
import { useWindowFocused } from "../ui/hooks.ts";
import { TagChips, type ChipView } from "./TagChips.tsx";
import { ThreadRow } from "./ThreadRow.tsx";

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

function chipsFor(threads: readonly ThreadView[], unreadOf: (thread: ThreadView) => number): ChipView[] | null {
  const live = threads.filter((thread) => !thread.home && thread.wakes !== true && thread.archived === undefined);
  const unreadIn = (filter: ThreadFilter) => live.some((thread) => matches(thread, filter) && unreadOf(thread) > 0);
  const tags = tagsOf(threads);
  const held = live.some((thread) => thread.on_hold === true);
  if (tags.length === 0 && !held) return null;
  return [
    { filter: null, label: "All", unread: unreadIn(null) },
    ...tags.map((tag) => ({ filter: tag, label: tag, unread: unreadIn(tag) })),
    ...(held ? [{ filter: ON_HOLD, label: "On hold", unread: unreadIn(ON_HOLD) }] : []),
  ];
}

function emptyFor(filter: ThreadFilter): string {
  if (filter === null) return "No other threads yet.";
  return filter === ON_HOLD ? "No threads on hold." : `No threads tagged ${filter}.`;
}

function ThreadList({ state, shownThread, ready, select }: { state: ChromeSnapshot; shownThread: string | null; ready: boolean; select: (name: string) => void }) {
  const character = state.character ?? "";
  const groupId = useId();
  const open = useOpenGroups(character);
  const filter = shownFilter(state.threads, useThreadFilter(character));
  const unsent = useUnsentDrafts();
  const focused = useWindowFocused();
  const now = useNow();
  const sections = threadSections(state.threads, filter, shownThread, now);
  const unreadOf = (thread: ThreadView) => shownUnread(thread, state.thread, focused);
  const replyingIn = (thread: ThreadView) => thread.id !== state.thread && conversation.activeIn({ character: state.character, thread: thread.id });
  const row = (thread: ThreadView) => <ThreadRow key={thread.id} thread={thread} label={threadLabel(thread)} filter={filter} current={thread.id === shownThread} unread={unreadOf(thread)} drafted={thread.id !== shownThread && unsent.has(JSON.stringify([state.character, thread.id]))} replying={replyingIn(thread)}
    opening={state.opening?.thread === thread.id && thread.id !== state.thread} ready={ready} select={() => select(thread.id)} />;
  const chips = chipsFor(state.threads, unreadOf);
  const archivedOpen = open.has(ARCHIVED_GROUP);
  const archived = archivedOpen ? sections.archived : sections.archived.filter((thread) => thread.id === shownThread);
  return <>
    {chips === null ? null : <TagChips chips={chips} chosen={filter} ready={ready} expanded={open.has(CHIPS_GROUP)} choose={(next) => threadFilters.choose(character, next)} toggle={() => openGroups.toggle(character, CHIPS_GROUP)} />}
    <nav className="sidebar-list" aria-label={`${character} threads`}>
      {sections.home.map(row)}
      {sections.favorites.length === 0 ? null : <div className="thread-group" role="group" aria-label="Favorites">{sections.favorites.map(row)}</div>}
      {sections.groups.map((group, index) => <div key={group.name} className="thread-group" role="group" aria-labelledby={`${groupId}-${String(index)}`}>
        <h3 className="thread-group-name" id={`${groupId}-${String(index)}`}>{group.name}</h3>
        {group.threads.map(row)}
      </div>)}
      {sections.groups.length === 0 && !sections.favorites.some((thread) => matches(thread, filter)) ? <p className="sidebar-empty">{emptyFor(filter)}</p> : null}
      {sections.wakes.length === 0 && sections.archived.length === 0 ? null : <hr className="sidebar-divider" />}
      {sections.wakes.map(row)}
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
    <button type="button" className="sidebar-search" onClick={() => { if (mobile) close(); openSwitcher(); }}>
      <Icon name="search" size={16} /><span className="sidebar-search-text">Find a thread or command</span>{mobile || palette === undefined ? null : <kbd>{chordParts(palette).join(" ")}</kbd>}
    </button>
    {state.character === null ? <div className="sidebar-list">{state.characters.length === 0 && ready ? <>
      <p className="sidebar-empty">No characters yet.</p>
      <button type="button" className="sidebar-item" onClick={newCharacter}><Icon name="plus" /><span className="sidebar-name">New character</span></button>
    </> : null}</div>
      : <ThreadList state={state} shownThread={shownThread} ready={ready} select={selectThread} />}
    <div className="sidebar-footer">
      <StatusPicker ready={ready} store={presence} />
      <button type="button" className="sidebar-item" onClick={() => { openSettings(); if (mobile) close(); }}><Icon name="settings" /><span className="sidebar-name">Settings</span></button>
      <ConnectionStatus status={state.status} />
    </div>
  </aside>;
}
