import { useEffect, useLayoutEffect, useState } from "react";
import { CONVERSATION_DIALOG_EVENT, openThreadDialog } from "../app/intents.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { Avatar } from "../ui/avatar.tsx";
import { IconButton, Menu, type MenuItem } from "../ui/controls.tsx";
import { ConnectionBanner, HaltBanner } from "../app/banner.tsx";
import { threadLabel } from "../sidebar/order.ts";
import { readMarks, useConversationActive, workspace } from "../app/state.ts";
import { pinThread, unarchiveThread } from "./actions.ts";
import { askPurge } from "./purge.tsx";
import { readOnlyThread } from "../sidebar/order.ts";
import type { ThreadContextUse } from "../../protocol/operations.ts";
import { CompactBanner, ContextChip, useContextUse } from "./context_use.tsx";
import { BudgetChip } from "./budget.tsx";
import { GalleryDialog } from "./gallery.tsx";
import { Composer } from "./Composer.tsx";
import { ConversationDialogs, type ConversationDialog } from "./dialogs.tsx";
import { QuoteButton } from "./QuoteButton.tsx";
import { Transcript } from "./Transcript.tsx";
import { navigate } from "../app/route.ts";

export function unreadElsewhere(state: Pick<ChromeSnapshot, "threads" | "thread">): boolean {
  return state.threads.some((thread) => thread.id !== state.thread && (thread.unread ?? 0) > 0);
}

function SidebarToggle({ open, mobile, toggle, unread }: { open: boolean; mobile: boolean; toggle: () => void; unread: boolean }) {
  if (open) return null;
  const label = mobile ? "Open sidebar" : "Expand sidebar";
  return <span className="sidebar-toggle">
    <IconButton icon={mobile ? "menu" : "panel"} label={unread ? `${label} (unread messages in another thread)` : label} onClick={toggle} />
    {unread ? <span className="unread-dot" aria-hidden="true" /> : null}
  </span>;
}

function ProjectCrumb({ state, id }: { state: ChromeSnapshot; id: string | undefined }) {
  if (id === undefined) return null;
  const name = state.projects.find((project) => project.id === id)?.name ?? id;
  return <><span className="topbar-separator">/</span><button type="button" className="topbar-crumb" onClick={() => navigate({ view: "project", id })}>{name}</button></>;
}

function ChatTopbar({ state, use, sidebarOpen, toggleSidebar, mobile, fresh, project }: { state: ChromeSnapshot; use?: ThreadContextUse | undefined; sidebarOpen: boolean; toggleSidebar: () => void; mobile: boolean; fresh: boolean; project?: string | undefined }) {
  const [dialog, setDialog] = useState<ConversationDialog | "gallery" | null>(null);
  useEffect(() => {
    const open = (event: Event) => { const name = (event as CustomEvent<string>).detail; if (["take", "system", "compact", "gallery"].includes(name)) setDialog(name as ConversationDialog | "gallery"); };
    addEventListener(CONVERSATION_DIALOG_EVENT, open);
    return () => removeEventListener(CONVERSATION_DIALOG_EVENT, open);
  }, []);
  useLayoutEffect(() => { setDialog(null); }, [state.character, state.thread]);
  const busy = useConversationActive({ character: state.character, thread: state.thread });
  const character = state.characters.find((item) => item.name === state.character);
  const thread = state.threads.find((item) => item.id === state.thread);
  const openingThread = state.threads.find((item) => item.id === state.opening?.thread);
  const shownThread = openingThread ?? thread;
  const ready = state.status === "ready";
  const threadId = thread?.id ?? state.thread ?? "";
  const items: MenuItem[] = [
    { label: "Thread settings…", icon: "settings", onSelect: () => openThreadDialog("settings", threadId), disabled: !ready },
    { label: "Images…", icon: "image", onSelect: () => setDialog("gallery") },
    { label: "Compact…", icon: "compact", onSelect: () => setDialog("compact"), disabled: !ready || busy },
    { label: "Fork…", icon: "branch", onSelect: () => openThreadDialog("fork", threadId), disabled: !ready },
    { label: "Roll back…", icon: "clock", onSelect: () => askPurge({ kind: "rollback" }), disabled: !ready || busy, danger: true },
    "separator",
    ...(thread === undefined || thread.archived !== undefined ? [] : [
      { label: thread.pinned === undefined ? "Pin" : "Unpin", icon: "pin" as const, onSelect: () => { void pinThread(thread, thread.pinned === undefined); }, disabled: !ready },
      { label: "Rename…", icon: "edit" as const, onSelect: () => openThreadDialog("rename", threadId), disabled: !ready },
      { label: "Move to project…", icon: "move" as const, onSelect: () => openThreadDialog("move", threadId), disabled: !ready },
    ]),
    thread?.archived === undefined
      ? { label: "Archive…", icon: "archive", onSelect: () => openThreadDialog("archive", threadId), disabled: !ready, danger: true }
      : { label: "Unarchive", icon: "archive", onSelect: () => { void unarchiveThread(thread); }, disabled: !ready },
  ];
  return <header className="topbar">
    <SidebarToggle open={sidebarOpen} mobile={mobile} toggle={toggleSidebar} unread={unreadElsewhere(state)} />
    {state.character === null ? <div className="topbar-title"><span className="topbar-name">Shore</span></div> : <>
      <Avatar name={state.character} avatar={character?.avatar} size={30} />
      <div className="topbar-title">
        <span className="topbar-name">{state.opening?.character ?? state.character}</span>
        <ProjectCrumb state={state} id={fresh ? project : shownThread?.project} />
        {fresh ? <><span className="topbar-separator">/</span><span className="topbar-thread">New thread</span></> : state.thread === null || (state.opening !== null && state.opening.thread === null) ? null : <><span className="topbar-separator">/</span><button type="button" className="topbar-thread" title="Thread settings" aria-label={`${shownThread === undefined ? state.thread : threadLabel(shownThread)}. Thread settings`} disabled={!ready || state.opening !== null} onClick={() => openThreadDialog("settings", threadId)}>{shownThread === undefined ? state.thread : threadLabel(shownThread)}</button></>}
      </div>
      {mobile || fresh ? null : <><ContextChip use={use} open={() => setDialog("compact")} /><BudgetChip state={state} /></>}
      {fresh ? null : <Menu label="Thread options" items={items} />}
    </>}
    {dialog === "gallery" ? <GalleryDialog close={() => setDialog(null)} /> : dialog === null ? null : <ConversationDialogs dialog={dialog} state={state} close={() => setDialog(null)} />}
  </header>;
}


