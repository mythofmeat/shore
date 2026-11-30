import { readStored } from "../stored.ts";

export type ShortcutId = "palette" | "focus" | "new-thread" | "previous-thread" | "next-thread" | "next-unread-thread" | "later" | "sidebar" | "settings" | "help"
  | "edit-last" | "previous-response" | "next-response" | "stop";
export type ShortcutPlace = "Anywhere" | "Message box" | "Thread";
export interface ShortcutAction { id: ShortcutId; description: string; where: "Anywhere" | "Message box"; keys: readonly string[] }
export type Bindings = Readonly<Record<ShortcutId, readonly string[]>>;
export interface ShortcutRow { id?: ShortcutId; description: string; where: ShortcutPlace; keys: readonly string[]; fixed?: string }

export const KEY_BINDINGS_KEY = "shore.key-bindings";

export const ACTIONS: readonly ShortcutAction[] = [
  { id: "palette", description: "Open the command palette", where: "Anywhere", keys: ["Mod+K"] },
  { id: "focus", description: "Focus the message box", where: "Anywhere", keys: ["Mod+/"] },
  { id: "new-thread", description: "New thread", where: "Anywhere", keys: ["Mod+Shift+O"] },
  { id: "previous-thread", description: "Previous thread", where: "Anywhere", keys: ["Alt+ArrowUp"] },
  { id: "next-thread", description: "Next thread", where: "Anywhere", keys: ["Alt+ArrowDown"] },
  { id: "next-unread-thread", description: "Next thread with unread messages", where: "Anywhere", keys: ["Alt+Shift+ArrowDown"] },
  { id: "later", description: "Mark the open thread for later, or clear its mark", where: "Anywhere", keys: ["Mod+Shift+L"] },
  { id: "sidebar", description: "Show or hide the sidebar", where: "Anywhere", keys: ["Mod+\\"] },
  { id: "settings", description: "Open settings", where: "Anywhere", keys: ["Mod+,"] },
  { id: "help", description: "Show keyboard shortcuts", where: "Anywhere", keys: ["?"] },
  { id: "edit-last", description: "Edit your last message when the box is empty", where: "Message box", keys: ["ArrowUp"] },
  { id: "previous-response", description: "Previous response when the box is empty", where: "Message box", keys: ["ArrowLeft"] },
  { id: "next-response", description: "Next response when the box is empty, or a new one after the last", where: "Message box", keys: ["ArrowRight"] },
  { id: "stop", description: "Stop a response, or move focus to the thread", where: "Message box", keys: ["Escape"] },
];

function byAction(keys: (action: ShortcutAction) => readonly string[]): Bindings {
  return Object.fromEntries(ACTIONS.map((action) => [action.id, keys(action)])) as Record<ShortcutId, readonly string[]>;
}

