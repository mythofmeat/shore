import type { ReactNode } from "react";
import { chordParts } from "../app/shortcuts.ts";
import { focusHome } from "../ui/focus.ts";
import { rowKeys } from "../ui/rows.ts";
import { useKeyBindings } from "../app/key_bindings.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { Avatar } from "../ui/avatar.tsx";
import { IconButton, Menu, type MenuItem } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { navigate, openSettings, type Route } from "../app/route.ts";
import { threadPath } from "../app/thread_url.ts";
import { GROUP_BY_PROJECT_KEY, perform, useActiveRequests, usePinnedCharacters, workspace } from "../app/state.ts";
import { pinnedAmong, sidebarCharacters } from "./characters.ts";
import { foremost, runningIn, threadsByCharacter, totalUnread } from "./order.ts";
import { useStoredFlag } from "../ui/hooks.ts";
import { ThreadList } from "./ThreadList.tsx";

function CharacterHeader({ state, mobile, ready, close, collapse, newThread, newCharacter, openCharacters, selectCharacter }: {
  state: ChromeSnapshot; mobile: boolean; ready: boolean; close: () => void; collapse: () => void; newThread: () => void; newCharacter: () => void; openCharacters: () => void; selectCharacter: (name: string) => void;
}) {
  const [bindings] = useKeyBindings();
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
    {state.character === null ? null : <IconButton icon="plus" label="New thread" keys={bindings["new-thread"][0]} disabled={!ready} onClick={newThread} />}
    {mobile ? <IconButton icon="close" label="Close sidebar" onClick={close} /> : <IconButton icon="panel" label="Collapse sidebar" keys={bindings.sidebar[0]} onClick={collapse} />}
  </div>;
}

function ConnectionStatus({ status }: { status: ChromeSnapshot["status"] }) {
  const [text, tone] = status === "ready" ? ["Connected", "ok"] : status === "error" ? ["Offline", "bad"] : status === "reload_required" ? ["Update ready", "bad"] : ["Reconnecting…", "wait"];
  return <span className="connection" data-tone={tone} title={text}><span className="connection-dot" />{text}</span>;
}

export function Sidebar({ state, mobile, close, collapse, newCharacter, newThread, newProject, openSwitcher, openCharacters, resizer = null }: {
  state: ChromeSnapshot; mobile: boolean; close: () => void; collapse: () => void; newCharacter: () => void; newThread: () => void; newProject: () => void; openSwitcher: () => void; openCharacters: () => void; resizer?: ReactNode;
}) {
  useActiveRequests();
  const [bindings] = useKeyBindings();
  const [grouped, setGrouped] = useStoredFlag(GROUP_BY_PROJECT_KEY, false);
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
    if (name === shownThread) focusHome(); else perform(() => workspace.openThread(name));
  };
  const openPage = (route: Route) => { navigate(route); if (mobile) close(); };
  return <aside className="sidebar" aria-label="Characters and threads" data-rows onKeyDown={rowKeys}>
    <CharacterHeader state={state} mobile={mobile} ready={ready} close={close} collapse={collapse} newThread={newThread} newCharacter={newCharacter} openCharacters={pickCharacters} selectCharacter={selectCharacter} />
    <div className="sidebar-tools">
      <button type="button" className="sidebar-search" data-row onClick={() => { if (mobile) close(); openSwitcher(); }}>
        <Icon name="search" size={16} /><span className="sidebar-search-text">Search threads or commands</span>{mobile || palette === undefined ? null : <kbd>{chordParts(palette).join(" ")}</kbd>}
      </button>
      {state.character === null ? null : <Menu label="Sidebar view" icon="filter" items={[{ label: "Group by project", checked: grouped, onSelect: () => setGrouped(!grouped) }]} />}
    </div>
    {state.character === null ? <div className="sidebar-list">{state.characters.length === 0 && ready ? <>
      <p className="sidebar-empty">No characters yet.</p>
      <button type="button" className="sidebar-item" data-row onClick={newCharacter}><Icon name="plus" /><span className="sidebar-name">New character</span></button>
    </> : null}</div>
      : <ThreadList state={state} grouped={grouped} shownThread={shownThread} ready={ready} select={selectThread} openPage={openPage} newProject={() => { if (mobile) close(); newProject(); }} />}
    <div className="sidebar-footer">
      <button type="button" className="sidebar-item" data-row onClick={() => { openSettings(state.character !== null); if (mobile) close(); }}><Icon name="settings" /><span className="sidebar-name">Settings</span></button>
      <ConnectionStatus status={state.status} />
    </div>
    {resizer}
  </aside>;
}
