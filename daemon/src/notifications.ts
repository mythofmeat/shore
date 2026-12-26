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

export interface NtfyDelivery {
  url: string;
  topic: string;
  token: string;
}

export function ntfyUrl(config: NtfyDelivery): string {
  return `${config.url.replace(/\/+$/, "")}/${config.topic}`;
}

const HTTP_TIMEOUT_MS = 10_000;

const SUMMARY_MAX_BYTES = 200;

export interface NotificationPicture {
  path: string;
  name: string;
}

export interface NotificationSink {
  notifySend(title: string, body: string, picture?: NotificationPicture): Promise<void>;
  ntfy(config: NtfyDelivery, title: string, body: string, picture?: NotificationPicture): Promise<void>;
  command(argv: readonly string[], title: string, body: string): Promise<void>;
}

export function headerText(text: string): string {
  return /^[\x20-\x7E]*$/.test(text) ? text : `=?UTF-8?B?${Buffer.from(text).toString("base64")}?=`;
}

async function ntfyAttachment(config: NtfyDelivery, headers: Record<string, string>, body: string, picture: NotificationPicture): Promise<boolean> {
  try {
    const resp = await fetch(ntfyUrl(config), {
      method: "PUT",
      headers: { ...headers, Message: headerText(body), Filename: headerText(picture.name) },
      body: Bun.file(picture.path),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (resp.ok) return true;
    shoreLog.warn(`shore: ntfy refused the picture (${String(resp.status)}); sending the notification without it`);
  } catch (e) {
    shoreLog.warn(`shore: ntfy could not take the picture; sending the notification without it: ${String(e)}`);
  }
  return false;
}

export const realSink: NotificationSink = {
  async notifySend(title, body, picture) {
    const proc = Bun.spawn(["notify-send", "--app-name=shore", ...(picture === undefined ? [] : [`--icon=${picture.path}`]), title, body], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    await proc.exited;
  },

  async ntfy(config, title, body, picture) {
    if (config.topic === "") throw new Error("ntfy topic is not configured");
    const headers: Record<string, string> = { Title: headerText(title) };
    if (config.token !== "") headers["Authorization"] = `Bearer ${config.token}`;
    if (picture !== undefined && await ntfyAttachment(config, headers, body, picture)) return;
    const resp = await fetch(ntfyUrl(config), {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (!resp.ok) throw new Error(`ntfy returned ${resp.status}`);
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

  notify(character: string, event: NotificationEvent, title: string, body: string, picture?: NotificationPicture, thread?: string, totalMs?: number): void {
    const config = this.#settings(character);
    if (!config.events.includes(event)) return;
    const via = config.via;
    const summary = truncateSummary(body, SUMMARY_MAX_BYTES);
    if (via !== "off") {
      void this.#dispatch(config, via, title, summary, picture).catch((e: unknown) => {
        shoreLog.warn(`shore: notification dispatch failed: ${String(e)}`);
      });
    }
    if (this.#suppressPush?.(character, thread, event, totalMs) !== true) {
      this.#pushes?.push(title, summary, thread === undefined ? undefined : { character, thread }).catch((e: unknown) => {
        shoreLog.warn(`shore: browser pushes failed: ${String(e)}`);
      });
    }
  }

  notifyMessageComplete(character: string, title: string, body: string, totalMs: number, picture?: NotificationPicture, thread?: string): void {
    if (!this.meetsGenerationThreshold(character, totalMs)) return;
    this.notify(character, "message_complete", title, body, picture, thread, totalMs);
  }

  meetsGenerationThreshold(character: string, totalMs: number): boolean {
    const thresholdMs = this.#settings(character).min_generation_duration.asMillisExact();
    return thresholdMs === 0n || BigInt(totalMs) >= thresholdMs;
  }

  async #dispatch(config: NotificationsConfig, via: Delivery, title: string, body: string, picture: NotificationPicture | undefined): Promise<void> {
    switch (via) {
      case "notify_send":
        return this.#sink.notifySend(title, body, picture);
      case "ntfy":
        return this.#sink.ntfy({
          url: config.url,
          topic: config.topic,
          token: config.token_env === undefined ? "" : process.env[config.token_env] ?? "",
        }, title, body, picture);
      case "command":
        return this.#sink.command(config.command, title, body);
    }
  }
}
