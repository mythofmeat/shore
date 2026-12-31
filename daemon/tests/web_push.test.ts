import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defaultWebConfig } from "../src/config/app.ts";
import { shoreLog } from "../src/log.ts";
import type { Notice } from "../src/notifications.ts";
import { Server } from "../src/swp/server.ts";
import { DEVICES_FILE } from "../src/web/devices.ts";
import { encryptPush, loadServerKey, usablePushTarget, vapidAuthorization, WebPusher, type PushTarget, type SavedPushTarget } from "../src/web/push.ts";
import { sessionDigest } from "../src/web/recovery.ts";
import { startWebServer } from "../src/web/server.ts";
import { browserConnection } from "./support/browser_connection.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const encoder = new TextEncoder();
const bytes = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(text, "base64url"));
const base64url = (data: ArrayBuffer | Uint8Array): string => Buffer.from(data instanceof Uint8Array ? data : new Uint8Array(data)).toString("base64url");

async function derive(salt: Uint8Array<ArrayBuffer>, secret: ArrayBuffer | Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, length: number): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

interface Browser { readonly target: (endpoint: string) => PushTarget; readonly read: (body: Uint8Array) => Promise<string> }

async function browser(): Promise<Browser> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const own = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    target: (endpoint) => ({ endpoint, keys: { p256dh: base64url(own), auth: base64url(auth) } }),
    read: async (body) => {
      const salt = body.slice(0, 16);
      expect(new DataView(body.buffer, body.byteOffset).getUint32(16)).toBe(4096);
      const length = body[20] ?? 0;
      const sender = body.slice(21, 21 + length);
      const senderKey = await crypto.subtle.importKey("raw", sender, { name: "ECDH", namedCurve: "P-256" }, false, []);
      const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: senderKey }, pair.privateKey, 256);
      const info = new Uint8Array([...encoder.encode("WebPush: info\0"), ...own, ...sender]);
      const ikm = await derive(auth, shared, info, 32);
      const cek = await derive(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
      const nonce = await derive(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);
      const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
      const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, body.slice(21 + length)));
      expect(plain.at(-1), "the last record ends with the delimiter 2").toBe(2);
      return new TextDecoder().decode(plain.subarray(0, -1));
    },
  };
}

function dataFolder(): string {
  return testTmp(`web-push-${crypto.randomUUID()}`);
}

async function claims(authorization: string, endpoint: string, publicKey: string): Promise<Record<string, unknown>> {
  const match = /^vapid t=([^,]+), k=([A-Za-z0-9_-]+)$/.exec(authorization);
  expect(match?.[2]).toBe(publicKey);
  const [header = "", payload = "", signature = ""] = (match?.[1] ?? "").split(".");
  expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ typ: "JWT", alg: "ES256" });
  const verifier = await crypto.subtle.importKey("raw", bytes(publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  expect(bytes(signature)).toHaveLength(64);
  expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, verifier, bytes(signature), encoder.encode(`${header}.${payload}`))).toBe(true);
  const said = JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<string, unknown>;
  expect(said.aud).toBe(new URL(endpoint).origin);
  return said;
}