export const DEFAULT_BINDINGS: Bindings = byAction((action) => action.keys);

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const MODIFIERS = ["Mod", "Ctrl", "Alt", "Shift"] as const;
const NOT_KEYS = new Set(["", "Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "Fn", "FnLock", "Hyper", "Super", "Symbol", "SymbolLock", "OS", "Dead", "Unidentified", "Process", "Tab"]);
const LABELS: Readonly<Record<string, string>> = { ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Escape: "Esc", PageUp: "PgUp", PageDown: "PgDn" };

export interface KeyInput { key: string; code?: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }

function typed(key: string): boolean {
  return /^.$/su.test(key);
}

function shiftCounts(key: string): boolean {
  return !typed(key) || key.toLowerCase() !== key.toUpperCase();
}

export function chordOf(event: KeyInput, mac = IS_MAC): string | undefined {
  if (NOT_KEYS.has(event.key) || (!mac && event.metaKey)) return undefined;
  const letter = /^Key([A-Z])$/.exec(event.code ?? "")?.[1];
  const key = event.altKey && letter !== undefined ? letter : event.key === " " ? "Space" : typed(event.key) ? event.key.toUpperCase() : event.key;
  const held = { Mod: mac ? event.metaKey : event.ctrlKey, Ctrl: mac && event.ctrlKey, Alt: event.altKey, Shift: event.shiftKey && shiftCounts(key) };
  return [...MODIFIERS.filter((name) => held[name]), key].join("+");
}

const CHORD = /^((?:(?:Mod|Ctrl|Alt|Shift)\+)*)([\s\S]*)$/;

function splitChord(chord: string): { held: string[]; key: string } {
  const [, prefix = "", key = ""] = CHORD.exec(chord) ?? [];
  return { held: prefix.split("+").filter((part) => part !== ""), key };
}

export function parseChord(text: string, mac = IS_MAC): string | undefined {
  const { held, key } = splitChord(text);
  if (key !== key.trim()) return undefined;
  return chordOf({ key: key === "Space" ? " " : key, ctrlKey: held.includes("Ctrl") || (!mac && held.includes("Mod")), metaKey: mac && held.includes("Mod"), altKey: held.includes("Alt"), shiftKey: held.includes("Shift") }, mac);
}

export function chordParts(chord: string, mac = IS_MAC): string[] {
  const { held, key } = splitChord(chord);
  return [...held, key].map((part) => keyLabel(part, mac));
}

export function chordText(chord: string, mac = IS_MAC): string {
  return chordParts(chord, mac).join("+");
}

export function keyLabel(key: string, mac = IS_MAC): string {
  if (key === "Mod") return mac ? "⌘" : "Ctrl";
  return LABELS[key] ?? key;
}

export function bindingsFrom(stored: string | null, mac = IS_MAC): Bindings {
  let saved: unknown;
  try { saved = JSON.parse(stored ?? "{}"); } catch { saved = {}; }
  const record = new Object(saved) as Record<string, unknown>;
  const changed = new Map<ShortcutId, string[]>();
  for (const action of ACTIONS) {
    const keys = record[action.id];
    if (!Array.isArray(keys)) continue;
    const chords = keys.flatMap((key) => typeof key === "string" ? parseChord(key, mac) ?? [] : []);
    changed.set(action.id, [...new Set(chords)].filter((chord) => refusal(action.where, chord, mac) === undefined));
  }
  const claimed = new Set([...changed.values()].flat());
  return byAction((action) => changed.get(action.id) ?? action.keys.filter((chord) => !claimed.has(chord)));
}

export function storedBindings(bindings: Bindings): string {
  const changed = ACTIONS.filter((action) => bindings[action.id].join("\n") !== action.keys.join("\n")).map((action) => [action.id, bindings[action.id]]);
  return changed.length === 0 ? "" : JSON.stringify(Object.fromEntries(changed));
}

export function currentBindings(): Bindings {
  return bindingsFrom(readStored(KEY_BINDINGS_KEY));
}

export function refusal(where: ShortcutAction["where"], chord: string, mac = IS_MAC): string | undefined {
  const { held, key } = splitChord(chord);
  if (key === "Enter") return `${chordText(chord, mac)} can’t be a shortcut: Enter sends messages, starts new lines and presses buttons.`;
  if (where === "Message box" && held.every((name) => name === "Shift") && (typed(key) || key === "Space")) return `${chordText(chord, mac)} types text in the message box, so it can’t be a shortcut there.`;
  return undefined;
}

export interface Assigned { bindings: Bindings; from: ShortcutId[] }

export function assign(bindings: Bindings, id: ShortcutId, keys: readonly string[]): Assigned {
  const from = ACTIONS.filter((action) => action.id !== id && bindings[action.id].some((chord) => keys.includes(chord))).map((action) => action.id);
  return { bindings: byAction((action) => action.id === id ? [...keys] : bindings[action.id].filter((chord) => !keys.includes(chord))), from };
}

export type GlobalAction = Extract<ShortcutId, "palette" | "focus" | "new-thread" | "previous-thread" | "next-thread" | "next-unread-thread" | "later" | "sidebar" | "settings" | "help">;
export type BoxAction = Extract<ShortcutId, "edit-last" | "previous-response" | "next-response" | "stop">;

function bound(event: KeyInput, bindings: Bindings, where: ShortcutAction["where"], mac: boolean): ShortcutId | undefined {
  const chord = chordOf(event, mac);
  return ACTIONS.find((action) => action.where === where && bindings[action.id].some((key) => key === chord))?.id;
}

export function globalAction(event: KeyInput, typing: boolean, bindings: Bindings = DEFAULT_BINDINGS, mac = IS_MAC): GlobalAction | undefined {
  const action = bound(event, bindings, "Anywhere", mac) as GlobalAction | undefined;
  return typing && !event.ctrlKey && !event.metaKey && !event.altKey ? undefined : action;
}

export function boxAction(event: KeyInput, bindings: Bindings = DEFAULT_BINDINGS, mac = IS_MAC): BoxAction | undefined {
  return bound(event, bindings, "Message box", mac) as BoxAction | undefined;
}

const VIM: Readonly<Partial<Record<ShortcutId, string>>> = {
  "edit-last": "Edit your last message when the box is empty, in insert mode",
  "previous-response": "Previous response when the box is empty, in insert mode",
  "next-response": "Next response when the box is empty, or a new one after the last, in insert mode",
  stop: "Stop a response, or move focus to the thread, in insert mode (Esc itself switches to normal mode)",
};

export function shortcutRows(bindings: Bindings, enterSends: boolean, vim = false): ShortcutRow[] {
  const send: ShortcutRow = enterSends
    ? { description: vim ? "Send in insert mode (Shift+Enter for a new line)" : "Send (Shift+Enter for a new line)", where: "Message box", keys: ["Enter"], fixed: "Set by Enter sends" }
    : { description: vim ? "Send from any mode (Enter adds a new line in insert mode)" : "Send (Enter for a new line)", where: "Message box", keys: ["Mod+Enter"], fixed: "Set by Enter sends" };
  const actions = ACTIONS.map((action): ShortcutRow => ({ id: action.id, description: vim ? VIM[action.id] ?? action.description : action.description, where: action.where, keys: bindings[action.id] }));
  return [
    ...actions.filter((row) => row.where === "Anywhere"),
    send,
    ...actions.filter((row) => row.where === "Message box"),
    { description: "Scroll the thread", where: "Thread", keys: ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"], fixed: "Your browser’s own scrolling keys" },
  ];
}

export function nextUnread(threads: readonly { id: string; unread?: number }[], current: string | null): string | undefined {
  const start = threads.findIndex((thread) => thread.id === current);
  for (let step = 1; step <= threads.length; step += 1) {
    const thread = threads[(start + step + threads.length) % threads.length];
    if (thread !== undefined && thread.id !== current && (thread.unread ?? 0) > 0) return thread.id;
  }
  return undefined;
}

export function adjacent<T>(items: readonly T[], current: T | undefined, step: number): T | undefined {
  const index = current === undefined ? -1 : items.indexOf(current);
  return items[(index + step + items.length) % items.length];
}

export function paletteMatches(commands: readonly { label: string; detail?: string; keywords?: string }[], query: string): number[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return commands.flatMap((command, index) => {
    const text = `${command.label} ${command.detail ?? ""} ${command.keywords ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word)) ? [index] : [];
  });
}
