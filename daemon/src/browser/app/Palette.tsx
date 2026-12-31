import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ChromeSnapshot } from "../workspace.ts";
import { textEditor } from "../platform.ts";
import { Dialog, type MenuItem } from "../ui/controls.tsx";
import { Icon, type IconName } from "../ui/icons.tsx";
import { pickStep } from "../ui/rows.ts";
import { hideThread, pinThread, unarchiveThread } from "../chat/actions.ts";
import { folderNames, liveProjects, readOnlyThread, runningIn, threadLabel, threadsByCharacter, type Doing } from "../sidebar/order.ts";
import { UnreadBadge, Working } from "../sidebar/ThreadRow.tsx";
import { previousVisit, recentThreads, switcherThreads, type SwitcherThread } from "./recent.ts";
import { openConversationDialog, openThreadDialog, requestConfigSearch, type ThreadDialogKind } from "./intents.ts";
import { paletteMatches } from "./palette_search.ts";
import { navigate, openSettings, SETTINGS_PAGES, type Route, type SettingsPage } from "./route.ts";
import { ACTIONS, chordParts, chordText, currentBindings, shortcutRows, type GlobalAction, type ShortcutId } from "./shortcuts.ts";
import { enterSends, errorText, perform, streamReplies, conversation as chat, workspace } from "./state.ts";
import { toasts } from "../ui/toast.tsx";

interface Command { id: string; label: string; detail?: string; keywords?: string; yields?: boolean; keys?: string | undefined; unread?: number; doing?: Doing | undefined; icon: IconName; group: string; run: () => void }

const RECENT = 6;
const MOST = 60;

const THREAD_DIALOGS: Readonly<Record<ThreadDialogKind, Pick<Command, "label" | "icon" | "keywords"> & { shortcut?: ShortcutId }>> = {
  edit: { shortcut: "edit-thread", label: "Edit thread", icon: "edit", keywords: "rename name title label model settings options system prompt" },
  move: { label: "Move thread to project", icon: "move", keywords: "folder file" },
  archive: { shortcut: "archive", label: "Archive thread", icon: "archive", keywords: "delete remove close" },
  fork: { label: "Fork thread", icon: "branch", keywords: "branch copy duplicate" },
};

const DIALOGS = {
  take: { shortcut: "take", label: "Another take", icon: "shuffle", keywords: "regenerate retry redo reroll" },
  model: { shortcut: "model", label: "Choose a model", icon: "chat", keywords: "change switch reasoning effort thinking" },
  compact: { label: "Compact thread", icon: "compact", keywords: "context handover summarize shorten" },
  gallery: { label: "Images", icon: "image", keywords: "pictures photos gallery" },
  system: { label: "Add system message", icon: "info", keywords: "note instruction" },
} as const satisfies Readonly<Record<string, Pick<Command, "label" | "icon" | "keywords"> & { shortcut?: ShortcutId }>>;

const PAGE_KEYWORDS: Readonly<Partial<Record<SettingsPage, string>>> = {
  appearance: "theme dark light text font size notifications push",
  keyboard: "keys bindings hotkeys vim enter",
  providers: "api key",
  usage: "cost spending money tokens limits plan pause wakes",
  configuration: "config options",
  devices: "password sign in out qr automation key",
  diagnostics: "errors requests health",
  export: "backup restore",
};

const MOVES: readonly (Pick<Command, "icon" | "keywords"> & { id: GlobalAction })[] = [
  { id: "previous-thread", icon: "chat", keywords: "back up" },
  { id: "next-thread", icon: "chat", keywords: "forward down" },
  { id: "next-unread-thread", icon: "chat", keywords: "new replies" },
  { id: "focus", icon: "edit", keywords: "write type compose" },
  { id: "threads", icon: "menu", keywords: "focus thread list" },
  { id: "sidebar", icon: "panel", keywords: "toggle collapse expand" },
  { id: "help", icon: "info", keywords: "keys bindings hotkeys cheat sheet" },
];
const ALWAYS: ReadonlySet<ShortcutId> = new Set<ShortcutId>(["sidebar", "threads", "help"]);
const COMMANDED: ReadonlySet<ShortcutId | undefined> = new Set<ShortcutId>(ACTIONS.filter((action) => action.where === "Anywhere").map((action) => action.id));

