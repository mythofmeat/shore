import { afterEach, describe, expect, test } from "bun:test";

import {
  currentWireScope,
  installWireCapture,
  newWireScope,
  outsideWireScope,
  recordWireNote,
  withWireScope,
  wireScopedIteration,
  type WireExchange,
} from "../src/llm/wire_capture.ts";
import { REDACTED } from "../src/llm/redact.ts";
import { outcomeOf } from "./support/outcome.ts";
import { until } from "./support/until.ts";

const ENDPOINT = "https://api.example.test/v1/messages";
const realFetch = globalThis.fetch;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const uninstalls: (() => void)[] = [];

afterEach(() => {
  for (const uninstall of uninstalls.splice(0).reverse()) uninstall();
  globalThis.fetch = realFetch;
});

type Upstream = (request: Request) => Response | Promise<Response>;

interface Capture {
  exchanges: WireExchange[];
  upstream: typeof fetch;
  uninstall: () => void;
}

function capture(respond: Upstream): Capture {
  const clock = { now: 1_000 };
  const upstream = (async (input: Request) => {
    clock.now += 250;
    return await respond(input);
  }) as typeof fetch;
  globalThis.fetch = upstream;
  const exchanges: WireExchange[] = [];
  const remove = installWireCapture((exchange) => exchanges.push(exchange), () => clock.now);
  let removed = false;
  const uninstall = () => {
    if (!removed) remove();
    removed = true;
  };
  uninstalls.push(uninstall);
  return { exchanges, upstream, uninstall };
}

function chunked(...parts: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(typeof part === "string" ? encoder.encode(part) : part);
      controller.close();
    },
  });
}

const callScope = () => newWireScope("call-1", { character: "ada", call_type: "message", rid: "r-7" });

function inCall<T>(fn: () => Promise<T>, scope = callScope()): Promise<T> {
  return withWireScope(scope, fn);
}

async function recorded(wire: Capture, count = 1): Promise<WireExchange[]> {
  await until(() => wire.exchanges.length >= count, "the exchange being recorded", 2_000);
  return wire.exchanges;
}

const text = (bytes: Uint8Array | null) => (bytes === null ? null : decoder.decode(bytes));

