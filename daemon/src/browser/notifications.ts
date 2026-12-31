import type { WebNotification } from "../protocol/web.ts";
import { threadInPath, threadPath } from "../util/thread_address.ts";
import type { ConnectionUpdate } from "./connection.ts";
import { validOperationResult } from "./operation_validators.generated.js";

export const NOTIFY_KEY = "shore.notify";
const UNSAVED = "Could not save notification setting in this browser; it will reset on reload.";

type GrantState = "default" | "granted" | "denied";
export type NotifyPermission = GrantState | "unavailable";
export interface NotifySnapshot { enabled: boolean; permission: NotifyPermission }
export interface ShownNotification { onclick: (() => void) | null; close(): void }
export interface NotificationApi {
  readonly permission: GrantState;
  requestPermission(): Promise<GrantState>;
  new (title: string, options: { body: string; tag: string; renotify: boolean; icon?: string; image?: string }): ShownNotification;
}
type NotifyStorage = Pick<Storage, "getItem" | "setItem">;
export interface NotifierOptions {
  storage?: NotifyStorage | null;
  api?: NotificationApi | null;
  focusWindow?: () => void;
  open?: (character: string, thread: string) => void;
}
export type Seen = (tag: string) => boolean;

export function seenIn(update: ConnectionUpdate): Seen | undefined {
  if (update.kind !== "frame") return undefined;
  const message = update.message;
  if (message.type === "thread_unread" && message.unread === 0) {
    const read = threadPath(message.character, message.thread);
    return (tag) => tag === read;
  }
  if (message.type !== "command_output" || message.name !== "all_threads" || !validOperationResult("all_threads", message.data)) return undefined;
  const unread = new Set(message.data.characters.flatMap(({ character, threads }) => threads.filter((thread) => (thread.unread ?? 0) > 0).map(({ id }) => threadPath(character, id))));
  return (tag) => threadInPath(tag) !== undefined && !unread.has(tag);
}

function browserApi(): NotificationApi | null {
  const scope = globalThis as { isSecureContext?: boolean; Notification?: NotificationApi };
  return scope.isSecureContext === true ? scope.Notification ?? null : null;
}

function focusBrowser(): void {
  (globalThis as { focus?: () => void }).focus?.();
}

export class Notifier {
  readonly #storage: NotifyStorage | null;
  readonly #api: NotificationApi | null;
  readonly #focusWindow: () => void;
  readonly #open: (character: string, thread: string) => void;
  readonly #listeners = new Set<() => void>();
  readonly #shown = new Map<string, ShownNotification>();
  #snapshot: NotifySnapshot;
  constructor(options: NotifierOptions = {}) {
    this.#storage = options.storage ?? null;
    this.#api = options.api === undefined ? browserApi() : options.api;
    this.#focusWindow = options.focusWindow ?? focusBrowser;
    this.#open = options.open ?? (() => {});
    this.#snapshot = { enabled: this.#stored(), permission: this.#permission() };
  }
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  getSnapshot = (): NotifySnapshot => this.#snapshot;
  #set(patch: Partial<NotifySnapshot>): void {
    const next = { ...this.#snapshot, ...patch };
    if (next.enabled === this.#snapshot.enabled && next.permission === this.#snapshot.permission) return;
    this.#snapshot = next;
    for (const listener of this.#listeners) listener();
  }
  #stored(): boolean {
    try { return this.#storage?.getItem(NOTIFY_KEY) === "true"; } catch { return false; }
  }
  #store(enabled: boolean): boolean {
    try { this.#storage?.setItem(NOTIFY_KEY, String(enabled)); } catch { return false; }
    return true;
  }
  #permission(): NotifyPermission {
    return this.#api === null ? "unavailable" : this.#api.permission;
  }
  close(seen: Seen = () => true): void {
    for (const [tag, shown] of this.#shown) {
      if (!seen(tag)) continue;
      shown.close();
      this.#shown.delete(tag);
    }
  }
  async enable(): Promise<void> {
    const saved = this.#store(true);
    this.#set({ enabled: true });
    try { if (this.#api !== null && this.#api.permission === "default") await this.#api.requestPermission(); }
    finally { this.#set({ permission: this.#permission() }); }
    if (!saved) throw new Error(UNSAVED);
  }
  disable(): void {
    const saved = this.#store(false);
    this.close();
    this.#set({ enabled: false });
    if (!saved) throw new Error(UNSAVED);
  }
  reload(): void {
    const enabled = this.#stored();
    if (!enabled) this.close();
    this.#set({ enabled, permission: this.#permission() });
  }
  show({ title, body, path, tag, picture }: WebNotification): void {
    const api = this.#api;
    if (api === null || !this.#snapshot.enabled || api.permission !== "granted") return;
    let shown: ShownNotification;
    try { shown = new api(title, { body, tag, renotify: true, ...(picture === undefined ? {} : { icon: picture, image: picture }) }); } catch { return; }
    this.#shown.set(tag, shown);
    shown.onclick = () => {
      this.#focusWindow();
      const place = threadInPath(path);
      if (place !== undefined) this.#open(place.character, place.thread);
      shown.close();
      if (this.#shown.get(tag) === shown) this.#shown.delete(tag);
    };
  }
}
