import { afterEach, expect, jest, spyOn, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { shoreLog } from "../src/log.ts";
import { AcpError } from "../src/llm/acp/client.ts";
import { AGY_IDLE_STOP_MS, AGY_LOG_READ_EVERY_MS, AgyConnection, AgyUnavailable, closeAgy, sharedAgyConnection, type AgyLocator } from "../src/llm/providers/agy_connection.ts";
import { resolveShoreDirs } from "../src/config/dirs.ts";
import { AGY_NO_TURN_FOR_CALL, agyHooksFile } from "../src/llm/providers/agy_hooks.ts";
import { AGY_NO_TURN } from "../src/llm/providers/agy_mcp.ts";
import { agentFile, agyDataRoot, agyEnvironment, agyPaths, agyRoot, type AgyRun } from "../src/llm/providers/agy_profile.ts";
import { fakeAcp, type FakeAcp, type FakeAcpScript } from "../src/testing/fake_acp_agent.ts";
import { CharacterUserError } from "../src/tools/character_user.ts";
import { required } from "../src/util/required.ts";
import { selfLauncher } from "../src/tools/self_desk.ts";
import { agyHookUrl, agyOnPath, fakeToolServer, noAgyRuns, noAgyServe } from "./support/agy.ts";
import { restoreTestEnv, setTestEnv, unsetTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

afterEach(() => {
  restoreTestEnv();
});

let folders = 0;

function fresh(): string {
  folders += 1;
  return testTmp(`agy-connection-${String(folders)}`);
}

function program(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, 0o755);
  return path;
}

const AGY = "/opt/agy/bin/agy";
const STRIPPED = ["--inh-caps=-all", "--ambient-caps=-all", "--"];

function found(looked: string[] = []): AgyLocator {
  return {
    installed: () => Promise.reject(new Error("an installed agy was looked for")),
    executable: () => {
      looked.push("executable");
      return Promise.resolve(AGY);
    },
    updated: agyOnPath.updated,
  };
}

function open(script: FakeAcpScript = {}, answerWithinMs?: number, run: AgyRun = noAgyRuns): { fake: FakeAcp; connection: AgyConnection; root: string } {
  folders += 1;
  const root = testTmp(`agy-connection-${String(folders)}`);
  const fake = fakeAcp(script);
  return {
    fake, root,
    connection: new AgyConnection({ agy: agyOnPath, run, serve: noAgyServe, start: fake.start, root: () => root, env: () => ({ PATH: "/usr/bin", HOME: "/home/ada" }), ...(answerWithinMs === undefined ? {} : { answerWithinMs }) }),
  };
}

async function turnOfTheLoop(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

function unanswered(method: string, root: string): string {
  return `agy did not answer Shore's ${method} request, so Shore starts it afresh. agy's log is at ${agyPaths(root).log}`;
}

test("the first session starts agy once in its own folder with the environment given, says hello as a client that reads no files and runs no terminals, and later sessions reuse the process", async () => {
  const { fake, connection, root } = open();
  const paths = agyPaths(root);
  mkdirSync(root, { recursive: true });
  writeFileSync(paths.log, "left by an earlier run\n");
  const first = await connection.session({ systemPrompt: "You are Ada." });
  const second = await connection.session({ systemPrompt: "You are Bea.", mcp: true });
  expect(fake.started).toEqual([{
    command: ["agy", "acp", "--gemini-dir", paths.profile, "--agent", "shore", "--log-file", paths.log],
    cwd: paths.cwd,
    env: { PATH: "/usr/bin", HOME: "/home/ada" },
  }]);
  expect(existsSync(paths.cwd)).toBe(true);
  expect(readFileSync(paths.log, "utf8").startsWith("I1207 fake agy started\n")).toBe(true);
  expect(second.client).toBe(first.client);
  expect(await connection.client()).toBe(first.client);
  expect(first.session.sessionId).toBe("fake-session-1");
  expect(second.session.configOptions?.map((option) => option.id)).toEqual(["model", "thought_level", "mode"]);
  expect(fake.received).toEqual([
    {
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "shore", version: "1" } },
    },
    { jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: paths.cwd, mcpServers: [] } },
    { jsonrpc: "2.0", id: 3, method: "session/new", params: { cwd: paths.cwd, mcpServers: [] } },
  ]);
  expect(fake.sessions).toEqual([
    { sessionId: "fake-session-1", cwd: paths.cwd, agent: agentFile("You are Ada."), loads: [] },
    { sessionId: "fake-session-2", cwd: paths.cwd, agent: agentFile("You are Bea.", [], true), loads: [] },
  ]);
});

test("sessions asked for at the same moment each get their own system prompt", async () => {
  const { fake, connection } = open();
  const made = await Promise.all(["Ada", "Bea", "Cy"].map((name) => connection.session({ systemPrompt: `You are ${name}.` })));
  expect(fake.started).toHaveLength(1);
  expect(made.map((one) => fake.sessions.find((session) => session.sessionId === one.session.sessionId)?.agent)).toEqual([
    agentFile("You are Ada."), agentFile("You are Bea."), agentFile("You are Cy."),
  ]);
});

test("an agy that is not signed in fails the session as unavailable, saying how to sign in, and any other refusal is passed on as it is", async () => {
  const signedOut = open({ signedOut: true });
  const error = await rejectionOf(signedOut.connection.session({ systemPrompt: "x" }));
  expect(error).toBeInstanceOf(AgyUnavailable);
  expect(error).toMatchObject({
    name: "AgyUnavailable",
    kind: "launch_failed",
    message: "agy is not signed in to a Google account. Sign in with `shore provider auth login agy`",
  });
  expect((error as Error).cause).toBeInstanceOf(AcpError);
  const broken = open({ sessionError: { code: -32603, message: "Internal error" } });
  const other = await rejectionOf(broken.connection.session({ systemPrompt: "x" }));
  expect(other).toBeInstanceOf(AcpError);
  expect(other).toMatchObject({ code: -32603, message: "session/new: Internal error" });
});

test("a session whose agent file agy did not take fails before any turn, and the next session is judged on its own log lines", async () => {
  const { fake, connection } = open({ refuseAgent: 1 });
  const error = await rejectionOf(connection.session({ systemPrompt: "x" }));
  expect(error).toBeInstanceOf(AgyUnavailable);
  expect((error as Error).message).toBe("agy did not accept the agent file Shore wrote for it, so the turn was not sent. This agy version may be one Shore does not work with yet");
  expect((await connection.session({ systemPrompt: "y" })).session.sessionId).toBe("fake-session-2");
  expect(fake.started).toHaveLength(1);
});

test("an agy that writes no log is taken at its word", async () => {
  const { connection, root } = open({ noLog: true, refuseAgent: 1 });
  expect((await connection.session({ systemPrompt: "x" })).session.sessionId).toBe("fake-session-1");
  expect(existsSync(agyPaths(root).log)).toBe(false);
});

test("an agy that can't be started fails as unavailable with the reason, and the next session tries again", async () => {
  const fake = fakeAcp();
  let attempts = 0;
  let looked = 0;
  const connection = new AgyConnection({
    agy: {
      installed: agyOnPath.installed,
      executable: () => {
        looked += 1;
        return Promise.resolve("agy");
      },
      updated: agyOnPath.updated,
    },
    root: () => testTmp("agy-connection-missing"),
    env: () => ({}),
    start: (command) => {
      attempts += 1;
      if (attempts === 1) throw new Error('Executable not found in $PATH: "agy"');
      return fake.start(command);
    },
  });
  const error = await rejectionOf(connection.session({ systemPrompt: "x" }));
  expect(error).toBeInstanceOf(AgyUnavailable);
  expect(error).toMatchObject({
    kind: "launch_failed",
    message: 'agy could not be started from agy (Executable not found in $PATH: "agy"). Set SHORE_AGY_PATH to run an agy you installed yourself',
  });
  expect(looked).toBe(1);
  expect((await connection.session({ systemPrompt: "x" })).session.sessionId).toBe("fake-session-1");
  expect(attempts).toBe(2);
  expect(looked).toBe(2);
});

