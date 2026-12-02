import { OutboundQueue, type QueueLimits } from "./outbound.ts";
import type { ServerMessage } from "../protocol/ServerMessage";

const BROADCAST_CAPACITY = 256;

export type RecvResult =
  | { readonly kind: "message"; readonly msg: ServerMessage }
  | { readonly kind: "lagged"; readonly skipped: number }
  | { readonly kind: "closed" };

export class Subscription {
  readonly #queue: OutboundQueue;
  readonly #matches: (msg: ServerMessage) => boolean;
  readonly #detach: () => void;
  #skipped = 0;
  #closed = false;
  #wake: (() => void) | undefined;

  constructor(limits: QueueLimits | undefined, matches: (msg: ServerMessage) => boolean, detach: () => void) {
    this.#queue = new OutboundQueue({ ...limits, messages: Math.min(BROADCAST_CAPACITY, limits?.messages ?? BROADCAST_CAPACITY), bytes: limits?.bytes ?? Infinity });
    this.#matches = matches;
    this.#detach = detach;
  }

  push(msg: ServerMessage): void {
    if (this.#closed || !this.#matches(msg)) return;
    while (!this.#queue.push(msg)) {
      this.#skipped += 1;
      if (this.#queue.shift() === undefined) break;
    }
    this.#wake?.();
  }

  async recv(): Promise<RecvResult> {
    for (;;) {
      if (this.#skipped > 0) {
        const skipped = this.#skipped;
        this.#skipped = 0;
        return { kind: "lagged", skipped };
      }
      const next = this.#queue.shift();
      if (next !== undefined) {
        return { kind: "message", msg: next };
      }
      if (this.#closed) return { kind: "closed" };
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
    }
  }

  unsubscribe(): void {
    this.#detach();
    this.#queue.clear();
    this.#skipped = 0;
    this.#closed = true;
    this.#wake?.();
  }
}

export class Broadcast {
  readonly #subscribers = new Set<Subscription>();

  subscribe(limits: QueueLimits | undefined, matches: (msg: ServerMessage) => boolean): Subscription {
    const sub: Subscription = new Subscription(limits, matches, () => {
      this.#subscribers.delete(sub);
    });
    this.#subscribers.add(sub);
    return sub;
  }

  send(msg: ServerMessage): void {
    for (const sub of this.#subscribers) sub.push(msg);
  }

  get subscriberCount(): number {
    return this.#subscribers.size;
  }
}
