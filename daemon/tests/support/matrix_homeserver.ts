import { createServer, type ServerResponse } from "node:http";
import type { Socket } from "node:net";

export interface HomeserverRequest {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly authorization: string | undefined;
  readonly contentType: string | undefined;
  readonly body: Uint8Array;
  readonly json: unknown;
  readonly answered: boolean;
  readonly hungUp: boolean;
}

export type HomeserverAnswer =
  | "never"
  | { readonly status: number; readonly body: unknown }
  | {
      readonly status: number;
      readonly bytes: Uint8Array;
      readonly headers?: Readonly<Record<string, string>>;
      readonly unfinished?: boolean;
    };

export interface SyncRooms {
  readonly join?: Record<string, unknown>;
  readonly invite?: Record<string, unknown>;
  readonly leave?: Record<string, unknown>;
}

export const CLIENT = "/_matrix/client/v3";

export class FakeHomeserver {
  readonly requests: HomeserverRequest[] = [];
  readonly aliases = new Map<string, string>();
  readonly media = new Map<string, Uint8Array>();
  answer: (request: HomeserverRequest) => HomeserverAnswer | undefined = () => undefined;
  readonly #held: ServerResponse[] = [];
  readonly #batches: SyncRooms[] = [];
  readonly #sockets = new Set<Socket>();
  readonly #server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      const url = new URL(incoming.url ?? "/", "http://homeserver.invalid");
      const body = new Uint8Array(Buffer.concat(chunks));
      const contentType = incoming.headers["content-type"];
      const request = {
        method: incoming.method ?? "GET",
        path: decodeURIComponent(url.pathname),
        query: url.searchParams,
        authorization: incoming.headers.authorization,
        contentType,
        body,
        json: contentType === "application/json" ? (JSON.parse(new TextDecoder().decode(body)) as unknown) : undefined,
        get answered() {
          return outgoing.writableEnded;
        },
        hungUp: false,
      };
      outgoing.once("close", () => {
        request.hungUp = !outgoing.writableEnded;
      });
      this.requests.push(request);
      this.#reply(outgoing, this.answer(request) ?? this.#healthy(request, outgoing));
    });
  });
  #url = "";
  #batch = 0;
  #sent = 0;
  #uploads = 0;

  get url(): string {
    return this.#url;
  }

  async listen(): Promise<this> {
    this.#server.on("connection", (socket) => {
      this.#sockets.add(socket);
      socket.once("close", () => this.#sockets.delete(socket));
    });
    await new Promise<void>((resolve) => {
      this.#server.listen(0, "127.0.0.1", resolve);
    });
    const address = this.#server.address();
    if (address === null || typeof address === "string") {
      throw new Error(`expected a TCP address, got ${JSON.stringify(address)}`);
    }
    this.#url = `http://127.0.0.1:${String(address.port)}`;
    return this;
  }

  sync(rooms: SyncRooms): void {
    const held = this.#held.shift();
    if (held === undefined) this.#batches.push(rooms);
    else this.#answerSync(held, rooms);
  }

  get waitingSyncs(): number {
    return this.#held.length;
  }

  get hungUpOnEverything(): boolean {
    return this.requests.every((r) => r.answered || r.hungUp);
  }

  asked(method: string, path: string): HomeserverRequest[] {
    return this.requests.filter((r) => r.method === method && r.path.startsWith(path));
  }

  async close(): Promise<void> {
    for (const socket of this.#sockets) socket.destroy();
    await new Promise<void>((resolve) => {
      this.#server.close(() => resolve());
    });
  }

  #healthy(request: HomeserverRequest, outgoing: ServerResponse): HomeserverAnswer {
    const { method, path } = request;
    if (path === "/_matrix/client/versions") {
      return { status: 200, body: { versions: ["v1.11"], unstable_features: {} } };
    }
    if (path === `${CLIENT}/capabilities`) return { status: 200, body: { capabilities: {} } };
    if (path.startsWith(`${CLIENT}/pushrules`)) return { status: 200, body: { global: {} } };
    if (path.endsWith("/filter")) return { status: 200, body: { filter_id: "filter" } };
    if (path === `${CLIENT}/sync`) {
      if (!request.query.has("since")) return { status: 200, body: this.#syncBody({}) };
      const queued = this.#batches.shift();
      if (queued !== undefined) return { status: 200, body: this.#syncBody(queued) };
      this.#held.push(outgoing);
      return "never";
    }
    if (method === "PUT" && /\/rooms\/[^/]+\/(send|redact)\//.test(path)) {
      this.#sent += 1;
      return { status: 200, body: { event_id: `$sent${String(this.#sent)}` } };
    }
    if (method === "PUT" && (/\/rooms\/[^/]+\/typing\//.test(path) || path.startsWith(`${CLIENT}/profile/`))) {
      return { status: 200, body: {} };
    }
    if (method === "POST" && path === "/_matrix/media/v3/upload") {
      this.#uploads += 1;
      return { status: 200, body: { content_uri: `mxc://example.org/upload${String(this.#uploads)}` } };
    }
    if (path.startsWith(`${CLIENT}/directory/room/`)) {
      const roomId = this.aliases.get(path.slice(`${CLIENT}/directory/room/`.length));
      return roomId === undefined
        ? { status: 404, body: { errcode: "M_NOT_FOUND", error: "Room alias not found" } }
        : { status: 200, body: { room_id: roomId, servers: [] } };
    }
    if (method === "POST" && path.startsWith(`${CLIENT}/join/`)) {
      return { status: 200, body: { room_id: path.slice(`${CLIENT}/join/`.length) } };
    }
    if (path.startsWith("/_matrix/client/v1/media/download/")) {
      const bytes = this.media.get(`mxc://${path.slice("/_matrix/client/v1/media/download/".length)}`);
      return bytes === undefined
        ? { status: 404, body: { errcode: "M_NOT_FOUND", error: "Not found" } }
        : { status: 200, bytes, headers: { "content-type": "image/png" } };
    }
    return { status: 404, body: { errcode: "M_UNRECOGNIZED", error: "Unrecognized request" } };
  }

  #syncBody(rooms: SyncRooms): unknown {
    this.#batch += 1;
    return { next_batch: `batch${String(this.#batch)}`, rooms };
  }

  #answerSync(outgoing: ServerResponse, rooms: SyncRooms): void {
    this.#reply(outgoing, { status: 200, body: this.#syncBody(rooms) });
  }

  #reply(outgoing: ServerResponse, reply: HomeserverAnswer): void {
    if (reply === "never") return;
    if ("bytes" in reply) {
      outgoing.writeHead(reply.status, reply.headers ?? {});
      if (reply.unfinished === true) outgoing.write(reply.bytes);
      else outgoing.end(reply.bytes);
      return;
    }
    outgoing.writeHead(reply.status, { "content-type": "application/json" });
    outgoing.end(JSON.stringify(reply.body));
  }
}

const started: FakeHomeserver[] = [];

export async function fakeHomeserver(): Promise<FakeHomeserver> {
  const homeserver = await new FakeHomeserver().listen();
  started.push(homeserver);
  return homeserver;
}

export function nextTurn(): Promise<void> {
  return new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

export async function turnsUntil(holds: () => boolean, what: string, hangGuardMs = 2_000): Promise<void> {
  const deadline = performance.now() + hangGuardMs;
  while (!holds()) {
    if (performance.now() > deadline) throw new Error(`${what} never happened within ${String(hangGuardMs)} ms`);
    await nextTurn();
  }
}

export function settled(promise: Promise<unknown>): () => boolean {
  let done = false;
  const end = () => {
    done = true;
  };
  void promise.then(end, end);
  return () => done;
}

export async function within<T>(promise: Promise<T>, what: string): Promise<T> {
  await turnsUntil(settled(promise), what, 1_000);
  return await promise;
}

export async function closeHomeservers(): Promise<void> {
  for (const homeserver of started.splice(0)) await homeserver.close();
}
