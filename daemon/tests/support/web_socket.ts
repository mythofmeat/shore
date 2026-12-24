import type { ServerWebSocket } from "bun";
import type { ServerMessage } from "../../src/protocol/server.ts";
import type { WebSocketState } from "../../src/web/socket.ts";

export const BROWSER_HELLO = { type: "hello", client_type: "web", client_name: "test-tab", capabilities: [], character: "ada", thread: "main" };

export class Browser {
  readonly frames: ServerMessage[] = [];
  readonly offered: string[] = [];
  readonly closes: string[] = [];
  readonly compressed: string[] = [];
  readonly #waiting = new Set<() => void>();
  buffered = 0;
  accepts: (text: string) => number = (text) => Buffer.byteLength(text);

  constructor(readonly data: WebSocketState) {}

  send(text: string, compress = false): number {
    if (compress) this.compressed.push(text);
    const sent = this.accepts(text);
    this.offered.push(text);
    if (sent !== 0) this.frames.push(JSON.parse(text) as ServerMessage);
    this.#wake();
    return sent;
  }

  close(code: number, reason: string): void {
    this.closes.push(`${String(code)} ${reason}`);
    this.#wake();
  }

  getBufferedAmount(): number { return this.buffered; }

  of<T extends ServerMessage["type"]>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.frames.filter((frame): frame is Extract<ServerMessage, { type: T }> => frame.type === type);
  }

  async until(holds: () => boolean): Promise<void> {
    while (!holds()) await new Promise<void>((resolve) => { this.#waiting.add(resolve); });
  }

  #wake(): void {
    const waiting = [...this.#waiting];
    this.#waiting.clear();
    for (const wake of waiting) wake();
  }
}

export function serverSide(browser: Browser): ServerWebSocket<WebSocketState> {
  return browser as unknown as ServerWebSocket<WebSocketState>;
}
