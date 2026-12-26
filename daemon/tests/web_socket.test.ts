import { afterEach, expect, jest, test } from "bun:test";
import { getEventListeners } from "node:events";
import type { ServerMessage } from "../src/protocol/server.ts";
import type { HandshakeProvider } from "../src/swp/handshake.ts";
import { Server, type LocalClientOptions, type LocalPeer, type ServerConfig } from "../src/swp/server.ts";
import type { RoutedMessage } from "../src/swp/session.ts";
import { WebSessions, type WebSession } from "../src/web/auth.ts";
import { RequestHistory } from "../src/web/requests.ts";
import { socketState, WebSocketPeers } from "../src/web/socket.ts";
import { encodeServerMessage } from "../src/swp/outbound.ts";
import { required } from "../src/util/required.ts";
import { Browser, BROWSER_HELLO, serverSide } from "./support/web_socket.ts";

const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  jest.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const HELLO_MS = 1_000;
const DRAIN_MS = 5_000;
const hello = BROWSER_HELLO;

class HoldingServer extends Server {
  readonly #released = Promise.withResolvers<void>();

  constructor(config: ServerConfig, readonly hold?: "send" | "detach") { super(config); }

  release(): void { this.#released.resolve(); }

  override async attachLocal(options: LocalClientOptions): Promise<LocalPeer> {
    const peer = await super.attachLocal(options);
    const held = async (work: Promise<void>, kind: "send" | "detach") => { await work; if (this.hold === kind) await this.#released.promise; };
    return { ...peer, send: (message, beforeDispatch) => held(peer.send(message, beforeDispatch), "send"), detach: () => held(peer.detach(), "detach") };
  }
}

async function turns(count: number): Promise<void> {
  for (let turn = 0; turn < count; turn += 1) await new Promise<void>((resolve) => { setImmediate(resolve); });
}

function fixture(options: { maxBytes?: number; provider?: HandshakeProvider; hold?: "send" | "detach" } = {}) {
  const server = new HoldingServer({
    handshake: options.provider ?? {
      hello: async () => ({ characters: [{ name: "ada" }] }),
      select: async (character) => ({ character, thread: null }),
      history: async (selected, thread) => ({ messages: [], previousSegment: null, handover: null, config: {}, selectedCharacter: selected, selectedThread: thread ?? "main", revision: 0 }),
    },
  }, options.hold);
  const routed: RoutedMessage[] = [];
  const routing = (async () => { for await (const route of server.routes()) routed.push(route); })();
  const sessions = new WebSessions("http://127.0.0.1:7430", 8, 60_000);
  const history = new RequestHistory();
  history.restore(sessions);
  const peers = new WebSocketPeers(server, options.maxBytes ?? 64 * 1024, HELLO_MS, DRAIN_MS, history);
  cleanups.push(async () => { server.release(); await peers.stop(); sessions.close(); server.stop(); await routing; });
  const socket = serverSide;
  const open = (auth: WebSession = required(sessions.create())): Browser => {
    const browser = new Browser(socketState(auth));
    peers.open(socket(browser));
    return browser;
  };
  const say = (browser: Browser, message: unknown) => { peers.message(socket(browser), typeof message === "string" ? message : JSON.stringify(message)); };
  const attached = async (browser: Browser = open()): Promise<Browser> => {
    say(browser, hello);
    await browser.until(() => browser.of("history").length > 0 || browser.closes.length > 0);
    return browser;
  };
  const sessionOf = (rid: string): number => {
    const route = routed.find((entry) => (entry.kind === "engine" || entry.kind === "command") && entry.meta.rid === rid);
    if (route === undefined || route.kind === "session_connected" || route.kind === "session_disconnected") throw new Error(`No request ${rid} reached the daemon`);
    return route.meta.session.sessionId;
  };
  const reached = async (browser: Browser, rid: string) => {
    for (let turn = 0; turn < 100 && !routed.some((entry) => (entry.kind === "engine" || entry.kind === "command") && entry.meta.rid === rid); turn += 1) await Promise.resolve();
    return sessionOf(rid);
  };
  return { server, routed, sessions, history, peers, open, say, attached, reached, close: (browser: Browser, code?: number, reason?: string) => { peers.close(socket(browser), code, reason); } };
}

test("a socket that says nothing is closed when its hello deadline passes, and not a moment before", () => {
  const f = fixture();
  const auth = required(f.sessions.create());
  jest.useFakeTimers();
  const browser = f.open(auth);
  jest.advanceTimersByTime(HELLO_MS - 1);
  expect(browser.closes).toEqual([]);
  jest.advanceTimersByTime(1);
  expect(browser.closes).toEqual(["1008 Handshake timed out"]);
});

test("a socket for a sign-in that has already ended is closed at once and given no hello deadline", () => {
  const f = fixture();
  const auth = required(f.sessions.create());
  f.sessions.revoke(auth);
  jest.useFakeTimers();
  const browser = f.open(auth);
  expect([browser.closes, jest.getTimerCount()]).toEqual([["4001 Sign in again"], 0]);
});

test("a socket the browser leaves is closed once, with the first reason, its hello deadline cleared and nothing sent to it after", () => {
  const f = fixture();
  const auth = required(f.sessions.create());
  jest.useFakeTimers();
  const browser = f.open(auth);
  f.close(browser);
  f.close(browser, 1001, "Daemon shutting down");
  expect([browser.closes, jest.getTimerCount()]).toEqual([["1000 Connection closed"], 0]);
  f.say(browser, hello);
  expect(browser.frames).toEqual([]);
});

test("a socket closed while it is still attaching is never attached and is sent nothing", async () => {
  const gate = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  const f = fixture({ provider: {
    hello: async () => { asked.resolve(); await gate.promise; return { characters: [{ name: "ada" }] }; },
    select: async (character) => ({ character, thread: null }),
    history: async (selected) => ({ messages: [], previousSegment: null, handover: null, config: {}, selectedCharacter: selected, selectedThread: "main", revision: 0 }),
  } });
  const browser = f.open();
  f.say(browser, hello);
  await asked.promise;
  f.close(browser);
  gate.resolve();
  const stopped = f.peers.stop().then(() => "stopped");
  const sent = browser.until(() => browser.frames.length > 0).then(() => "sent");
  expect(await Promise.race([stopped, sent])).toBe("stopped");
  expect([browser.frames, f.server.sessionRouter.sessions(), f.routed.filter((route) => route.kind === "session_connected")]).toEqual([[], [], []]);
});

test("a socket the browser can't keep up with waits for it, and is closed as slow when it doesn't catch up in time", async () => {
  const f = fixture();
  const auth = required(f.sessions.create());
  jest.useFakeTimers();
  const browser = f.open(auth);
  browser.accepts = () => -1;
  f.say(browser, hello);
  await browser.until(() => browser.frames.length > 0);
  jest.advanceTimersByTime(DRAIN_MS - 1);
  expect([browser.of("hello").length, browser.of("history").length, browser.closes]).toEqual([1, 0, []]);
  jest.advanceTimersByTime(1);
  expect(browser.closes).toEqual(["1013 Slow connection; reconnect to refresh history"]);
});

test("a socket that catches up carries on where it waited, with no slow deadline left over", async () => {
  const f = fixture();
  const auth = required(f.sessions.create());
  jest.useFakeTimers();
  const browser = f.open(auth);
  browser.accepts = () => -1;
  f.say(browser, hello);
  await browser.until(() => browser.frames.length > 0);
  browser.accepts = (text) => Buffer.byteLength(text);
  required(browser.data.drain)();
  await browser.until(() => browser.of("history").length > 0);
  jest.advanceTimersByTime(DRAIN_MS);
  expect([browser.closes, jest.getTimerCount()]).toEqual([[], 0]);
});

test("a socket closed while it waits for the browser to catch up stops waiting", async () => {
  const f = fixture();
  const browser = f.open();
  browser.accepts = () => -1;
  f.say(browser, hello);
  await browser.until(() => browser.frames.length > 0);
  f.close(browser);
  const stopped = await Promise.race([f.peers.stop().then(() => "stopped"), Promise.resolve().then(async () => { for (let turn = 0; turn < 1000; turn += 1) await Promise.resolve(); return "still waiting"; })]);
  expect(stopped).toBe("stopped");
});

function latestSession(f: ReturnType<typeof fixture>): number {
  return Math.max(...f.server.sessionRouter.sessions().map(([id]) => id));
}

test("a request that finishes after its socket has gone is told at once to an open socket of the same sign-in, and to no other", async () => {
  const f = fixture();
  const auth = required(f.sessions.create());
  const first = await f.attached(f.open(auth));
  const session = latestSession(f);
  const second = await f.attached(f.open(auth));
  const stranger = await f.attached();
  const waiting = f.open(auth);
  f.say(first, { type: "message", rid: "r1", text: "hello" });
  f.close(first);
  const finished = { type: "request_finished", rid: "r1", outcome: "completed" } as const;
  f.server.sessionRouter.reportRequest(session, finished);
  expect([second.of("request_finished"), stranger.of("request_finished"), waiting.frames]).toEqual([[finished], [], []]);
  await f.attached(waiting);
  const later = await f.attached(f.open(auth));
  await f.peers.stop();
  expect([waiting.of("request_finished"), later.of("request_finished")]).toEqual([[], []]);
});

test("a picture the browser was already sent for a tool run is not sent again in that run's report", async () => {
  const f = fixture();
  const browser = await f.attached();
  const session = latestSession(f);
  const deliver = (message: ServerMessage) => f.server.sessionRouter.sendToSession(session, message);
  const picture = (path: string, data?: string | null) => ({ path, ...(data === undefined ? {} : { data }) });
  const report = (rid: string, images?: ReturnType<typeof picture>[]): ServerMessage => ({
    type: "command_output", rid, name: "run_tool",
    data: { tool: "screenshot", character: "ada", kind: "builtin", enabled: true, input: {}, ok: true, rejected: false, duration_ms: 1, output: "", truncated: false, result_chars: 0, raw: null, calls: [], ...(images === undefined ? {} : { images }) },
  });
  for (const rid of ["r1", "r2", "r3"]) f.say(browser, { type: "command", rid, name: "run_tool", args: { tool: "screenshot" } });
  f.say(browser, { type: "command", rid: "r4", name: "status", args: {} });
  await deliver({ type: "send_image", rid: "r1", path: "/sent.png", data: "from-send" });
  await deliver({ type: "send_image", rid: "r1", path: "/null.png", data: null });
  await deliver({ type: "tool_result", rid: "r1", tool_id: "t1", tool_name: "screenshot", output: "", is_error: false, images: [picture("/result.png", "from-result"), picture("/sent.png", "late"), picture("/bare.png")] });
  await deliver({ type: "tool_result", rid: "r1", tool_id: "t2", tool_name: "screenshot", output: "", is_error: false });
  await deliver({ type: "send_image", rid: "elsewhere", path: "/other.png", data: "other" });
  await deliver(report("r1", [picture("/sent.png", "from-send"), picture("/result.png", "from-result"), picture("/null.png", null), picture("/bare.png", "own"), picture("/other.png", "other"), picture("/changed.png", "new")]));
  await deliver({ type: "request_finished", rid: "r1", outcome: "completed" });
  await deliver({ type: "send_image", rid: "r2", path: "/sent.png", data: "from-send" });
  await deliver(report("r2"));
  await deliver({ type: "command_output", rid: "r3", name: "run_tool", data: { mode: "tool_definition", tool: "screenshot", kind: "builtin", enabled: true, description: "d", input_schema: {} } });
  await deliver({ type: "command_output", rid: "r4", name: "status", data: { images: "not a tool run's" } });
  await browser.until(() => browser.of("command_output").length === 4 || browser.closes.length > 0);
  const reports = browser.of("command_output").map((frame) => [frame.rid, (frame.data as { images?: unknown }).images]);
  expect(reports).toStrictEqual([
    ["r1", [{ path: "/sent.png" }, { path: "/result.png" }, { path: "/null.png", data: null }, { path: "/bare.png", data: "own" }, { path: "/other.png", data: "other" }, { path: "/changed.png", data: "new" }]],
    ["r2", undefined],
    ["r3", undefined],
    ["r4", "not a tool run's"],
  ]);
  expect(browser.closes).toEqual([]);
});

test("a tool run report the daemon got wrong, for a request that has had pictures, closes the socket", async () => {
  const f = fixture();
  const browser = await f.attached();
  const session = latestSession(f);
  f.say(browser, { type: "command", rid: "r1", name: "run_tool", args: { tool: "screenshot" } });
  await f.server.sessionRouter.sendToSession(session, { type: "send_image", rid: "r1", path: "/sent.png", data: "from-send" });
  await f.server.sessionRouter.sendToSession(session, { type: "command_output", rid: "r1", name: "run_tool", data: { tool: "screenshot" } });
  expect(browser.closes).toEqual(["1011 Could not retain the request outcome"]);
});

test("a request keeps its room in the queue while it streams, gives it back when it finishes, and an outcome for no request of its changes nothing", async () => {
  const f = fixture({ maxBytes: 1024 });
  const browser = await f.attached();
  const session = latestSession(f);
  const sized = (rid: string) => { const base = JSON.stringify({ type: "command", rid, name: "status", args: { pad: "" } }); return base.replace('"pad":""', `"pad":"${"x".repeat(600 - base.length)}"`); };
  const taken = (rid: string) => f.routed.some((route) => route.kind === "command" && route.meta.rid === rid);
  f.say(browser, sized("r1"));
  await f.server.sessionRouter.sendToSession(session, { type: "stream_chunk", rid: "r1", text: "partial", content_type: "text" });
  await f.server.sessionRouter.sendToSession(session, { type: "request_finished", rid: "elsewhere", outcome: "completed" });
  f.say(browser, sized("r2"));
  expect(browser.of("error").map((frame) => [frame.rid, frame.message])).toEqual([["r2", "Too many pending requests; wait for a result"]]);
  await f.server.sessionRouter.sendToSession(session, { type: "request_finished", rid: "r1", outcome: "completed" });
  f.say(browser, sized("r3"));
  await browser.until(() => taken("r3") || browser.closes.length > 0);
  expect([taken("r1"), taken("r2"), taken("r3"), browser.closes]).toEqual([true, false, true, []]);
});

test("a frame that fills the socket's queue exactly is sent, one byte more closes it, and a frame the socket drops closes it too", async () => {
  const f = fixture({ maxBytes: 4096 });
  const chunk = { type: "stream_chunk", rid: "r", text: "abc", content_type: "text" } as const;
  const bytes = encodeServerMessage(chunk).bytes;
  const handed = async (browser: Browser) => {
    const before = browser.offered.length;
    await f.server.sessionRouter.sendToSession(latestSession(f), chunk);
    await browser.until(() => browser.offered.length > before || browser.closes.length > 0);
  };
  const fits = await f.attached();
  fits.buffered = 4096 - bytes;
  await handed(fits);
  const over = await f.attached();
  over.buffered = 4096 - bytes + 1;
  await handed(over);
  const dropped = await f.attached();
  dropped.accepts = () => 0;
  await handed(dropped);
  expect([fits.of("stream_chunk").length, fits.closes, over.of("stream_chunk").length, over.closes, dropped.closes]).toEqual([
    1, [], 0, ["1013 Outgoing limit reached; reconnect to refresh history"], ["1013 Delivery interrupted; reconnect to refresh history"],
  ]);
});

test("stopping tells every socket the daemon is shutting down, closes it, and stops following its requests", async () => {
  const f = fixture();
  const auth = required(f.sessions.create());
  const browser = await f.attached(f.open(auth));
  const session = latestSession(f);
  f.say(browser, { type: "message", rid: "r1", text: "hello" });
  await f.peers.stop();
  f.server.sessionRouter.reportRequest(session, { type: "request_finished", rid: "r1", outcome: "completed" });
  expect([browser.frames.at(-1), browser.closes, f.history.list(auth).requests.map((request) => request.phase)]).toEqual([{ type: "shutdown" }, ["1001 Daemon shutting down"], ["running"]]);
});

test("a socket takes its listener off its sign-in when it closes, and one whose sign-in ends is told to sign in again", () => {
  const f = fixture();
  const auth = required(f.sessions.create());
  const listening = () => getEventListeners(auth.signal, "abort").length;
  const before = listening();
  const left = f.open(auth);
  const kept = f.open(auth);
  expect(listening()).toBe(before + 2);
  f.close(left);
  expect(listening()).toBe(before + 1);
  f.sessions.revoke(auth);
  expect([left.closes, kept.closes, listening()]).toEqual([["1000 Connection closed"], ["4001 Sign in again"], before]);
});

function checks(browser: Browser): number[] {
  return browser.offered.map((text) => JSON.parse(text) as { type: string; id: number }).filter(({ type }) => type === "attention_check").map(({ id }) => id);
}

const answer = (id: number, looking: boolean) => ({ type: "attention", id, looking });
const GARDEN = { character: "ada", thread: "garden" };

async function settled(work: Promise<boolean>): Promise<boolean | "waiting"> {
  let result: boolean | "waiting" = "waiting";
  void work.then((value) => { result = value; });
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  return result;
}

test("every connected page is asked whether it has the thread in front, and one yes is enough", async () => {
  const f = fixture();
  const auth = required(f.sessions.create());
  expect(await f.peers.inFront(GARDEN), "no page is open").toBe(false);
  const first = await f.attached(f.open(auth));
  const second = await f.attached(f.open(auth));
  const silent = await f.attached(f.open(auth));
  const stranger = await f.attached();
  const greeting = f.open(auth);
  const looked = f.peers.inFront(GARDEN);
  expect([first, second, silent, stranger, greeting].map(checks)).toEqual([[1], [1], [1], [1], []]);
  expect(JSON.parse(first.offered.at(-1) ?? "")).toEqual({ type: "attention_check", id: 1, ...GARDEN });
  f.say(first, answer(1, false));
  f.say(second, answer(1, false));
  expect(await settled(looked), "a no isn't the answer of all").toBe("waiting");
  f.say(stranger, answer(1, true));
  expect(await looked, "another sign-in's page counts as well").toBe(true);
  f.say(silent, answer(1, false));
  expect([first, second, silent, stranger].flatMap((browser) => browser.closes), "a late or unasked answer changes nothing").toEqual([]);
});

test("a thread isn't in front when every page says no, has gone, or has said nothing for two seconds", async () => {
  const f = fixture();
  const auth = required(f.sessions.create());
  const first = await f.attached(f.open(auth));
  const second = await f.attached(f.open(auth));
  jest.useFakeTimers();
  const no = f.peers.inFront(GARDEN);
  for (const browser of [first, first, second]) {
    expect(await settled(no)).toBe("waiting");
    f.say(browser, answer(1, false));
  }
  expect([await settled(no), jest.getTimerCount()]).toEqual([false, 0]);

  const silent = f.peers.inFront(GARDEN);
  f.say(first, answer(2, false));
  jest.advanceTimersByTime(1_999);
  expect(await settled(silent)).toBe("waiting");
  jest.advanceTimersByTime(1);
  expect(await settled(silent)).toBe(false);

  const gone = f.peers.inFront(GARDEN);
  f.close(first);
  expect(await settled(gone)).toBe("waiting");
  f.close(second);
  expect([await settled(gone), jest.getTimerCount()]).toEqual([false, 0]);
});

test("a request refused once its socket has closed sends nothing to the closed socket", async () => {
  const f = fixture();
  const browser = await f.attached();
  const session = latestSession(f);
  const again = "This request ID already has an outcome; inspect it before starting a new action";
  for (const rid of ["r1", "r2"]) {
    f.say(browser, { type: "message", rid, text: "hello" });
    await f.server.sessionRouter.sendToSession(session, { type: "request_finished", rid, outcome: "completed" });
  }
  f.say(browser, { type: "message", rid: "r1", text: "again" });
  await browser.until(() => browser.of("error").length > 0);
  expect(browser.of("error").map((frame) => [frame.rid, frame.message])).toEqual([["r1", again]]);
  const before = browser.offered.length;
  f.say(browser, { type: "message", rid: "r2", text: "again" });
  f.close(browser);
  await f.peers.stop();
  expect(browser.offered.slice(before)).toEqual([]);
});

test("a hello may take 64 KiB and not a byte more", async () => {
  const f = fixture();
  const sized = (bytes: number) => { const text = JSON.stringify(hello); return text + " ".repeat(bytes - Buffer.byteLength(text)); };
  const largest = f.open();
  const larger = f.open();
  f.say(largest, sized(64 * 1024));
  f.say(larger, sized(64 * 1024 + 1));
  await largest.until(() => largest.of("history").length > 0 || largest.closes.length > 0);
  expect([largest.of("hello").length, largest.closes, larger.frames, larger.closes]).toEqual([1, [], [], ["1009 Expected a bounded JSON text message"]]);
});

test("a socket the browser has fallen behind on holds 128 messages for it, and is closed on the next", async () => {
  const f = fixture();
  const browser = f.open();
  browser.accepts = () => -1;
  f.say(browser, hello);
  await browser.until(() => browser.frames.length > 0);
  const session = latestSession(f);
  for (let sent = 0; sent < 128; sent += 1) await f.server.sessionRouter.sendToSession(session, { type: "stream_chunk", rid: `r${String(sent)}`, text: "x", content_type: "text" });
  expect(browser.closes).toEqual([]);
  await f.server.sessionRouter.sendToSession(session, { type: "stream_chunk", rid: "one more", text: "x", content_type: "text" });
  expect(browser.closes).toEqual(["1013 Outgoing limit reached; reconnect to refresh history"]);
});

test("stopping waits for a request still being handed to the daemon, and ends once it has been", async () => {
  const f = fixture({ hold: "send" });
  const browser = await f.attached();
  f.say(browser, { type: "message", rid: "r1", text: "hello" });
  let stopped = false;
  const stopping = f.peers.stop().then(() => { stopped = true; });
  await turns(20);
  const before = stopped;
  f.server.release();
  await stopping;
  expect([before, stopped, browser.closes]).toEqual([false, true, ["1001 Daemon shutting down"]]);
});

test("stopping waits for a closed socket's session to be let go of, and ends once it has been", async () => {
  const f = fixture({ hold: "detach" });
  await f.attached();
  let stopped = false;
  const stopping = f.peers.stop().then(() => { stopped = true; });
  await turns(20);
  const before = stopped;
  f.server.release();
  await stopping;
  expect([before, stopped, f.server.sessionRouter.sessions()]).toEqual([false, true, []]);
});

test("a browser gets links instead of avatars and pictures, and only messages big enough to gain from it are compressed", async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const digest = new Bun.CryptoHasher("sha256").update(png).digest("hex");
  const picture = { type: "image" as const, source: { type: "base64" as const, media_type: "image/png", data: png.toString("base64") } };
  const message = (text: string) => ({ msg_id: "m_1", role: "assistant" as const, content: text, images: [], content_blocks: [picture], timestamp: "2026-12-24T00:00:00Z" });
  const f = fixture({ provider: {
    hello: async () => ({ characters: [{ name: "ada", avatar: { mime_type: "image/png", data: png.toString("base64") } }] }),
    select: async (character) => ({ character, thread: null }),
    history: async (selected) => ({ messages: [message("x".repeat(1024))], previousSegment: null, handover: null, config: {}, selectedCharacter: selected, selectedThread: "main", revision: 0 }),
  } });
  const browser = f.open();
  f.say(browser, { ...hello, capabilities: ["multimodal-tool-results"] });
  await browser.until(() => browser.of("history").length > 0);
  const linked = { type: "image", source: { type: "base64", media_type: "image/png", data: "", url: `/api/threads/ada/main/pictures/${digest}.png` } };
  expect(browser.of("hello")[0]?.characters).toEqual([{ name: "ada", avatar: { mime_type: "image/png", data: "", url: `/api/avatars/ada/${digest}` } }]);
  expect(browser.of("history")[0]?.messages[0]?.content_blocks).toEqual([linked] as never);
  expect(browser.compressed).toEqual([required(browser.offered[1])]);
  const [session] = required(f.server.sessionRouter.sessions()[0]);
  const page = (length: number) => ({ type: "command_output" as const, name: "history_page", data: { messages: [message("")], pad: "x".repeat(length) } });
  const empty = Buffer.byteLength(JSON.stringify({ ...page(0), data: { messages: [{ ...message(""), content_blocks: [linked] }], pad: "" } }));
  for (const length of [1023 - empty, 1024 - empty]) await f.server.sessionRouter.sendToSession(session, page(length));
  await browser.until(() => browser.of("command_output").length === 2);
  expect(browser.of("command_output").map((output) => (output.data as { messages: unknown[] }).messages)).toEqual([[{ ...message(""), content_blocks: [linked] }], [{ ...message(""), content_blocks: [linked] }]]);
  expect(browser.offered.slice(-2).map((text) => [Buffer.byteLength(text), browser.compressed.includes(text)])).toEqual([[1023, false], [1024, true]]);
});

test("a notification is given to every connected page, whoever is signed in there, and to none that is still connecting", async () => {
  const f = fixture();
  const pages = [await f.attached(), await f.attached()];
  const connecting = f.open();
  const notification = { title: "Garden · ada", body: "The beans are up", path: "/workspace/ada/garden", tag: "/workspace/ada/garden" };
  f.peers.notify(notification);
  expect([...pages, connecting].map((browser) => browser.offered.map((text) => JSON.parse(text) as { type: string }).filter(({ type }) => type === "notification"))).toEqual([
    [{ type: "notification", ...notification }], [{ type: "notification", ...notification }], [],
  ]);
});