test("a push is encrypted exactly as RFC 8291's worked example has it", async () => {
  const sender = bytes("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
  const jwk = { kty: "EC", crv: "P-256", d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", x: base64url(sender.subarray(1, 33)), y: base64url(sender.subarray(33)) };
  const pair = {
    privateKey: await crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]),
    publicKey: await crypto.subtle.importKey("raw", sender, { name: "ECDH", namedCurve: "P-256" }, true, []),
  };
  const keys = { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" };

  const body = await encryptPush(encoder.encode("When I grow up, I want to be a watermelon"), keys, pair, bytes("DGv6ra1nlYgDCS1FRnbzlw"));

  expect(base64url(body)).toBe("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});

test("each push has a fresh sender key and salt, and only the browser it is for can read it", async () => {
  const reader = await browser();
  const target = reader.target("https://push.example/a");
  const first = await encryptPush(encoder.encode("hello"), target.keys);
  const second = await encryptPush(encoder.encode("hello"), target.keys);

  expect([await reader.read(first), await reader.read(second)]).toEqual(["hello", "hello"]);
  expect(base64url(first.subarray(0, 86))).not.toBe(base64url(second.subarray(0, 86)));
  expect(await (await browser()).read(first).then(() => "read", () => "refused")).toBe("refused");
});

test("the daemon's push key is made once, kept privately in its data folder, and signs a token for the push service that lasts twelve hours", async () => {
  const data = dataFolder();
  await mkdir(data, { recursive: true });
  const key = await loadServerKey(data);
  const again = await loadServerKey(data);

  expect(again.publicKey).toBe(key.publicKey);
  expect(bytes(key.publicKey)).toHaveLength(65);
  expect(again.privateKey.extractable, "the signing key, once loaded, can't be exported again").toBe(false);
  expect(statSync(join(data, "web_push_key.json")).mode & 0o777).toBe(0o600);
  const endpoint = "https://fcm.googleapis.com/fcm/send/abc";
  const now = Date.UTC(2026, 11, 5, 12);
  const said = await claims(await vapidAuthorization(endpoint, again, now), endpoint, key.publicKey);
  expect(said).toEqual({ aud: "https://fcm.googleapis.com", exp: now / 1000 + 12 * 3600, sub: "https://github.com/mythofmeat/shore" });
});

test("only an https endpoint with a P-256 key and a 16-byte secret is a subscription the daemon will push to", async () => {
  const good = (await browser()).target("https://push.example/a");
  const cases: [PushTarget, boolean][] = [
    [good, true],
    [{ ...good, endpoint: "http://push.example/a" }, false],
    [{ ...good, endpoint: "not a url" }, false],
    [{ ...good, keys: { ...good.keys, p256dh: good.keys.p256dh.slice(4) } }, false],
    [{ ...good, keys: { ...good.keys, p256dh: `A${good.keys.p256dh.slice(1)}` } }, false],
    [{ ...good, keys: { ...good.keys, auth: base64url(new Uint8Array(15)) } }, false],
    [{ ...good, keys: { ...good.keys, auth: `${good.keys.auth.slice(0, -1)}+` } }, false],
  ];
  expect(cases.map(([target]) => usablePushTarget(target))).toEqual(cases.map(([, usable]) => usable));
});

function pushService(statuses: number[]) {
  const received: { method: string; headers: Headers; body: Uint8Array; path: string }[] = [];
  const service = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: async (request) => {
      received.push({ method: request.method, headers: request.headers, body: new Uint8Array(await request.arrayBuffer()), path: new URL(request.url).pathname });
      return new Response("why", { status: statuses.shift() ?? 201 });
    },
  });
  cleanups.push(async () => { await service.stop(true); });
  return { received, url: (path: string) => `http://127.0.0.1:${String(service.port)}${path}` };
}

function logged(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const info = spyOn(shoreLog, "info").mockImplementation((...args: unknown[]) => { lines.push(`info: ${String(args[0])}`); });
  const warn = spyOn(shoreLog, "warn").mockImplementation((...args: unknown[]) => { lines.push(`warn: ${String(args[0])}`); });
  return { lines, restore: () => { info.mockRestore(); warn.mockRestore(); } };
}

function pusherFor(data: string, targets: SavedPushTarget[], forgotten: string[] = []): WebPusher {
  return new WebPusher(data, { pushTargets: () => targets, savePushTarget: () => {}, forgetPushTarget: (endpoint) => { forgotten.push(endpoint); } });
}

const about = (path: string) => ({ title: "Roof · ada", body: "Good morning", path, tag: path });

const saved = (target: PushTarget, owner = "laptop", origin = "https://shore.example"): SavedPushTarget => ({ ...target, owner, origin });

test("a push goes to every subscription as one encrypted, signed request; one the service says is gone or has ended is forgotten, and one it turns away is kept", async () => {
  const data = dataFolder();
  await mkdir(data, { recursive: true });
  const service = pushService([201, 404, 410, 500]);
  const readers = await Promise.all([browser(), browser(), browser(), browser()]);
  const targets = readers.map((reader, i) => saved(reader.target(service.url(`/push/${String(i)}`))));
  const forgotten: string[] = [];
  const pusher = pusherFor(data, targets, forgotten);
  const log = logged();
  try {
    await pusher.push(about("/workspace/ada/roof"));
  } finally { log.restore(); }

  expect(service.received.map((request) => request.path).sort()).toEqual(["/push/0", "/push/1", "/push/2", "/push/3"]);
  const publicKey = await pusher.publicKey();
  for (const request of service.received) {
    const reader = readers[Number(request.path.at(-1))];
    expect(request.method).toBe("POST");
    expect([request.headers.get("content-encoding"), request.headers.get("content-type"), request.headers.get("ttl"), request.headers.get("urgency")]).toEqual(["aes128gcm", "application/octet-stream", "86400", "normal"]);
    await claims(request.headers.get("authorization") ?? "", service.url("/"), publicKey);
    expect(JSON.parse(await reader?.read(request.body) ?? "")).toEqual({ web_push: 8030, notification: { title: "Roof · ada", body: "Good morning", navigate: "https://shore.example/workspace/ada/roof", tag: "/workspace/ada/roof" } });
  }
  const origin = new URL(service.url("/")).origin;
  expect(forgotten.sort(), "the service answered the second and third requests it got with 404 and 410").toEqual([service.received[1]?.path, service.received[2]?.path].map((path) => service.url(path ?? "")).sort());
  expect(log.lines.sort()).toEqual([
    `info: shore: ${origin} says a browser's push subscription has ended, so it gets no more pushes`,
    `info: shore: ${origin} says a browser's push subscription has ended, so it gets no more pushes`,
    `warn: shore: ${origin} turned a push away (500): why`,
  ]);
});

test("a push service that can't be reached is logged and the other subscriptions still get theirs", async () => {
  const data = dataFolder();
  await mkdir(data, { recursive: true });
  const service = pushService([]);
  const reader = await browser();
  const pusher = pusherFor(data, [saved(reader.target("http://127.0.0.1:9/gone")), saved(reader.target(service.url("/ok")))]);
  const log = logged();
  try { await pusher.push(about("/workspace/ada/roof")); } finally { log.restore(); }
  expect(service.received.map((request) => request.path)).toEqual(["/ok"]);
  expect(log.lines).toHaveLength(1);
  expect(log.lines[0]).toStartWith("warn: shore: could not push to http://127.0.0.1:9: ");
});

test("a push leads to what it is about at the address its browser has Shore open at", async () => {
  const data = dataFolder();
  await mkdir(data, { recursive: true });
  const service = pushService([]);
  const reader = await browser();
  const pusher = pusherFor(data, [saved(reader.target(service.url("/laptop")), "laptop", "http://localhost:7432"), saved(reader.target(service.url("/phone")), "phone", "https://shore.example")]);
  const path = "/workspace/a%20b/roof%2F2";
  await pusher.push({ title: "Roof · a b", body: "The beans are up", path, tag: "Roof · a b" });

  const sent = await Promise.all(service.received.map(async (request) => [request.path, (JSON.parse(await reader.read(request.body)) as { notification: unknown }).notification]));
  expect(Object.fromEntries(sent)).toEqual({
    "/laptop": { title: "Roof · a b", body: "The beans are up", navigate: `http://localhost:7432${path}`, tag: "Roof · a b" },
    "/phone": { title: "Roof · a b", body: "The beans are up", navigate: `https://shore.example${path}`, tag: "Roof · a b" },
  });
});

test("a push key that can't be made fails that push with its reason, and the next push tries again", async () => {
  const data = dataFolder();
  mkdirSync(join(data, "web_push_key.json"), { recursive: true });
  const pusher = pusherFor(data, []);
  expect(await pusher.publicKey().then(() => "made", (error: unknown) => String(error))).toContain("EISDIR");
  rmSync(join(data, "web_push_key.json"), { recursive: true });
  expect(bytes(await pusher.publicKey())).toHaveLength(65);
});

const TOKEN = "web-push-test-token";

async function daemon(recovery = true) {
  const root = await mkdtemp(join(tmpdir(), "shore-web-push-"));
  const dataDir = join(root, "data");
  await mkdir(dataDir);
  writeFileSync(join(dataDir, DEVICES_FILE), JSON.stringify({ version: 1, devices: [{ id: "test-cli", kind: "cli", name: "Test CLI", created_at: 0, digest: sessionDigest(TOKEN) }] }));
  const swp = new Server({ handshake: { hello: async () => ({ characters: [{ name: "ada" }] }), history: async (selectedCharacter) => ({ messages: [], previousSegment: null, handover: null, config: {}, selectedCharacter, selectedThread: "main", revision: 0 }), select: async (character) => ({ character, thread: null }) } });
  const web = startWebServer({ server: swp, dataDir, config: { ...defaultWebConfig(), enabled: true, bind_addr: "127.0.0.1:0" }, ...(recovery ? { recovery: { dataDir, cacheDir: join(root, "cache") } } : {}) });
  web.activate();
  cleanups.push(async () => { await web.stop(); swp.stop(); });
  const post = async (path: string, cookie: string, body?: unknown): Promise<Response> => await fetch(`${web.origin}${path}`, {
    method: "POST", headers: { origin: web.origin, "content-type": "application/json", cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const login = async (): Promise<string> => {
    const { code } = await (await fetch(`${web.origin}/api/login-code`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } })).json() as { code: string };
    return (await post("/api/login", "", { code })).headers.get("set-cookie")?.split(";", 1)[0] ?? "";
  };
  const pushed = async (status = 201, notice?: Notice): Promise<{ to: string; body: Uint8Array }[]> => {
    const sent: { to: string; body: Uint8Array }[] = [];
    const real = globalThis.fetch;
    const fake = spyOn(globalThis, "fetch").mockImplementation((async (to: string, { body }: { body: Uint8Array }) => {
      sent.push({ to, body });
      return new Response(null, { status });
    }) as unknown as typeof fetch);
    try { await web.browsers.show(notice ?? { title: "Shore", body: "hi" }); } finally { fake.mockRestore(); }
    expect(globalThis.fetch).toBe(real);
    return sent;
  };
  const pushedTo = async (status?: number): Promise<string[]> => (await pushed(status)).map(({ to }) => to).sort();
  return { web, dataDir, post, login, pushed, pushedTo };
}

test("a signed-in browser gets the daemon's push key, the same each time, and one that isn't signed in is turned away", async () => {
  const shore = await daemon();
  expect((await shore.post("/api/push/key", "")).status).toBe(401);
  const cookie = await shore.login();
  const first = await shore.post("/api/push/key", cookie);
  const { public_key } = await first.json() as { public_key: string };
  expect(first.status).toBe(200);
  expect(bytes(public_key)[0]).toBe(4);
  expect(await (await shore.post("/api/push/key", cookie)).json()).toEqual({ public_key });
  expect(existsSync(join(shore.dataDir, "web_push_key.json"))).toBe(true);
});

test("a browser's subscription gets pushes until it unsubscribes or signs out, another browser can't unsubscribe it, and what isn't a push service's subscription is refused", async () => {
  const shore = await daemon();
  const [first, second] = [await shore.login(), await shore.login()];
  const [a, b] = [(await browser()).target("https://push.example/a"), (await browser()).target("https://push.example/b")];
  for (const refused of [{ ...a, endpoint: "http://push.example/a" }, { ...a, keys: { ...a.keys, auth: "short" } }, { ...a, extra: true }, { endpoint: a.endpoint }]) {
    const response = await shore.post("/api/push/subscribe", first, refused);
    expect(response.status, JSON.stringify(refused)).toBe(400);
  }
  expect(await shore.pushedTo()).toEqual([]);

  expect((await shore.post("/api/push/subscribe", first, a)).status).toBe(204);
  expect((await shore.post("/api/push/subscribe", first, a)).status).toBe(204);
  expect((await shore.post("/api/push/subscribe", second, b)).status).toBe(204);
  expect(await shore.pushedTo()).toEqual([a.endpoint, b.endpoint]);

  expect((await shore.post("/api/push/unsubscribe", second, { endpoint: a.endpoint })).status).toBe(204);
  expect(await shore.pushedTo()).toEqual([a.endpoint, b.endpoint]);
  expect((await shore.post("/api/push/unsubscribe", first, { endpoint: a.endpoint })).status).toBe(204);
  expect(await shore.pushedTo()).toEqual([b.endpoint]);

  expect((await shore.post("/api/logout", second)).status).toBe(204);
  expect(await shore.pushedTo()).toEqual([]);
  expect((await shore.post("/api/push/nothing", first, {})).status).toBe(404);
});

test("a page says whether a thread is in front in it, and what the daemon shows goes to the connected pages and the subscribed browsers alike, with where it leads and what takes its place", async () => {
  const shore = await daemon();
  const phone = await browser();
  const shown: unknown[] = [];
  const page = browserConnection(shore.web.origin, { inFront: (character, thread) => character === "ada" && thread === "roof", notified: (notification) => { shown.push(notification); } });
  cleanups.push(() => { page.client.stop(); });
  const { code } = await (await shore.post("/api/login-code", await shore.login())).json() as { code: string };
  await page.client.signIn({ code });
  await until(() => page.client.status === "ready", "the page to connect");
  await shore.post("/api/push/subscribe", await shore.login(), phone.target("https://push.example/phone"));
  const roof = { character: "ada", thread: "roof" };
  expect([await shore.web.browsers.inFront(roof), await shore.web.browsers.inFront({ ...roof, thread: "garden" })]).toEqual([true, false]);

  const path = "/workspace/ada/roof";
  const cases: [Notice, { path: string; tag: string; picture?: string }][] = [
    [{ title: "Roof · ada", body: "it leaks", about: roof, unread: true, picture: "/data/ada/pictures/sent/leak.png" }, { path, tag: path, picture: "/api/pictures/leak.png" }],
    [{ title: "Roof · ada", body: "Response failed: no internet", about: roof }, { path, tag: "Roof · ada" }],
    [{ title: "Shore usage warning", body: "90% used" }, { path: "/workspace", tag: "Shore usage warning" }],
  ];
  for (const [notice, { path: leadsTo, tag, ...picture }] of cases) {
    const { title, body } = notice;
    const sent = await shore.pushed(201, notice);
    expect(sent.map(({ to }) => to)).toEqual(["https://push.example/phone"]);
    expect(JSON.parse(await phone.read(sent[0]?.body ?? new Uint8Array()))).toEqual({ web_push: 8030, notification: { title, body, navigate: `${shore.web.origin}${leadsTo}`, tag } });
    await until(() => shown.length > 0, "the page to be given the notification");
    expect(shown.splice(0)).toEqual([{ type: "notification", title, body, path: leadsTo, tag, ...picture }]);
  }
});

test("a subscription its push service says has ended is dropped from the daemon's store", async () => {
  const shore = await daemon();
  const cookie = await shore.login();
  const target = (await browser()).target("https://push.example/ended");
  expect((await shore.post("/api/push/subscribe", cookie, target)).status).toBe(204);
  const log = logged();
  try {
    expect(await shore.pushedTo(410)).toEqual([target.endpoint]);
  } finally { log.restore(); }
  expect(await shore.pushedTo()).toEqual([]);
});

test("push requests that are too big, aren't JSON or name no endpoint are refused, and a key that can't be made is a 503", async () => {
  const shore = await daemon();
  const cookie = await shore.login();
  const raw = async (path: string, body: string): Promise<[number, string]> => {
    const response = await fetch(`${shore.web.origin}${path}`, { method: "POST", headers: { origin: shore.web.origin, "content-type": "application/json", cookie }, body });
    return [response.status, (await response.json() as { message: string }).message];
  };
  expect((await raw("/api/push/subscribe", "x".repeat(5000)))[0]).toBe(413);
  expect(await raw("/api/push/subscribe", "{not json")).toEqual([400, "Invalid push request"]);
  expect(await raw("/api/push/unsubscribe", JSON.stringify({ endpoint: 5 }))).toEqual([400, "Give the subscription’s endpoint"]);
  mkdirSync(join(shore.dataDir, "web_push_key.json"));
  expect(await raw("/api/push/key", "")).toEqual([503, "The daemon couldn’t make its push key"]);
});

test("a daemon with nowhere to keep subscriptions says it can't send pushes", async () => {
  const shore = await daemon(false);
  const cookie = await shore.login();
  expect(await shore.pushedTo()).toEqual([]);
  const response = await shore.post("/api/push/key", cookie);
  expect([response.status, (await response.json() as { message: string }).message]).toEqual([503, "This daemon can’t send pushes"]);
});
