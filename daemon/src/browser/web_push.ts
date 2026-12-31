import type { WebPushTarget } from "../protocol/web.ts";
import type { ConnectionUpdate } from "./connection.ts";
import type { Seen } from "./notifications.ts";
import type { PushClick } from "./push_worker.ts";

export type PushStatus = "unavailable" | "blocked" | "off" | "on";
export interface PushSnapshot { readonly status: PushStatus; readonly busy: boolean }

type Grant = "default" | "granted" | "denied";

export interface PushSubscriptionLike {
  readonly endpoint: string;
  getKey(name: "p256dh" | "auth"): ArrayBuffer | null;
  unsubscribe(): Promise<boolean>;
}

export interface PushManagerLike {
  getSubscription(): Promise<PushSubscriptionLike | null>;
  subscribe(options: { userVisibleOnly: true; applicationServerKey: Uint8Array<ArrayBuffer> }): Promise<PushSubscriptionLike>;
}

interface ShownPush { readonly tag: string; close(): void }

export interface PushPlatform {
  registered(): Promise<PushManagerLike | undefined>;
  register(): Promise<PushManagerLike>;
  permission(): Grant;
  requestPermission(): Promise<Grant>;
  shown(): Promise<readonly ShownPush[]>;
  clicked(open: (url: string) => void): void;
}

export interface PushDaemon {
  readonly status: string;
  subscribe(listener: (update: ConnectionUpdate) => void): () => void;
  pushKey(): Promise<string>;
  subscribePush(target: WebPushTarget): Promise<void>;
  unsubscribePush(endpoint: string): Promise<void>;
}

const WORKER = "/sw.js";

function base64url(buffer: ArrayBuffer | null): string {
  if (buffer === null) throw new Error("Browser push subscription is missing encryption keys");
  return btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(key.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
}

export function pushTarget(subscription: PushSubscriptionLike): WebPushTarget {
  return { endpoint: subscription.endpoint, keys: { p256dh: base64url(subscription.getKey("p256dh")), auth: base64url(subscription.getKey("auth")) } };
}

interface WorkerRegistrationLike { readonly pushManager: PushManagerLike; getNotifications(): Promise<readonly ShownPush[]> }
interface WorkerContainerLike {
  readonly ready: Promise<WorkerRegistrationLike>;
  getRegistration(scope: string): Promise<WorkerRegistrationLike | undefined>;
  register(url: string): Promise<unknown>;
  addEventListener(type: "message", listener: (event: { readonly data: PushClick }) => void): void;
}
interface NotificationLike { readonly permission: Grant; requestPermission(): Promise<Grant> }
export interface PushScope { readonly isSecureContext?: boolean; readonly PushManager?: unknown; readonly Notification?: NotificationLike; readonly navigator?: { readonly serviceWorker?: WorkerContainerLike } }

const PAGE = globalThis as PushScope;

export function browserPushPlatform(scope = PAGE): PushPlatform | null {
  const workers = scope.navigator?.serviceWorker;
  const api = scope.Notification;
  if (scope.isSecureContext !== true || workers === undefined || scope.PushManager === undefined || api === undefined) return null;
  return {
    registered: async () => (await workers.getRegistration("/"))?.pushManager,
    register: async () => {
      await workers.register(WORKER);
      return (await workers.ready).pushManager;
    },
    permission: () => api.permission,
    requestPermission: async () => await api.requestPermission(),
    shown: async () => await (await workers.getRegistration("/"))?.getNotifications() ?? [],
    clicked: (open) => { workers.addEventListener("message", (event) => { open(event.data.open); }); },
  };
}

export class BrowserPush {
  readonly #platform: PushPlatform | null;
  readonly #daemon: PushDaemon;
  readonly #listeners = new Set<() => void>();
  #snapshot: PushSnapshot;
  #loaded = false;

  constructor(platform: PushPlatform | null, daemon: PushDaemon) {
    this.#platform = platform;
    this.#daemon = daemon;
    this.#snapshot = { status: platform === null ? "unavailable" : platform.permission() === "denied" ? "blocked" : "off", busy: false };
    daemon.subscribe((update) => {
      if (update.kind !== "status" || daemon.status !== "ready" || this.#loaded) return;
      this.#loaded = true;
      this.load().catch(() => { this.#loaded = false; });
    });
  }

  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  getSnapshot = (): PushSnapshot => this.#snapshot;

  #set(status: PushStatus, busy: boolean): void {
    this.#snapshot = { status, busy };
    for (const listener of this.#listeners) listener();
  }

  async #run(work: (platform: PushPlatform) => Promise<PushStatus>): Promise<void> {
    const platform = this.#platform;
    if (platform === null) return;
    this.#set(this.#snapshot.status, true);
    try { this.#set(await work(platform), false); } catch (error) {
      this.#set(this.#snapshot.status, false);
      throw error;
    }
  }

  async close(seen: Seen): Promise<void> {
    for (const shown of await this.#platform?.shown() ?? []) if (seen(shown.tag)) shown.close();
  }

  async load(): Promise<void> {
    await this.#run(async (platform) => {
      if (platform.permission() === "denied") return "blocked";
      const subscription = await (await platform.registered())?.getSubscription();
      if (subscription === null || subscription === undefined) return "off";
      await this.#daemon.subscribePush(pushTarget(subscription));
      return "on";
    });
  }

  async enable(): Promise<void> {
    await this.#run(async (platform) => {
      const grant = platform.permission() === "default" ? await platform.requestPermission() : platform.permission();
      if (grant !== "granted") return grant === "denied" ? "blocked" : "off";
      const key = await this.#daemon.pushKey();
      const manager = await platform.register();
      await (await manager.getSubscription())?.unsubscribe();
      const subscription = await manager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
      await this.#daemon.subscribePush(pushTarget(subscription));
      return "on";
    });
  }

  async disable(): Promise<void> {
    await this.#run(async (platform) => {
      const subscription = await (await platform.registered())?.getSubscription();
      if (subscription !== null && subscription !== undefined) {
        await this.#daemon.unsubscribePush(subscription.endpoint);
        await subscription.unsubscribe();
      }
      return platform.permission() === "denied" ? "blocked" : "off";
    });
  }
}