test("Shore looks for agy once and starts every command of its own from where it found it", async () => {
  const root = fresh();
  const paths = agyPaths(root);
  const fake = fakeAcp({ uuids: true });
  const looked: string[] = [];
  const ran: string[][] = [];
  const read: string[][] = [];
  const connection = new AgyConnection({
    agy: found(looked),
    run: (command) => {
      ran.push(command);
      return Promise.resolve();
    },
    read: (command) => {
      read.push(command);
      return Promise.resolve({ code: 0, out: "", err: "" });
    },
    serve: noAgyServe, start: fake.start, root: () => root, env: () => ({}),
  });
  await Promise.all([connection.account(), connection.session({ systemPrompt: "x" })]);
  connection.end(SESSION_1);
  await until(() => ran.length > 0, "the removal");
  expect(looked).toStrictEqual(["executable"]);
  expect(fake.started.map((spec) => spec.command)).toStrictEqual([[AGY, "acp", "--gemini-dir", paths.profile, "--agent", "shore", "--log-file", paths.log]]);
  expect(read).toStrictEqual([[AGY, "usage"]]);
  expect(ran).toStrictEqual([[AGY, "conversations", "clean", "--yes", SESSION_1]]);
  await connection.tidy();
  expect(ran.slice(1)).toStrictEqual([[AGY, "conversations", "clean", "--yes", "--older-than", "30d"]]);
  expect(looked).toStrictEqual(["executable"]);
});

