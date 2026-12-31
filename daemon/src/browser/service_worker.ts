import { openPushed, showPush, type WorkerScope } from "./push_worker.ts";

declare const SHORE_PUSH_ICON: string;

interface Waiting { waitUntil(work: Promise<unknown>): void }
interface ServiceWorker extends WorkerScope {
  skipWaiting(): Promise<void>;
  readonly clients: WorkerScope["clients"] & { claim(): Promise<void> };
  addEventListener(type: "install" | "activate", listener: (event: Waiting) => void): void;
  addEventListener(type: "push", listener: (event: Waiting & { readonly data: { text(): string } | null }) => void): void;
  addEventListener(type: "notificationclick", listener: (event: Waiting & { readonly notification: { readonly data: string; close(): void } }) => void): void;
}

const worker = globalThis as unknown as ServiceWorker;
worker.addEventListener("install", (event) => { event.waitUntil(worker.skipWaiting()); });
worker.addEventListener("activate", (event) => { event.waitUntil(worker.clients.claim()); });
worker.addEventListener("push", (event) => { event.waitUntil(showPush(worker, event.data?.text() ?? "", SHORE_PUSH_ICON)); });
worker.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openPushed(worker, event.notification.data));
});
