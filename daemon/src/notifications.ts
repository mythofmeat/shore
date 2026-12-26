import { shoreLog } from "./log.ts";

import type { NotificationEvent, NotificationsConfig } from "./config/app.ts";
import type { ThreadPlace } from "./util/thread_address.ts";

export type { NotificationEvent };

const ENCODER = new TextEncoder();

export function truncateSummary(s: string, max: number): string {
  const bytes = ENCODER.encode(s);
  if (bytes.length <= max) return s;
  return `${new TextDecoder().decode(bytes.subarray(0, max), { stream: true })}…`;
}

const PLACEHOLDER = /\{(title|body)\}/g;

export function expandArgv(argv: readonly string[], title: string, body: string): string[] {
  const fill = (arg: string) =>
    arg.replaceAll(PLACEHOLDER, (_, name) => (name === "title" ? title : body));
  return argv.map((arg, i) => (i === 0 ? arg : fill(arg)));
}

const SUMMARY_MAX_BYTES = 200;

export interface NotificationSink {
  notifySend(title: string, body: string, picturePath?: string): Promise<void>;
  command(argv: readonly string[], title: string, body: string): Promise<void>;
}

export const realSink: NotificationSink = {
  async notifySend(title, body, picturePath) {
    const proc = Bun.spawn(["notify-send", "--app-name=shore", ...(picturePath === undefined ? [] : [`--icon=${picturePath}`]), title, body], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    await proc.exited;
  },

  async command(argv, title, body) {
    const exe = argv[0];
    if (exe === undefined) throw new Error("notification command is not configured");
    const proc = Bun.spawn(expandArgv(argv, title, body), {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    const code = await proc.exited;
    if (code !== 0) throw new Error(`notification command ${exe} exited ${code}`);
  },
};

export interface Notice {
  readonly title: string;
  readonly body: string;
  readonly about?: ThreadPlace | undefined;
  readonly unread?: boolean | undefined;
  readonly picture?: string | undefined;
}

export interface ThreadNews extends ThreadPlace {
  readonly body: string;
  readonly picture?: string | undefined;
}

export interface Browsers {
  inFront(place: ThreadPlace): Promise<boolean>;
  show(notice: Notice): Promise<void>;
}

export interface NotifiedThreads {
  name(place: ThreadPlace): string;
  latest(place: ThreadPlace): number;
  unreadSince(place: ThreadPlace, at: number): boolean;
}

export type NotificationSettings = (character: string) => NotificationsConfig;

export interface NotificationParts {
  readonly settings: NotificationSettings;
  readonly threads: NotifiedThreads;
  readonly sink?: NotificationSink | undefined;
  readonly browsers?: Browsers | undefined;
}

const UNREAD_MS = 5_000;
const IN_FRONT_MS = 60_000;

export class NotificationService {
  readonly #settings: NotificationSettings;
  readonly #threads: NotifiedThreads;
  readonly #sink: NotificationSink;
  readonly #browsers: Browsers | undefined;
  readonly #waits = new Map<ReturnType<typeof setTimeout>, () => void>();
  readonly #running = new Set<Promise<void>>();
  #settling = false;

  constructor({ settings, threads, sink = realSink, browsers }: NotificationParts) {
    this.#settings = settings;
    this.#threads = threads;
    this.#sink = sink;
    this.#browsers = browsers;
  }

  notify(character: string, event: NotificationEvent, title: string, body: string): void {
    const config = this.#wanted(character, [event]);
    if (config !== undefined) this.#deliver(config, { title, body });
  }

  notifyOf(event: NotificationEvent, news: ThreadNews): void {
    const config = this.#wanted(news.character, [event]);
    if (config !== undefined) this.#deliver(config, this.#noticeOf(news));
  }

  notifyUnread(events: readonly NotificationEvent[], news: ThreadNews): void {
    const config = this.#wanted(news.character, events);
    if (config === undefined) return;
    this.#track("could not tell whether to notify", async () => {
      if (await this.#staysUnread(news)) this.#deliver(config, { ...this.#noticeOf(news), unread: true });
    });
  }

  async settle(): Promise<void> {
    this.#settling = true;
    for (const [timer, end] of this.#waits) {
      clearTimeout(timer);
      end();
    }
    while (this.#running.size > 0) await Promise.all(this.#running);
  }

  close(): void {
    for (const timer of this.#waits.keys()) clearTimeout(timer);
  }

  #wanted(character: string, events: readonly NotificationEvent[]): NotificationsConfig | undefined {
    const config = this.#settings(character);
    const reachable = config.via !== "off" || this.#browsers !== undefined;
    return reachable && events.some((event) => config.events.includes(event)) ? config : undefined;
  }

  #noticeOf({ character, thread, body, picture }: ThreadNews): Notice {
    const about = { character, thread };
    return { title: `${this.#threads.name(about)} · ${character}`, body, about, picture };
  }

  async #staysUnread({ character, thread }: ThreadPlace): Promise<boolean> {
    const place = { character, thread };
    const at = this.#threads.latest(place);
    const unread = () => this.#threads.unreadSince(place, at);
    await this.#wait(UNREAD_MS);
    if (!unread()) return false;
    if (!this.#settling && await this.#browsers?.inFront(place) === true) await this.#wait(IN_FRONT_MS - UNREAD_MS);
    return unread();
  }

  async #wait(ms: number): Promise<void> {
    if (this.#settling) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.#waits.delete(timer);
        resolve();
      }, ms);
      this.#waits.set(timer, resolve);
    });
  }

  #deliver(config: NotificationsConfig, notice: Notice): void {
    const cut = { ...notice, title: truncateSummary(notice.title, SUMMARY_MAX_BYTES), body: truncateSummary(notice.body, SUMMARY_MAX_BYTES) };
    this.#track("notification dispatch failed", async () => { await this.#dispatch(config, cut); });
    this.#track("browser notifications failed", async () => { await this.#browsers?.show(cut); });
  }

  #track(failed: string, work: () => Promise<void>): void {
    const tracked = work()
      .catch((e: unknown) => { shoreLog.warn(`shore: ${failed}: ${String(e)}`); })
      .finally(() => { this.#running.delete(tracked); });
    this.#running.add(tracked);
  }

  async #dispatch({ via, command }: NotificationsConfig, { title, body, picture }: Notice): Promise<void> {
    switch (via) {
      case "off":
        return;
      case "notify_send":
        return await this.#sink.notifySend(title, body, picture);
      case "command":
        return await this.#sink.command(command, title, body);
    }
  }
}
