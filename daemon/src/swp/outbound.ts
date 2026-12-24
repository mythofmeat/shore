import type { ServerMessage } from "../protocol/server.ts";

const encoded = new WeakMap<ServerMessage, { text: string; bytes: number }>();

export function encodeServerMessage(message: ServerMessage): { text: string; bytes: number } {
  let result = encoded.get(message);
  if (result === undefined) {
    const text = JSON.stringify(message);
    result = { text, bytes: Buffer.byteLength(text) };
    encoded.set(message, result);
  }
  return result;
}

export interface QueueLimits {
  messages: number;
  bytes: number;
  largeHistory?: boolean;
  coalesceStreams?: boolean;
}

function joined(last: ServerMessage, next: ServerMessage): { message: ServerMessage; added: string } | undefined {
  if (last.type === "stream_chunk" && next.type === "stream_chunk" && last.rid === next.rid && last.content_type === next.content_type) {
    return { message: { ...last, text: last.text + next.text }, added: next.text };
  }
  if (last.type === "tool_input" && next.type === "tool_input" && last.rid === next.rid && last.tool_id === next.tool_id) {
    return { message: { ...last, text: last.text + next.text }, added: next.text };
  }
  return undefined;
}

export class OutboundQueue {
  readonly #items: { message: ServerMessage; bytes: number; large: boolean; live: boolean }[] = [];
  #bytes = 0;
  #large = 0;
  #live = 0;
  constructor(readonly limits?: QueueLimits) {}
  get length(): number { return this.#items.length; }

  push(message: ServerMessage, catchUp?: boolean): boolean {
    if (catchUp === true) {
      this.#items.push({ message, bytes: 0, large: false, live: false });
      return true;
    }
    const limits = this.limits;
    const last = this.#items.at(-1);
    const merged = limits?.coalesceStreams === true && last !== undefined ? joined(last.message, message) : undefined;
    if (limits !== undefined && last !== undefined && merged !== undefined) {
      const bytes = last.bytes + Buffer.byteLength(JSON.stringify(merged.added)) - 2;
      if (this.#bytes - last.bytes + bytes > limits.bytes) return false;
      this.#bytes += bytes - last.bytes;
      last.message = merged.message; last.bytes = bytes;
      return true;
    }
    const size = limits === undefined || limits.bytes === Infinity ? 0 : encodeServerMessage(message).bytes;
    const large = limits?.largeHistory === true && message.type === "history" && size > limits.bytes;
    const bytes = large ? 0 : size;
    if (limits !== undefined && (this.#live >= limits.messages || this.#bytes + bytes > limits.bytes || (large && this.#large > 0))) return false;
    this.#items.push({ message, bytes, large, live: true });
    this.#bytes += bytes;
    this.#live += 1;
    if (large) this.#large += 1;
    return true;
  }

  shift(): ServerMessage | undefined {
    const next = this.#items.shift();
    if (next === undefined) return undefined;
    this.#bytes -= next.bytes;
    if (next.large) this.#large -= 1;
    if (next.live) this.#live -= 1;
    return next.message;
  }

  clear(): void { this.#items.length = 0; this.#bytes = 0; this.#large = 0; this.#live = 0; }
}