test("when no agy can be found or downloaded, what needed it fails as unavailable with the reason, and the next thing to need it looks again", async () => {
  const root = fresh();
  const fake = fakeAcp();
  const missing = new Error("agy could not be downloaded: the release server answered 503. Set SHORE_AGY_PATH to run an agy you installed yourself.");
  const answers: (string | Error)[] = [missing, AGY];
  const connection = new AgyConnection({
    agy: {
      installed: agyOnPath.installed,
      executable: () => {
        const answer = required(answers.shift());
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
      updated: agyOnPath.updated,
    },
    run: noAgyRuns, serve: noAgyServe, start: fake.start, root: () => root, env: () => ({}),
  });
  const error = await rejectionOf(connection.session({ systemPrompt: "x" }));
  expect(error).toBeInstanceOf(AgyUnavailable);
  expect(error).toMatchObject({ kind: "launch_failed", message: missing.message, cause: missing });
  expect(fake.started).toHaveLength(0);
  expect((await connection.session({ systemPrompt: "x" })).session.sessionId).toBe("fake-session-1");
  expect(fake.started[0]?.command[0]).toBe(AGY);
  expect(answers).toHaveLength(0);
});

test("a session ended before Shore has looked for agy is removed by an agy that is already there, and with none there nothing is run or downloaded", async () => {
  const root = fresh();
  const ran: string[][] = [];
  const refused = new Error('SHORE_AGY_PATH must be an absolute path to an agy executable, not "agy"');
  const there: (string | undefined | Error)[] = ["/usr/bin/agy", undefined, refused];
  const connection = new AgyConnection({
    agy: {
      installed: () => {
        const answer = there.shift();
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
      executable: () => Promise.reject(new Error("an agy to run was looked for")),
      updated: agyOnPath.updated,
    },
    run: (command) => {
      ran.push(command);
      return Promise.resolve();
    },
    serve: noAgyServe, root: () => root, env: () => ({}),
  });
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    connection.end(SESSION_1);
    await until(() => ran.length > 0, "the removal");
    expect(ran).toStrictEqual([["/usr/bin/agy", "conversations", "clean", "--yes", SESSION_1]]);
    connection.end(SESSION_2);
    await until(() => there.length === 1, "the second look");
    await turnOfTheLoop();
    expect(warned).not.toHaveBeenCalled();
    connection.end(SESSION_2);
    await until(() => warned.mock.calls.length > 0, "the warning");
    expect(warned.mock.calls).toStrictEqual([[`agy: could not have agy remove conversations it has stored (${refused.message}); they stay in ${agyPaths(root).profile}`]]);
    expect(ran).toHaveLength(1);
  } finally {
    warned.mockRestore();
  }
});

test("when the daemon has capabilities to pass on, agy's server keeps them, since Shore starts each command it runs as the character's user or without them, and its account reading and its tidying are each started without them", async () => {
  const root = fresh();
  const paths = agyPaths(root);
  const tools = fresh();
  const bare = [program(tools, "setpriv"), ...STRIPPED, AGY];
  const fake = fakeAcp({ uuids: true });
  const ran: string[][] = [];
  const read: string[][] = [];
  const connection = new AgyConnection({
    agy: found(),
    ambient: () => true,
    run: (command) => {
      ran.push(command);
      return Promise.resolve();
    },
    read: (command) => {
      read.push(command);
      return Promise.resolve({ code: 0, out: "", err: "" });
    },
    serve: noAgyServe, start: fake.start, root: () => root, env: () => ({ PATH: tools }),
  });
  await connection.account();
  await connection.session({ systemPrompt: "x" });
  await connection.tidy();
  connection.end(SESSION_1);
  await until(() => ran.length > 1, "the removal");
  expect(fake.started).toStrictEqual([{ command: [AGY, "acp", "--gemini-dir", paths.profile, "--agent", "shore", "--log-file", paths.log], cwd: paths.cwd, env: { PATH: tools } }]);
  expect(read).toStrictEqual([[...bare, "usage"]]);
  expect(ran).toStrictEqual([[...bare, "conversations", "clean", "--yes", "--older-than", "30d"], [...bare, "conversations", "clean", "--yes", SESSION_1]]);
});

test("a daemon with capabilities to pass on and no setpriv to drop them with still starts agy's server, and does not run agy's other commands, saying what is missing", async () => {
  const root = fresh();
  const fake = fakeAcp();
  const looked: string[] = [];
  const connection = new AgyConnection({ agy: found(looked), ambient: () => true, run: noAgyRuns, serve: noAgyServe, start: fake.start, root: () => root, env: () => ({ PATH: join(root, "nothing") }) });
  await connection.session({ systemPrompt: "x" });
  expect(fake.started.map((started) => started.command.slice(0, 2))).toStrictEqual([[AGY, "acp"]]);
  const error = await rejectionOf(connection.account());
  expect(error).toBeInstanceOf(AgyUnavailable);
  expect((error as Error).message).toBe("starting tools as another user, or without the daemon's capabilities, needs setpriv from util-linux, and it is not on PATH");
  expect((error as Error).cause).toBeInstanceOf(CharacterUserError);
  await rejectionOf(connection.account());
  expect(looked).toStrictEqual(["executable"]);
});

test("left to itself, a connection runs the agy SHORE_AGY_PATH names, and without one the agy on the daemon's PATH or the one in its cache, whichever tells it a version Shore works with", async () => {
  setTestEnv("SHORE_AGY_PATH", "/srv/agy/bin/agy");
  const named = fakeAcp();
  const own = fresh();
  const ran: string[][] = [];
  const first = new AgyConnection({
    run: (command) => {
      ran.push(command);
      return Promise.resolve();
    },
    serve: noAgyServe, start: named.start, root: () => own, env: () => ({}), ambient: () => false,
  });
  first.end(SESSION_1);
  await until(() => ran.length > 0, "the removal");
  expect(ran).toStrictEqual([["/srv/agy/bin/agy", "conversations", "clean", "--yes", SESSION_1]]);
  await first.client();
  expect(named.started[0]?.command[0]).toBe("/srv/agy/bin/agy");

  unsetTestEnv("SHORE_AGY_PATH");
  const bin = fresh();
  const onPath = program(bin, "agy");
  setTestEnv("PATH", bin);
  const tools = fresh();
  const setpriv = program(tools, "setpriv");
  const root = fresh();
  const home = agyPaths(root).home;
  const seen: unknown[] = [];
  const pathed = fakeAcp();
  const tidied: string[][] = [];
  const second = new AgyConnection({
    run: (command) => {
      tidied.push(command);
      return Promise.resolve();
    },
    serve: noAgyServe, start: pathed.start, root: () => root, env: () => ({ PATH: tools, TZ: "UTC" }), ambient: () => true,
    read: (command, env) => {
      seen.push([command, env, existsSync(home)]);
      return Promise.resolve({ code: 0, out: "1.5.32\n", err: "" });
    },
  });
  expect(existsSync(root)).toBe(false);
  second.end(SESSION_2);
  await until(() => tidied.length > 0, "the removal");
  const probe = [[setpriv, ...STRIPPED, onPath, "--version"], { PATH: tools, TZ: "UTC", HOME: home }, true];
  expect(seen).toStrictEqual([probe]);
  expect(tidied).toStrictEqual([[setpriv, ...STRIPPED, onPath, "conversations", "clean", "--yes", SESSION_2]]);
  await second.client();
  expect(seen).toStrictEqual([probe, probe]);
  expect(pathed.started[0]?.command.slice(0, 2)).toStrictEqual([onPath, "acp"]);

  setTestEnv("PATH", join(bin, "nothing"));
  const cached = fresh();
  const kept = fakeAcp();
  const third = new AgyConnection({
    run: noAgyRuns, serve: noAgyServe, start: kept.start, root: () => cached, env: () => ({}), ambient: () => false,
    read: (command) => Promise.resolve({ code: command[0] === join(cached, "bin", "agy") ? 0 : 1, out: "1.5.32\n", err: "" }),
  });
  await third.client();
  expect(kept.started[0]?.command[0]).toBe(join(cached, "bin", "agy"));
});

test("an agy older than the oldest version Shore works with is stopped and refused by version", async () => {
  const { fake, connection } = open({ version: "1.5.31" });
  const error = await rejectionOf(connection.session({ systemPrompt: "x" }));
  expect(error).toBeInstanceOf(AgyUnavailable);
  expect((error as Error).message).toBe("agy 1.5.31 is older than 1.5.32, the oldest version Shore works with. Update agy");
  expect(fake.kills).toBe(1);
  expect(fake.sessions).toEqual([]);
});

test("after agy exits, the next session starts it again", async () => {
  const { fake, connection } = open();
  const first = await connection.session({ systemPrompt: "x" });
  first.client.close();
  await first.client.finished;
  await Bun.sleep(5);
  const second = await connection.session({ systemPrompt: "x" });
  expect(second.client).not.toBe(first.client);
  expect(fake.started).toHaveLength(2);
  expect(fake.sessions.map((session) => session.sessionId)).toEqual(["fake-session-1", "fake-session-2"]);
});

test("left to itself, a connection starts agy with the narrow environment, not the daemon's own", async () => {
  setTestEnv("SHORE_AGY_TEST_SECRET", "sk-secret");
  const fake = fakeAcp();
  const connection = new AgyConnection({ agy: agyOnPath, run: noAgyRuns, serve: noAgyServe, start: fake.start, root: () => testTmp("agy-connection-env") });
  await connection.client();
  expect(fake.started[0]?.env).toEqual(agyEnvironment());
  expect(fake.started[0]?.env).not.toHaveProperty("SHORE_AGY_TEST_SECRET");
});

test("an agy that has not answered its first request after thirty seconds is stopped and reported with where its log is", async () => {
  const { fake, connection, root } = open({ silent: ["initialize"] });
  jest.useFakeTimers();
  try {
    const refused = rejectionOf(connection.session({ systemPrompt: "x" }));
    for (let turn = 0; turn < 40 && fake.received.length === 0; turn += 1) await Promise.resolve();
    expect(fake.started).toHaveLength(1);
    jest.advanceTimersByTime(29_999);
    expect(fake.kills).toBe(0);
    jest.advanceTimersByTime(1);
    const error = await refused;
    expect(fake.kills).toBe(1);
    expect(error).toBeInstanceOf(AgyUnavailable);
    expect((error as Error).message).toBe(unanswered("initialize", root));
  } finally {
    jest.useRealTimers();
  }
});

test("an agy that does not answer a request for a session is stopped the same way, and the next session starts it again", async () => {
  const script: FakeAcpScript = { silent: ["session/new"] };
  const { fake, connection, root } = open(script, 50);
  const error = await rejectionOf(connection.session({ systemPrompt: "x" }));
  expect(error).toBeInstanceOf(AgyUnavailable);
  expect((error as Error).message).toBe(unanswered("session/new", root));
  expect(fake.kills).toBe(1);
  script.silent = [];
  expect((await connection.session({ systemPrompt: "x" })).session.sessionId).toBe("fake-session-1");
  expect(fake.started.length).toBe(2);
  expect(fake.kills).toBe(1);
});

test("an agy that answers in time is left running however long ago that was, and an error it answers with is passed on", async () => {
  const { fake, connection } = open();
  jest.useFakeTimers();
  try {
    const { client } = await connection.session({ systemPrompt: "x" });
    expect(await connection.request<unknown>(client, "session/close", { sessionId: "fake-session-1" })).toEqual({});
    const refused = await rejectionOf(connection.request(client, "session/load", { sessionId: "gone" }));
    expect(refused).toBeInstanceOf(AcpError);
    jest.advanceTimersByTime(120_000);
    expect(fake.kills).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

function asked(fake: FakeAcp): unknown[] {
  return fake.received.filter((message) => message.method !== "initialize" && message.method !== "session/new").map(({ method, params }) => [method, params]);
}

test("a session the running agy already holds is handed back as it is, and one it does not hold is loaded into it", async () => {
  const { fake, connection, root } = open();
  const made = await connection.session({ systemPrompt: "x" });
  expect(await connection.load("fake-session-1", { systemPrompt: "y" })).toBe(made);
  expect(asked(fake)).toEqual([]);
  expect(readFileSync(agyPaths(root).agentFile, "utf8")).toBe(agentFile("x"));
  made.client.close();
  await made.client.finished;
  await Bun.sleep(5);
  const loaded = await connection.load("fake-session-1", { systemPrompt: "You are Ada.", mcp: true });
  expect(fake.sessions[0]?.loads).toStrictEqual([agentFile("You are Ada.", [], true)]);
  expect(loaded.client).toBe(await connection.client());
  expect(loaded.client).not.toBe(made.client);
  expect(loaded.session.sessionId).toBe("fake-session-1");
  expect(loaded.session.configOptions?.map((option) => option.id)).toEqual(["model", "thought_level", "mode"]);
  expect(await connection.load("fake-session-1", { systemPrompt: "x" })).toBe(loaded);
  expect(asked(fake)).toEqual([["session/load", { sessionId: "fake-session-1", cwd: agyPaths(root).cwd, mcpServers: [] }]]);
  const refused = await rejectionOf(connection.load("never-made", { systemPrompt: "x" }));
  expect(refused).toBeInstanceOf(AcpError);
  expect(asked(fake).slice(1)).toEqual([["session/load", { sessionId: "never-made", cwd: agyPaths(root).cwd, mcpServers: [] }]]);
  expect(connection.paths).toEqual(agyPaths(root));
});

test("a copy of a session is made with the agent file of the session it copies written for agy, in the folder it is to work in, and is held like one made; agy refusing to copy one fails with its reason", async () => {
  const { fake, connection, root } = open();
  await connection.session({ systemPrompt: "x" });
  const copy = await connection.fork("fake-session-1", { systemPrompt: "You are Ada.", tools: ["read_file"], cwd: "/w" });
  expect(copy.session.sessionId).toBe("fake-fork-1");
  expect(copy.client).toBe(await connection.client());
  expect(fake.forks).toEqual([{ sessionId: "fake-fork-1", from: "fake-session-1", agent: agentFile("You are Ada.", ["read_file"]) }]);
  expect(await connection.load("fake-fork-1", { systemPrompt: "y" })).toBe(copy);
  await connection.fork("fake-fork-1", { systemPrompt: "z" });
  expect(asked(fake)).toEqual([
    ["session/fork", { sessionId: "fake-session-1", cwd: "/w", mcpServers: [] }],
    ["session/fork", { sessionId: "fake-fork-1", cwd: agyPaths(root).cwd, mcpServers: [] }],
  ]);
  const refused = await rejectionOf(connection.fork("never-made", { systemPrompt: "x" }));
  expect(refused).toBeInstanceOf(AcpError);
  expect((refused as Error).message).toBe("session/fork: Session not found: never-made");
});

test("putting a session away closes it in agy and lets it go, so the next turn loads it again, and one agy does not hold is put away without a word to agy", async () => {
  const { fake, connection } = open();
  const made = await connection.session({ systemPrompt: "x" });
  connection.unload("fake-session-1");
  connection.unload("fake-session-1");
  connection.unload("never-made");
  await until(() => asked(fake).length > 0, "the close");
  const loaded = await connection.load("fake-session-1", { systemPrompt: "x" });
  expect(loaded).not.toBe(made);
  expect(fake.received.filter((message) => message.method === "session/close" || message.method === "session/load").map((message) => [message.method, message.params?.["sessionId"]])).toEqual([["session/close", "fake-session-1"], ["session/load", "fake-session-1"]]);
  expect(fake.sessions.map((session) => session.sessionId)).toEqual(["fake-session-1"]);
  const refusing = open({ noClose: true });
  await refusing.connection.session({ systemPrompt: "x" });
  refusing.connection.unload("fake-session-1");
  await until(() => asked(refusing.fake).length > 0, "the refused close");
  await turnOfTheLoop();
  expect((await refusing.connection.load("fake-session-1", { systemPrompt: "x" })).session.sessionId).toBe("fake-session-1");
});

test("a session is made, and loaded, with the tools of agy's own it is to have and in the folder it is to work in, and in agy's empty folder when none is named", async () => {
  const { fake, connection, root } = open();
  const made = await connection.session({ systemPrompt: "x", tools: ["run_command", "read_file"], cwd: "/w" });
  await connection.session({ systemPrompt: "y", tools: ["read_file"], mcp: true });
  expect(fake.sessions).toEqual([
    { sessionId: "fake-session-1", cwd: "/w", agent: agentFile("x", ["run_command", "read_file"]), loads: [] },
    { sessionId: "fake-session-2", cwd: agyPaths(root).cwd, agent: agentFile("y", ["read_file"], true), loads: [] },
  ]);
  made.client.close();
  await made.client.finished;
  await Bun.sleep(5);
  await connection.load("fake-session-1", { systemPrompt: "x", tools: ["run_command"], cwd: "/w2" });
  await connection.load("fake-session-2", { systemPrompt: "y", tools: ["read_file"], mcp: true });
  expect(fake.sessions.map((session) => session.loads)).toStrictEqual([[agentFile("x", ["run_command"])], [agentFile("y", ["read_file"], true)]]);
  expect(asked(fake)).toEqual([
    ["session/load", { sessionId: "fake-session-1", cwd: "/w2", mcpServers: [] }],
    ["session/load", { sessionId: "fake-session-2", cwd: agyPaths(root).cwd, mcpServers: [] }],
  ]);
});

test("a session loaded and a session made at the same moment each have agy read the agent file written for them", async () => {
  const { fake, connection } = open();
  const made = await connection.session({ systemPrompt: "x" });
  made.client.close();
  await made.client.finished;
  await Bun.sleep(5);
  const [loaded, other] = await Promise.all([
    connection.load("fake-session-1", { systemPrompt: "You are Ada." }),
    connection.session({ systemPrompt: "You are Bea.", mcp: true }),
  ]);
  expect([loaded.session.sessionId, other.session.sessionId]).toStrictEqual(["fake-session-1", "fake-session-2"]);
  expect(fake.sessions.map((session) => [session.agent, session.loads])).toStrictEqual([
    [agentFile("x"), [agentFile("You are Ada.")]],
    [agentFile("You are Bea.", [], true), []],
  ]);
});

test("an option is set on a session only when it differs from what the session has, and what agy answers is what the session has from then on", async () => {
  const { fake, connection } = open();
  const opened = await connection.session({ systemPrompt: "x" });
  await connection.configure(opened, "thought_level", undefined);
  await connection.configure(opened, "thought_level", "high");
  await connection.configure(opened, "model", "gemini-4-hydrogen");
  expect(asked(fake)).toEqual([]);
  await connection.configure(opened, "thought_level", "low");
  await connection.configure(opened, "thought_level", "low");
  expect(asked(fake)).toEqual([["session/set_config_option", { sessionId: "fake-session-1", configId: "thought_level", value: "low" }]]);
  expect(opened.session.configOptions?.find((option) => option.id === "thought_level")?.currentValue).toBe("low");
  expect((await connection.load("fake-session-1", { systemPrompt: "x" })).session.configOptions?.find((option) => option.id === "thought_level")?.currentValue).toBe("low");
  await connection.configure(opened, "thought_level", "high");
  expect(asked(fake)).toHaveLength(2);
});

test("ending a session closes it in agy once, and a session agy is not holding is left alone", async () => {
  const { fake, connection } = open();
  await connection.session({ systemPrompt: "x" });
  await connection.session({ systemPrompt: "y" });
  connection.end("fake-session-1");
  connection.end("fake-session-1");
  connection.end("never-made");
  expect(asked(fake)).toEqual([["session/close", { sessionId: "fake-session-1" }]]);
  await connection.load("fake-session-1", { systemPrompt: "x" });
  expect(asked(fake).slice(1)).toEqual([["session/load", { sessionId: "fake-session-1", cwd: connection.paths.cwd, mcpServers: [] }]]);
  expect(await connection.load("fake-session-2", { systemPrompt: "y" })).toBe(await connection.load("fake-session-2", { systemPrompt: "y" }));
  expect(asked(fake)).toHaveLength(2);
});

const SESSION_1 = "00000000-0000-4000-8000-000000000001";
const SESSION_2 = "00000000-0000-4000-8000-000000000002";
const NEVER_HELD = "0000ABCD-0000-4000-8000-00000000abcd";

function cleaning(id: string): string[] {
  return ["agy", "conversations", "clean", "--yes", id];
}

test("tidying has agy remove the conversations in Shore's profile that nothing has used for thirty days, once there is a profile, and starting agy removes nothing", async () => {
  const ran: unknown[] = [];
  const { fake, connection, root } = open({}, undefined, (command, env) => {
    ran.push([command, env]);
    return Promise.resolve();
  });
  await connection.tidy();
  expect(ran).toEqual([]);
  expect(existsSync(root)).toBe(false);
  await connection.session({ systemPrompt: "x" });
  expect(ran).toEqual([]);
  await connection.tidy();
  expect(ran).toEqual([[["agy", "conversations", "clean", "--yes", "--older-than", "30d"], { PATH: "/usr/bin", HOME: agyPaths(root).home }]]);
  expect(fake.started).toHaveLength(1);
});

test("an ended session is closed and then removed with agy's own command, one removal at a time, whether or not agy was holding it", async () => {
  const ran: string[][] = [];
  const first = Promise.withResolvers<void>();
  const run: AgyRun = async (command) => {
    ran.push(command);
    if (command.at(-1) === SESSION_1) await first.promise;
  };
  const { fake, connection } = open({ uuids: true }, undefined, run);
  await connection.session({ systemPrompt: "x" });
  await connection.session({ systemPrompt: "y" });
  connection.end(SESSION_1);
  connection.end(SESSION_2);
  connection.end(NEVER_HELD);
  connection.end("not-an-agy-id");
  await until(() => ran.length > 0, "the first removal");
  expect(asked(fake)).toEqual([["session/close", { sessionId: SESSION_1 }], ["session/close", { sessionId: SESSION_2 }]]);
  await turnOfTheLoop();
  expect(ran).toEqual([cleaning(SESSION_1)]);
  first.resolve();
  await until(() => ran.length > 2, "the other removals");
  await turnOfTheLoop();
  expect(ran).toStrictEqual([cleaning(SESSION_1), cleaning(SESSION_2), cleaning(NEVER_HELD)]);
});

test("a session is not removed before agy has answered its closing, or has been stopped for not answering", async () => {
  const ran: string[][] = [];
  const { fake, connection } = open({ uuids: true, silent: ["session/close"] }, undefined, (command) => {
    ran.push(command);
    return Promise.resolve();
  });
  await connection.session({ systemPrompt: "x" });
  jest.useFakeTimers();
  try {
    connection.end(SESSION_1);
    await turnOfTheLoop();
    await turnOfTheLoop();
    expect(ran).toHaveLength(0);
    jest.advanceTimersByTime(30_000);
    await turnOfTheLoop();
    await turnOfTheLoop();
    expect(ran).toEqual([cleaning(SESSION_1)]);
    expect(fake.kills).toBe(1);
  } finally {
    jest.useRealTimers();
  }
});

test("when agy's clean command can't be run, the log says where the conversations stay, and later removals are still tried", async () => {
  const ran: string[][] = [];
  const { connection, root } = open({ uuids: true }, undefined, (command) => {
    ran.push(command);
    return command.at(-1) === SESSION_2 ? Promise.resolve() : Promise.reject(new Error("agy is gone"));
  });
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    await connection.session({ systemPrompt: "x" });
    await connection.session({ systemPrompt: "y" });
    await connection.tidy();
    connection.end(SESSION_1);
    connection.end(SESSION_2);
    await until(() => ran.length > 2, "both removals");
    await turnOfTheLoop();
    const line = `agy: could not have agy remove conversations it has stored (agy is gone); they stay in ${agyPaths(root).profile}`;
    expect(warned.mock.calls.map((args: unknown[]) => String(args[0]))).toEqual([line, line]);
    expect(ran.slice(1)).toEqual([cleaning(SESSION_1), cleaning(SESSION_2)]);
  } finally {
    warned.mockRestore();
  }
});

test("closing a connection stops the agy it started, and one that never started agy has nothing to stop", async () => {
  const { fake, connection } = open();
  connection.close();
  expect(fake.started).toEqual([]);
  const { client } = await connection.session({ systemPrompt: "x" });
  connection.close();
  await client.finished;
  expect(fake.kills).toBe(1);
  const missing = new AgyConnection({ agy: agyOnPath, run: noAgyRuns, serve: noAgyServe, root: () => testTmp("agy-connection-closed"), env: () => ({}), start: () => { throw new Error("no agy here"); } });
  await rejectionOf(missing.client());
  missing.close();
});

test("closing agy for the daemon closes the connection its providers share", () => {
  const shared = sharedAgyConnection();
  const close = spyOn(shared, "close").mockImplementation(() => {});
  try {
    closeAgy();
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    close.mockRestore();
  }
});

test("the daemon's providers share one connection, which keeps agy's sign-in and sessions in Shore's data folder and the rest in its cache folder", () => {
  const shared = sharedAgyConnection();
  expect(shared).toBeInstanceOf(AgyConnection);
  expect(sharedAgyConnection()).toBe(shared);
  expect(shared.paths).toStrictEqual(agyPaths(agyRoot(), agyDataRoot()));
  expect(shared.paths.sessions).not.toBe(agyPaths(agyRoot()).sessions);
});

test("a connection given a data folder keeps agy's sign-in and sessions there and the rest in the other, and given one folder keeps all of it there", () => {
  const root = fresh();
  const data = fresh();
  const split = new AgyConnection({ agy: agyOnPath, run: noAgyRuns, serve: noAgyServe, root: () => root, data: () => data, env: () => ({}) });
  expect(split.paths).toStrictEqual(agyPaths(root, data));
  expect([split.paths.home, split.paths.sessions, split.paths.log, split.paths.cwd]).toStrictEqual([join(data, "home"), join(data, "sessions.json"), join(root, "acp.log"), join(root, "empty")]);
  const one = open();
  expect(one.connection.paths).toStrictEqual(agyPaths(one.root));
});

test("the first time a connection is asked where agy's files are, it moves the sign-in and sessions an earlier Shore kept in the cache folder, and never again", () => {
  const root = fresh();
  const data = fresh();
  mkdirSync(join(root, "home", ".gemini"), { recursive: true });
  writeFileSync(join(root, "home", ".gemini", "token"), "signed in");
  writeFileSync(join(root, "sessions.json"), "{}");
  const connection = new AgyConnection({ agy: agyOnPath, run: noAgyRuns, serve: noAgyServe, root: () => root, data: () => data, env: () => ({}) });
  expect(existsSync(data)).toBe(false);
  const paths = connection.paths;
  expect(readFileSync(join(paths.profile, "token"), "utf8")).toBe("signed in");
  expect(readFileSync(paths.sessions, "utf8")).toBe("{}");
  expect(existsSync(join(root, "home"))).toBe(false);
  rmSync(paths.sessions);
  writeFileSync(join(root, "sessions.json"), "written later");
  expect(existsSync(connection.paths.sessions)).toBe(false);
  expect(readFileSync(join(root, "sessions.json"), "utf8")).toBe("written later");
});

test("when what an earlier Shore kept cannot be moved, the connection says so once and carries on in the data folder", () => {
  const root = fresh();
  const blocked = fresh();
  mkdirSync(dirname(blocked), { recursive: true });
  writeFileSync(blocked, "a file where a folder should be");
  const data = join(blocked, "agy");
  mkdirSync(join(root, "home"), { recursive: true });
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const connection = new AgyConnection({ agy: agyOnPath, run: noAgyRuns, serve: noAgyServe, root: () => root, data: () => data, env: () => ({}) });
    expect(connection.paths).toStrictEqual(agyPaths(root, data));
    expect(connection.paths).toStrictEqual(agyPaths(root, data));
    expect(warned).toHaveBeenCalledTimes(1);
    const line = String(warned.mock.calls[0]?.[0]);
    expect(line.startsWith(`agy: could not move agy's sign-in and its sessions from ${root} to ${data} (`)).toBe(true);
    expect(line.endsWith(`); agy starts afresh in ${data}, so sign it in again`)).toBe(true);
    expect(existsSync(join(root, "home"))).toBe(true);
  } finally {
    warned.mockRestore();
  }
});

test("before agy starts, Shore names its own MCP endpoint in agy's list of servers and its hook command in agy's hooks file, the endpoint answers from this connection's desks, an agy started again is given the same address, and closing the connection stops the endpoint", async () => {
  folders += 1;
  const root = testTmp(`agy-connection-${String(folders)}`);
  const paths = agyPaths(root);
  const fake = fakeAcp();
  const tools = fakeToolServer("http://127.0.0.1:4821");
  const connection = new AgyConnection({ agy: agyOnPath, run: noAgyRuns, serve: tools.serve, start: fake.start, root: () => root, env: () => ({}), shore: () => "/cache/bin/shore" });
  expect(tools.handlers).toHaveLength(0);
  const first = await connection.session({ systemPrompt: "You are Ada.", mcp: true });
  const second = await connection.session({ systemPrompt: "You are Bea." });
  const third = await connection.session({ systemPrompt: "You are Cy.", mcp: false });
  expect(fake.sessions.map((session) => session.agent)).toEqual([
    agentFile("You are Ada.", [], true), agentFile("You are Bea.", [], false), agentFile("You are Cy.", [], false),
  ]);
  expect([first.session.sessionId, second.session.sessionId, third.session.sessionId]).toEqual(["fake-session-1", "fake-session-2", "fake-session-3"]);

  const written = readFileSync(paths.mcpConfig, "utf8");
  const config = JSON.parse(written) as { mcpServers: { shore: { url: string } } };
  const url = config.mcpServers.shore.url;
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:4821\/[0-9a-f-]{36}$/);
  expect(written).toBe(`{\n  "mcpServers": {\n    "shore": {\n      "url": "${url}"\n    }\n  }\n}\n`);
  expect(tools.handlers).toHaveLength(1);
  const hooks = readFileSync(paths.hooksFile, "utf8");
  expect(hooks).toBe(agyHooksFile(`exec '/cache/bin/shore' agy-hook '${url}/hook'`, ["run_command", "read_file"]));
  const question = { conversationId: "fake-session-1", hookEventName: "PreToolUse", toolCall: { id: "call_1", name: "run_command", args: { CommandLine: "ls" } } };
  expect(await tools.hook(paths.hooksFile, question)).toEqual({ decision: "deny", reason: AGY_NO_TURN_FOR_CALL });
  const closeHooks = connection.hooks.open("fake-session-1", () => Promise.resolve({ decision: "allow", overwrite: { CommandLine: "wrapped ls" } }));
  expect(await tools.hook(paths.hooksFile, question)).toEqual({ decision: "allow", overwrite: { CommandLine: "wrapped ls" } });
  expect(await tools.hook(paths.hooksFile, { ...question, hookEventName: "PostToolUse" })).toEqual({ decision: "allow", overwrite: { CommandLine: "wrapped ls" } });
  closeHooks();

  const call = { name: "mcp__garden__prune", arguments: {}, _meta: { "antigravity.google/conversation_id": "fake-session-1" } };
  expect(await tools.ask(url, "tools/call", call)).toEqual({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: AGY_NO_TURN }], isError: true } });
  connection.tools.open("fake-session-1", [{ name: "mcp__garden__prune", description: "Cut a plant back.", input_schema: { type: "object" } }]);
  connection.tools.expect("fake-session-1", "call_1", "mcp__garden__prune");
  connection.tools.leave("fake-session-1", "call_1", { content: [{ type: "text", text: "pruned" }], failed: false });
  expect(await tools.ask(url, "tools/call", call)).toEqual({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "pruned" }], isError: false } });

  writeFileSync(paths.mcpConfig, "{}\n");
  writeFileSync(paths.hooksFile, "{}\n");
  first.client.close();
  await first.client.finished;
  await Bun.sleep(5);
  const again = await connection.session({ systemPrompt: "You are Ada." });
  expect(fake.started).toHaveLength(2);
  expect(readFileSync(paths.mcpConfig, "utf8")).toBe(written);
  expect(readFileSync(paths.hooksFile, "utf8")).toBe(hooks);
  expect([tools.handlers.length, tools.closed()]).toStrictEqual([1, 0]);

  connection.close();
  expect(tools.closed()).toBe(1);
  connection.close();
  expect(tools.closed()).toBe(1);
  await again.client.finished;
  await Bun.sleep(5);
  await connection.session({ systemPrompt: "You are Ada." });
  expect(fake.started).toHaveLength(3);
  const next = (JSON.parse(readFileSync(paths.mcpConfig, "utf8")) as { mcpServers: { shore: { url: string } } }).mcpServers.shore.url;
  expect(next).toMatch(/^http:\/\/127\.0\.0\.1:4821\/[0-9a-f-]{36}$/);
  expect(next).not.toBe(url);
  expect(agyHookUrl(paths.hooksFile)).toBe(`${next}/hook`);
  expect(agyHookUrl(paths.hooksFile, "PostToolUse")).toBe(`${next}/hook`);
  expect([tools.handlers.length, tools.closed()]).toStrictEqual([2, 1]);
});

