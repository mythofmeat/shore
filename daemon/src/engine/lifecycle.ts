import { AsyncLocalStorage } from "node:async_hooks";
import { resolve } from "node:path";
import { KeyedMutex } from "../util/keyed_mutex.ts";

interface Scope {
  key: string;
  signal: AbortSignal;
  live: boolean;
}
interface Queue {
  epoch: number;
  pending: number;
  active?: AbortController;
}
const queues = new Map<string, Queue>();
const mutex = new KeyedMutex();
const context = new AsyncLocalStorage<Scope>();
const afterStop = new AsyncLocalStorage<true>();
type Reader = { reload(): Promise<void> };

export class ConversationRewritten extends DOMException {
  constructor() {
    super("Conversation was rewritten", "AbortError");
  }
}

const readers = new Map<string, WeakRef<Reader>[]>();

export function registerConversation(path: string, reader: Reader): void {
  const key = resolve(path);
  readers.set(key, [...(readers.get(key) ?? []).filter((ref) => ref.deref() !== undefined), new WeakRef(reader)]);
}

export async function refreshConversation(path: string): Promise<void> {
  for (const ref of readers.get(resolve(path)) ?? []) await ref.deref()?.reload();
}

export function outsideConversation<T>(run: () => T): T {
  return context.exit(run);
}

export async function evenIfStopped<T>(run: () => Promise<T>): Promise<T> {
  return await afterStop.run(true, run);
}

export async function withConversation<T>(
  path: string,
  kind: "turn" | "rewrite" | "update",
  run: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal,
): Promise<T> {
  const key = resolve(path);
  const inherited = context.getStore();
  if (inherited?.key === key) {
    if (!inherited.live) throw new Error("Conversation operation has already finished");
    if (afterStop.getStore() !== true) inherited.signal.throwIfAborted();
    return await run(inherited.signal);
  }
  const queue = queues.get(key) ?? { epoch: 0, pending: 0 };
  queues.set(key, queue);
  if (kind === "rewrite") {
    queue.epoch += 1;
    queue.active?.abort(new ConversationRewritten());
  }
  const epoch = queue.epoch;
  queue.pending += 1;
  try {
    return await mutex.withKey(key, async () => {
      parent?.throwIfAborted();
      if (kind === "turn" && epoch !== queue.epoch) {
        throw new DOMException("Conversation was rewritten before this turn started", "AbortError");
      }
      const controller = new AbortController();
      if (kind === "turn") queue.active = controller;
      const signal = parent === undefined ? controller.signal : AbortSignal.any([parent, controller.signal]);
      const scope = { key, signal, live: true };
      try {
        return await context.run(scope, () => run(signal));
      } finally {
        scope.live = false;
        delete queue.active;
      }
    });
  } finally {
    queue.pending -= 1;
    if (queue.pending === 0) queues.delete(key);
  }
}
