import { describe, expect, spyOn, test } from "bun:test";

import { checked, Connection, lines, MAX_FRAME_BYTES, probe, reach, type Fetch } from "../src/cli/connection.ts";
import { DaemonError } from "../src/cli/failure.ts";
import { saveSignIn, signInsPath } from "../src/cli/sign_ins.ts";
import { CLIENT_VERSION, skewHint, UnreadableResult } from "../src/cli/skew.ts";
import { Reported } from "../src/cli/terminal.ts";
import { captured, cliHome } from "./support/cli.ts";
import { rejectionOf } from "./support/outcome.ts";

const ORIGIN = "http://desk:7340";

function stream(chunks: readonly (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk);
      controller.close();
    },
  });
}

async function all(source: AsyncIterable<string>): Promise<string[]> {
  const seen: string[] = [];
  for await (const line of source) seen.push(line);
  return seen;
}

async function failure(run: () => Promise<unknown>): Promise<DaemonError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof DaemonError) return error;
    throw error;
  }
  throw new Error("nothing was thrown");
}

interface Call {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string | undefined;
}

function fake(answer: (url: string) => Response | Promise<Response>): { fetcher: Fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher: Fetch = async (url, init) => {
    calls.push({
      url,
      method: init.method ?? "GET",
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: typeof init.body === "string" ? init.body : undefined,
    });
    return await answer(url);
  };
  return { fetcher, calls };
}

const LISTING = { character: "ada", threads: [], current: "main" };

const HELLO = { server_name: "shore", server_version: "4.0.0", characters: [], selected_character: "ada", selected_thread: "garden" };

function ndjson(...messages: readonly unknown[]): Response {
  return new Response(messages.map((message) => `${JSON.stringify(message)}\n`).join(""));
}

function signedIn(): ReturnType<typeof cliHome> {
  const home = cliHome();
  saveSignIn(signInsPath(home), ORIGIN, "tok");
  return home;
}

async function opened(answer: (url: string) => Response | Promise<Response>, character?: string, thread?: string): Promise<{ connection: Connection; calls: Call[]; terminal: ReturnType<typeof captured> }> {
  const terminal = captured(signedIn());
  const { fetcher, calls } = fake((url) => (url.includes("/api/hello") ? Response.json(HELLO, { headers: { "shore-version": "4.0.0" } }) : answer(url)));
  const { connection } = await Connection.open("desk", terminal, character, thread, fetcher);
  return { connection, calls, terminal };
}