test("left to itself, a connection has agy's hooks run the shore launcher Shore keeps in its cache folder for characters' shells", async () => {
  folders += 1;
  const root = testTmp(`agy-connection-${String(folders)}`);
  const fake = fakeAcp();
  const connection = new AgyConnection({ agy: agyOnPath, run: noAgyRuns, serve: noAgyServe, start: fake.start, root: () => root, env: () => ({}) });
  await connection.session({ systemPrompt: "x" });
  const launcher = join(resolveShoreDirs().cache, "bin", "shore");
  const command = (JSON.parse(readFileSync(agyPaths(root).hooksFile, "utf8")) as { shore: { PreToolUse: { hooks: { command: string }[] }[] } }).shore.PreToolUse[0]?.hooks[0]?.command ?? "";
  expect(command.startsWith(`exec '${launcher}' agy-hook 'http://127.0.0.1:9/`)).toBe(true);
  expect(statSync(launcher).mode & 0o777).toBe(0o755);
  expect(readFileSync(launcher, "utf8")).toBe(selfLauncher());
});

const STOPPED_IDLE = "agy: stopped it after a while with nothing to do; Shore starts it again when it is next needed";
const NOBODY = { update: () => {}, permission: () => ({ outcome: "cancelled" as const }) };

test("an agy with nothing to do for ten minutes is stopped, counted from its last answer, never while a turn is running, and the next session starts it again", async () => {
  expect(AGY_IDLE_STOP_MS).toBe(600_000);
  const { fake, connection } = open({ turns: [{ steps: [{ hold: true }] }] });
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  jest.useFakeTimers();
  try {
    const first = await connection.session({ systemPrompt: "x" });
    jest.advanceTimersByTime(599_999);
    expect(fake.kills).toBe(0);
    await connection.configure(first, "thought_level", "low");
    jest.advanceTimersByTime(599_999);
    expect(fake.kills).toBe(0);
    const stop = new AbortController();
    const prompted = first.client.prompt(first.session.sessionId, [{ type: "text", text: "hello" }], NOBODY, { signal: stop.signal, cancelGraceMs: 200 });
    jest.advanceTimersByTime(3_600_000);
    expect(fake.kills).toBe(0);
    stop.abort();
    expect((await prompted).stopReason).toBe("cancelled");
    jest.advanceTimersByTime(599_999);
    expect(fake.kills).toBe(0);
    expect(info).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(fake.kills).toBe(1);
    await first.client.finished;
    expect(info.mock.calls.map((args: unknown[]) => String(args[0]))).toEqual([STOPPED_IDLE]);
    await turnOfTheLoop();
    const again = await connection.session({ systemPrompt: "x" });
    expect(again.client).not.toBe(first.client);
    expect(fake.started).toHaveLength(2);
  } finally {
    jest.useRealTimers();
    info.mockRestore();
  }
});

