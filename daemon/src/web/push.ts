import type { webcrypto } from "node:crypto";
import { join } from "node:path";

import { shoreLog } from "../log.ts";
import { readDocument, writeDocument } from "../storage/documents.ts";
import { threadPath, type ThreadPlace } from "../util/thread_address.ts";

export interface PushKeys { readonly p256dh: string; readonly auth: string }
export interface PushTarget { readonly endpoint: string; readonly keys: PushKeys }
export interface SavedPushTarget extends PushTarget { readonly owner: string; readonly origin: string }
export interface ServerKey { readonly publicKey: string; readonly privateKey: CryptoKey }

const RECORD_SIZE = 4096;
const TTL_SECONDS = 86_400;
const SEND_TIMEOUT_MS = 10_000;
const TOKEN_HOURS = 12;
const CONTACT = "https://github.com/mythofmeat/shore";
const KEY_FILE = "web_push_key.json";
const DECLARATIVE = 8030;
const encoder = new TextEncoder();

const base64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");
const bytesOf = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(text, "base64url"));

function joined(...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

async function hkdf(salt: Uint8Array<ArrayBuffer>, secret: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, length: number): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

export function validPushKeys(keys: PushKeys): boolean {
  const point = bytesOf(keys.p256dh);
  return /^[A-Za-z0-9_-]+$/.test(keys.p256dh) && /^[A-Za-z0-9_-]+$/.test(keys.auth) && point.length === 65 && point[0] === 4 && bytesOf(keys.auth).length === 16;
}

export async function encryptPush(
  plaintext: Uint8Array,
  keys: PushKeys,
  sender?: CryptoKeyPair,
  salt: Uint8Array<ArrayBuffer> = crypto.getRandomValues(new Uint8Array(16)),
): Promise<Uint8Array<ArrayBuffer>> {
  const receiver = bytesOf(keys.p256dh);
  const pair = sender ?? await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const own = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const theirs = await crypto.subtle.importKey("raw", receiver, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: theirs }, pair.privateKey, 256));
  const ikm = await hkdf(bytesOf(keys.auth), shared, joined(encoder.encode("WebPush: info\0"), receiver, own), 32);
  const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, joined(plaintext, new Uint8Array([2]))));
  const header = new Uint8Array(21);
  header.set(salt);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = own.length;
  return joined(header, own, sealed);
}

export async function vapidAuthorization(endpoint: string, key: ServerKey, now = Date.now()): Promise<string> {
  const part = (value: object): string => base64url(encoder.encode(JSON.stringify(value)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + TOKEN_HOURS * 3600, sub: CONTACT })}`;
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, encoder.encode(unsigned)));
  return `vapid t=${unsigned}.${base64url(signature)}, k=${key.publicKey}`;
}

interface StoredKey { readonly jwk: webcrypto.JsonWebKey }

async function serverKeyFrom(jwk: webcrypto.JsonWebKey): Promise<ServerKey> {
  const privateKey = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  return { privateKey, publicKey: base64url(joined(new Uint8Array([4]), bytesOf(jwk.x ?? ""), bytesOf(jwk.y ?? ""))) };
}

export async function loadServerKey(data: string): Promise<ServerKey> {
  const path = join(data, KEY_FILE);
  const saved = readDocument(path);
  if (saved !== undefined) return await serverKeyFrom((JSON.parse(saved) as StoredKey).jwk);
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  writeDocument(path, JSON.stringify({ jwk } satisfies StoredKey));
  return await serverKeyFrom(jwk);
}

export interface PushTargets {
  pushTargets(): SavedPushTarget[];
  savePushTarget(target: SavedPushTarget): void;
  forgetPushTarget(endpoint: string, owner?: string): void;
}

export function usablePushTarget(target: PushTarget): boolean {
  let url: URL;
  try { url = new URL(target.endpoint); } catch { return false; }
  return url.protocol === "https:" && validPushKeys(target.keys);
}

type LookedAt = (owner: string) => Promise<boolean>;
type PushFetch = (input: string, init: RequestInit) => Promise<Response>;

export class WebPusher {
  readonly #data: string;
  readonly #targets: PushTargets;
  readonly #lookedAt: LookedAt;
  readonly #fetch: PushFetch;
  #key: Promise<ServerKey> | undefined;

  constructor(data: string, targets: PushTargets, lookedAt: LookedAt, fetcher: PushFetch = async (input, init) => await fetch(input, init)) {
    this.#data = data;
    this.#targets = targets;
    this.#lookedAt = lookedAt;
    this.#fetch = fetcher;
  }

  async publicKey(): Promise<string> {
    return (await this.#serverKey()).publicKey;
  }

  remember(target: SavedPushTarget): void {
    this.#targets.savePushTarget(target);
  }

  forget(endpoint: string, owner: string): void {
    this.#targets.forgetPushTarget(endpoint, owner);
  }

  async push(title: string, body: string, about?: ThreadPlace): Promise<void> {
    const path = about === undefined ? "/workspace" : threadPath(about.character, about.thread);
    await Promise.all(this.#targets.pushTargets().map(async (target) => {
      if (await this.#lookedAt(target.owner)) return;
      const notification = { title, body, navigate: `${target.origin}${path}`, tag: path };
      await this.#send(target, encoder.encode(JSON.stringify({ web_push: DECLARATIVE, notification })));
    }));
  }

  async #serverKey(): Promise<ServerKey> {
    this.#key ??= loadServerKey(this.#data).catch((error: unknown) => {
      this.#key = undefined;
      throw error;
    });
    return await this.#key;
  }

  async #send(target: PushTarget, payload: Uint8Array): Promise<void> {
    const where = new URL(target.endpoint).origin;
    try {
      const key = await this.#serverKey();
      const response = await this.#fetch(target.endpoint, {
        method: "POST",
        headers: {
          authorization: await vapidAuthorization(target.endpoint, key),
          "content-encoding": "aes128gcm",
          "content-type": "application/octet-stream",
          ttl: String(TTL_SECONDS),
          urgency: "normal",
        },
        body: await encryptPush(payload, target.keys),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (response.status === 404 || response.status === 410) {
        this.#targets.forgetPushTarget(target.endpoint);
        shoreLog.info(`shore: ${where} says a browser's push subscription has ended, so it gets no more pushes`);
      } else if (!response.ok) {
        shoreLog.warn(`shore: ${where} turned a push away (${String(response.status)}): ${(await response.text()).slice(0, 200)}`);
      }
    } catch (error) {
      shoreLog.warn(`shore: could not push to ${where}: ${String(error)}`);
    }
  }
}