describe("reaching the daemon", () => {
  test("nothing answering names the port tried and suggests the daemon's own", async () => {
    const said = async (url: string): Promise<string> => (await failure(() => reach(() => Promise.reject(new TypeError("refused")), url, {}))).message;
    expect(await said("http://shore-daemon/api/sign-in")).toBe("connection failed: could not connect to http://shore-daemon:80 (refused). The default daemon port is 7340: try http://shore-daemon:7340, or verify that the daemon is running");
    expect(await said("https://[::1]/api/hello")).toBe("connection failed: could not connect to https://[::1]:443 (refused). The default daemon port is 7340: try https://[::1]:7340, or verify that the daemon is running");
    expect(await said("http://desk:7340/api/hello")).toBe("connection failed: could not connect to http://desk:7340 (refused). Verify that the daemon is running, or specify its address with --addr");
    expect(await said("http://desk:8080/api/hello")).toBe("connection failed: could not connect to http://desk:8080 (refused). The default daemon port is 7340: try http://desk:7340, or verify that the daemon is running");
    expect((await failure(() => reach(() => Promise.reject(new Error("bad url")), "http://[::", {}))).message).toBe("connection failed: bad url");
  });

  test("a deadline passing says the daemon did not answer in time", async () => {
    const late = await failure(() => reach(() => Promise.reject(new DOMException("late", "TimeoutError")), ORIGIN, {}));
    expect([late.kind, late.message]).toEqual(["timeout", "request timed out: daemon did not respond in time"]);
    const aborted = await failure(() => reach(() => Promise.reject(new DOMException("stop", "AbortError")), `${ORIGIN}/x`, {}));
    expect(aborted.kind).toBe("connect");
  });

  test("a request its caller stopped fails with the stopping itself, and with why it couldn't connect when that came first", async () => {
    const signal = AbortSignal.abort();
    const stop = new DOMException("stop", "AbortError");
    expect(await rejectionOf(reach(() => Promise.reject(stop), ORIGIN, { signal }))).toBe(stop);
    for (const why of [new TypeError("refused"), new DOMException("odd", "SyntaxError"), Object.assign(new Error("not ours"), { name: "AbortError" })]) {
      expect((await failure(() => reach(() => Promise.reject(why), ORIGIN, { signal }))).kind).toBe("connect");
    }
  });

  test("a refusal becomes the error its code names", async () => {
    const refused = (status: number, body: string): Promise<DaemonError> => failure(() => checked(new Response(body, { status }), "https://shore.example"));
    const unauthorized = await refused(401, JSON.stringify({ code: "unauthorized", message: "Not signed in." }));
    expect([unauthorized.kind, unauthorized.message]).toEqual(["unauthorized", "not signed in; run `shore sign-in https://shore.example`"]);
    const provider = await refused(502, JSON.stringify({ code: "provider_error", message: "down", retry_after_ms: 5 }));
    expect([provider.kind, provider.detail, provider.retryAfterMs]).toEqual(["provider", "down", 5]);
    const timeout = await refused(504, JSON.stringify({ code: "timeout", message: "slow", retry_after_ms: 7 }));
    expect([timeout.kind, timeout.detail, timeout.retryAfterMs]).toEqual(["timeout", "slow", 7]);
    const untimed = await refused(504, JSON.stringify({ code: "timeout", message: "slow", retry_after_ms: "7" }));
    expect(untimed.retryAfterMs).toBeUndefined();
    const other = await refused(404, JSON.stringify({ code: "not_found", message: "No thread named x" }));
    expect([other.kind, other.message]).toEqual(["refused", "No thread named x"]);
    expect((await refused(502, "<html>")).message).toBe("daemon returned HTTP 502 Bad Gateway");
    expect((await refused(500, "null")).message).toBe("daemon returned HTTP 500 Internal Server Error");
    expect((await refused(500, JSON.stringify({ code: "x" }))).message).toBe("daemon returned HTTP 500 Internal Server Error");
    expect((await refused(500, JSON.stringify({ message: "x" }))).message).toBe("daemon returned HTTP 500 Internal Server Error");
    expect((await failure(() => checked(new Response("", { status: 599 }), ""))).message).toBe("daemon returned HTTP 599");
    const broken = new Response(new ReadableStream({ start: (controller) => { controller.error(new Error("cut")); } }), { status: 500 });
    expect((await failure(() => checked(broken, ""))).message).toBe("daemon returned HTTP 500 Internal Server Error");
    const fine = new Response("ok");
    expect(await checked(fine, "")).toBe(fine);
  });
});

describe("reading the daemon's lines", () => {
  test("lines are read across chunks, blank ones skipped and an unterminated last one kept", async () => {
    expect(await all(lines(stream(["{\"a\"", ":1}\n\n  \n{\"b\":2}\n", "{\"c\":3}"]), 64))).toEqual(["{\"a\":1}\n", "{\"b\":2}\n", "{\"c\":3}"]);
    expect(await all(lines(stream(["{}\n", "  \n "]), 64))).toEqual(["{}\n"]);
    expect(await all(lines(null))).toEqual([]);
    const bytes = new TextEncoder().encode("é\n");
    expect(await all(lines(stream([bytes.subarray(0, 1), bytes.subarray(1)]), 64))).toEqual(["é\n"]);
  });

  test("a line of a few megabytes is read whole, one exactly at the limit too, and one byte more is refused", async () => {
    expect(MAX_FRAME_BYTES).toBe(128 * 1024 * 1024);
    const big = `${"x".repeat(2_000_000)}\n`;
    expect(await all(lines(stream([big])))).toEqual([big]);
    expect(await all(lines(stream(["12345\n"]), 6))).toEqual(["12345\n"]);
    expect(await all(lines(stream(["123", "45\n", "6789\n"]), 6))).toEqual(["12345\n", "6789\n"]);
    const over = await failure(() => all(lines(stream(["123456\n"]), 6)));
    expect([over.kind, over.message]).toEqual(["protocol", "protocol error: daemon message exceeded maximum size of 6 bytes"]);
    expect((await failure(() => all(lines(stream(["1234", "567"]), 6)))).message).toContain("exceeded maximum size of 6 bytes");
  });

  test("bytes that aren't UTF-8 are refused, in a line or at the end", async () => {
    for (const chunks of [[Uint8Array.of(0xFF, 10)], [Uint8Array.of(0xFF)]]) {
      const broken = await failure(() => all(lines(stream(chunks), 6)));
      expect(broken.kind).toBe("protocol");
      expect(broken.message).toStartWith("protocol error: daemon returned invalid UTF-8: TypeError");
    }
  });
});