test("an agy told to stop for having nothing to do is given no more work: the next session waits for it to end, starts another, and that one is kept once the first has gone", async () => {
  const fake = fakeAcp();
  const root = fresh();
  const ending: (() => void)[] = [];
  const connection = new AgyConnection({
    agy: agyOnPath, run: noAgyRuns, serve: noAgyServe, root: () => root, env: () => ({}),
    start: (command) => {
      const wire = fake.start(command);
      return {
        ...wire,
        kill: () => {
          ending.push(() => {
            wire.kill();
          });
        },
      };
    },
  });
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  jest.useFakeTimers();
  try {
    const first = await connection.session({ systemPrompt: "x" });
    jest.advanceTimersByTime(600_000);
    expect(ending).toHaveLength(1);
    const next = connection.session({ systemPrompt: "x" });
    await turnOfTheLoop();
    await turnOfTheLoop();
    expect(fake.started).toHaveLength(1);
    expect(fake.sessions).toHaveLength(1);
    required(ending[0])();
    const second = await next;
    expect(second.client).not.toBe(first.client);
    expect(fake.started).toHaveLength(2);
    await turnOfTheLoop();
    const third = await connection.session({ systemPrompt: "x" });
    expect(third.client).toBe(second.client);
    expect(fake.started).toHaveLength(2);
    expect(ending).toHaveLength(1);
  } finally {
    jest.useRealTimers();
    info.mockRestore();
  }
});

