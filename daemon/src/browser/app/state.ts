import { useSyncExternalStore } from "react";
import { BrowserConnection } from "../connection.ts";
import { chromeOf } from "../chrome.ts";
import { ConversationRequests, type ConversationScope } from "../chat/requests.ts";
import { ReadMarks } from "../chat/read_marks.ts";
import { ReplyMarkStore } from "../chat/reply_marks.ts";
import { conversationCharacter, droppedNotice } from "../chat/sending.ts";
import { UnsentMessages } from "../chat/unsent.ts";
import { daemonSettings, KeptSettings } from "../kept_settings.ts";
import { Notifier, NOTIFY_KEY, type NotifySnapshot } from "../notifications.ts";
import { BrowserPush, browserPushPlatform, type PushSnapshot } from "../web_push.ts";
import { DisplayPreferences, PREFERENCE_STORAGE_KEY, VIEW_KEYS, type ViewValues } from "../preferences.ts";
import { listRequests } from "../request_history.ts";
import { followStoredWrites, readStored, storedChanged } from "../stored.ts";
import { FontSizeStore, FONT_SIZE_STORAGE_KEY, type FontSizeId } from "../font_size.ts";
import { ThemeStore, THEME_STORAGE_KEY, type ThemeId } from "../theme.ts";
import { LAST_PAGE_KEY, navigate } from "./route.ts";
import { KEY_BINDINGS_KEY } from "./shortcuts.ts";
import { filtering, type ThreadFilter } from "../sidebar/order.ts";
import { toasts } from "../ui/toast.tsx";
import { Workspace, type ChromeSnapshot, type WorkspaceSnapshot } from "../workspace.ts";

declare const SHORE_WEB_CONTRACT: string;
declare const SHORE_WEB_PROTOCOL: number;

const route = location.pathname.startsWith("/workspace/") ? location.pathname.slice("/workspace/".length).split("/").map(decodeURIComponent) : [];

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> {
  const values = new Map<string, string>();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } };
}

function browserStorage(): Pick<Storage, "getItem" | "setItem"> {
  try { const storage = localStorage; storage.getItem("shore.probe"); return storage; } catch { return memoryStorage(); }
}

export const workspace = new Workspace(new BrowserConnection({
  origin: location.origin, contract: SHORE_WEB_CONTRACT, protocol: SHORE_WEB_PROTOCOL, character: route[0] || null, thread: route[1] || null,
}), listRequests, (callback) => { requestAnimationFrame(callback); });
export const conversation = new ConversationRequests(workspace.connection);
export const readMarks = new ReadMarks(workspace, () => document.hasFocus());
export const replyMarks = new ReplyMarkStore(async (name, input) => await workspace.actions.run(name, input));
export const unsent = new UnsentMessages(workspace.connection, listRequests, (message, dropped) => {
  const character = conversationCharacter(message.conversation);
  toasts.show(`Your earlier message${character === undefined ? "" : ` to ${character}`} wasn’t saved, so it’s back in its message box.${droppedNotice(dropped)}`, "error");
});
export const STREAM_KEY = "shore.stream";
export const ENTER_SENDS_KEY = "shore.enter-sends";
export const VIM_MODE_KEY = "shore.vim-mode";
export const SIDEBAR_KEY = "shore.sidebar";
const OPEN_GROUPS_KEY = "shore.threads.open";
const THREAD_FILTER_KEY = "shore.threads.filter";
const PINNED_CHARACTERS_KEY = "shore.characters.pinned";

export const kept = new KeptSettings(browserStorage(), {
  everywhere: [THEME_STORAGE_KEY, FONT_SIZE_STORAGE_KEY, STREAM_KEY, ENTER_SENDS_KEY, VIM_MODE_KEY, KEY_BINDINGS_KEY, OPEN_GROUPS_KEY, PINNED_CHARACTERS_KEY, ...VIEW_KEYS.map((key) => `${PREFERENCE_STORAGE_KEY}.${key}`)],
  perBrowser: [NOTIFY_KEY, SIDEBAR_KEY, LAST_PAGE_KEY, THREAD_FILTER_KEY],
}, daemonSettings, () => workspace.connection.status === "ready", reloadStored);
followStoredWrites(kept.wrote);
export const themes = new ThemeStore(kept);
export const fontSizes = new FontSizeStore(kept);
export const display = new DisplayPreferences(kept);
export const browserPush = new BrowserPush(browserPushPlatform(), workspace.connection);
export const notifier = new Notifier({ storage: kept, quiet: browserPush.pushing, open: (character, thread) => { navigate({ view: "chat" }); perform(() => workspace.openThreadIn(character, thread)); } });