function NoCharacter({ state }: { state: ChromeSnapshot }) {
  return <div className="empty">
    <p className="empty-title">{state.characters.length === 0 ? "No characters yet" : "Choose a character"}</p>
    <p className="empty-text">{state.characters.length === 0 ? "Create one using New character in the sidebar." : "Select a character from the sidebar menu to view their threads."}</p>
  </div>;
}

export function keptNote(character: string): string {
  return `This thread is archived and read-only. Unarchive it to send messages to ${character}.`;
}

function NewThread({ state, character, mobile, project }: { state: ChromeSnapshot; character: string; mobile: boolean; project?: string | undefined }) {
  const info = state.characters.find((item) => item.name === character);
  const inProject = project === undefined ? undefined : state.projects.find((each) => each.id === project);
  return <>
    <div className="transcript-wrap"><div className="empty">
      <Avatar name={character} avatar={info?.avatar} size={56} />
      <p className="empty-title">{inProject === undefined ? `New thread with ${character}` : `New thread in ${inProject.name}`}</p>
      <p className="empty-text">{inProject === undefined ? "Send a message to start the thread and generate its title." : `Send a message to start the thread and generate its title. Project instructions and pinned files will be included for ${character}.`}</p>
    </div></div>
    <Composer key={`new:${character}:${project ?? ""}`} state={state} character={character} mobile={mobile} fresh project={project} />
  </>;
}

export function Chat({ state, sidebarOpen, toggleSidebar, mobile, fresh = false, project }: { state: ChromeSnapshot; sidebarOpen: boolean; toggleSidebar: () => void; mobile: boolean; fresh?: boolean; project?: string | undefined }) {
  useEffect(() => {
    readMarks.check();
    const unsubscribe = workspace.subscribe(readMarks.check);
    addEventListener("focus", readMarks.check);
    document.addEventListener("visibilitychange", readMarks.check);
    return () => {
      unsubscribe();
      removeEventListener("focus", readMarks.check);
      document.removeEventListener("visibilitychange", readMarks.check);
      readMarks.release();
    };
  }, []);
  const open = state.threads.find((thread) => thread.id === state.thread);
  const kept = readOnlyThread(open);
  const use = useContextUse(state, !fresh);
  if (fresh) return <>
    <ChatTopbar state={state} sidebarOpen={sidebarOpen} toggleSidebar={toggleSidebar} mobile={mobile} fresh project={project} />
    <ConnectionBanner state={state} />
    <HaltBanner state={state} />
    {state.character === null ? <NoCharacter state={state} /> : <NewThread state={state} character={state.character} mobile={mobile} project={project} />}
  </>;
  return <>
    <ChatTopbar state={state} use={use} sidebarOpen={sidebarOpen} toggleSidebar={toggleSidebar} mobile={mobile} fresh={false} />
    <ConnectionBanner state={state} />
    <HaltBanner state={state} />
    {kept ? null : <CompactBanner state={state} use={use} />}
    {open?.archived === undefined ? null : <div className="banner" role="status">{`This thread is archived. ${state.character ?? "The character"} cannot see it, and it is read-only until unarchived.`}
      <button type="button" className="button" disabled={state.status !== "ready"} onClick={() => void unarchiveThread(open)}>Unarchive</button></div>}
    {state.character === null ? <NoCharacter state={state} /> : <>
      <Transcript key={`${state.character}/${state.thread ?? ""}/${String(state.segmentView?.segment.index ?? "current")}`} character={state.character} mobile={mobile} readOnly={kept} />
      {kept
        ? <div className="composer-wrap"><p className="composer composer-note" role="note">{keptNote(state.character)}</p></div>
        : <Composer key={JSON.stringify([state.character, state.thread])} state={state} character={state.character} mobile={mobile} />}
      <QuoteButton />
    </>}
  </>;
}
