import type { CharacterInfo } from "../../src/protocol/CharacterInfo";
import type { ClientMessage } from "../../src/protocol/ClientMessage";
import type { NewMessage } from "../../src/protocol/NewMessage";
import type { ServerMessage } from "../../src/protocol/ServerMessage";
import type { MediaDownloadResult } from "../../src/connections/matrix/bot.ts";
import { Bridge, type BridgeBot } from "../../src/connections/matrix/bridge.ts";
import { EventMap } from "../../src/connections/matrix/event_map.ts";
import type { MatrixEvent } from "../../src/connections/matrix/events.ts";
import { ViewPrefs } from "../../src/connections/matrix/prefs.ts";
import { RoomBindings } from "../../src/connections/matrix/rooms.ts";
import type { LocalPeer } from "../../src/swp/server.ts";
import type { SessionMeta } from "../../src/swp/session.ts";

export const HUMAN = "@human:example.org";

interface Queued<T> {
  readonly item: T;
  readonly handled: () => void;
}

class Feed<T> {
  readonly #queue: Queued<T>[] = [];
  readonly #listening: Promise<void>;
  #heard: () => void = () => {};
  #ended = false;
  #wake: (() => void) | undefined;

  constructor() {
    this.#listening = new Promise<void>((resolve) => {
      this.#heard = resolve;
    });
  }

  get listening(): Promise<void> {
    return this.#listening;
  }

  push(item: T): Promise<void> {
    if (this.#ended) return Promise.resolve();
    const handled = new Promise<void>((resolve) => {
      this.#queue.push({ item, handled: resolve });
    });
    this.#wake?.();
    return handled;
  }

  end(discard: boolean): void {
    this.#ended = true;
    if (discard) for (const dropped of this.#queue.splice(0)) dropped.handled();
    this.#wake?.();
  }

  async *stream(): AsyncGenerator<T, void> {
    this.#heard();
    for (;;) {
      const next = this.#queue.shift();
      if (next !== undefined) {
        try {
          yield next.item;
        } finally {
          next.handled();
        }
        continue;
      }
      if (this.#ended) return;
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
      this.#wake = undefined;
    }
  }
}

export type Posted =
  | { readonly kind: "text"; readonly room: string; readonly id: string; readonly body: string }
  | { readonly kind: "notice"; readonly room: string; readonly id: string; readonly body: string }
  | { readonly kind: "edit"; readonly room: string; readonly of: string; readonly body: string }
  | { readonly kind: "redaction"; readonly room: string; readonly of: string; readonly reason: string | undefined }
  | { readonly kind: "typing"; readonly room: string; readonly typing: boolean }
  | {
      readonly kind: "image";
      readonly room: string;
      readonly id: string;
      readonly path: string;
      readonly caption: string | undefined;
    };

export class FakeMatrixBot implements BridgeBot {
  readonly posted: Posted[] = [];
  readonly media = new Map<string, MediaDownloadResult>();
  readonly aliases = new Map<string, string>();
  refusesSends = false;
  refusesEdits = false;
  failsToStart: Error | undefined;
  readonly #feed = new Feed<MatrixEvent>();
  #reportFault: (fault: Error) => void = () => {};
  readonly faulted = new Promise<Error>((resolve) => {
    this.#reportFault = resolve;
  });
  #stopped = false;
  #minted = 0;
  #held: Promise<void> | undefined;

  get listening(): Promise<void> {
    return this.#feed.listening;
  }

  hear(event: MatrixEvent): Promise<void> {
    return this.#feed.push(event);
  }

  get stopped(): boolean {
    return this.#stopped;
  }

  start(): Promise<void> {
    return this.failsToStart === undefined ? Promise.resolve() : Promise.reject(this.failsToStart);
  }

  fault(error: Error): void {
    this.#reportFault(error);
  }

  resolveRoom(alias: string): Promise<string | undefined> {
    return Promise.resolve(alias.startsWith("!") ? alias : this.aliases.get(alias));
  }

  stop(): void {
    this.#stopped = true;
    this.#feed.end(false);
  }

  hold(): () => void {
    let release: () => void = () => {};
    this.#held = new Promise<void>((resolve) => {
      release = resolve;
    });
    return () => {
      this.#held = undefined;
      release();
    };
  }

  notices(room: string): string[] {
    return this.posted.flatMap((p) => (p.kind === "notice" && p.room === room ? [p.body] : []));
  }

  texts(room: string): string[] {
    return this.posted.flatMap((p) => (p.kind === "text" && p.room === room ? [p.body] : []));
  }

  events(): AsyncGenerator<MatrixEvent> {
    return this.#feed.stream();
  }

  async sendText(room: string, body: string): Promise<string | undefined> {
    await this.#held;
    if (this.refusesSends) return undefined;
    const id = this.#mint();
    this.posted.push({ kind: "text", room, id, body });
    return id;
  }

  async sendNotice(room: string, body: string): Promise<string | undefined> {
    await this.#held;
    if (this.refusesSends) return undefined;
    const id = this.#mint();
    this.posted.push({ kind: "notice", room, id, body });
    return id;
  }

  async editText(room: string, of: string, body: string): Promise<boolean> {
    await this.#held;
    if (this.refusesEdits) return false;
    this.posted.push({ kind: "edit", room, of, body });
    return true;
  }

  async redact(room: string, of: string, reason?: string): Promise<void> {
    await this.#held;
    if (!this.refusesSends) this.posted.push({ kind: "redaction", room, of, reason });
  }

  async setTyping(room: string, typing: boolean): Promise<void> {
    await this.#held;
    if (!this.refusesSends) this.posted.push({ kind: "typing", room, typing });
  }

  async sendImage(room: string, path: string, caption?: string): Promise<string | undefined> {
    await this.#held;
    if (this.refusesSends) return undefined;
    const id = this.#mint();
    this.posted.push({ kind: "image", room, id, path, caption });
    return id;
  }

  downloadMedia(url: string): Promise<MediaDownloadResult> {
    return Promise.resolve(this.media.get(url) ?? { ok: false, reason: "failed" });
  }

  #mint(): string {
    this.#minted += 1;
    return `$posted${this.#minted}`;
  }
}

