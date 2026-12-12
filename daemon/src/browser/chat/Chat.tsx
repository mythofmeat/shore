import { useEffect, useLayoutEffect, useState } from "react";
import { CONVERSATION_DIALOG_EVENT, openThreadDialog } from "../app/intents.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import type { ThreadView } from "../../protocol/operations.ts";
import { Avatar } from "../ui/avatar.tsx";
import { IconButton, Menu, type MenuItem } from "../ui/controls.tsx";
import { ConnectionBanner, HaltBanner } from "../app/banner.tsx";
import { threadLabel } from "../sidebar/Sidebar.tsx";
import { perform, readMarks, useConversationActive, workspace } from "../app/state.ts";
import { holdThread, makeHome, unarchiveThread } from "./actions.ts";
import { askPurge } from "./purge.tsx";
import { readOnlyThread } from "../sidebar/order.ts";
import { ContextChip } from "./context_use.tsx";
import { listedItems } from "../sidebar/ThreadRow.tsx";
import { BudgetChip } from "./budget.tsx";
import { GalleryDialog } from "./gallery.tsx";
import { Composer } from "./Composer.tsx";
import { ConversationDialogs, type ConversationDialog } from "./dialogs.tsx";
import { QuoteButton } from "./QuoteButton.tsx";
import { Transcript } from "./Transcript.tsx";
import { navigate } from "../app/route.ts";
import { useNow } from "../sidebar/row_time.ts";
import { Line } from "../wakes/wakes.tsx";
import { lengthOf } from "../wakes/time.ts";
import { Icon } from "../ui/icons.tsx";
import { useWakes } from "../wakes/store.ts";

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

function ChatTopbar({ state, sidebarOpen, toggleSidebar, mobile, fresh }: { state: ChromeSnapshot; sidebarOpen: boolean; toggleSidebar: () => void; mobile: boolean; fresh: boolean }) {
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
    { label: "Compact context…", icon: "compact", onSelect: () => setDialog("compact"), disabled: !ready || busy },
    ...(thread?.feed === true ? [] : [{ label: "Fork…", icon: "branch" as const, onSelect: () => openThreadDialog("fork", threadId), disabled: !ready }]),
    { label: "Roll back…", icon: "clock", onSelect: () => askPurge({ kind: "rollback" }), disabled: !ready || busy, danger: true },
    "separator",
    ...(thread === undefined ? [] : listedItems(thread, ready)),
    ...(thread === undefined || thread.home || readOnlyThread(thread) ? [] : [{ label: "Make home", icon: "home" as const, onSelect: () => { void makeHome(thread); }, disabled: !ready }]),
    thread?.archived === undefined
      ? { label: "Archive…", icon: "archive", onSelect: () => openThreadDialog("archive", threadId), disabled: !ready || thread?.home === true, danger: true }
      : { label: "Unarchive", icon: "archive", onSelect: () => { void unarchiveThread(thread); }, disabled: !ready },
  ];
  return <header className="topbar">
    <SidebarToggle open={sidebarOpen} mobile={mobile} toggle={toggleSidebar} unread={unreadElsewhere(state)} />
    {state.character === null ? <div className="topbar-title"><span className="topbar-name">Shore</span></div> : <>
      <Avatar name={state.character} avatar={character?.avatar} size={30} />
      <div className="topbar-title">
        <span className="topbar-name">{state.opening?.character ?? state.character}</span>
        {shownThread?.feed === true ? <><span className="topbar-separator">/</span><button type="button" className="topbar-crumb" onClick={() => navigate({ view: "scheduled", tab: "schedules" })}>Scheduled</button></> : null}
        {fresh ? <><span className="topbar-separator">/</span><span className="topbar-thread">New thread</span></> : state.thread === null || (state.opening !== null && state.opening.thread === null) ? null : <><span className="topbar-separator">/</span><button type="button" className="topbar-thread" title="Thread settings" aria-label={`${shownThread === undefined ? state.thread : threadLabel(shownThread)}. Thread settings`} disabled={!ready || state.opening !== null} onClick={() => openThreadDialog("settings", threadId)}>{shownThread === undefined ? state.thread : threadLabel(shownThread)}</button></>}
      </div>
      {mobile || fresh ? null : <><ContextChip state={state} open={() => setDialog("compact")} /><BudgetChip state={state} /></>}
      {fresh ? null : <Menu label="Thread options" items={items} />}
    </>}
    {dialog === "gallery" ? <GalleryDialog close={() => setDialog(null)} /> : dialog === null ? null : <ConversationDialogs dialog={dialog} state={state} close={() => setDialog(null)} />}
  </header>;
}

