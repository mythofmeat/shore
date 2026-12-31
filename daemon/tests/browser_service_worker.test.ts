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

test("the service worker takes over at once, shows each push with Shore's icon, and a click closes the notification and opens what it is about", async () => {
  expect([...listeners.keys()].sort()).toEqual(["activate", "install", "notificationclick", "push"]);
  await fire("install");
  await fire("activate");
  const roof = "https://shore.example/workspace/ada/roof";
  await fire("push", { data: { text: () => JSON.stringify({ web_push: 8030, notification: { title: "Roof · ada", body: "Good morning", navigate: roof, tag: "/workspace/ada/roof" } }) } });
  await fire("push", { data: null });
  let closed = 0;
  for (const [, { data }] of shown) await fire("notificationclick", { notification: { data, close: () => { closed += 1; } } });

  expect(steps).toEqual(["skip waiting", "claim", `open ${roof}`, "open /workspace"]);
  expect(shown).toEqual([
    ["Roof · ada", { body: "Good morning", icon: "/assets/shore-192.png", badge: "/assets/shore-192.png", tag: "/workspace/ada/roof", renotify: true, data: roof }],
    ["Shore", { body: "", icon: "/assets/shore-192.png", badge: "/assets/shore-192.png", tag: "/workspace", renotify: true, data: "/workspace" }],
  ]);
  expect(closed).toBe(2);
});