function reloadStored(): void {
  themes.reload(); fontSizes.reload(); display.reload(); notifier.reload(); openGroups.reload(); threadFilters.reload(); pinnedCharacters.reload();
  storedChanged();
}

function syncKept(): void { kept.sync().catch(() => {}); }

workspace.connection.subscribe((update) => {
  notifier.observe(update, workspace.getSnapshot());
  if (update.kind === "status") syncKept();
});
addEventListener("storage", reloadStored);
addEventListener("focus", () => { notifier.pageFocused(); syncKept(); });

export function useWorkspace(): WorkspaceSnapshot {
  return useSyncExternalStore(workspace.subscribe, workspace.getSnapshot);
}

let chrome: ChromeSnapshot | undefined;

function chromeSnapshot(): ChromeSnapshot {
  chrome = chromeOf(chrome, workspace.getSnapshot());
  return chrome;
}

export function useChrome(): ChromeSnapshot {
  return useSyncExternalStore(workspace.subscribe, chromeSnapshot);
}

export function useWorkspaceValue<T>(select: (state: WorkspaceSnapshot) => T): T {
  return useSyncExternalStore(workspace.subscribe, () => select(workspace.getSnapshot()));
}

export function useTheme(): ThemeId {
  return useSyncExternalStore(themes.subscribe, themes.getSnapshot);
}

export function useFontSize(): FontSizeId {
  return useSyncExternalStore(fontSizes.subscribe, fontSizes.getSnapshot);
}

export function useNotifications(): NotifySnapshot {
  return useSyncExternalStore(notifier.subscribe, notifier.getSnapshot);
}

export function usePush(): PushSnapshot {
  return useSyncExternalStore(browserPush.subscribe, browserPush.getSnapshot);
}

export function useDisplay(): ViewValues {
  return useSyncExternalStore(display.subscribe, display.getSnapshot).values;
}

export function useActiveRequests(): ReadonlySet<string> {
  return useSyncExternalStore(conversation.subscribe, conversation.getSnapshot);
}

export function useConversationActive(scope: ConversationScope): boolean {
  useActiveRequests();
  return conversation.activeIn(scope);
}

export function streamReplies(): boolean {
  return readStored(STREAM_KEY) !== "false";
}

export function enterSends(): boolean {
  return readStored(ENTER_SENDS_KEY) !== "false";
}

