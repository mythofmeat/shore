import { useCallback, useEffect, useState } from "react";
import type { ChromeSnapshot } from "../workspace.ts";
import { Sidebar, threadLabel } from "../sidebar/Sidebar.tsx";
import { ARCHIVED_GROUP, shownFilter, sortThreads, threadsOnScreen, unreadEverywhere } from "../sidebar/order.ts";
import { Chat } from "../chat/Chat.tsx";
import { PurgeDialogs } from "../chat/purge.tsx";
import { Settings } from "../settings/Settings.tsx";
import { ScheduledPage, SchedulePage } from "../wakes/scheduled_page.tsx";
import { CharacterPicker } from "../sidebar/CharacterPicker.tsx";
import { NewCharacterDialog, NewThreadDialog } from "../sidebar/dialogs.tsx";
import { Toasts, toasts } from "../ui/toast.tsx";
import { useEscape, useMediaQuery, useStoredFlag, useWindowFocused } from "../ui/hooks.ts";
import { TagDialogs, ThreadDialogs } from "../chat/thread_dialogs.tsx";
import { TAG_DIALOG_EVENT, THREAD_DIALOG_EVENT, type TagDialogRequest, type ThreadDialogRequest } from "./intents.ts";
import { Palette } from "./Palette.tsx";
import { navigate, openSettings, useRoute } from "./route.ts";
import { adjacent, currentBindings, globalAction, nextUnread } from "./shortcuts.ts";
import { useThreadUrl } from "./thread_url.ts";
import { perform, threadFilters, useOpenGroups, workspace } from "./state.ts";