describe("an HTTP exchange made during a call is recorded", () => {
  test("with the call's identity, both sets of headers redacted, both bodies and how long it took", async () => {
    const wire = capture(() =>
      new Response(chunked("hel", "lo"), {
        status: 201,
        statusText: "Created",
        headers: { "content-type": "text/plain", "set-cookie": "session=abc" },
      }),
    );
    const response = await inCall(() =>
      fetch(ENDPOINT, { method: "POST", body: "x", headers: { "x-api-key": "sk-secret", "anthropic-version": "2023-06-01" } }),
    );
    expect([response.status, response.statusText, await response.text()]).toEqual([201, "Created", "hello"]);

    const [exchange] = await recorded(wire);
    expect(exchange?.ts).toBeInstanceOf(Date);
    expect({ ...exchange, ts: null, request_body: text(exchange?.request_body ?? null), response_body: text(exchange?.response_body ?? null) }).toStrictEqual({
      call_id: "call-1",
      character: "ada",
      call_type: "message",
      rid: "r-7",
      seq: 0,
      ts: null,
      method: "POST",
      url: ENDPOINT,
      request_headers: [["anthropic-version", "2023-06-01"], ["x-api-key", REDACTED]],
      request_body: "x",
      status: 201,
      status_text: "Created",
      response_headers: [["content-type", "text/plain"], ["set-cookie", REDACTED]],
      response_body: "hello",
      duration_ms: 250,
      error: null,
    });
  });

  test("a call with no character, type or request id records them as null", async () => {
    const wire = capture(() => new Response("ok"));
    await inCall(async () => await (await fetch(ENDPOINT)).text(), newWireScope("bare", {}));
    const [exchange] = await recorded(wire);
    expect([exchange?.call_id, exchange?.character, exchange?.call_type, exchange?.rid]).toEqual(["bare", null, null, null]);
  });

  test("a Request object is recorded with its own method, address and body", async () => {
    const seen: string[] = [];
    const wire = capture(async (request) => {
      seen.push(`${request.method} ${await request.text()}`);
      return new Response("ok");
    });
    await inCall(async () => await (await fetch(new Request(ENDPOINT, { method: "PUT", body: "abc" }))).text());
    const [exchange] = await recorded(wire);
    expect([exchange?.method, exchange?.url, text(exchange?.request_body ?? null), seen]).toEqual(["PUT", ENDPOINT, "abc", ["PUT abc"]]);
  });

  test("a request without a body records none", async () => {
    const wire = capture(() => new Response("ok"));
    await inCall(async () => await (await fetch(new URL(ENDPOINT))).text());
    const [exchange] = await recorded(wire);
    expect([exchange?.method, exchange?.url, exchange?.request_body]).toEqual(["GET", ENDPOINT, null]);
  });

  test("a streaming request body does not delay upstream fetch dispatch", async () => {
    let releaseBody: (() => void) | undefined;
    let upstreamStarted = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("part1-"));
        releaseBody = () => {
          controller.enqueue(encoder.encode("part2"));
          controller.close();
        };
      },
    });
    const wire = capture(async (request) => {
      upstreamStarted = true;
      releaseBody?.();
      expect(await request.text()).toBe("part1-part2");
      return new Response("ok");
    });
    const response = await inCall(() => fetch(ENDPOINT, { method: "POST", body, duplex: "half" }));
    expect([upstreamStarted, await response.text()]).toEqual([true, "ok"]);
    const [exchange] = await recorded(wire);
    expect(text(exchange?.request_body ?? null)).toBe("part1-part2");
  });

  test("a request body that fails to read is recorded as absent, and the exchange still is", async () => {
    const wire = capture(() => new Response("ok"));
    const body = new ReadableStream({
      pull(controller) {
        controller.error(new Error("disk gone"));
      },
    });
    await inCall(async () => await (await fetch(ENDPOINT, { method: "POST", body, duplex: "half" })).text());
    const [exchange] = await recorded(wire);
    expect([exchange?.status, exchange?.request_body]).toStrictEqual([200, null]);
  });

  test("exchanges and notes in one call are numbered in the order they happen", async () => {
    const wire = capture(() => new Response("ok"));
    const scope = callScope();
    await inCall(async () => await (await fetch(ENDPOINT)).text(), scope);
    expect(withWireScope(scope, () => recordWireNote({ method: "NOTE", url: "shore://filter", summary: "dropped 2 blocks", body: { removed: 2 } }))).toBe(true);
    await inCall(async () => await (await fetch(ENDPOINT)).text(), scope);
    const exchanges = await recorded(wire, 3);
    expect(exchanges.map((exchange) => [exchange.seq, exchange.method])).toEqual([[0, "GET"], [1, "NOTE"], [2, "GET"]]);
    expect({ ...exchanges[1], ts: null, request_body: text(exchanges[1]?.request_body ?? null) }).toStrictEqual({
      call_id: "call-1",
      character: "ada",
      call_type: "message",
      rid: "r-7",
      seq: 1,
      ts: null,
      method: "NOTE",
      url: "shore://filter",
      request_headers: [],
      request_body: '{"removed":2}',
      status: null,
      status_text: "dropped 2 blocks",
      response_headers: null,
      response_body: null,
      duration_ms: 0,
      error: null,
    });
  });

  test("a connection that fails is recorded with its error, and the caller still sees the failure", async () => {
    const wire = capture(() => {
      throw new Error("connect ECONNREFUSED");
    });
    expect(await outcomeOf(inCall(() => fetch(ENDPOINT, { method: "POST", body: "x" })))).toThrow("connect ECONNREFUSED");
    const [exchange] = await recorded(wire);
    expect(text(exchange?.request_body ?? null)).toBe("x");
    expect([exchange?.status, exchange?.status_text, exchange?.response_headers, exchange?.response_body, exchange?.duration_ms, exchange?.error]).toEqual([
      null, null, null, null, 250, "connect ECONNREFUSED",
    ]);
  });

  test("a response that breaks off part way is recorded with the error instead of a body", async () => {
    const wire = capture(() =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode("par"));
            controller.error(new Error("connection reset"));
          },
        }),
      ),
    );
    const response = await inCall(() => fetch(ENDPOINT, { method: "POST", body: "x" }));
    expect(await outcomeOf(response.text())).toThrow("connection reset");
    const [exchange] = await recorded(wire);
    expect(text(exchange?.request_body ?? null)).toBe("x");
    expect([exchange?.status, exchange?.response_body, exchange?.error, exchange?.duration_ms]).toEqual([200, null, "connection reset", 250]);
  });

  test("a response with no body is recorded at once, without one", async () => {
    const wire = capture(() => new Response(null, { status: 200 }));
    const response = await inCall(() => fetch(ENDPOINT, { method: "PUT", body: "x" }));
    expect(response.body).toBeNull();
    expect(wire.exchanges.map((exchange) => [text(exchange.request_body), exchange.status, exchange.response_body, exchange.duration_ms])).toEqual([["x", 200, null, 250]]);
  });

  test("statuses that can't carry a body record none, whatever the server sent", async () => {
    for (const status of [204, 205, 304]) {
      const wire = capture(() => new Response("stray", { status }));
      const response = await inCall(() => fetch(ENDPOINT));
      expect([response.status, await response.text()]).toEqual([status, "stray"]);
      expect(wire.exchanges.map((exchange) => [exchange.status, exchange.response_body])).toEqual([[status, null]]);
      wire.uninstall();
    }
  });

  test("the statuses beside those keep their bodies", async () => {
    for (const status of [203, 206, 303, 305]) {
      const wire = capture(() => new Response("kept", { status }));
      await inCall(async () => await (await fetch(ENDPOINT)).text());
      const [exchange] = await recorded(wire);
      expect([exchange?.status, text(exchange?.response_body ?? null)]).toEqual([status, "kept"]);
      wire.uninstall();
    }
  });

  test("a body is kept up to 32 MiB, and nothing after a chunk that reaches it", async () => {
    const half = new Uint8Array(16 * 1024 * 1024).fill(7);
    const wire = capture(() => new Response(chunked(half, half, "!")));
    const response = await inCall(() => fetch(ENDPOINT));
    expect((await response.arrayBuffer()).byteLength).toBe(32 * 1024 * 1024 + 1);
    const [exchange] = await recorded(wire);
    expect([exchange?.response_body?.byteLength, exchange?.response_body?.at(-1)]).toEqual([32 * 1024 * 1024, 7]);
  });
});