test("an agy that has ended is not stopped again when its ten minutes are over, and the wait for one to go quiet holds no process open", async () => {
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  const set = spyOn(globalThis, "setTimeout");
  try {
    const quiet = open();
    await quiet.connection.session({ systemPrompt: "x" });
    const waits = set.mock.results.filter((_, at) => set.mock.calls[at]?.[1] === 600_000).map((result) => (result.value as ReturnType<typeof setTimeout>).hasRef());
    expect(waits).toEqual([false, false]);
    set.mockRestore();
    quiet.connection.close();
    jest.useFakeTimers();
    const { fake, connection } = open();
    const { client } = await connection.session({ systemPrompt: "x" });
    connection.close();
    await client.finished;
    await turnOfTheLoop();
    jest.advanceTimersByTime(600_000);
    expect(fake.kills).toBe(1);
    expect(info).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
    set.mockRestore();
    info.mockRestore();
  }
});

function retrying(attempt: number, wait: string): string {
  return `I1207 17:06:00.840503     417 run.go:308] Run: attempt ${String(attempt)} failed (no capacity), retrying in ${wait}`;
}

function notice(wait: string): string {
  return `agy's model call failed (no capacity); agy is trying again in ${wait}`;
}

test("whoever watches agy's log is told of each call agy will try again, once, from the lines written after the watching began, and a line is told when it is whole", async () => {
  const { connection, root } = open();
  const log = agyPaths(root).log;
  mkdirSync(root, { recursive: true });
  writeFileSync(log, `${retrying(1, "1s")}\n`);
  await connection.relay();
  const one: string[] = [];
  const two: string[] = [];
  const unwatchOne = connection.watch((told) => one.push(told));
  const unwatchTwo = connection.watch((told) => two.push(told));
  await connection.relay();
  expect(one).toEqual([]);
  const whole = retrying(3, "8s");
  appendFileSync(log, `I1207 17:46:39.387672      69 server.go:1211] Creating new cascade trajectory\n${retrying(2, "4s")}\n${whole.slice(0, 60)}`);
  await connection.relay();
  await connection.relay();
  expect(one).toEqual([notice("4s")]);
  appendFileSync(log, `${whole.slice(60)}\n`);
  await Promise.all([connection.relay(), connection.relay()]);
  await connection.relay();
  expect(one).toEqual([notice("4s"), notice("8s")]);
  expect(two).toEqual([notice("4s"), notice("8s")]);
  unwatchOne();
  appendFileSync(log, `${retrying(4, "16s")}\n`);
  await connection.relay();
  expect(one).toEqual([notice("4s"), notice("8s")]);
  expect(two).toEqual([notice("4s"), notice("8s"), notice("16s")]);
  unwatchTwo();
});

