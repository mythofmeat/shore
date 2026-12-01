import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { defaultAppConfig, defaultMatrixConfig, type MatrixConfig } from "../src/config/app.ts";
import type { LoadedConfig } from "../src/config/loader.ts";
import type { BotConfig, MatrixBot } from "../src/connections/matrix/bot.ts";
import { RoomBindings } from "../src/connections/matrix/rooms.ts";
import {
  ACCESS_TOKEN_ENV,
  attemptMatrixBridge,
  DEVICE_ID_ENV,
  PASSWORD_ENV,
  readCredentials,
  unusableReason,
  type StartOptions,
  type StartOutcome,
} from "../src/connections/matrix/start.ts";
import type { LocalClientOptions, Server } from "../src/swp/server.ts";
import { CLIENT, closeHomeservers, fakeHomeserver } from "./support/matrix_homeserver.ts";
import { FakeDaemon, FakeMatrixBot } from "./support/matrix.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

const USER = "@shore:example.org";
const ROOM = "!room:example.org";
const NO_CREDENTIAL = `no Matrix credential: set $${ACCESS_TOKEN_ENV} or $${PASSWORD_ENV}`;

const started: StartOutcome[] = [];

beforeEach(() => {
  for (const level of ["debug", "info", "warn", "error", "log"] as const) {
    spyOn(console, level).mockImplementation(() => {});
  }
});

afterEach(async () => {
  for (const outcome of started.splice(0)) if (outcome.kind === "started") await outcome.handle.stop();
  mock.restore();
  await closeHomeservers();
});

function usable(overrides: Partial<MatrixConfig> = {}): MatrixConfig {
  return {
    ...defaultMatrixConfig(),
    enabled: true,
    homeserver_url: "https://matrix.example.org",
    user_id: USER,
    ...overrides,
  };
}

function loaded(matrix: MatrixConfig | undefined, data = mkdtempSync(testTmp("shore-matrix-start-"))): LoadedConfig {
  return { app: { ...defaultAppConfig(), matrix }, dirs: { data } } as unknown as LoadedConfig;
}

interface Attempt {
  readonly outcome: StartOutcome;
  readonly logins: BotConfig[];
  readonly attached: LocalClientOptions[];
  readonly warnings: string[];
  readonly daemon: FakeDaemon;
}

interface AttemptSetup {
  readonly matrix?: MatrixConfig | undefined;
  readonly data?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly bot?: FakeMatrixBot;
  readonly login?: (config: BotConfig) => Promise<MatrixBot>;
  readonly daemon?: FakeDaemon;
  readonly signal?: AbortSignal;
}

async function attempt(setup: AttemptSetup = {}): Promise<Attempt> {
  const logins: BotConfig[] = [];
  const attached: LocalClientOptions[] = [];
  const warnings: string[] = [];
  const daemon = setup.daemon ?? new FakeDaemon(["ada"]);
  const bot = setup.bot ?? new FakeMatrixBot();
  const server = {
    attachLocal: (options: LocalClientOptions) => {
      attached.push(options);
      return daemon.attach(options.character ?? "");
    },
    characters: async () => (await daemon.roster()).map((name) => ({ name })),
  } as unknown as Server;
  const options: StartOptions = {
    config: loaded("matrix" in setup ? setup.matrix : usable(), setup.data),
    server,
    env: setup.env ?? { [ACCESS_TOKEN_ENV]: "token" },
    log: {
      warn: (message, fields) => {
        warnings.push(fields === undefined ? message : `${message} ${JSON.stringify(fields)}`);
      },
    },
    login: (config) => {
      logins.push(config);
      return setup.login === undefined ? Promise.resolve(bot as unknown as MatrixBot) : setup.login(config);
    },
  };
  const outcome = await attemptMatrixBridge(options, setup.signal);
  started.push(outcome);
  return { outcome, logins, attached, warnings, daemon };
}

