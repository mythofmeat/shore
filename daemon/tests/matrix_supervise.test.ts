import { afterEach, describe, expect, jest, test } from "bun:test";
import { mkdtempSync } from "node:fs";

import { defaultAppConfig, defaultMatrixConfig, type MatrixConfig } from "../src/config/app.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import type { BotConfig, MatrixBot } from "../src/connections/matrix/bot.ts";
import { ACCESS_TOKEN_ENV } from "../src/connections/matrix/start.ts";
import {
  retryDelay,
  RETRY_BASE_MS,
  RETRY_CAP_MS,
  superviseMatrixBridge,
  type SupervisedBridge,
  type SupervisorOptions,
} from "../src/connections/matrix/supervise.ts";
import type { LocalClientOptions, Server } from "../src/swp/server.ts";
import { required } from "../src/util/required.ts";
import { nextTurn, settled, turnsUntil, within } from "./support/matrix_homeserver.ts";
import { FakeDaemon, FakeMatrixBot } from "./support/matrix.ts";
import { testTmp } from "./support/tmp.ts";

const running: SupervisedBridge[] = [];

afterEach(async () => {
  jest.useRealTimers();
  for (const bridge of running.splice(0)) await bridge.stop();
});

const unknownToken = (): Error => Object.assign(new Error("[401] Invalid token"), { errcode: "M_UNKNOWN_TOKEN" });

interface Supervision {
  readonly bridge: SupervisedBridge;
  readonly logins: BotConfig[];
  readonly bots: FakeMatrixBot[];
  readonly warnings: string[];
  readonly retries: () => unknown[];
}

function supervise(
  login: (config: BotConfig) => Promise<FakeMatrixBot>,
  setup: { readonly matrix?: MatrixConfig; readonly retry?: SupervisorOptions["retry"] } = {},
): Supervision {
  const logins: BotConfig[] = [];
  const bots: FakeMatrixBot[] = [];
  const warnings: string[] = [];
  const retryWaits: unknown[] = [];
  const daemon = new FakeDaemon(["ada"]);
  const matrix = setup.matrix ?? {
    ...defaultMatrixConfig(),
    enabled: true,
    homeserver_url: "https://matrix.example.org",
    user_id: "@shore:example.org",
  };
  const bridge = superviseMatrixBridge({
    config: { app: { ...defaultAppConfig(), matrix }, dirs: { data: mkdtempSync(testTmp("shore-matrix-supervise-")) } } as unknown as LoadedConfig,
    server: {
      attachLocal: (options: LocalClientOptions) => daemon.attach(options.character ?? ""),
      characters: async () => (await daemon.roster()).map((name) => ({ name })),
    } as unknown as Server,
    env: { [ACCESS_TOKEN_ENV]: "token" },
    log: {
      warn: (message, fields) => {
        if (message === "Matrix bridge will retry") retryWaits.push(fields?.["in_ms"]);
        else warnings.push(fields === undefined ? message : `${message} ${JSON.stringify(fields)}`);
      },
    },
    login: async (config) => {
      logins.push(config);
      const bot = await login(config);
      bots.push(bot);
      return bot as unknown as MatrixBot;
    },
    ...(setup.retry === undefined ? {} : { retry: setup.retry }),
  });
  running.push(bridge);
  return { bridge, logins, bots, warnings, retries: () => [...retryWaits] };
}

const unreachable = async (): Promise<FakeMatrixBot> => {
  await nextTurn();
  throw new Error("ECONNREFUSED");
};

const healthy = (): Promise<FakeMatrixBot> => Promise.resolve(new FakeMatrixBot());

describe("the backoff", () => {
  test("it doubles from thirty seconds and stops at five minutes", () => {
    expect([0, 1, 2, 3, 4, 5].map((attempt) => retryDelay(attempt))).toEqual([
      30_000, 60_000, 120_000, 240_000, 300_000, 300_000,
    ]);
    expect([RETRY_BASE_MS, RETRY_CAP_MS, retryDelay(2, 1_000, 5_000), retryDelay(3, 1_000, 5_000)]).toEqual([
      30_000, 300_000, 4_000, 5_000,
    ]);
  });
});

