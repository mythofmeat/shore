import { useCallback, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import type { ChromeSnapshot } from "../workspace.ts";
import { Sidebar } from "../sidebar/Sidebar.tsx";
import { everyThread, folderNames, projectHere, projectsIn, readOnlyThread, threadLabel, threadsInProject, threadsOnScreen, unreadEverywhere } from "../sidebar/order.ts";
import { pinThread, unarchiveThread } from "../chat/actions.ts";
import { Chat } from "../chat/Chat.tsx";
import { WRITE_EVENT } from "../chat/quote.ts";
import { PurgeDialogs } from "../chat/purge.tsx";
import { editFocusedText } from "../chat/text_editor.ts";
import { Settings } from "../settings/Settings.tsx";
import { ActivityPage, showReminders } from "../pages/ActivityPage.tsx";
import { ArchivedPage } from "../pages/ArchivedPage.tsx";
import { HiddenPage } from "../pages/HiddenPage.tsx";
import { ProjectDialog, ProjectPage } from "../pages/ProjectPage.tsx";
import { ProjectsPage } from "../pages/ProjectsPage.tsx";
import { ReminderDialog } from "../pages/ReminderDialog.tsx";
import { CharacterPicker } from "../sidebar/CharacterPicker.tsx";
import { NewCharacterDialog } from "../sidebar/dialogs.tsx";
import { useFolderMenu } from "../sidebar/folder_menu.tsx";
import { useProjectMenu } from "../sidebar/project_menu.tsx";
import { whenNoDialogOpen } from "../ui/controls.tsx";
import { focusHome, selectedMessage, stepMessage } from "../ui/focus.ts";
import { focusedThread } from "../ui/rows.ts";
import { Toasts, toasts } from "../ui/toast.tsx";
import { useCloseRequest, useEscape, useFileDrop, useMediaQuery, useStoredFlag, useStoredText, useWindowFocused } from "../ui/hooks.ts";
import { chosenWidth, SIDEBAR_WIDTH_KEY, SidebarResizer, widthStyle } from "../sidebar/width.tsx";
import { ThreadDialogs } from "../chat/thread_dialogs.tsx";
import { openConversationDialog, openThreadDialog, THREAD_DIALOG_EVENT, type ThreadDialogRequest } from "./intents.ts";
import { Palette } from "./Palette.tsx";
import { leaveSettings, navigate, openSettings, useRoute, type Route } from "./route.ts";
import { selectedIn, stopSelecting } from "./selection.ts";
import { ShortcutSheet } from "./ShortcutSheet.tsx";
import { adjacent, currentBindings, globalAction, messageStep, nextUnread, writesText, type GlobalAction, type ThreadAction } from "./shortcuts.ts";
import { useThreadUrl } from "./thread_url.ts";
import { threadPath } from "../../util/thread_address.ts";
import { conversation, errorText, groupsByProject, perform, pinnedProjects, streamReplies, workspace } from "./state.ts";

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

type ShellDialog = "character" | "characters" | "project" | "reminder" | "palette" | "help";

const ROW_ACTIONS: ReadonlySet<ThreadAction> = new Set<ThreadAction>(["edit-thread", "pin", "archive"]);
const TYPED_INTO = "input, textarea, select, [contenteditable='true']";
const PAGE = ".settings-nav .on, .pg-scroll";
const SCROLLER = ".transcript, .pg-scroll, .settings-content";
const SCROLLS: ReadonlySet<string> = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

function inSidebar(at: Element | null): boolean {
  return at?.closest(".sidebar") instanceof Element;
}

function focusOn(selector: string): void {
  document.querySelector<HTMLElement>(selector)?.focus();
}

function focusSidebar(): void {
  focusOn(document.querySelector(".sidebar-list [data-row][aria-current]") === null ? ".sidebar-list [data-row], .sidebar [data-row]" : ".sidebar-list [data-row][aria-current]");
}

export function Shell({ state }: { state: ChromeSnapshot }) {
  const route = useRoute();
  const mobile = useMediaQuery("(max-width: 860px)");
  const [expanded, setExpanded] = useStoredFlag("shore.sidebar", true);
  const [storedWidth, setStoredWidth] = useStoredText(SIDEBAR_WIDTH_KEY, () => "");
  const width = chosenWidth(storedWidth);
  const [drawer, setDrawer] = useState(false);
  const [dialog, setDialog] = useState<ShellDialog | null>(null);
  const [threadDialog, setThreadDialog] = useState<ThreadDialogRequest | null>(null);
  const newProject = () => setDialog("project");
  const projectMenu = useProjectMenu(state, navigate);
  const folderMenu = useFolderMenu(state);
  const shownProject = route.view === "project" ? state.projects.find((project) => project.id === route.id && project.archived === undefined) : undefined;
  const shownFolder = route.view === "projects" && route.folder !== undefined ? projectsIn(state.projects, route.folder)[0]?.folder : undefined;
  const shownPage = shownProject !== undefined ? { kind: "Project", name: shownProject.name, items: projectMenu.items(shownProject) }
    : shownFolder !== undefined ? { kind: "Folder", name: shownFolder, items: folderMenu.items(shownFolder) } : undefined;
  const inProject = projectHere(route, state.opening?.thread ?? state.thread, state);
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
  useCloseRequest(drawer, closeDrawer);
  useEffect(() => { setDrawer(false); }, [mobile, state.character, state.thread]);
  useEffect(() => {
    if (state.error === "") return;
    toasts.show(state.error, "error");
    workspace.dismissError();
  }, [state.error]);
  useFileDrop(undefined);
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
  const headedFor = state.opening?.thread ?? state.thread;
  const newThread = () => {
    setDrawer(false);
    navigate(inProject === undefined ? { view: "new" } : { view: "new", project: inProject });
  };
  const onScreen = () => threadsOnScreen(state.threads, state.projects, pinnedProjects.of(state.character ?? ""), { open: state.thread, shown: headedFor, focused }, groupsByProject());
  const inChat = route.view === "chat" || route.view === "new";
  const viewing = route.view === "project" ? route.id : route.view;
  useEffect(() => inChat || mobile ? undefined : whenNoDialogOpen(() => { focusOn(PAGE); }), [viewing, inChat, mobile]);
  const go = (thread: string) => {
    if (state.status !== "ready") return;
    if (!inChat || route.view === "new") navigate({ view: "chat" }, threadPath(state.character ?? "", thread));
    if (thread !== headedFor) perform(() => workspace.openThread(thread));
  };
  const selected = () => route.view === "project" ? selectedIn(state.character, route.id) : undefined;
  const actOnSelected = (): boolean => {
    if (route.view !== "project" || inSidebar(document.activeElement)) return false;
    const threads = threadsInProject(state.threads, { id: route.id }).heard.flatMap(({ id }) => selected()?.includes(id) === true ? [id] : []);
    if (threads.length === 0) return false;
    openThreadDialog("archive", ...threads);
    return true;
  };
  const actOnThread = (action: ThreadAction) => {
    const here = route.view === "chat" ? state.thread : null;
    const id = ROW_ACTIONS.has(action) ? focusedThread() ?? here : here;
    const thread = state.threads.find((each) => each.id === id);
    if (state.status !== "ready") return;
    if (action === "model" && route.view === "new") { openConversationDialog("model"); return; }
    if (action === "archive" && actOnSelected()) return;
    if (thread === undefined) { toasts.show("Open a thread first"); return; }
    if (action === "edit-thread") { openThreadDialog("edit", thread.id); return; }
    if (action === "archive") { if (readOnlyThread(thread)) void unarchiveThread(thread); else openThreadDialog("archive", thread.id); return; }
    if (readOnlyThread(thread)) { toasts.show("This thread is archived"); return; }
    const say = (words: string) => (done: boolean) => { if (done) toasts.show(`${words} “${threadLabel(thread)}”`); };
    switch (action) {
      case "pin": void pinThread(thread, thread.pinned === undefined).then(say(thread.pinned === undefined ? "Pinned" : "Unpinned")); break;
      case "model": openConversationDialog("model"); break;
      case "regenerate": case "take":
        if (conversation.activeIn({ character: state.character, thread: state.thread })) toasts.show("Wait for the current response to finish");
        else if (action === "take") openConversationDialog("take");
        else void conversation.regenerate({}, streamReplies()).catch((error: unknown) => { toasts.show(errorText(error), "error"); });
        break;
    }
  };
  const act = (action: GlobalAction) => {
    switch (action) {
      case "characters": setDialog("characters"); break;
      case "threads":
        if (inSidebar(document.activeElement)) { focusHome(); break; }
        if (!open) flushSync(toggle);
        whenNoDialogOpen(focusSidebar);
        break;
      case "edit-thread": case "pin": case "archive": case "model": case "regenerate": case "take": actOnThread(action); break;
      case "palette": setDialog("palette"); break;
      case "focus": if (!inChat) flushSync(() => { navigate({ view: "chat" }); }); whenNoDialogOpen(() => { focusOn("#message-composer"); }); break;
      case "text-editor":
        if (!inChat || state.character === null) toasts.show("Open a thread first");
        else if (route.view === "chat" && readOnlyThread(shownThread)) toasts.show("This thread is archived");
        else editFocusedText();
        break;
      case "new-thread": if (state.character !== null) newThread(); break;
      case "sidebar": toggle(); break;
      case "settings": openSettings(state.character !== null); break;
      case "help": setDialog("help"); break;
      case "previous-thread": case "next-thread": {
        const next = adjacent(onScreen().map((thread) => thread.id), headedFor ?? undefined, action === "next-thread" ? 1 : -1);
        if (next !== undefined) go(next);
        break;
      }
      case "next-unread-thread": {
        const next = nextUnread(everyThread(state.threads, onScreen()), headedFor);
        if (next === undefined) toasts.show("No unread messages in other threads");
        else go(next);
        break;
      }
    }
  };
  const leave = (event: KeyboardEvent, at: HTMLElement, typing: boolean) => {
    if (mobile && drawer) return;
    if (typing) {
      if (!inChat && at instanceof HTMLInputElement && (at.type !== "search" || at.value === "")) focusOn(PAGE);
      return;
    }
    event.preventDefault();
    if (inChat || inSidebar(at)) focusHome();
    else if (at.closest(".settings-content") !== null) focusOn(PAGE);
    else if (selected() !== undefined) stopSelecting();
    else if (route.view === "settings") leaveSettings();
    else navigate({ view: "chat" });
  };
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const target = event.composedPath()[0];
      const at = target instanceof HTMLElement ? target : document.body;
      const typing = at.closest(TYPED_INTO) !== null;
      const action = globalAction(event, typing, currentBindings());
      if (document.querySelector("dialog[open]") !== null) {
        if (action === undefined || action !== dialog) return;
        event.preventDefault();
        setDialog(null);
        return;
      }
      const step = route.view === "chat" ? messageStep(event, selectedMessage() !== undefined, currentBindings()) : undefined;
      if (action !== undefined) { event.preventDefault(); act(action); }
      else if (step !== undefined) { event.preventDefault(); stepMessage(step); }
      else if (event.key === "Escape") leave(event, at, typing);
      else if (!typing && at.closest("[role=menu]") === null) {
        if (inChat && writesText(event) && event.key !== " ") { if (selectedMessage() === undefined) dispatchEvent(new Event(WRITE_EVENT)); }
        else if (at === document.body && SCROLLS.has(event.key)) focusOn(SCROLLER);
      }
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
        : route.view === "activity" ? <ActivityPage frame={frame} list={route.list} project={route.project} />
        : route.view === "archived" ? <ArchivedPage frame={frame} />
        : route.view === "hidden" ? <HiddenPage frame={frame} />
        : route.view === "projects" ? <ProjectsPage frame={frame} folder={route.folder} />
        : route.view === "project" ? <ProjectPage frame={frame} id={route.id} />
        : <Chat state={state} sidebarOpen={open} toggleSidebar={toggle} mobile={mobile} fresh={route.view === "new"} project={route.view === "new" ? route.project : undefined} newCharacter={() => setDialog("character")} />}
    </div>
    {dialog === "character" ? <NewCharacterDialog close={() => setDialog(null)} /> : null}
    {dialog === "characters" ? <CharacterPicker state={state} close={() => setDialog(null)} /> : null}
    {dialog === "project" && state.character !== null ? <ProjectDialog state={state} folders={folderNames(state.projects)} close={() => setDialog(null)} /> : null}
    {dialog === "reminder" && state.character !== null ? <ReminderDialog state={state} project={inProject} close={() => setDialog(null)} added={(made) => { if (route.view === "activity") showReminders(made, route.project !== undefined); }} /> : null}
    {projectMenu.dialog}
    {folderMenu.dialog}
    {dialog === "palette" ? <Palette state={state} view={route.view} page={shownPage} newReminder={() => setDialog("reminder")} close={() => setDialog(null)} act={act} newProject={newProject} newCharacter={() => setDialog("character")} openCharacters={() => setDialog("characters")} /> : null}
    {dialog === "help" ? <ShortcutSheet close={() => setDialog(null)} /> : null}
    {threadDialog === null ? null : <ThreadDialogs state={state} request={threadDialog} close={() => setThreadDialog(null)} />}
    <PurgeDialogs />
    <Toasts />
  </div>;
}