test("agy's log is read every second for as long as someone watches it, without holding the daemon open, and from where it then ends when watching starts again", async () => {
  expect(AGY_LOG_READ_EVERY_MS).toBe(1000);
  const { connection, root } = open();
  const log = agyPaths(root).log;
  const set = spyOn(globalThis, "setInterval");
  const cleared = spyOn(globalThis, "clearInterval");
  const relayed = spyOn(connection, "relay");
  try {
    const told: string[] = [];
    const unwatchOne = connection.watch((line) => told.push(line));
    const unwatchTwo = connection.watch(() => {});
    const timers = set.mock.results.filter((_, at) => set.mock.calls[at]?.[1] === 1000).map((result) => result.value as ReturnType<typeof setInterval>);
    expect(timers).toHaveLength(1);
    expect(timers[0]?.hasRef()).toBe(false);
    expect(relayed).not.toHaveBeenCalled();
    const tick = required(set.mock.calls.find((call) => call[1] === 1000))[0] as () => void;
    tick();
    expect(relayed).toHaveBeenCalledTimes(1);
    await connection.relay();
    unwatchOne();
    expect(cleared.mock.calls.filter(([timer]) => timer === timers[0])).toHaveLength(0);
    unwatchTwo();
    expect(cleared.mock.calls.filter(([timer]) => timer === timers[0])).toHaveLength(1);
    mkdirSync(root, { recursive: true });
    writeFileSync(log, `${retrying(1, "1s")}\n`);
    const unwatchThree = connection.watch((line) => told.push(line));
    expect(set.mock.calls.filter((call) => call[1] === 1000)).toHaveLength(2);
    appendFileSync(log, `${retrying(2, "2s")}\n`);
    await connection.relay();
    expect(told).toEqual([notice("2s")]);
    unwatchThree();
  } finally {
    set.mockRestore();
    cleared.mockRestore();
    relayed.mockRestore();
  }
});

test("when agy starts again and its log starts over, what it writes there from then on is still told", async () => {
  const { connection, root } = open();
  const log = agyPaths(root).log;
  mkdirSync(root, { recursive: true });
  writeFileSync(log, "an earlier agy's line\n".repeat(40));
  const told: string[] = [];
  const unwatch = connection.watch((line) => told.push(line));
  writeFileSync(log, "I1207 fake agy started\n");
  await connection.relay();
  appendFileSync(log, `${retrying(1, "4s")}\n`);
  await connection.relay();
  expect(told).toEqual([notice("4s")]);
  rmSync(log);
  await connection.relay();
  writeFileSync(log, `${retrying(2, "8s")}\n`);
  await connection.relay();
  expect(told).toEqual([notice("4s"), notice("8s")]);
  unwatch();
});

function brains(root: string): string {
  return join(agyPaths(root).profile, "antigravity-cli", "brain");
}

function leftBy(root: string, sessionId: string): string {
  const folder = join(brains(root), sessionId);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "task.md"), "what agy noted for the conversation\n");
  return folder;
}

test("after agy's own command has removed an ended session, Shore removes the folder of notes it leaves behind, for an id of agy's kind only and with no agy to run too", async () => {
  const there: boolean[] = [];
  const { connection, root } = open({ uuids: true }, undefined, (command) => {
    there.push(existsSync(join(brains(root), String(command.at(-1)))));
    return Promise.resolve();
  });
  await connection.session({ systemPrompt: "x" });
  const first = leftBy(root, SESSION_1);
  const second = leftBy(root, SESSION_2);
  const other = leftBy(root, "not-an-agy-id");
  connection.end(SESSION_1);
  await until(() => !existsSync(first), "the first session's notes going");
  connection.end("not-an-agy-id");
  connection.end(SESSION_2);
  await until(() => !existsSync(second), "the second session's notes going");
  expect(there).toEqual([true, true]);
  expect(readdirSync(brains(root))).toEqual(["not-an-agy-id"]);
  expect(readFileSync(join(other, "task.md"), "utf8")).toBe("what agy noted for the conversation\n");
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    connection.end(NEVER_HELD);
    await connection.tidy();
    expect(warned).not.toHaveBeenCalled();
  } finally {
    warned.mockRestore();
  }

  const bare = fresh();
  const none = new AgyConnection({ agy: { ...agyOnPath, installed: () => Promise.resolve(undefined) }, run: () => Promise.reject(new Error("agy was run")), serve: noAgyServe, root: () => bare, env: () => ({}) });
  const kept = leftBy(bare, SESSION_1);
  none.end(SESSION_1);
  await until(() => !existsSync(kept), "the notes going with no agy to run");
});