describe("what isn't recorded", () => {
  test("a fetch outside any call passes straight through", async () => {
    const wire = capture(() => new Response("ok"));
    expect(await (await fetch(ENDPOINT)).text()).toBe("ok");
    expect(wire.exchanges).toEqual([]);
  });

  test("a fetch a call makes outside its own scope", async () => {
    const wire = capture(() => new Response("ok"));
    expect(await inCall(() => outsideWireScope(async () => await (await fetch(ENDPOINT)).text()))).toBe("ok");
    expect(wire.exchanges).toEqual([]);
  });

  test("a note outside a call, or with no capture installed, is refused", () => {
    capture(() => new Response("ok")).uninstall();
    expect(withWireScope(callScope(), () => recordWireNote({ method: "NOTE", url: "u", summary: "s", body: null }))).toBe(false);
    const wire = capture(() => new Response("ok"));
    expect(recordWireNote({ method: "NOTE", url: "u", summary: "s", body: null })).toBe(false);
    expect(wire.exchanges).toEqual([]);
  });
});

describe("installing and removing the capture", () => {
  test("a second install while one is in place changes nothing, and its removal does nothing either", async () => {
    const first = capture(() => new Response("ok"));
    const upstream = globalThis.fetch;
    const second: WireExchange[] = [];
    const removeSecond = installWireCapture((exchange) => second.push(exchange));
    expect(globalThis.fetch).toBe(upstream);
    removeSecond();
    await inCall(async () => await (await fetch(ENDPOINT)).text());
    expect(withWireScope(callScope(), () => recordWireNote({ method: "NOTE", url: "u", summary: "s", body: null }))).toBe(true);
    await recorded(first, 2);
    expect([first.exchanges.map((exchange) => exchange.method), second]).toEqual([["GET", "NOTE"], []]);
  });

  test("removing it puts the original fetch back and stops recording", async () => {
    const wire = capture(() => new Response("ok"));
    wire.uninstall();
    expect(globalThis.fetch).toBe(wire.upstream);
    await inCall(async () => await (await fetch(ENDPOINT)).text());
    expect(withWireScope(callScope(), () => recordWireNote({ method: "NOTE", url: "u", summary: "s", body: null }))).toBe(false);
    expect(wire.exchanges).toEqual([]);
    const again = capture(() => new Response("ok"));
    await inCall(async () => await (await fetch(ENDPOINT)).text());
    expect((await recorded(again)).map((exchange) => exchange.seq)).toEqual([0]);
  });

  test("the scope a call runs in is the one it was given, and none outside it", () => {
    const scope = callScope();
    expect(withWireScope(scope, () => currentWireScope())).toBe(scope);
    expect(withWireScope(scope, () => outsideWireScope(() => currentWireScope()?.call_id ?? "none"))).toBe("none");
    expect(currentWireScope()).toBeUndefined();
  });
});

describe("a call's stream keeps its scope across every step", () => {
  async function* steps(log: string[]): AsyncGenerator<string> {
    try {
      log.push(`start ${currentWireScope()?.call_id ?? "none"}`);
      yield "a";
      log.push(`step ${currentWireScope()?.call_id ?? "none"}`);
      yield "b";
    } finally {
      log.push("closed");
    }
  }

  test("each step runs in the call's scope while the reader stays outside it, and the stream ends after its last item", async () => {
    const log: string[] = [];
    const iterator = wireScopedIteration(callScope(), () => steps(log))[Symbol.asyncIterator]();
    const first = await iterator.next();
    log.push(`reader ${currentWireScope()?.call_id ?? "none"}`);
    const rest = [await iterator.next(), await iterator.next(), await iterator.next()];
    expect([first, ...rest]).toEqual([
      { done: false, value: "a" },
      { done: false, value: "b" },
      { done: true, value: undefined },
      { done: true, value: undefined },
    ]);
    expect(log).toEqual(["start call-1", "reader none", "step call-1", "closed"]);
  });

  test("a reader that stops early closes the stream it was reading", async () => {
    const log: string[] = [];
    for await (const item of wireScopedIteration(callScope(), () => steps(log))) {
      log.push(`got ${item}`);
      break;
    }
    expect(log).toEqual(["start call-1", "got a", "closed"]);
  });
});
