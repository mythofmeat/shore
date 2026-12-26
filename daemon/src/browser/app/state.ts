import { useSyncExternalStore } from "react";
import { threadInPath } from "../../util/thread_address.ts";
import { BrowserConnection, type ConnectionUpdate } from "../connection.ts";
import type { WebNotification } from "../../protocol/web.ts";
import { chromeOf } from "../chrome.ts";
import { ConversationRequests, type ConversationScope } from "../chat/requests.ts";
import { ReadMarks } from "../chat/read_marks.ts";
import { ReplyMarkStore } from "../chat/reply_marks.ts";
import { conversationCharacter, droppedNotice } from "../chat/sending.ts";
import { UnsentMessages } from "../chat/unsent.ts";
import { uploadAttachment } from "../upload.ts";
import { daemonSettings, KeptSettings } from "../kept_settings.ts";
import { Notifier, NOTIFY_KEY, seenIn, type NotifySnapshot } from "../notifications.ts";
import { isDesktopApp } from "../platform.ts";
import { lookedAt, Presence } from "../presence.ts";
import { BrowserPush, browserPushPlatform, type PushSnapshot } from "../web_push.ts";
import { DisplayPreferences, PREFERENCE_STORAGE_KEY, VIEW_KEYS, type ViewValues } from "../preferences.ts";
import { listRequests } from "../request_history.ts";
import { followStoredWrites, readStored, storedChanged } from "../stored.ts";
import { FontSizeStore, FONT_SIZE_STORAGE_KEY, type FontSizeId } from "../font_size.ts";
import { ThemeStore, THEME_STORAGE_KEY, type ThemeId } from "../theme.ts";
import { LAST_PAGE_KEY, navigate, onChat } from "./route.ts";
import { startingPlace } from "./routing.ts";
import { threadLabel, threadsByCharacter } from "../sidebar/order.ts";
import { SIDEBAR_WIDTH_KEY } from "../sidebar/width.tsx";
import { KEY_BINDINGS_KEY } from "./shortcuts.ts";
import { toasts } from "../ui/toast.tsx";
import { Workspace, type ChromeSnapshot, type WorkspaceSnapshot } from "../workspace.ts";

declare const SHORE_WEB_CONTRACT: string;
declare const SHORE_WEB_PROTOCOL: number;

export const PLACE_KEY = "shore.place";

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> {
  const values = new Map<string, string>();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } };
}

function browserStorage(): Pick<Storage, "getItem" | "setItem"> {
  try { const storage = localStorage; storage.getItem("shore.probe"); return storage; } catch { return memoryStorage(); }
}

function inFront(character: string, thread: string): boolean {
  const now = workspace.getSnapshot();
  return onChat() && now.segmentView === null && now.character === character && (now.thread ?? "main") === thread && lookedAt();
}

function notified(notification: WebNotification): void {
  const about = threadInPath(notification.tag);
  if (about === undefined || !inFront(about.character, about.thread)) notifier.show(notification);
}

export const workspace = new Workspace(new BrowserConnection({
  origin: location.origin, contract: SHORE_WEB_CONTRACT, protocol: SHORE_WEB_PROTOCOL, inFront, notified, ...startingPlace(location.pathname, readStored(PLACE_KEY)),
}), listRequests, (callback) => { requestAnimationFrame(callback); });

function replyFailed({ character, thread }: ConversationScope, text: string): void {
  const now = workspace.getSnapshot();
  const headed = now.opening ?? now;
  if (onChat() && headed.character === character && headed.thread === thread) return;
  const failed = threadsByCharacter(now).find((each) => each.character === character)?.threads.find((each) => each.id === thread);
  toasts.show(`“${failed === undefined ? thread ?? "main" : threadLabel(failed)}”: ${text}`, "error");
}

export const conversation = new ConversationRequests(workspace.connection, uploadAttachment, replyFailed);
export const presence = new Presence();
export const readMarks = new ReadMarks(workspace, presence.here);
export const replyMarks = new ReplyMarkStore(async (name, input) => await workspace.actions.run(name, input));
export const unsent = new UnsentMessages(workspace.connection, listRequests, (message, dropped) => {
  const character = conversationCharacter(message.conversation);
  toasts.show(`Your previous message${character === undefined ? "" : ` to ${character}`} was not saved and has been restored to the draft.${droppedNotice(dropped)}`, "error");
});
export const STREAM_KEY = "shore.stream";
export const ENTER_SENDS_KEY = "shore.enter-sends";
export const VIM_MODE_KEY = "shore.vim-mode";
export const SIDEBAR_KEY = "shore.sidebar";
const PINNED_CHARACTERS_KEY = "shore.characters.pinned";
const PINNED_PROJECTS_KEY = "shore.projects.pinned";
const PINNED_FOLDERS_KEY = "shore.folders.pinned";
export const PROJECT_SORT_KEY = "shore.projects.sort";
const COLLAPSED_PROJECTS_KEY = "shore.projects.collapsed";
export const GROUP_BY_PROJECT_KEY = "shore.sidebar.by-project";
export const RECENT_COLLAPSED_KEY = "shore.sidebar.recent-collapsed";

