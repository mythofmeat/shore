import { useEffect, useMemo, useRef, useState } from "react";
import type { ChromeSnapshot } from "../workspace.ts";
import { Dialog } from "../ui/controls.tsx";
import { Icon, type IconName } from "../ui/icons.tsx";
import { makeHome } from "../chat/actions.ts";
import { readOnlyThread, threadsByCharacter } from "../sidebar/order.ts";
import { threadLabel } from "../sidebar/order.ts";
import { UnreadBadge } from "../sidebar/ThreadRow.tsx";
import { previousVisit, switcherThreads } from "./recent.ts";
import { openConversationDialog, openEffortMenu, openThreadDialog, requestConfigSearch } from "./intents.ts";
import { navigate, SETTINGS_PAGES } from "./route.ts";
import { chordText, currentBindings, paletteMatches, shortcutRows } from "./shortcuts.ts";
import { enterSends, perform, workspace } from "./state.ts";

export type PaletteScope = "full" | "shortcuts" | "config";
interface Command { id: string; label: string; detail?: string; keywords?: string; unread?: number; icon: IconName; group: string; run: () => void }


export function Palette({ state, close, newThread, newProject, newCharacter, openCharacters, initialScope = "full" }: { state: ChromeSnapshot; close: () => void; newThread: () => void; newProject: () => void; newCharacter: () => void; openCharacters: () => void; initialScope?: PaletteScope }) {
  const [scope, setScope] = useState<PaletteScope>(initialScope);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [keys, setKeys] = useState<string[]>([]);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scope !== "config" || keys.length > 0 || state.status !== "ready") return;
    workspace.actions.run("config_schema", {}).then((result) => setKeys(result.schema.filter((entry) => entry.settable && !entry.key.includes("<")).map((entry) => entry.key))).catch(() => setKeys([]));
  }, [scope, keys.length, state.status]);
  const commands = useMemo<Command[]>(() => {
    const run = (work: () => void) => () => { close(); work(); };
    if (scope === "shortcuts") return shortcutRows(currentBindings(), enterSends()).map((item, index) => ({ id: `shortcut:${String(index)}`, label: item.description, detail: item.keys.length === 0 ? "No key" : item.keys.map((chord) => chordText(chord)).join(", "), icon: "info", group: item.where, run: run(() => navigate({ view: "settings", page: "keyboard" })) }));
    if (scope === "config") return keys.map((key) => ({ id: `config:${key}`, label: key, icon: "settings", group: "Settings keys", run: run(() => { requestConfigSearch(key); navigate({ view: "settings", page: "configuration" }); }) }));
    const current = state.thread;
    const openThread = state.threads.find((thread) => thread.id === current);
    const threads = switcherThreads(threadsByCharacter(state), { character: state.character, thread: current }, previousVisit(state.character, current)).map(({ character, thread }) => ({
      id: `thread:${JSON.stringify([character, thread.id])}`, label: `Open ${threadLabel(thread)}`, detail: thread.archived === undefined ? character : `${character} · archived`, keywords: thread.id, unread: thread.unread ?? 0,
      icon: "chat" as const, group: "Threads", run: run(() => { navigate({ view: "chat" }); perform(() => workspace.openThreadIn(character, thread.id)); }),
    }));
    const conversation = state.character === null ? [] : [
      { id: "new-thread", label: "New thread", icon: "plus" as const, group: "Thread", run: run(newThread) },
      { id: "new-project", label: "New project…", icon: "folder" as const, group: "Thread", run: run(newProject) },
      ...(current === null ? [] : (["settings", "rename", "move", "fork", "archive"] as const).map((kind) => ({
        id: `thread-dialog:${kind}`, icon: "chat" as const, group: "Thread", run: run(() => { navigate({ view: "chat" }); openThreadDialog(kind, current); }),
        label: { settings: "Thread settings", rename: "Rename thread", move: "Move thread to a project", fork: "Fork thread", archive: "Archive thread" }[kind],
      }))),
      ...(openThread === undefined || openThread.home || readOnlyThread(openThread) ? [] : [{ id: "make-home", label: "Make home", icon: "home" as const, group: "Thread", run: run(() => { void makeHome(openThread); }) }]),
      ...([...(readOnlyThread(openThread) ? [] : ["take"] as const), "system", "compact", "gallery", "model"] as const).map((name) => ({
        id: `dialog:${name}`, icon: "chat" as const, group: "Thread", run: run(() => { navigate({ view: "chat" }); requestAnimationFrame(() => openConversationDialog(name)); }),
        label: { take: "Another take", system: "Add system message", compact: "Compact context", gallery: "Images", model: "Choose a model" }[name],
      })),
      { id: "effort", label: "Change reasoning effort", icon: "chat" as const, group: "Thread", run: run(() => { navigate({ view: "chat" }); requestAnimationFrame(openEffortMenu); }) },
    ];
    const pages = state.character === null ? [] : [
      { id: "activity", label: "Open Activity", detail: `${state.character} · alarms and wakes`, icon: "activity" as const, group: "Threads", run: run(() => navigate({ view: "activity" })) },
      { id: "archived", label: "Open Archived", detail: `${state.character} · archived threads and projects`, icon: "archive" as const, group: "Threads", run: run(() => navigate({ view: "archived" })) },
      ...state.projects.filter((project) => project.archived === undefined).map((project) => ({ id: `project:${project.id}`, label: project.name, detail: project.folder === undefined ? "Project" : `Project in ${project.folder}`, icon: "folder" as const, group: "Threads", run: run(() => navigate({ view: "project", id: project.id })) })),
    ];
    return [
      ...threads,
      ...pages,
      ...conversation,
      ...state.characters.map((character) => ({ id: `character:${character.name}`, label: `Go to ${character.name}`, icon: "person" as const, group: "Characters", run: run(() => { navigate({ view: "chat" }); perform(() => workspace.openCharacter(character.name)); }) })),
      { id: "all-characters", label: "All characters", detail: "Characters · pin and search", icon: "people", group: "Characters", run: run(openCharacters) },
      { id: "new-character", label: "New character", icon: "plus", group: "Characters", run: run(newCharacter) },
      ...SETTINGS_PAGES.map((page) => ({ id: `settings:${page.id}`, label: page.label, detail: `Settings · ${page.group}`, icon: "settings" as const, group: "Settings", run: run(() => navigate({ view: "settings", page: page.id })) })),
    ];
  }, [scope, keys, state.characters, state.threads, state.allThreads, state.character, state.thread, state.projects, close, newThread, newProject, newCharacter, openCharacters]);
  const visible = paletteMatches(commands, query).map((index) => commands[index]).filter((item): item is Command => item !== undefined).slice(0, 60);
  const current = Math.min(active, Math.max(visible.length - 1, 0));
  useEffect(() => { list.current?.querySelector(`[data-index="${String(current)}"]`)?.scrollIntoView({ block: "nearest" }); }, [current]);
  return <Dialog title="Command palette" close={close} wide>
    <div className="segmented" role="radiogroup" aria-label="Search">
      {([["full", "Everything"], ["shortcuts", "Shortcuts"], ["config", "Settings keys"]] as const).map(([id, label]) => <button key={id} type="button" role="radio" aria-checked={scope === id} onClick={() => { setScope(id); setActive(0); }}>{label}</button>)}
    </div>
    <label className="sidebar-search picker-search"><Icon name="search" size={16} /><input type="search" data-autofocus aria-label="Search commands" placeholder="Type a thread, command, character or setting" value={query}
      onChange={(event) => { setQuery(event.target.value); setActive(0); }}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown") { event.preventDefault(); setActive(Math.min(current + 1, visible.length - 1)); }
        if (event.key === "ArrowUp") { event.preventDefault(); setActive(Math.max(current - 1, 0)); }
        if (event.key === "Enter") { event.preventDefault(); visible[current]?.run(); }
      }} /></label>
    <div className="palette-list" role="listbox" aria-label="Commands" ref={list}>
      {visible.length === 0 ? <p className="picker-empty">{scope === "config" && keys.length === 0 ? "Loading settings…" : "Nothing matches."}</p> : visible.map((command, index) => <button key={command.id} type="button" role="option" data-index={index} aria-selected={index === current} className={`palette-item ${index === current ? "on" : ""}`} onMouseMove={() => setActive(index)} onClick={command.run}>
        <Icon name={command.icon} size={16} /><span className="palette-label">{command.label}</span>{command.unread !== undefined && command.unread > 0 ? <UnreadBadge count={command.unread} /> : null}<span className="palette-detail">{command.detail ?? command.group}</span>
      </button>)}
    </div>
  </Dialog>;
}