describe("a connection", () => {
  test("opening one says hello with the sign-in for its address, and keeps what the daemon chose and its version", async () => {
    const { connection, calls } = await opened(() => new Response(""), "ada", "garden");
    expect(calls).toEqual([{ url: "http://desk:7340/api/hello?character=ada&thread=garden", method: "GET", headers: { authorization: "Bearer tok" }, body: undefined }]);
    expect([connection.base, connection.origin, connection.character, connection.thread, connection.daemonVersion]).toEqual(["http://desk:7340", ORIGIN, "ada", "garden", "4.0.0"]);
  });

  test("opening one waits ten seconds for the hello", async () => {
    const timeout = spyOn(AbortSignal, "timeout");
    try {
      const signals: (AbortSignal | null | undefined)[] = [];
      const fetcher: Fetch = async (_url, init) => {
        signals.push(init.signal);
        return Response.json(HELLO);
      };
      await Connection.open("desk", captured(signedIn()), undefined, undefined, fetcher);
      expect(timeout.mock.calls).toEqual([[10_000]]);
      expect(signals).toEqual([timeout.mock.results[0]?.value as AbortSignal]);
      expect(signals[0]).toBe(timeout.mock.results[0]?.value as AbortSignal);
    } finally {
      timeout.mockRestore();
    }
  });

  test("a selection names only the character and thread that are given", async () => {
    const hellos: string[] = [];
    const home = signedIn();
    const { fetcher } = fake((url) => {
      hellos.push(url);
      return Response.json({ ...HELLO, selected_character: undefined, selected_thread: undefined });
    });
    for (const [character, thread] of [["", "garden"], ["ada", ""], [undefined, undefined], ["a b&c", undefined]] as const) {
      const { connection } = await Connection.open("desk", captured(home), character, thread, fetcher);
      expect([connection.character, connection.thread, connection.daemonVersion]).toEqual([undefined, undefined, undefined]);
    }
    expect(hellos).toEqual(["http://desk:7340/api/hello?thread=garden", "http://desk:7340/api/hello?character=ada", "http://desk:7340/api/hello", "http://desk:7340/api/hello?character=a+b%26c"]);
  });

  test("without a sign-in nothing is sent, and a hello that can't be read is a protocol error", async () => {
    const { fetcher, calls } = fake(() => Response.json({ server_name: "shore" }));
    expect((await failure(() => Connection.open("desk", captured(cliHome()), undefined, undefined, fetcher))).kind).toBe("unauthorized");
    expect(calls).toEqual([]);
    const unread = await failure(() => Connection.open("desk", captured(signedIn()), undefined, undefined, fetcher));
    expect([unread.kind, unread.message]).toEqual(["protocol", "protocol error: invalid daemon handshake response"]);
    const refused = fake(() => Response.json({ code: "unauthorized", message: "Signed out." }, { status: 401 }));
    expect((await failure(() => Connection.open("desk", captured(signedIn()), undefined, undefined, refused.fetcher))).message).toBe(`signed out; run \`shore sign-in ${ORIGIN}\``);
  });

  test("a request can be stopped by its caller, and a cancel waits three seconds at most and lets go of the answer", async () => {
    const signals: unknown[] = [];
    let dropped = 0;
    const terminal = captured(signedIn());
    const { connection } = await Connection.open("desk", terminal, "ada", "garden", async (url, init) => {
      await Promise.resolve();
      if (url.includes("/api/hello")) return Response.json(HELLO);
      signals.push(init.signal);
      return url.includes("/op/cancel") ? new Response(new ReadableStream({ cancel: () => { dropped += 1; } })) : ndjson();
    });
    const { signal } = new AbortController();
    await connection.request("message", {}, signal).next();
    await connection.request("message", {}).next();
    const waits = spyOn(AbortSignal, "timeout");
    await connection.cancel();
    expect(waits.mock.calls).toEqual([[3000]]);
    waits.mockRestore();
    expect([signals[0] === signal, signals[1], dropped]).toEqual([true, null, 1]);
  });

  test("an operation is posted for streamed lines in the chosen character and thread, and its own output is its answer", async () => {
    const { connection, calls, terminal } = await opened(() => ndjson(
      { type: "command_output", name: "status", data: "not this" },
      { type: "config_warning", path: "shore.toml", message: "odd" },
      { type: "command_output", name: "list_threads", data: LISTING },
    ), "ada", "garden");
    expect(await connection.operation("list_threads", {}, terminal)).toEqual(LISTING);
    expect(calls[1]).toEqual({
      url: "http://desk:7340/api/op/list_threads?character=ada&thread=garden",
      method: "POST",
      headers: { authorization: "Bearer tok", accept: "application/x-ndjson", "content-type": "application/json" },
      body: "{}",
    });
    expect(terminal.stderr).toBe("warning: shore.toml not applied: odd; keeping previous configuration\n");
  });

  test("an operation's error is printed and reported, and an ending without an answer is a disconnection", async () => {
    const refused = await opened(() => ndjson({ type: "error", code: "not_found", message: "No thread named x" }));
    expect(await rejectionOf(refused.connection.operation("list_threads", {}, refused.terminal))).toBeInstanceOf(Reported);
    expect(refused.terminal.stderr).toStartWith("error: no thread named x\n");
    const ended = await opened(() => ndjson({ type: "command_output", name: "other", data: 1 }));
    const disconnected = await failure(() => ended.connection.operation("list_threads", {}, ended.terminal));
    expect([disconnected.kind, disconnected.message]).toEqual(["disconnected", "connection to daemon lost"]);
  });

  test("an answer this CLI can't read says so, and which side to upgrade", async () => {
    const { connection, terminal } = await opened(() => ndjson({ type: "command_output", name: "list_threads", data: { not: "a list" } }));
    const unreadable = await connection.operation("list_threads", {}, terminal).then(() => undefined, (error: unknown) => error);
    expect(unreadable).toBeInstanceOf(UnreadableResult);
    expect((unreadable as Error).message).toBe(`invalid response for \`list_threads\`: incompatible with this CLI version\n${skewHint(CLIENT_VERSION, "4.0.0") ?? ""}`);
  });

  test("a line from the daemon that isn't a message is a protocol error", async () => {
    for (const [body, said] of [["nope\n", "protocol error: daemon returned invalid JSON: SyntaxError: "], ["{\"no\":1}\n", "protocol error: daemon message missing required 'type' field"], ["[]\n", "protocol error: daemon message missing required 'type' field"], ["null\n", "protocol error: daemon message missing required 'type' field"]] as const) {
      const { connection, terminal } = await opened(() => new Response(body));
      expect((await failure(() => connection.operation("list_threads", {}, terminal))).message).toStartWith(said);
    }
  });

  test("following opens the daemon's events for the chosen character and thread before anything is read from them", async () => {
    const { connection, calls } = await opened(() => ndjson({ type: "presence", a: 1 }, { type: "other" }), "ada");
    const events = await connection.follow();
    expect(calls[1]).toEqual({ url: "http://desk:7340/api/events?character=ada&thread=garden", method: "GET", headers: { authorization: "Bearer tok" }, body: undefined });
    const seen: unknown[] = [];
    for await (const message of events) seen.push(message);
    expect(seen).toEqual([{ type: "presence", a: 1 }, { type: "other" }]);
    const refused = await opened(() => Response.json({ code: "gone", message: "No." }, { status: 410 }));
    expect((await failure(() => refused.connection.follow())).message).toBe("No.");
  });

  test("a web call posts JSON and reads JSON back, nothing for no content, and refuses what it can't read", async () => {
    const answers = [Response.json({ ok: true }), new Response(null, { status: 204 }), new Response("<html>"), Response.json({ code: "bad", message: "Bad." }, { status: 400 })];
    const { connection, calls } = await opened(() => answers.shift() ?? new Response(""));
    expect(await connection.postWeb("/api/devices/list", { a: 1 })).toEqual({ ok: true });
    expect(calls[1]).toEqual({ url: "http://desk:7340/api/devices/list", method: "POST", headers: { authorization: "Bearer tok", "content-type": "application/json" }, body: "{\"a\":1}" });
    expect(await connection.postWeb("/api/x", {})).toBeUndefined();
    expect((await failure(() => connection.postWeb("/api/x", {}))).message).toStartWith("protocol error: invalid response from /api/x: SyntaxError: ");
    expect((await failure(() => connection.postWeb("/api/x", {}))).message).toBe("Bad.");
  });
});