export function textEvent(roomId: string, text: string, eventId = "$typed"): MatrixEvent {
  return { kind: "message", roomId, sender: HUMAN, eventId, text };
}

export function imageEvent(
  roomId: string,
  image: { readonly url: string; readonly body: string; readonly mimeType?: string; readonly eventId?: string },
): MatrixEvent {
  return {
    kind: "image",
    roomId,
    sender: HUMAN,
    eventId: image.eventId ?? "$pictured",
    url: image.url,
    body: image.body,
    mimeType: image.mimeType,
  };
}

export function editEvent(roomId: string, targetEventId: string, newText: string): MatrixEvent {
  return { kind: "edit", roomId, sender: HUMAN, targetEventId, newText };
}

export function redactionEvent(roomId: string, redacts: string): MatrixEvent {
  return { kind: "redaction", roomId, sender: HUMAN, redacts };
}

export function reactionEvent(roomId: string, targetEventId: string, key: string): MatrixEvent {
  return { kind: "reaction", roomId, sender: HUMAN, targetEventId, key };
}

export class FakeSession implements LocalPeer {
  readonly session: SessionMeta;
  readonly characters: readonly CharacterInfo[] = [];
  readonly history = undefined;
  readonly received: ClientMessage[] = [];
  readonly #feed = new Feed<ServerMessage>();
  #detached = false;

  constructor(readonly character: string, id: number) {
    this.session = {
      clientId: id,
      sessionId: id,
      clientType: "bridge",
      clientName: `shore-matrix/${character}`,
      capabilities: [],
      selectedCharacter: character,
      selectedThread: null,
    };
  }

  get detached(): boolean {
    return this.#detached;
  }

  say(frame: ServerMessage): Promise<void> {
    return this.#feed.push(frame);
  }