test("tidying also removes the notes of conversations that are gone, and leaves those of conversations agy still has, of sessions the running agy holds, and what is no conversation's", async () => {
  const { connection, root } = open({ uuids: true });
  await connection.tidy();
  const held = await connection.session({ systemPrompt: "x" });
  expect(held.session.sessionId).toBe(SESSION_1);
  await connection.tidy();
  expect(existsSync(brains(root))).toBe(false);
  leftBy(root, SESSION_1);
  leftBy(root, SESSION_2);
  leftBy(root, NEVER_HELD);
  leftBy(root, "notes");
  const conversations = join(agyPaths(root).profile, "antigravity-cli", "conversations");
  mkdirSync(conversations, { recursive: true });
  writeFileSync(join(conversations, `${SESSION_2}.db`), "");
  await connection.tidy();
  expect(readdirSync(brains(root)).sort()).toEqual([SESSION_1, SESSION_2, "notes"].sort());
  held.client.close();
  await held.client.finished;
  await turnOfTheLoop();
  await connection.tidy();
  expect(readdirSync(brains(root)).sort()).toEqual([SESSION_2, "notes"].sort());
});

test("Shore looks for a newer agy only when it has downloaded one, says which version it fetched, and a failed look is a warning that leaves the one it has", async () => {
  const root = fresh();
  const stops: (AbortSignal | undefined)[] = [];
  const answers: (string | undefined | Error)[] = [undefined, "1.5.34", new Error("the release server answered 503")];
  const connection = new AgyConnection({
    agy: {
      ...agyOnPath,
      updated: (stop) => {
        stops.push(stop);
        const answer = answers.shift();
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
    },
    run: noAgyRuns, serve: noAgyServe, root: () => root, env: () => ({}),
  });
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    await connection.update();
    expect(stops).toHaveLength(0);
    program(join(root, "bin"), "agy");
    const stop = new AbortController();
    await connection.update(stop.signal);
    expect(stops).toStrictEqual([stop.signal]);
    expect(info).not.toHaveBeenCalled();
    await connection.update();
    expect(info.mock.calls.map((args: unknown[]) => String(args[0]))).toEqual(["agy: downloaded agy 1.5.34; Shore runs it the next time it starts agy"]);
    expect(warned).not.toHaveBeenCalled();
    await connection.update();
    expect(warned.mock.calls.map((args: unknown[]) => String(args[0]))).toEqual(["agy: could not look for a newer agy, so Shore keeps the one it has: the release server answered 503"]);
    expect(info).toHaveBeenCalledTimes(1);
    expect(stops).toStrictEqual([stop.signal, undefined, undefined]);
  } finally {
    info.mockRestore();
    warned.mockRestore();
  }
});

test("left to itself, a connection that runs the agy on the daemon's PATH looks for no newer one, whatever it once downloaded", async () => {
  const bin = fresh();
  program(bin, "agy");
  setTestEnv("PATH", bin);
  const root = fresh();
  const downloaded = program(join(root, "bin"), "agy");
  const probed: string[] = [];
  const connection = new AgyConnection({
    run: noAgyRuns, serve: noAgyServe, root: () => root, env: () => ({}), ambient: () => false,
    read: (command) => {
      probed.push(String(command[0]));
      return Promise.resolve({ code: 0, out: "1.5.32\n", err: "" });
    },
  });
  const fetched = spyOn(globalThis, "fetch");
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    await connection.update();
    expect(probed).toEqual([join(bin, "agy")]);
    expect(fetched).not.toHaveBeenCalled();
    expect(warned).not.toHaveBeenCalled();
    expect(readFileSync(downloaded, "utf8")).toBe("#!/bin/sh\n");
  } finally {
    fetched.mockRestore();
    warned.mockRestore();
  }
});

test("an agy that stalled keeps a copy of its log and is stopped at once when nothing runs on it, and with no log to keep it says so and is stopped all the same", async () => {
  const { connection, fake, root } = open();
  const { finished } = await connection.client();
  const paths = agyPaths(root);
  connection.stalled();
  await finished;
  expect(readFileSync(paths.stalledLog, "utf8")).toContain("fake agy started");
  expect(fake.kills).toBe(1);
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    const quiet = open({ noLog: true });
    const again = await quiet.connection.client();
    quiet.connection.stalled();
    await again.finished;
    expect(quiet.fake.kills).toBe(1);
    expect(warned.mock.calls).toHaveLength(1);
    expect(String(warned.mock.calls[0]?.[0])).toStartWith(`agy: could not keep agy's log as ${agyPaths(quiet.root).stalledLog} before stopping it: `);
  } finally {
    warned.mockRestore();
  }
});

test("an agy that has said nothing at all since a request it leaves unanswered is stopped at once, whatever runs on it, and the next session starts it again", async () => {
  const script: FakeAcpScript = {};
  const { connection, fake, root } = open(script, 20);
  connection.begin();
  const { client } = await connection.session({ systemPrompt: "x" });
  script.silent = ["session/new"];
  connection.begin();
  expect(await rejectionOf(connection.session({ systemPrompt: "x" }))).toMatchObject({ message: unanswered("session/new", root) });
  script.silent = [];
  expect((await connection.session({ systemPrompt: "x" })).client).not.toBe(client);
  expect([fake.kills, fake.started.length]).toEqual([1, 2]);
  connection.over();
  connection.over();
  await turnOfTheLoop();
  expect(fake.kills).toBe(1);
});

test("another request that an agy being stopped left unanswered doesn't stop the agy started after it", async () => {
  const script: FakeAcpScript = {};
  const fake = fakeAcp(script);
  const root = fresh();
  const [ends, stopped]: [(() => void)[], number[]] = [[], []];
  const connection = new AgyConnection({
    agy: agyOnPath, run: noAgyRuns, serve: noAgyServe, root: () => root, env: () => ({}),
    start: (command) => {
      const wire = fake.start(command);
      const nth = ends.push(() => {
        wire.kill();
      });
      return { ...wire, kill: () => { stopped.push(nth); } };
    },
  });
  const { client } = await connection.session({ systemPrompt: "x" });
  script.silent = ["session/set_config_option"];
  const ask = (): Promise<unknown> => rejectionOf(connection.request(client, "session/set_config_option", {}));
  jest.useFakeTimers();
  try {
    const first = ask();
    jest.advanceTimersByTime(10_000);
    const second = ask();
    jest.advanceTimersByTime(20_000);
    expect(await first).toBeInstanceOf(AgyUnavailable);
    const next = connection.session({ systemPrompt: "x" });
    jest.advanceTimersByTime(10_000);
    expect(await second).toBeInstanceOf(AgyUnavailable);
    required(ends[0])();
    expect((await next).client).not.toBe(client);
    await turnOfTheLoop();
    expect(new Set(stopped)).toEqual(new Set([1]));
  } finally {
    jest.useRealTimers();
  }
});

test("an agy that stalled, or left a request unanswered but answered others, goes on until the last reply on it is over, and the one started after it isn't stopped", async () => {
  const script: FakeAcpScript = { silent: ["session/close"] };
  const { connection, fake } = open(script, 20);
  const faults: (() => Promise<unknown>)[] = [
    () => Promise.resolve(connection.stalled()),
    async () => {
      connection.unload((await connection.session({ systemPrompt: "x" })).session.sessionId);
      await connection.session({ systemPrompt: "x" });
      await Bun.sleep(40);
    },
  ];
  for (const [at, fault] of faults.entries()) {
    connection.begin();
    connection.begin();
    const { client } = await connection.session({ systemPrompt: "x" });
    await fault();
    connection.over();
    connection.begin();
    expect((await connection.session({ systemPrompt: "x" })).client).toBe(client);
    connection.over();
    await turnOfTheLoop();
    expect(fake.kills).toBe(at);
    connection.over();
    await client.finished;
    expect(fake.kills).toBe(at + 1);
    connection.begin();
    await connection.session({ systemPrompt: "x" });
    connection.over();
    await turnOfTheLoop();
    expect([fake.kills, fake.started.length]).toEqual([at + 1, at + 2]);
  }
});