export const kept = new KeptSettings(browserStorage(), {
  everywhere: [THEME_STORAGE_KEY, FONT_SIZE_STORAGE_KEY, STREAM_KEY, ENTER_SENDS_KEY, VIM_MODE_KEY, KEY_BINDINGS_KEY, PINNED_CHARACTERS_KEY, PINNED_PROJECTS_KEY, PINNED_FOLDERS_KEY, PROJECT_SORT_KEY, COLLAPSED_PROJECTS_KEY, GROUP_BY_PROJECT_KEY, RECENT_COLLAPSED_KEY, ...VIEW_KEYS.map((key) => `${PREFERENCE_STORAGE_KEY}.${key}`)],
  perBrowser: [NOTIFY_KEY, SIDEBAR_KEY, SIDEBAR_WIDTH_KEY, LAST_PAGE_KEY],
}, daemonSettings, () => workspace.connection.status === "ready", reloadStored);
followStoredWrites(kept.wrote);
export const themes = new ThemeStore(kept);
export const fontSizes = new FontSizeStore(kept);
export const display = new DisplayPreferences(kept);
const pushPlatform = isDesktopApp() ? null : browserPushPlatform();
export const browserPush = new BrowserPush(pushPlatform, workspace.connection);
export const notifier = new Notifier({ storage: kept, open: openNotified, ...(pushPlatform === null ? {} : { api: null }) });
pushPlatform?.clicked((url) => {
  const place = threadInPath(new URL(url, location.origin).pathname);
  if (place === undefined) return;
  if (workspace.connection.live()) openNotified(place.character, place.thread);
  else location.assign(url);
});

function openNotified(character: string, thread: string): void {
  presence.sign();
  navigate({ view: "chat" });
  perform(() => workspace.openThreadIn(character, thread));
}

function reloadStored(): void {
  themes.reload(); fontSizes.reload(); display.reload(); notifier.reload(); pinnedCharacters.reload(); pinnedProjects.reload(); pinnedFolders.reload(); collapsedProjects.reload();
  storedChanged();
}

function syncKept(): void { kept.sync().catch(() => {}); }

function closeSeen(update: ConnectionUpdate): void {
  const seen = seenIn(update);
  if (seen === undefined) return;
  notifier.close(seen);
  browserPush.close(seen).catch(() => {});
}

workspace.connection.subscribe((update) => {
  closeSeen(update);
  if (update.kind === "status") syncKept();
});
addEventListener("storage", reloadStored);
addEventListener("focus", () => { notifier.reload(); syncKept(); });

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

export function vimMode(): boolean {
  return readStored(VIM_MODE_KEY) === "true";
}

export function groupsByProject(): boolean {
  return readStored(GROUP_BY_PROJECT_KEY) === "true";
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

const NONE: readonly string[] = [];

export class NamesByCharacter {
  readonly #listeners = new Set<() => void>();
  #raw: string | null = null;
  #names: Readonly<Record<string, readonly string[]>> = {};
  constructor(readonly storage: Pick<Storage, "getItem" | "setItem">, readonly key: string) { this.reload(); }
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  reload(): void {
    const raw = this.storage.getItem(this.key);
    if (raw === this.#raw) return;
    this.#raw = raw;
    try {
      const parsed: unknown = JSON.parse(raw ?? "{}");
      const entries = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? Object.entries(parsed) : [];
      this.#names = Object.fromEntries(entries.map(([character, names]) => [character, Array.isArray(names) ? names.filter((name): name is string => typeof name === "string") : []]));
    } catch { this.#names = {}; }
    for (const listener of this.#listeners) listener();
  }
  of = (character: string): readonly string[] => this.#names[character] ?? NONE;
  set(character: string, name: string, on: boolean): void {
    const rest = this.of(character).filter((each) => each !== name);
    this.#keep(character, on ? [...rest, name] : rest);
  }
  rename(character: string, from: string, to: string): void {
    const names = this.of(character);
    if (from !== to && names.includes(from)) this.#keep(character, [...new Set(names.map((each) => each === from ? to : each))]);
  }
  #keep(character: string, next: readonly string[]): void {
    const { [character]: _was, ...others } = this.#names;
    this.#names = next.length === 0 ? others : { ...others, [character]: next };
    this.#raw = JSON.stringify(this.#names);
    try { this.storage.setItem(this.key, this.#raw); } catch {}
    for (const listener of this.#listeners) listener();
  }
}

export const pinnedProjects = new NamesByCharacter(kept, PINNED_PROJECTS_KEY);
export const pinnedFolders = new NamesByCharacter(kept, PINNED_FOLDERS_KEY);
export const collapsedProjects = new NamesByCharacter(kept, COLLAPSED_PROJECTS_KEY);

export function usePinnedProjects(character: string): readonly string[] {
  return useSyncExternalStore(pinnedProjects.subscribe, () => pinnedProjects.of(character));
}

export function usePinnedFolders(character: string): readonly string[] {
  return useSyncExternalStore(pinnedFolders.subscribe, () => pinnedFolders.of(character));
}

export function useCollapsedProjects(character: string): readonly string[] {
  return useSyncExternalStore(collapsedProjects.subscribe, () => collapsedProjects.of(character));
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function perform(work: () => Promise<unknown>): void {
  void work().catch((error: unknown) => { workspace.report(error); });
}