  send(msg: ClientMessage): Promise<void> {
    if (this.#detached) return Promise.reject(new Error("Local peer is detached"));
    this.received.push(msg);
    return Promise.resolve();
  }

  events(): AsyncGenerator<ServerMessage, void> {
    return this.#feed.stream();
  }

  detach(): Promise<void> {
    this.#detached = true;
    this.#feed.end(true);
    return Promise.resolve();
  }
}

export class FakeDaemon {
  readonly sessions: FakeSession[] = [];
  readonly unreachable = new Set<string>();
  characters: string[];

  constructor(characters: readonly string[]) {
    this.characters = [...characters];
  }

  readonly attach = (character: string): Promise<LocalPeer> => {
    if (this.unreachable.has(character)) return Promise.reject(new Error(`${character} is not answering`));
    const session = new FakeSession(character, this.sessions.length + 1);
    this.sessions.push(session);
    return Promise.resolve(session);
  };

  readonly roster = (): Promise<readonly string[]> => Promise.resolve([...this.characters]);

  session(character: string): FakeSession {
    const live = this.sessions.filter((s) => s.character === character && !s.detached).at(-1);
    if (live === undefined) throw new Error(`no live session for ${character}`);
    return live;
  }
}

export interface Warning {
  readonly message: string;
  readonly fields: Record<string, unknown> | undefined;
}

export interface BridgeSetup {
  readonly characters?: readonly string[];
  readonly bound?: readonly (readonly [roomId: string, character: string])[];
  readonly mirrorAll?: boolean;
  readonly initialRoomId?: string;
  readonly rooms?: RoomBindings;
  readonly events?: EventMap;
  readonly prefs?: ViewPrefs;
}

export interface RunningBridge {
  readonly bridge: Bridge;
  readonly bot: FakeMatrixBot;
  readonly daemon: FakeDaemon;
  readonly rooms: RoomBindings;
  readonly events: EventMap;
  readonly prefs: ViewPrefs;
  readonly warnings: Warning[];
  readonly done: Promise<void>;
  readonly failures: () => Warning[];
  readonly stop: () => Promise<void>;
}

const running: RunningBridge[] = [];

export async function stopStartedBridges(): Promise<void> {
  for (const bridge of running.splice(0)) await bridge.stop();
}

export async function startBridge(setup: BridgeSetup = {}): Promise<RunningBridge> {
  const bot = new FakeMatrixBot();
  const daemon = new FakeDaemon(setup.characters ?? ["ada", "bee"]);
  const rooms = setup.rooms ?? new RoomBindings();
  for (const [roomId, character] of setup.bound ?? []) rooms.bind(roomId, character);
  const events = setup.events ?? new EventMap();
  const prefs = setup.prefs ?? new ViewPrefs();
  const warnings: Warning[] = [];
  const bridge = new Bridge({
    bot,
    attach: daemon.attach,
    roster: daemon.roster,
    rooms,
    events,
    prefs,
    mirrorAll: setup.mirrorAll ?? true,
    ...(setup.initialRoomId === undefined ? {} : { initialRoomId: setup.initialRoomId }),
    log: {
      warn: (message, fields) => {
        warnings.push({ message, fields });
      },
    },
  });
  const done = bridge.run();
  const started: RunningBridge = {
    bridge,
    bot,
    daemon,
    rooms,
    events,
    prefs,
    warnings,
    done,
    failures: () => warnings.filter((w) => w.message.endsWith("handler failed")),
    stop: async () => {
      bot.stop();
      await done;
    },
  };
  running.push(started);
  await Promise.race([bot.listening, done]);
  return started;
}

export function reply(overrides: Partial<NewMessage> = {}): ServerMessage {
  return {
    type: "new_message",
    revision: 2,
    character: "ada",
    msg_id: "m_reply",
    role: "assistant",
    content: "the reply",
    images: [],
    content_blocks: [],
    timestamp: "2026-08-08T00:00:00Z",
    origin: "assistant_reply",
    ...overrides,
  };
}

export function prompt(content: string, msgId: string): ServerMessage {
  return reply({ role: "user", msg_id: msgId, content, origin: "user_input" });
}
