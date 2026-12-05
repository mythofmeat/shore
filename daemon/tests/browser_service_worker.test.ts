import { afterAll, expect, spyOn, test } from "bun:test";

type Listener = (event: Record<string, unknown>) => void;

const listeners = new Map<string, Listener>();
const shown: [string, Record<string, unknown>][] = [];
const steps: string[] = [];
const added = spyOn(globalThis, "addEventListener").mockImplementation(((type: string, listener: Listener) => { listeners.set(type, listener); }) as typeof addEventListener);
const worker = globalThis as unknown as Record<string, unknown>;
Object.assign(worker, {
  SHORE_PUSH_ICON: "/assets/shore-192.png",
  registration: { showNotification: async (title: string, options: Record<string, unknown>) => { shown.push([title, options]); } },
  clients: { matchAll: async () => [], openWindow: async (url: string) => { steps.push(`open ${url}`); }, claim: async () => { steps.push("claim"); } },
  skipWaiting: async () => { steps.push("skip waiting"); },
});
await import("../src/browser/service_worker.ts");
added.mockRestore();

afterAll(() => { for (const name of ["SHORE_PUSH_ICON", "registration", "clients", "skipWaiting"]) Reflect.deleteProperty(worker, name); });

async function fire(type: string, event: Record<string, unknown> = {}): Promise<void> {
  const waited: Promise<unknown>[] = [];
  listeners.get(type)?.({ ...event, waitUntil: (work: Promise<unknown>) => { waited.push(work); } });
  expect(waited, `${type} keeps the worker alive until it is done`).toHaveLength(1);
  await Promise.all(waited);
}

test("the service worker takes over at once, shows each push with Shore's icon, and a click closes the notification and opens Shore", async () => {
  expect([...listeners.keys()].sort()).toEqual(["activate", "install", "notificationclick", "push"]);
  await fire("install");
  await fire("activate");
  await fire("push", { data: { text: () => JSON.stringify({ title: "Shore - ada", body: "Good morning" }) } });
  await fire("push", { data: null });
  let closed = 0;
  await fire("notificationclick", { notification: { close: () => { closed += 1; } } });

  expect(steps).toEqual(["skip waiting", "claim", "open /workspace"]);
  expect(shown).toEqual([
    ["Shore - ada", { body: "Good morning", icon: "/assets/shore-192.png", badge: "/assets/shore-192.png", tag: "Shore - ada", renotify: true }],
    ["Shore", { body: "", icon: "/assets/shore-192.png", badge: "/assets/shore-192.png", tag: "Shore", renotify: true }],
  ]);
  expect(closed).toBe(1);
});