class OpenGroups {
  readonly #listeners = new Set<() => void>();
  #raw: string | null = null;
  #all: Record<string, string[]> = {};
  #sets = new Map<string, ReadonlySet<string>>();
  constructor(readonly storage: Pick<Storage, "getItem" | "setItem">) { this.reload(); }
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  reload(): void {
    const raw = this.storage.getItem(OPEN_GROUPS_KEY);
    if (raw === this.#raw) return;
    this.#raw = raw;
    try { const parsed: unknown = JSON.parse(raw ?? "{}"); this.#all = typeof parsed === "object" && parsed !== null ? parsed as Record<string, string[]> : {}; } catch { this.#all = {}; }
    this.#sets.clear();
    for (const listener of this.#listeners) listener();
  }
  of = (character: string | null): ReadonlySet<string> => {
    const key = character ?? "";
    const known = this.#sets.get(key);
    if (known !== undefined) return known;
    const set = new Set(Array.isArray(this.#all[key]) ? this.#all[key] : []);
    this.#sets.set(key, set);
    return set;
  };
  toggle(character: string, group: string): void {
    const next = new Set(this.of(character));
    if (!next.delete(group)) next.add(group);
    this.#all = { ...this.#all, [character]: [...next] };
    this.#raw = JSON.stringify(this.#all);
    try { this.storage.setItem(OPEN_GROUPS_KEY, this.#raw); } catch {}
    this.#sets.set(character, next);
    for (const listener of this.#listeners) listener();
  }
}

export const openGroups = new OpenGroups(kept);

export function useOpenGroups(character: string | null): ReadonlySet<string> {
  return useSyncExternalStore(openGroups.subscribe, () => openGroups.of(character));
}

function storedFilter(value: unknown): ThreadFilter {
  const sides = new Object(value) as Record<string, unknown>;
  const keys = (side: unknown) => Array.isArray(side) ? side.filter((key): key is string => typeof key === "string") : [];
  return { show: keys(sides["show"]), hide: keys(sides["hide"]) };
}

class ThreadFilters {
  readonly #listeners = new Set<() => void>();
  #raw: string | null = null;
  #all: Record<string, unknown> = {};
  readonly #filters = new Map<string, ThreadFilter>();
  constructor(readonly storage: Pick<Storage, "getItem" | "setItem">) { this.reload(); }
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  reload(): void {
    const raw = this.storage.getItem(THREAD_FILTER_KEY);
    if (raw === this.#raw) return;
    this.#raw = raw;
    try { const parsed: unknown = JSON.parse(raw ?? "{}"); this.#all = typeof parsed === "object" && parsed !== null ? parsed as Record<string, unknown> : {}; } catch { this.#all = {}; }
    this.#filters.clear();
    for (const listener of this.#listeners) listener();
  }
  of = (character: string | null): ThreadFilter => {
    const key = character ?? "";
    const known = this.#filters.get(key);
    if (known !== undefined) return known;
    const filter = storedFilter(this.#all[key]);
    this.#filters.set(key, filter);
    return filter;
  };
  choose(character: string, filter: ThreadFilter): void {
    const { [character]: _dropped, ...rest } = this.#all;
    this.#all = filtering(filter) ? { ...rest, [character]: filter } : rest;
    this.#raw = JSON.stringify(this.#all);
    try { this.storage.setItem(THREAD_FILTER_KEY, this.#raw); } catch {}
    this.#filters.set(character, filter);
    for (const listener of this.#listeners) listener();
  }
}

export const threadFilters = new ThreadFilters(kept);

export function useThreadFilter(character: string | null): ThreadFilter {
  return useSyncExternalStore(threadFilters.subscribe, () => threadFilters.of(character));
}

class PinnedCharacters {
  readonly #listeners = new Set<() => void>();
  #raw: string | null = null;
  #names: readonly string[] | null = null;
  constructor(readonly storage: Pick<Storage, "getItem" | "setItem">) { this.reload(); }
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  reload(): void {
    const raw = this.storage.getItem(PINNED_CHARACTERS_KEY);
    if (raw === this.#raw) return;
    this.#raw = raw;
    try {
      const parsed: unknown = JSON.parse(raw ?? "null");
      const names = Array.isArray(parsed) ? parsed.filter((name): name is string => typeof name === "string") : [];
      this.#names = names.length === 0 ? null : names;
    } catch { this.#names = null; }
    for (const listener of this.#listeners) listener();
  }
  names = (): readonly string[] | null => this.#names;
  toggle(name: string): void {
    const now = this.#names ?? [];
    const next = now.includes(name) ? now.filter((each) => each !== name) : [...now, name];
    this.#names = next.length === 0 ? null : next;
    this.#raw = JSON.stringify(next);
    try { this.storage.setItem(PINNED_CHARACTERS_KEY, this.#raw); } catch {}
    for (const listener of this.#listeners) listener();
  }
}

export const pinnedCharacters = new PinnedCharacters(kept);

export function usePinnedCharacters(): readonly string[] | null {
  return useSyncExternalStore(pinnedCharacters.subscribe, pinnedCharacters.names);
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function perform(work: () => Promise<unknown>): void {
  void work().catch((error: unknown) => { workspace.report(error); });
}