function FeedHead({ state, feed }: { state: ChromeSnapshot; feed: ThreadView }) {
  const { view, refresh } = useWakes(state);
  const now = useNow();
  const schedule = view?.schedules.find((each) => each.thread === feed.id);
  const scheduleName = feed.schedule;
  const pages = scheduleName === undefined
    ? <button type="button" className="button" onClick={() => navigate({ view: "scheduled", tab: "schedules" })}>All schedules</button>
    : <button type="button" className="button" onClick={() => navigate({ view: "schedule", name: scheduleName })}>Schedule</button>;
  const running = view?.running?.thread === feed.id ? view.running : null;
  if (running !== null) {
    const stop = () => { perform(async () => { await workspace.actions.run("wake_stop", {}); await refresh(); }); };
    return <div className="banner feed-head running" role="status">
      <span className="spinner" aria-hidden="true" />
      <span className="grow">{`A wake is running here, for ${lengthOf(now - Date.parse(running.since))} so far.`}</span>
      <button type="button" className="button danger-outline" disabled={state.status !== "ready" || running.stopping} onClick={stop}><Icon name="stop" size={12} />{running.stopping ? "Stopping…" : "Stop this wake"}</button>
      {pages}
    </div>;
  }
  if (feed.schedule === undefined) return <div className="banner feed-head" role="note"><span className="grow">{`The wakes ${state.character ?? ""} asks for once, with shore self wake, run here.`}</span>{pages}</div>;
  if (view === undefined) return null;
  if (schedule === undefined) return <div className="banner feed-head" role="note"><span className="grow">{`No schedule file is named “${threadLabel(feed)}” any more, so nothing new runs here.`}</span>{pages}</div>;
  return <div className="banner feed-head" role="note">
    <span className="grow"><code>{schedule.file}</code> · <Line parts={schedule.status} now={now} /></span>{pages}
  </div>;
}

function NoCharacter({ state }: { state: ChromeSnapshot }) {
  return <div className="empty">
    <p className="empty-title">{state.characters.length === 0 ? "No characters yet" : "Choose a character"}</p>
    <p className="empty-text">{state.characters.length === 0 ? "Make one with New character in the sidebar." : "Pick a character from the menu at the top of the sidebar to open their threads."}</p>
  </div>;
}

export function keptNote(open: Pick<ThreadView, "wakes" | "feed" | "archived" | "schedule"> | undefined, character: string): string {
  if (open?.archived !== undefined) return `This thread is archived, to read. Unarchive it to write to ${character} here.`;
  if (open?.wakes === true) return `Shore keeps the working from ${character}'s wakes here, to read. Write to ${character} in another thread.`;
  const runs = open?.schedule === undefined ? `${character} writes here in the wakes they ask for.` : `${character} writes here when this schedule wakes them.`;
  return `A scheduled conversation. ${runs} To answer something here, choose Respond in… on that message and write in a chat thread.`;
}

function NewThread({ state, character, mobile }: { state: ChromeSnapshot; character: string; mobile: boolean }) {
  const info = state.characters.find((item) => item.name === character);
  return <>
    <div className="transcript-wrap"><div className="empty">
      <Avatar name={character} avatar={info?.avatar} size={56} />
      <p className="empty-title">{`New thread with ${character}`}</p>
      <p className="empty-text">Your first message starts it and gives it its name.</p>
    </div></div>
    <Composer key={`new:${character}`} state={state} character={character} mobile={mobile} fresh />
  </>;
}

export function Chat({ state, sidebarOpen, toggleSidebar, mobile, fresh = false }: { state: ChromeSnapshot; sidebarOpen: boolean; toggleSidebar: () => void; mobile: boolean; fresh?: boolean }) {
  useEffect(() => {
    readMarks.check();
    const unsubscribe = workspace.subscribe(readMarks.check);
    addEventListener("focus", readMarks.check);
    document.addEventListener("visibilitychange", readMarks.check);
    return () => {
      unsubscribe();
      removeEventListener("focus", readMarks.check);
      document.removeEventListener("visibilitychange", readMarks.check);
    };
  }, []);
  const open = state.threads.find((thread) => thread.id === state.thread);
  const kept = readOnlyThread(open);
  if (fresh) return <>
    <ChatTopbar state={state} sidebarOpen={sidebarOpen} toggleSidebar={toggleSidebar} mobile={mobile} fresh />
    <ConnectionBanner state={state} />
    <HaltBanner state={state} />
    {state.character === null ? <NoCharacter state={state} /> : <NewThread state={state} character={state.character} mobile={mobile} />}
  </>;
  return <>
    <ChatTopbar state={state} sidebarOpen={sidebarOpen} toggleSidebar={toggleSidebar} mobile={mobile} fresh={false} />
    <ConnectionBanner state={state} />
    <HaltBanner state={state} />
    {open?.on_hold === true ? <div className="banner" role="status">{open.feed === true ? `On hold. ${state.character ?? ""} doesn't see this scheduled conversation, and its schedule doesn't wake them until it is resumed.` : `On hold. ${state.character ?? ""} doesn't see this thread, and no wake runs in it. Writing here resumes it.`}
      <button type="button" className="button" disabled={state.status !== "ready"} onClick={() => void holdThread(open, false)}>Resume</button></div> : null}
    {open?.feed === true && open.archived === undefined && open.on_hold !== true ? <FeedHead state={state} feed={open} /> : null}
    {open?.archived === undefined ? null : <div className="banner" role="status">{`Archived. ${state.character ?? ""} doesn't see this thread, and nothing more can be written here until it is unarchived.`}
      <button type="button" className="button" disabled={state.status !== "ready"} onClick={() => void unarchiveThread(open)}>Unarchive</button></div>}
    {state.character === null ? <NoCharacter state={state} /> : <>
      <Transcript key={`${state.character}/${state.thread ?? ""}/${String(state.segmentView?.segment.index ?? "current")}`} character={state.character} mobile={mobile} readOnly={kept} />
      {kept
        ? <div className="composer-wrap"><p className="composer composer-note" role="note">{keptNote(open, state.character)}</p></div>
        : <Composer key={JSON.stringify([state.character, state.thread])} state={state} character={state.character} mobile={mobile} />}
      <QuoteButton />
    </>}
  </>;
}
