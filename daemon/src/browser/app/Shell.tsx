import { useCallback, useEffect, useState } from "react";
import type { ChromeSnapshot } from "../workspace.ts";
import { Sidebar } from "../sidebar/Sidebar.tsx";
import { everyThread, folderNames, threadLabel, threadsOnScreen, unreadEverywhere } from "../sidebar/order.ts";
import { Chat } from "../chat/Chat.tsx";
import { PurgeDialogs } from "../chat/purge.tsx";
import { Settings } from "../settings/Settings.tsx";
import { ActivityPage } from "../pages/ActivityPage.tsx";
import { ArchivedPage } from "../pages/ArchivedPage.tsx";
import { HiddenPage } from "../pages/HiddenPage.tsx";
import { ProjectDialog, ProjectPage } from "../pages/ProjectPage.tsx";
import { ProjectsPage } from "../pages/ProjectsPage.tsx";
import { CharacterPicker } from "../sidebar/CharacterPicker.tsx";
import { NewCharacterDialog } from "../sidebar/dialogs.tsx";
import { Toasts, toasts } from "../ui/toast.tsx";
import { useEscape, useMediaQuery, useStoredFlag, useStoredText, useWindowFocused } from "../ui/hooks.ts";
import { chosenWidth, SIDEBAR_WIDTH_KEY, SidebarResizer, widthStyle } from "../sidebar/width.tsx";
import { ThreadDialogs } from "../chat/thread_dialogs.tsx";
import { THREAD_DIALOG_EVENT, type ThreadDialogRequest } from "./intents.ts";
import { Palette } from "./Palette.tsx";
import { navigate, openSettings, useRoute, type Route } from "./route.ts";
import { adjacent, currentBindings, globalAction, nextUnread, type GlobalAction } from "./shortcuts.ts";
import { useThreadUrl } from "./thread_url.ts";
import { groupsByProject, perform, pinnedProjects, workspace } from "./state.ts";

export function pageTitle(route: Route, state: Pick<ChromeSnapshot, "projects">, place: string): string {
  switch (route.view) {
    case "activity": return "Activity";
    case "archived": return "Archived";
    case "hidden": return "Hidden";
    case "projects": return "Projects";
    case "project": return state.projects.find((project) => project.id === route.id)?.name ?? "Project";
    case "new": return route.project === undefined ? "New thread" : `New thread in ${state.projects.find((project) => project.id === route.project)?.name ?? route.project}`;
    case "chat": case "settings": return place;
  }
}