describe("probing an address", () => {
  test("gives the version a Shore daemon answers with, without signing in or reading the body", async () => {
    let cancelled = false;
    const body = new ReadableStream({ cancel: () => { cancelled = true; } });
    const { fetcher, calls } = fake(() => new Response(body, { status: 401, headers: { "shore-version": "4.1.0" } }));
    expect(await probe("desk", 2000, fetcher)).toBe("4.1.0");
    expect(calls.map((call) => [call.url, call.headers])).toEqual([["http://desk:7340/api/hello", {}]]);
    expect(cancelled).toBe(true);
  });

  test("something that answers without the version isn't a Shore daemon", async () => {
    const { fetcher } = fake(() => new Response(null));
    const other = await failure(() => probe("http://desk:80", 2000, fetcher));
    expect([other.kind, other.message]).toEqual(["protocol", "protocol error: endpoint at http://desk:80 is not a Shore daemon"]);
  });

  test("a deadline stops the wait", async () => {
    const stalled: Fetch = (_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => { reject(init.signal?.reason as Error); });
    });
    expect((await failure(() => probe("desk", 1, stalled))).kind).toBe("timeout");
  });
});

describe("version skew", () => {
  test("a newer daemon means upgrade the client, and an older one means upgrade the daemon", () => {
    expect(skewHint("4.59.0", "4.60.0")).toBe("Client version is 4.59.0, daemon version is 4.60.0. Upgrade the CLI.");
    expect(skewHint("4.9.0", "4.10.0")).toBe("Client version is 4.9.0, daemon version is 4.10.0. Upgrade the CLI.");
    expect(skewHint("4.60.1", "4.60.0")).toBe("Client version is 4.60.1, daemon version is 4.60.0. Upgrade or restart the daemon.");
    expect(skewHint("4.60", "4.60.0")).toBe("Client version is 4.60, daemon version is 4.60.0. Upgrade the CLI.");
    expect(skewHint("4.60.0", "4.60")).toBe("Client version is 4.60.0, daemon version is 4.60. Upgrade or restart the daemon.");
    expect(skewHint("3.99.0", "4.0.0")).toBe("Client version is 3.99.0, daemon version is 4.0.0. Upgrade the CLI.");
    expect(skewHint("5.0.0-dev", "4.60.0+local")).toBe("Client version is 5.0.0-dev, daemon version is 4.60.0+local. Upgrade or restart the daemon.");
  });

  test("the same release, or a version that can't be compared, gets no hint", () => {
    expect(skewHint("4.60.0", "4.60.0")).toBeUndefined();
    expect(skewHint("4.60.0-1", "4.60.0+local")).toBeUndefined();
    expect(skewHint("4.60.0", undefined)).toBeUndefined();
    expect(skewHint("4.60.0", "dev")).toBeUndefined();
    expect(skewHint("dev", "4.60.0")).toBeUndefined();
    expect(skewHint("4..0", "4.1.0")).toBeUndefined();
    expect(skewHint("4.x1", "4.1")).toBeUndefined();
    expect(skewHint("4.1x", "4.1")).toBeUndefined();
  });

  test("the client's version is the package's", async () => {
    const { version } = (await Bun.file(new URL("../package.json", import.meta.url)).json()) as { version: string };
    expect(CLIENT_VERSION).toBe(version);
    expect(new UnreadableResult("x", undefined).message).toBe("invalid response for `x`: incompatible with this CLI version");
  });
});
