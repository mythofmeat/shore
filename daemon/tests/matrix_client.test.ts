import { afterEach, describe, expect, jest, test } from "bun:test";
import { Method, type ICreateClientOpts, type IRequestOpts, type MatrixClient } from "matrix-js-sdk";

import { createStoppableClient } from "../src/connections/matrix/client.ts";
import {
  closeHomeservers,
  fakeHomeserver,
  nextTurn,
  settled,
  turnsUntil,
  within,
  type FakeHomeserver,
  type HomeserverRequest,
} from "./support/matrix_homeserver.ts";
import { rejectionOf } from "./support/outcome.ts";
import { until } from "./support/until.ts";

const UNANSWERED = "/unanswered";

afterEach(async () => {
  jest.useRealTimers();
  await closeHomeservers();
});

function recordingIn(logged: string[]): NonNullable<ICreateClientOpts["logger"]> {
  const record = (...message: unknown[]): void => {
    logged.push(message.map(String).join(" "));
  };
  const logger = { trace: record, debug: record, info: record, warn: record, error: record, getChild: () => logger };
  return logger;
}

async function stoppableClient(): Promise<{
  client: MatrixClient;
  homeserver: FakeHomeserver;
  stop: AbortController;
  logged: string[];
}> {
  const homeserver = await fakeHomeserver();
  homeserver.answer = (r) => (r.path.endsWith(UNANSWERED) ? "never" : undefined);
  const stop = new AbortController();
  const logged: string[] = [];
  const client = createStoppableClient(stop.signal, {
    baseUrl: homeserver.url,
    accessToken: "client-token",
    logger: recordingIn(logged),
  });
  return { client, homeserver, stop, logged };
}

function ask(client: MatrixClient, path: string, patience: Partial<IRequestOpts> = {}): Promise<unknown> {
  return client.http.authedRequest(Method.Get, path, undefined, undefined, patience as IRequestOpts);
}

async function reached(homeserver: FakeHomeserver): Promise<HomeserverRequest> {
  await turnsUntil(() => homeserver.requests.length > 0, "the request reaching the homeserver");
  const [request] = homeserver.requests;
  if (request === undefined) throw new Error("the homeserver recorded no request");
  return request;
}

describe("a Matrix client that can be stopped", () => {
  test("delivers what the homeserver answers, with or without a local timeout", async () => {
    const { client, homeserver } = await stoppableClient();
    expect([
      await within(ask(client, "/capabilities"), "the answer"),
      await within(ask(client, "/capabilities", { localTimeoutMs: 60_000 }), "the answer"),
    ]).toEqual([{ capabilities: {} }, { capabilities: {} }]);
    expect(homeserver.requests.map((r) => r.authorization)).toEqual(["Bearer client-token", "Bearer client-token"]);
  });

  test("gives up on a request when its local timeout passes, and hangs up", async () => {
    const { client, homeserver } = await stoppableClient();
    jest.useFakeTimers();
    const answer = ask(client, UNANSWERED, { localTimeoutMs: 1_000 });
    const ended = settled(answer);
    const request = await reached(homeserver);
    jest.advanceTimersByTime(999);
    await nextTurn();
    expect(ended()).toBe(false);
    jest.advanceTimersByTime(1);
    expect(await rejectionOf(within(answer, "the request giving up"))).toMatchObject({ name: "AbortError" });
    await turnsUntil(() => request.hungUp, "the client hanging up");
  });

  test("leaves no timer running once a request with a local timeout is answered", async () => {
    const { client } = await stoppableClient();
    jest.useFakeTimers();
    await within(ask(client, "/capabilities", { localTimeoutMs: 60_000 }), "the answer");
    await turnsUntil(() => jest.getTimerCount() === 0, "the timers clearing", 500);
  });

  test.each([undefined, 600_000])(
    "gives up on a request its caller aborts, with a local timeout of %p",
    async (localTimeoutMs) => {
      const { client, homeserver } = await stoppableClient();
      const caller = new AbortController();
      const answer = ask(client, UNANSWERED, { abortSignal: caller.signal, ...(localTimeoutMs === undefined ? {} : { localTimeoutMs }) });
      const request = await reached(homeserver);
      caller.abort();
      expect(await rejectionOf(within(answer, "the request giving up"))).toMatchObject({ name: "AbortError" });
      await until(() => request.hungUp, "the client hanging up");
    },
  );

  test("hangs up on a request in flight when it stops, and never reports how it ended", async () => {
    const { client, homeserver, stop } = await stoppableClient();
    const answer = ask(client, UNANSWERED);
    const ended = settled(answer);
    const request = await reached(homeserver);
    stop.abort();
    await until(() => request.hungUp, "the client hanging up");
    await nextTurn();
    expect(ended()).toBe(false);
  });

  test("asks the homeserver nothing once it has stopped, and starts no request", async () => {
    const { client, homeserver, stop, logged } = await stoppableClient();
    stop.abort();
    const answer = ask(client, "/capabilities");
    const ended = settled(answer);
    await nextTurn();
    await nextTurn();
    expect([ended(), homeserver.requests, logged]).toEqual([false, [], []]);
  });
});