export function Shell({ state }: { state: ChromeSnapshot }) {
  const route = useRoute();
  const mobile = useMediaQuery("(max-width: 860px)");
  const [expanded, setExpanded] = useStoredFlag("shore.sidebar", true);
  const [storedWidth, setStoredWidth] = useStoredText(SIDEBAR_WIDTH_KEY, () => "");
  const width = chosenWidth(storedWidth);
  const [drawer, setDrawer] = useState(false);
  const [dialog, setDialog] = useState<"character" | "characters" | "project" | "palette" | null>(null);
  const [threadDialog, setThreadDialog] = useState<ThreadDialogRequest | null>(null);
  const newProject = () => setDialog("project");
  const focused = useWindowFocused();
  const unread = unreadEverywhere(state, focused);
  useEffect(() => {
    const open = (event: Event) => { setThreadDialog((event as CustomEvent<ThreadDialogRequest>).detail); };
    addEventListener(THREAD_DIALOG_EVENT, open);
    return () => { removeEventListener(THREAD_DIALOG_EVENT, open); };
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
    const title = route.view === "settings" ? "Settings · Shore" : state.character === null ? "Shore" : `${pageTitle(route, state, place)} · ${state.character}`;
    document.title = unread > 0 ? `(${String(unread)}) ${title}` : title;
    return () => { document.title = "Shore"; };
  }, [route, state.character, place, unread]);
  const toggle = () => { if (mobile) setDrawer(!drawer); else setExpanded(!expanded); };
  const frame = { state, sidebarOpen: open, toggleSidebar: toggle, mobile };
  const newThread = () => { setDrawer(false); navigate({ view: "new" }); };
  const headedFor = state.opening?.thread ?? state.thread;
  const onScreen = () => threadsOnScreen(state.threads, state.projects, pinnedProjects.of(state.character ?? ""), { open: state.thread, shown: headedFor, focused }, groupsByProject());
  const act = (action: GlobalAction) => {
    switch (action) {
      case "palette": setDialog("palette"); break;
      case "focus": if (route.view !== "new") navigate({ view: "chat" }); requestAnimationFrame(() => document.getElementById("message-composer")?.focus()); break;
      case "new-thread": if (state.character !== null) newThread(); break;
      case "sidebar": toggle(); break;
      case "settings": openSettings(state.character !== null); break;
      case "help": navigate({ view: "settings", page: "keyboard" }); break;
      case "previous-thread": case "next-thread": {
        const next = adjacent(onScreen().map((thread) => thread.id), headedFor ?? undefined, action === "next-thread" ? 1 : -1);
        if (next !== undefined && next !== headedFor && state.status === "ready") perform(() => workspace.openThread(next));
        break;
      }
      case "next-unread-thread": {
        const next = nextUnread(everyThread(state.threads, onScreen()), headedFor);
        if (next === undefined) toasts.show("No unread messages in other threads");
        else if (state.status === "ready") perform(() => workspace.openThread(next));
        break;
      }
    }
  };
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]") !== null) return;
      const target = event.composedPath()[0];
      const typing = target instanceof Element && target.closest("input, textarea, select, [contenteditable='true']") !== null;
      const action = globalAction(event, typing, currentBindings());
      if (action === undefined) return;
      event.preventDefault();
      act(action);
    };
    addEventListener("keydown", handler);
    return () => removeEventListener("keydown", handler);
  });
  return <div className="shell" data-sidebar={open ? "open" : "closed"} data-layout={mobile ? "mobile" : "desktop"} style={mobile ? undefined : widthStyle(width)}>
    {mobile && drawer ? <button type="button" className="scrim" aria-label="Close sidebar" tabIndex={-1} onClick={closeDrawer} /> : null}
    {open ? <Sidebar state={state} mobile={mobile} close={closeDrawer} collapse={() => setExpanded(false)} newCharacter={() => setDialog("character")} newThread={newThread} newProject={newProject} openSwitcher={() => setDialog("palette")} openCharacters={() => setDialog("characters")}
      resizer={mobile ? null : <SidebarResizer chosen={width} choose={(next) => { setStoredWidth(next === undefined ? "" : String(next)); }} />} /> : null}
    <div className="main">
      {route.view === "settings" ? <Settings state={state} page={route.page} sidebarOpen={open} toggleSidebar={toggle} />
        : route.view === "activity" ? <ActivityPage frame={frame} />
        : route.view === "archived" ? <ArchivedPage frame={frame} />
        : route.view === "hidden" ? <HiddenPage frame={frame} />
        : route.view === "projects" ? <ProjectsPage frame={frame} folder={route.folder} />
        : route.view === "project" ? <ProjectPage frame={frame} id={route.id} />
        : <Chat state={state} sidebarOpen={open} toggleSidebar={toggle} mobile={mobile} fresh={route.view === "new"} project={route.view === "new" ? route.project : undefined} newCharacter={() => setDialog("character")} />}
    </div>
    {dialog === "character" ? <NewCharacterDialog close={() => setDialog(null)} /> : null}
    {dialog === "characters" ? <CharacterPicker state={state} close={() => setDialog(null)} /> : null}
    {dialog === "project" && state.character !== null ? <ProjectDialog state={state} folders={folderNames(state.projects)} close={() => setDialog(null)} /> : null}
    {dialog === "palette" ? <Palette state={state} fresh={route.view === "new"} close={() => setDialog(null)} act={act} newProject={newProject} newCharacter={() => setDialog("character")} openCharacters={() => setDialog("characters")} /> : null}
    {threadDialog === null ? null : <ThreadDialogs state={state} request={threadDialog} close={() => setThreadDialog(null)} />}
    <PurgeDialogs />
    <Toasts />
  </div>;
}