describe("supervising the Matrix bridge", () => {
  test("a homeserver that cannot be reached is tried again after thirty seconds, then a minute, then two", async () => {
    jest.useFakeTimers();
    const { logins, retries } = supervise(unreachable);
    await turnsUntil(() => retries().length === 1, "the first retry being planned");
    jest.advanceTimersByTime(29_999);
    await nextTurn();
    expect(logins.length).toBe(1);
    jest.advanceTimersByTime(1);
    await turnsUntil(() => retries().length === 2, "the second retry being planned");
    jest.advanceTimersByTime(60_000);
    await turnsUntil(() => retries().length === 3, "the third retry being planned");
    expect([logins.length, retries()]).toEqual([3, [30_000, 60_000, 120_000]]);
  });

  test("a credential the homeserver rejects is not tried again, since it comes from the environment", async () => {
    const { bridge, logins, retries, warnings } = supervise(() => Promise.reject(unknownToken()));
    await within(bridge.done, "the supervisor giving up");
    expect([logins.length, retries(), warnings]).toEqual([
      1,
      [],
      [
        "Matrix bridge not started: Error: [401] Invalid token",
        `Matrix bridge disabled until the daemon restarts ${JSON.stringify({ error: "Error: [401] Invalid token" })}`,
      ],
    ]);
  });

  test("a section that is off is never tried, and never retried", async () => {
    const { bridge, logins, retries, warnings } = supervise(healthy, {
      matrix: { ...defaultMatrixConfig(), enabled: false },
    });
    await within(bridge.done, "the supervisor ending");
    expect([logins.length, retries(), warnings]).toEqual([0, [], []]);
  });

  test("a bridge whose sync dies is stopped, and stood back up once the backoff is over", async () => {
    jest.useFakeTimers();
    const { bots, retries } = supervise(healthy);
    await turnsUntil(() => bots.length === 1, "the first bridge");
    required(bots[0]).fault(new Error("the Matrix sync entered STOPPED"));
    await turnsUntil(() => retries().length === 1, "a retry being planned");
    expect([bots.map((b) => b.stopped), retries()]).toEqual([[true], [30_000]]);
    jest.advanceTimersByTime(30_000);
    await turnsUntil(() => bots.length === 2, "the second bridge");
    expect(bots.map((b) => b.stopped)).toEqual([true, false]);
  });

  test("a bridge whose credential is revoked stays down", async () => {
    const { bridge, bots, retries, warnings } = supervise(healthy);
    await turnsUntil(() => bots.length === 1, "the first bridge");
    required(bots[0]).fault(unknownToken());
    await within(bridge.done, "the supervisor giving up");
    expect([bots.map((b) => b.stopped), retries(), warnings]).toEqual([
      [true],
      [],
      [`Matrix bridge disabled until the daemon restarts ${JSON.stringify({ error: "Error: [401] Invalid token" })}`],
    ]);
  });

  test("a bridge that ends without a fault is not stood back up", async () => {
    const { bridge, bots, retries } = supervise(healthy);
    await turnsUntil(() => bots.length === 1, "the first bridge");
    required(bots[0]).stop();
    await within(bridge.done, "the supervisor ending");
    expect([bots.length, retries()]).toEqual([1, []]);
  });

  test.each([
    [300_000, 30_000],
    [299_999, 120_000],
  ])("a bridge that stayed up %pms before failing waits %pms to come back", async (upMs, waitMs) => {
    jest.useFakeTimers();
    let clock = 1_000_000;
    let tries = 0;
    const { bots, retries } = supervise(
      () => {
        tries += 1;
        return tries <= 2 ? unreachable() : healthy();
      },
      { retry: { now: () => clock } },
    );
    await turnsUntil(() => retries().length === 1, "the first retry being planned");
    jest.advanceTimersByTime(30_000);
    await turnsUntil(() => retries().length === 2, "the second retry being planned");
    jest.advanceTimersByTime(60_000);
    await turnsUntil(() => bots.length === 1, "the bridge coming up");
    clock += upMs;
    required(bots[0]).fault(new Error("the Matrix sync entered STOPPED"));
    await turnsUntil(() => retries().length === 3, "the next retry being planned");
    expect(retries()).toEqual([30_000, 60_000, waitMs]);
  });

  test("stopping cuts a backoff short, tries nothing more and leaves no timer behind", async () => {
    jest.useFakeTimers();
    const { bridge, logins, retries } = supervise(unreachable);
    await turnsUntil(() => retries().length === 1, "the first retry being planned");
    await within(bridge.stop(), "the supervisor stopping");
    expect([logins.length, jest.getTimerCount()]).toEqual([1, 0]);
  });

  test("stopping abandons a sign-in still in flight, and says nothing about it", async () => {
    const { bridge, logins, retries, warnings } = supervise(
      (config) =>
        new Promise<FakeMatrixBot>((_resolve, reject) => {
          config.signal?.addEventListener("abort", () => reject(new Error("abandoned")));
        }),
    );
    await turnsUntil(() => logins.length === 1, "the sign-in");
    await within(bridge.stop(), "the supervisor stopping");
    expect([logins.map((c) => c.signal?.aborted), retries(), warnings]).toEqual([[true], [], []]);
  });

  test("a bridge that comes up after the stop was asked for is stopped, not left running", async () => {
    const bot = new FakeMatrixBot();
    let admit: () => void = () => {};
    const { bridge, logins } = supervise(
      () =>
        new Promise<FakeMatrixBot>((resolve) => {
          admit = () => resolve(bot);
        }),
    );
    await turnsUntil(() => logins.length === 1, "the sign-in");
    const stopping = bridge.stop();
    admit();
    await within(stopping, "the supervisor stopping");
    expect(bot.stopped).toBe(true);
  });

  test("stopping a running bridge stops its bot, and returns once the supervisor is done", async () => {
    const { bridge, bots } = supervise(healthy);
    await turnsUntil(() => bots.length === 1, "the bridge coming up");
    const finished = settled(bridge.done);
    await bridge.stop();
    expect([finished(), bots.map((b) => b.stopped)]).toEqual([true, [true]]);
  });
});