function matching(commands: readonly Command[], query: string): Command[] {
  return paletteMatches(commands, query).flatMap((index) => commands[index] ?? []);
}

function rowsOf(commands: readonly Command[]): { command: Command; index: number }[] {
  return commands.map((command, index) => ({ command, index }));
}

export function Palette({ state, view = "chat", page: about, close, act, newReminder, newProject, newCharacter, openCharacters }: { state: ChromeSnapshot; view?: Route["view"]; page?: { kind: string; name: string; items: readonly MenuItem[] } | undefined; close: () => void; act: (action: GlobalAction) => void; newReminder: () => void; newProject: () => void; newCharacter: () => void; openCharacters: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [keys, setKeys] = useState<readonly string[]>();
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const searching = query.trim() !== "";
  const seeking = searching && keys === undefined && state.status === "ready";
  useEffect(() => {
    if (!seeking) return;
    workspace.actions.run("config_schema", {}).then((result) => setKeys(result.schema.filter((entry) => entry.settable && !entry.key.includes("<") && !entry.key.startsWith("texts.")).map((entry) => entry.key))).catch(() => setKeys([]));
  }, [seeking]);
  const settingsKeys = useMemo<Command[]>(() => (keys ?? []).map((key) => ({ id: `config:${key}`, label: key, icon: "settings", group: "Settings key", run: () => { close(); requestConfigSearch(key); navigate({ view: "settings", page: "configuration" }); } })), [keys, close]);
  const { browsed, searched, shortcuts } = useMemo<{ browsed: Command[]; searched: Command[]; shortcuts: Command[] }>(() => {
    const run = (work: () => void) => () => { close(); work(); };
    const bindings = currentBindings();
    const keysFor = (id: ShortcutId) => bindings[id][0];
    const inChat = view === "chat";
    const current = inChat ? state.thread : null;
    const openThread = state.threads.find((thread) => thread.id === current);
    const readOnly = readOnlyThread(openThread);
    const threadCommand = ({ character, thread }: SwitcherThread, note?: string): Command => ({
      id: `thread:${JSON.stringify([character, thread.id])}`, label: threadLabel(thread), detail: note === undefined ? character : `${character} · ${note}`, keywords: `${thread.id} open thread`, yields: true, unread: thread.unread ?? 0, doing: runningIn(state.running, character).get(thread.id),
      icon: "chat", group: "Recent threads", run: run(() => { navigate({ view: "chat" }); perform(() => workspace.openThreadIn(character, thread.id)); }),
    });
    const listed = ({ character, thread }: SwitcherThread) => threadCommand({ character, thread }, thread.quiet === true ? "quiet wake" : thread.hidden === undefined ? undefined : "hidden");
    const previous = previousVisit(state.character, current);
    const others = switcherThreads(threadsByCharacter(state), { character: state.character, thread: current }, previous);
    const here = openThread === undefined || readOnly || state.character === null ? [] : [threadCommand({ character: state.character, thread: openThread }, "current")];
    const shown = ({ shortcut, ...command }: Pick<Command, "label" | "icon" | "keywords"> & { shortcut?: ShortcutId }) => ({ ...command, keys: shortcut === undefined ? undefined : keysFor(shortcut) });
    const shortcut = (id: GlobalAction, command: Pick<Command, "icon" | "keywords">, group: string): Command => ({ ...command, id, label: ACTIONS.find((action) => action.id === id)?.description ?? id, keys: keysFor(id), group, run: run(() => act(id)) });
    const threadDialog = (kind: ThreadDialogKind, thread: string): Command => ({ ...shown(THREAD_DIALOGS[kind]), id: `thread-dialog:${kind}`, group: "Thread", run: run(() => openThreadDialog(kind, thread)) });
    const dialog = (name: keyof typeof DIALOGS): Command => ({ ...shown(DIALOGS[name]), id: `dialog:${name}`, group: "Thread", run: run(() => openConversationDialog(name)) });
    const filing: Command[] = openThread === undefined ? [] : readOnly
      ? [{ id: "unarchive", label: "Unarchive thread", keywords: "restore", keys: keysFor("archive"), icon: "unarchive", group: "Thread", run: run(() => void unarchiveThread(openThread)) }]
      : [
        threadDialog("move", openThread.id),
        { id: "pin", label: openThread.pinned === undefined ? "Pin thread" : "Unpin thread", keywords: "favorite", keys: keysFor("pin"), icon: "pin", group: "Thread", run: run(() => void pinThread(openThread, openThread.pinned === undefined)) },
        { id: "hide", label: openThread.hidden === undefined ? "Hide thread" : "Unhide thread", keywords: "hidden show", icon: openThread.hidden === undefined ? "hide" : "show", group: "Thread", run: run(() => void hideThread(openThread, openThread.hidden === undefined)) },
        threadDialog("archive", openThread.id),
      ];
    const writing = !readOnly && (inChat || view === "new");
    const conversation: Command[] = state.character === null ? [] : [
      { id: "new-thread", label: "New thread", keywords: "start create chat", keys: keysFor("new-thread"), icon: "plus", group: "Thread", run: run(() => act("new-thread")) },
      ...(readOnly || !inChat ? [] : [
        { id: "regenerate", label: "Regenerate response", keywords: "retry redo reroll", keys: keysFor("regenerate"), icon: "regenerate" as const, group: "Thread", run: run(() => { void chat.regenerate({}, streamReplies()).catch((failure: unknown) => toasts.show(errorText(failure), "error")); }) },
        dialog("take"),
      ]),
      ...(writing ? [dialog("model")] : []),
      ...(writing && textEditor() !== undefined ? [shortcut("text-editor", { icon: "edit", keywords: "external text draft write compose" }, "Thread")] : []),
      ...filing,
      ...(readOnly || !inChat ? [] : [dialog("compact")]),
      ...(current === null ? [] : [threadDialog("fork", current), threadDialog("edit", current)]),
      ...(inChat ? [dialog("gallery")] : []),
      ...(readOnly || !inChat ? [] : [dialog("system")]),
    ];
    const shownPage: Command[] = about === undefined ? [] : about.items.flatMap((item) => item === "separator" || item.disabled === true || item.label === "New thread" ? []
      : [{ id: `page:${item.label}`, label: item.label, detail: about.name, keywords: about.kind.toLowerCase(), icon: item.icon ?? "folder", group: about.kind, run: run(item.onSelect) }]);
    const pages: Command[] = state.character === null ? [] : [
      { id: "projects", label: "Projects", detail: `${state.character} · every project`, keywords: "open folders list all", icon: "folder", group: "Pages and projects", run: run(() => navigate({ view: "projects" })) },
      { id: "activity", label: "Activity", detail: `${state.character} · reminders and wakes`, keywords: "open quiet wakes", icon: "activity", group: "Pages and projects", run: run(() => navigate({ view: "activity" })) },
      { id: "archived", label: "Archived", detail: `${state.character} · archived threads and projects`, keywords: "open", icon: "archive", group: "Pages and projects", run: run(() => navigate({ view: "archived" })) },
      { id: "hidden", label: "Hidden", detail: `${state.character} · threads kept out of the sidebar`, keywords: "open", icon: "hide", group: "Pages and projects", run: run(() => navigate({ view: "hidden" })) },
      { id: "new-reminder", label: "New reminder", keywords: "schedule create wake trigger", icon: "reminder", group: "Pages and projects", run: run(newReminder) },
      { id: "new-project", label: "New project…", keywords: "start create", icon: "plus", group: "Pages and projects", run: run(newProject) },
      ...folderNames(liveProjects(state.projects)).map((folder) => ({ id: `folder:${folder}`, label: folder, detail: "Folder", keywords: "open projects", icon: "folders" as const, group: "Pages and projects", run: run(() => navigate({ view: "projects", folder })) })),
      ...state.projects.filter((project) => project.archived === undefined).map((project) => ({ id: `project:${project.id}`, label: project.name, detail: project.folder === undefined ? "Project" : `Project in ${project.folder}`, keywords: "open", icon: "folder" as const, group: "Pages and projects", run: run(() => navigate({ view: "project", id: project.id })) })),
    ];
    const moves = MOVES.filter((move) => state.character !== null || ALWAYS.has(move.id)).map(({ id, ...move }) => shortcut(id, move, "Navigation"));
    const characters: Command[] = [
      ...state.characters.map((character) => ({ id: `character:${character.name}`, label: `Go to ${character.name}`, keywords: "open switch", icon: "person" as const, group: "Characters", run: run(() => { navigate({ view: "chat" }); perform(() => workspace.openCharacter(character.name)); }) })),
      { id: "all-characters", label: "All characters", detail: "Characters · pin and search", keys: keysFor("characters"), icon: "people", group: "Characters", run: run(openCharacters) },
      { id: "new-character", label: "New character", keywords: "start create", icon: "plus", group: "Characters", run: run(newCharacter) },
    ];
    const settings: Command[] = [
      { id: "settings", label: "Settings", detail: "Last visited page", keywords: "open preferences options", keys: keysFor("settings"), icon: "settings", group: "Settings", run: run(() => openSettings(state.character !== null)) },
      ...SETTINGS_PAGES.map((page) => ({ id: `settings:${page.id}`, label: page.label, detail: `Settings · ${page.group}`, keywords: PAGE_KEYWORDS[page.id] ?? "", icon: "settings" as const, group: "Settings", run: run(() => navigate({ view: "settings", page: page.id })) })),
    ];
    const unlisted = shortcutRows(bindings, enterSends()).filter((row) => !COMMANDED.has(row.id)).map((row): Command => ({
      id: `shortcut:${row.description}`, label: row.description, detail: `Shortcut · ${row.keys.length === 0 ? "unassigned" : row.keys.map((chord) => chordText(chord)).join(", ")}`, icon: "info", group: "Shortcuts", run: run(() => navigate({ view: "settings", page: "keyboard" })),
    }));
    const commands = [...conversation, ...shownPage, ...pages, ...moves, ...characters, ...settings];
    return { browsed: [...recentThreads(others, previous, RECENT).map(listed), ...commands], searched: [...commands, ...others.map(listed), ...here], shortcuts: unlisted };
  }, [state.characters, state.threads, state.allThreads, state.character, state.thread, state.projects, state.running, view, about, close, act, newReminder, newProject, newCharacter, openCharacters]);
  const visible = searching ? [...matching(searched, query), ...matching(shortcuts, query), ...matching(settingsKeys, query)].slice(0, MOST) : browsed;
  const groups = searching ? [["Results", rowsOf(visible)] as const] : [...Map.groupBy(rowsOf(visible), ({ command }) => command.group)];
  const current = Math.min(active, Math.max(visible.length - 1, 0));
  useEffect(() => { list.current?.querySelector(`[data-index="${String(current)}"]`)?.scrollIntoView({ block: "nearest" }); }, [current, query]);
  return <Dialog title="Command palette" close={close} wide>
    <label className="sidebar-search picker-search"><Icon name="search" size={16} /><input type="search" role="combobox" aria-expanded="true" aria-controls={listId} aria-activedescendant={visible.length === 0 ? undefined : `${listId}-${String(current)}`} data-autofocus aria-label="Search commands" placeholder="Search threads, commands, characters, or settings" value={query}
      onChange={(event) => { setQuery(event.target.value); setActive(0); }}
      onKeyDown={(event) => {
        const next = pickStep(event.key, current, visible.length);
        if (next !== undefined) { event.preventDefault(); setActive(next); }
        if (event.key === "Enter") { event.preventDefault(); visible[current]?.run(); }
      }} /></label>
    <div className="palette-list command-list" role="listbox" aria-label="Commands" id={listId} ref={list}>
      {visible.length === 0 ? <p className="picker-empty">{seeking ? "Searching settings…" : "No matching commands."}</p> : groups.map(([name, rows]) => <div key={name} role="group" aria-label={name}>
        {groups.length === 1 ? null : <div className="palette-heading" aria-hidden="true">{name}</div>}
        {rows.map(({ command, index }) => <button key={command.id} type="button" role="option" id={`${listId}-${String(index)}`} tabIndex={-1} data-index={index} aria-selected={index === current} className={`palette-item ${index === current ? "on" : ""}`} onMouseMove={() => setActive(index)} onClick={command.run}>
          <Icon name={command.icon} size={16} /><span className="palette-label">{command.label}</span><Working says={command.doing} />{command.unread !== undefined && command.unread > 0 ? <UnreadBadge count={command.unread} /> : null}<span className="palette-detail">{command.detail ?? (searching ? command.group : "")}</span>
          {command.keys === undefined ? null : <kbd>{chordParts(command.keys).join(" ")}</kbd>}
        </button>)}
      </div>)}
    </div>
  </Dialog>;
}
