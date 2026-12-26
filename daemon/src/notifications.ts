import { shoreLog } from "./log.ts";

import type { NotificationEvent, NotificationVia, NotificationsConfig } from "./config/app.ts";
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

type Delivery = Exclude<NotificationVia, "off">;

export interface BrowserPushes {
  push(title: string, body: string, about?: ThreadPlace): Promise<void>;
}

export type SuppressPush = (character: string, thread: string | undefined, event: NotificationEvent, totalMs?: number) => boolean;

export type NotificationSettings = (character: string) => NotificationsConfig;

export class NotificationService {
  readonly #settings: NotificationSettings;
  readonly #sink: NotificationSink;
  readonly #pushes: BrowserPushes | undefined;
  readonly #suppressPush: SuppressPush | undefined;

  constructor(settings: NotificationSettings, sink: NotificationSink = realSink, pushes?: BrowserPushes, suppressPush?: SuppressPush) {
    this.#settings = settings;
    this.#sink = sink;
    this.#pushes = pushes;
    this.#suppressPush = suppressPush;
  }

  notify(character: string, event: NotificationEvent, title: string, body: string, picturePath?: string, thread?: string, totalMs?: number): void {
    const config = this.#settings(character);
    if (!config.events.includes(event)) return;
    const via = config.via;
    const summary = truncateSummary(body, SUMMARY_MAX_BYTES);
    if (via !== "off") {
      void this.#dispatch(config, via, title, summary, picturePath).catch((e: unknown) => {
        shoreLog.warn(`shore: notification dispatch failed: ${String(e)}`);
      });
    }
    if (this.#suppressPush?.(character, thread, event, totalMs) !== true) {
      this.#pushes?.push(title, summary, thread === undefined ? undefined : { character, thread }).catch((e: unknown) => {
        shoreLog.warn(`shore: browser pushes failed: ${String(e)}`);
      });
    }
  }

  notifyMessageComplete(character: string, title: string, body: string, totalMs: number, picturePath?: string, thread?: string): void {
    if (!this.meetsGenerationThreshold(character, totalMs)) return;
    this.notify(character, "message_complete", title, body, picturePath, thread, totalMs);
  }

  meetsGenerationThreshold(character: string, totalMs: number): boolean {
    const thresholdMs = this.#settings(character).min_generation_duration.asMillisExact();
    return thresholdMs === 0n || BigInt(totalMs) >= thresholdMs;
  }

  async #dispatch(config: NotificationsConfig, via: Delivery, title: string, body: string, picturePath: string | undefined): Promise<void> {
    switch (via) {
      case "notify_send":
        return this.#sink.notifySend(title, body, picturePath);
      case "command":
        return this.#sink.command(config.command, title, body);
    }
  }
}