describe("Matrix credentials", () => {
  test("they come from the environment, trimmed, and a blank one is unset", () => {
    expect(readCredentials({ [ACCESS_TOKEN_ENV]: " token ", [PASSWORD_ENV]: "   ", [DEVICE_ID_ENV]: "DEV1" })).toEqual({
      accessToken: "token",
      password: undefined,
      deviceId: "DEV1",
    });
  });

  test("a token or a password is enough, and with neither both variables are named", () => {
    const none = { accessToken: undefined, password: undefined, deviceId: undefined };
    expect([
      unusableReason(usable(), { ...none, accessToken: "token" }),
      unusableReason(usable(), { ...none, password: "hunter2" }),
      unusableReason(usable(), none),
    ]).toEqual([undefined, undefined, NO_CREDENTIAL]);
  });
});

describe("attempting the Matrix bridge", () => {
  test("no [matrix] section, or one that is off, starts nothing and signs in to nothing", async () => {
    const absent = await attempt({ matrix: undefined });
    const off = await attempt({ matrix: usable({ enabled: false }) });
    expect([absent.outcome, absent.logins, off.outcome, off.logins]).toEqual([
      { kind: "off", reason: undefined },
      [],
      { kind: "off", reason: undefined },
      [],
    ]);
  });

  test("a section without a credential is off, says why, and signs in to nothing", async () => {
    const { outcome, logins, warnings } = await attempt({ env: {} });
    expect([outcome, logins, warnings]).toEqual([
      { kind: "off", reason: NO_CREDENTIAL },
      [],
      [`Matrix bridge not started: ${NO_CREDENTIAL}`],
    ]);
  });

  test("a data directory it cannot write to is off, says why, and signs in to nothing", async () => {
    const blocker = join(mkdtempSync(testTmp("shore-matrix-start-")), "file");
    writeFileSync(blocker, "");
    const { outcome, logins, warnings } = await attempt({ data: join(blocker, "data") });
    const reason = `cannot create database state: Error: ENOTDIR: not a directory, mkdir '${join(blocker, "data")}'`;
    expect([outcome, logins, warnings]).toEqual([{ kind: "off", reason }, [], [`Matrix bridge not started: ${reason}`]]);
  });

  test("the database is made before signing in", async () => {
    const data = mkdtempSync(testTmp("shore-matrix-start-"));
    const { outcome } = await attempt({ data, login: () => Promise.reject(new Error("unreachable")) });
    expect([outcome.kind, existsSync(join(data, "shore.db"))]).toEqual(["failed", true]);
  });

  test("signing in hands over the password, device, log and stop signal it was given", async () => {
    const stop = new AbortController();
    const { logins } = await attempt({
      env: { [PASSWORD_ENV]: "hunter2", [DEVICE_ID_ENV]: "DEV1" },
      signal: stop.signal,
    });
    expect(logins.map((config) => Object.keys(config).sort())).toEqual([
      ["deviceId", "homeserver", "log", "password", "signal", "userId"],
    ]);
    expect(logins.map((c) => [c.homeserver, c.userId, c.password, c.deviceId, c.signal === stop.signal])).toEqual([
      ["https://matrix.example.org", USER, "hunter2", "DEV1", true],
    ]);
  });

  test("a bot that cannot start is a failure, and says so", async () => {
    const bot = new FakeMatrixBot();
    const refusal = new Error("the homeserver said no");
    bot.failsToStart = refusal;
    const { outcome, warnings } = await attempt({ bot });
    expect([outcome, warnings]).toEqual([
      { kind: "failed", error: refusal },
      ["Matrix bridge not started: Error: the homeserver said no"],
    ]);
  });

  test("a sign-in that fails after the stop was asked for is a failure nobody is told about", async () => {
    const stop = new AbortController();
    stop.abort();
    const refusal = new Error("abandoned");
    const { outcome, warnings } = await attempt({ signal: stop.signal, login: () => Promise.reject(refusal) });
    expect([outcome, warnings]).toEqual([{ kind: "failed", error: refusal }, []]);
  });

  test("a started bridge binds the configured room to the only character and says so", async () => {
    const bot = new FakeMatrixBot();
    bot.aliases.set("#lobby:example.org", "!lobby:example.org");
    const { outcome } = await attempt({ bot, matrix: usable({ room_id: "#lobby:example.org" }) });
    expect(outcome.kind).toBe("started");
    await until(() => bot.notices("!lobby:example.org").length > 0, "the room being bound");
    expect(bot.notices("!lobby:example.org")).toEqual(["This room is now bound to **ada**."]);
  });

  test("a started bridge attaches a bridge session for each room bound in its data directory", async () => {
    const data = mkdtempSync(testTmp("shore-matrix-start-"));
    const { outcome } = await attempt({ data, login: () => Promise.reject(new Error("first run")) });
    expect(outcome.kind).toBe("failed");
    new RoomBindings(join(data, "matrix", "rooms.json")).bind(ROOM, "ada");
    const { attached, daemon } = await attempt({ data });
    await until(() => daemon.sessions.length > 0, "the session attaching");
    expect(attached.map(({ clientType, clientName, capabilities, character }) => ({ clientType, clientName, capabilities, character }))).toEqual([
      {
        clientType: "bridge",
        clientName: "shore-matrix/ada",
        capabilities: ["streaming", "history-deltas", "multimodal-tool-results"],
        character: "ada",
      },
    ]);
  });

  test("the bridge's own troubles go to the daemon's log", async () => {
    const data = mkdtempSync(testTmp("shore-matrix-start-"));
    await attempt({ data, login: () => Promise.reject(new Error("first run")) });
    new RoomBindings(join(data, "matrix", "rooms.json")).bind(ROOM, "ada");
    const daemon = new FakeDaemon(["ada"]);
    daemon.unreachable.add("ada");
    const { warnings } = await attempt({ data, daemon });
    await until(() => warnings.length > 0, "the bridge's warning");
    expect(warnings).toEqual([
      `could not attach a daemon session for a room ${JSON.stringify({ room_id: ROOM, character: "ada", error: "Error: ada is not answering" })}`,
    ]);
  });

  test("stopping a started bridge stops its bot and waits for the bridge to let go of every session", async () => {
    const bot = new FakeMatrixBot();
    const data = mkdtempSync(testTmp("shore-matrix-start-"));
    await attempt({ data, login: () => Promise.reject(new Error("first run")) });
    new RoomBindings(join(data, "matrix", "rooms.json")).bind(ROOM, "ada");
    const { outcome, daemon } = await attempt({ data, bot });
    await until(() => daemon.sessions.length > 0, "the session attaching");
    if (outcome.kind !== "started") throw new Error(`expected a started bridge, got ${outcome.kind}`);
    await outcome.handle.stop();
    expect([bot.stopped, daemon.sessions.map((s) => s.detached)]).toEqual([true, [true]]);
  });

  test("the bridge's faults are the bot's", async () => {
    const bot = new FakeMatrixBot();
    const { outcome } = await attempt({ bot });
    if (outcome.kind !== "started") throw new Error(`expected a started bridge, got ${outcome.kind}`);
    const fault = new Error("sync died");
    bot.fault(fault);
    expect(await outcome.handle.faulted).toBe(fault);
  });

  test("without a login of its own it signs in to the configured homeserver and posts there", async () => {
    const homeserver = await fakeHomeserver();
    const options: StartOptions = {
      config: loaded(usable({ homeserver_url: homeserver.url, room_id: ROOM })),
      server: {
        attachLocal: () => Promise.reject(new Error("no daemon")),
        characters: () => Promise.resolve([{ name: "ada" }]),
      } as unknown as Server,
      env: { [ACCESS_TOKEN_ENV]: "token" },
    };
    const outcome = await attemptMatrixBridge(options);
    started.push(outcome);
    expect(outcome.kind).toBe("started");
    await until(() => homeserver.asked("PUT", `${CLIENT}/rooms/${ROOM}/send/`).length > 0, "the bridge's notice");
    expect(homeserver.asked("PUT", `${CLIENT}/rooms/${ROOM}/send/`).map((r) => [r.authorization, (r.json as { body: string }).body])).toEqual([
      ["Bearer token", "This room is now bound to **ada**."],
    ]);
  });
});