export function Shell({ state }: { state: ChromeSnapshot }) {
  const route = useRoute();
  const mobile = useMediaQuery("(max-width: 860px)");
  const [expanded, setExpanded] = useStoredFlag("shore.sidebar", true);
  const [drawer, setDrawer] = useState(false);
  const [dialog, setDialog] = useState<"character" | "characters" | "thread" | "palette" | null>(null);
  const [threadDialog, setThreadDialog] = useState<ThreadDialogRequest | null>(null);
  const [tagDialog, setTagDialog] = useState<TagDialogRequest | null>(null);
  const groups = useOpenGroups(state.character);
  const unread = unreadEverywhere(state, useWindowFocused());
  useEffect(() => {
    const open = (event: Event) => { setThreadDialog((event as CustomEvent<ThreadDialogRequest>).detail); };
    const openTag = (event: Event) => { setTagDialog((event as CustomEvent<TagDialogRequest>).detail); };
    addEventListener(THREAD_DIALOG_EVENT, open);
    addEventListener(TAG_DIALOG_EVENT, openTag);
    return () => { removeEventListener(THREAD_DIALOG_EVENT, open); removeEventListener(TAG_DIALOG_EVENT, openTag); };
  }, []);
  const open = mobile ? drawer : expanded;
  const closeDrawer = useCallback(() => setDrawer(false), []);
  useEscape(drawer, closeDrawer);
  useEffect(() => { setDrawer(false); }, [mobile, state.character, state.thread]);
  useEffect(() => {
    if (state.error === "") return;
    toasts.show(state.error, "error");
    workspace.dismissError();
  }, [state.error]);
  useThreadUrl(state.character, state.thread, state.opening === null);
  const shownThread = state.threads.find((thread) => thread.id === state.thread);
  const place = shownThread === undefined ? state.thread ?? "main" : threadLabel(shownThread);
  useEffect(() => {
    const title = route.view === "settings" ? "Settings · Shore" : state.character === null ? "Shore" : `${route.view === "scheduled" ? "Scheduled" : route.view === "schedule" ? route.name : route.view === "new" ? "New thread" : place} · ${state.character}`;
    document.title = unread > 0 ? `(${String(unread)}) ${title}` : title;
    return () => { document.title = "Shore"; };
  }, [route, state.character, place, unread]);
  const toggle = () => { if (mobile) setDrawer(!drawer); else setExpanded(!expanded); };
  const newThread = () => { setDrawer(false); navigate({ view: "new" }); requestAnimationFrame(() => document.getElementById("message-composer")?.focus()); };
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]") !== null) return;
      const target = event.composedPath()[0];
      const typing = target instanceof Element && target.closest("input, textarea, select, [contenteditable='true']") !== null;
      const action = globalAction(event, typing, currentBindings());
      if (action === undefined) return;
      event.preventDefault();
      switch (action) {
        case "palette": setDialog("palette"); break;
        case "focus": navigate({ view: "chat" }); requestAnimationFrame(() => document.getElementById("message-composer")?.focus()); break;
        case "new-thread": if (state.character !== null) newThread(); break;
        case "sidebar": toggle(); break;
        case "settings": openSettings(); break;
        case "help": navigate({ view: "settings", page: "keyboard" }); break;
        case "previous-thread": case "next-thread": {
          const from = state.opening?.thread ?? state.thread;
          const filter = shownFilter(state.threads, threadFilters.of(state.character));
          const ids = threadsOnScreen(state.threads, filter, groups.has(ARCHIVED_GROUP), from, Date.now()).map((thread) => thread.id);
          const next = adjacent(ids, from ?? undefined, action === "next-thread" ? 1 : -1);
          if (next !== undefined && next !== from && state.status === "ready") perform(() => workspace.openThread(next));
          break;
        }
        case "next-unread-thread": {
          const next = nextUnread(sortThreads(state.threads), state.opening?.thread ?? state.thread);
          if (next === undefined) toasts.show("No unread messages in other threads");
          else if (state.status === "ready") perform(() => workspace.openThread(next));
          break;
        }
      }
    };
    addEventListener("keydown", handler);
    return () => removeEventListener("keydown", handler);
  });
  return <div className="shell" data-sidebar={open ? "open" : "closed"} data-layout={mobile ? "mobile" : "desktop"}>
    {mobile && drawer ? <button type="button" className="scrim" aria-label="Close sidebar" tabIndex={-1} onClick={closeDrawer} /> : null}
    {open ? <Sidebar state={state} mobile={mobile} close={closeDrawer} collapse={() => setExpanded(false)} newCharacter={() => setDialog("character")} newThread={newThread} openSwitcher={() => setDialog("palette")} openCharacters={() => setDialog("characters")} /> : null}
    <div className="main">
      {route.view === "settings" ? <Settings state={state} page={route.page} sidebarOpen={open} toggleSidebar={toggle} />
        : route.view === "scheduled" ? <ScheduledPage tab={route.tab} state={state} sidebarOpen={open} toggleSidebar={toggle} mobile={mobile} />
        : route.view === "schedule" ? <SchedulePage name={route.name} state={state} sidebarOpen={open} toggleSidebar={toggle} mobile={mobile} />
        : <Chat state={state} sidebarOpen={open} toggleSidebar={toggle} mobile={mobile} fresh={route.view === "new"} />}
    </div>
    {dialog === "character" ? <NewCharacterDialog close={() => setDialog(null)} /> : null}
    {dialog === "characters" ? <CharacterPicker state={state} close={() => setDialog(null)} /> : null}
    {dialog === "thread" && state.character !== null ? <NewThreadDialog character={state.character} taken={state.threads.map((thread) => thread.id)} close={() => setDialog(null)} /> : null}
    {dialog === "palette" ? <Palette state={state} close={() => setDialog(null)} newThread={newThread} newThreadWithSettings={() => setDialog("thread")} newCharacter={() => setDialog("character")} openCharacters={() => setDialog("characters")} /> : null}
    {threadDialog === null ? null : <ThreadDialogs state={state} request={threadDialog} close={() => setThreadDialog(null)} />}
    {tagDialog === null ? null : <TagDialogs request={tagDialog} close={() => setTagDialog(null)} />}
    <PurgeDialogs />
    <Toasts />
  </div>;
}
