import { expect, jest, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { AcpError } from "../src/llm/acp/client.ts";
import { AgyConnection, AgyUnavailable, closeAgy, sharedAgyConnection } from "../src/llm/providers/agy_connection.ts";
import { agentFile, agyEnvironment, agyPaths } from "../src/llm/providers/agy_profile.ts";
import { fakeAcp, type FakeAcp, type FakeAcpScript } from "../src/testing/fake_acp_agent.ts";
import { setTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

let folders = 0;

function open(script: FakeAcpScript = {}, answerWithinMs?: number): { fake: FakeAcp; connection: AgyConnection; root: string } {
  folders += 1;
  const root = testTmp(`agy-connection-${String(folders)}`);
  const fake = fakeAcp(script);
  return {
    fake, root,
    connection: new AgyConnection({ start: fake.start, root: () => root, env: () => ({ PATH: "/usr/bin", HOME: "/home/ada" }), ...(answerWithinMs === undefined ? {} : { answerWithinMs }) }),
  };
}

function unanswered(method: string, root: string): string {
  return `agy did not answer Shore's ${method} request, so Shore stopped it and will start it again when it is next needed. agy's log is at ${agyPaths(root).log}`;
}

test("the first session starts agy once in its own folder with the environment given, says hello as a client that reads no files and runs no terminals, and later sessions reuse the process", async () => {
  const { fake, connection, root } = open();
  const paths = agyPaths(root);
  mkdirSync(root, { recursive: true });
  writeFileSync(paths.log, "left by an earlier run\n");
  const first = await connection.session({ systemPrompt: "You are Ada.", tools: [] });
  const second = await connection.session({ systemPrompt: "You are Bea.", tools: ["read_file"], cwd: "/home/ada/workspace" });
  expect(fake.started).toEqual([{
    command: ["agy", "acp", "--gemini-dir", paths.profile, "--app-data-dir", "shore", "--agent", "shore", "--log-file", paths.log],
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
    { jsonrpc: "2.0", id: 3, method: "session/new", params: { cwd: "/home/ada/workspace", mcpServers: [] } },
  ]);
  expect(fake.sessions).toEqual([
    { sessionId: "fake-session-1", cwd: paths.cwd, agent: agentFile("You are Ada.", []) },
    { sessionId: "fake-session-2", cwd: "/home/ada/workspace", agent: agentFile("You are Bea.", ["read_file"]) },
  ]);
});

test("sessions asked for at the same moment each get their own system prompt", async () => {
  const { fake, connection } = open();
  const made = await Promise.all(["Ada", "Bea", "Cy"].map((name) => connection.session({ systemPrompt: `You are ${name}.`, tools: [] })));
  expect(fake.started).toHaveLength(1);
  expect(made.map((one) => fake.sessions.find((session) => session.sessionId === one.session.sessionId)?.agent)).toEqual([
    agentFile("You are Ada.", []), agentFile("You are Bea.", []), agentFile("You are Cy.", []),
  ]);
});

test("an agy that is not signed in fails the session as unavailable, saying how to sign in, and any other refusal is passed on as it is", async () => {
  const signedOut = open({ signedOut: true });
  const error = await rejectionOf(signedOut.connection.session({ systemPrompt: "x", tools: [] }));
  expect(error).toBeInstanceOf(AgyUnavailable);
  expect(error).toMatchObject({
    name: "AgyUnavailable",
    kind: "launch_failed",
    message: "agy is not signed in to a Google account. Run `agy` as the user the daemon runs as and sign in there",
  });
  expect((error as Error).cause).toBeInstanceOf(AcpError);
  const broken = open({ sessionError: { code: -32603, message: "Internal error" } });
  const other = await rejectionOf(broken.connection.session({ systemPrompt: "x", tools: [] }));
  expect(other).toBeInstanceOf(AcpError);
  expect(other).toMatchObject({ code: -32603, message: "session/new: Internal error" });
});

test("a session whose agent file agy did not take fails before any turn, and the next session is judged on its own log lines", async () => {
  const { fake, connection } = open({ refuseAgent: 1 });
  const error = await rejectionOf(connection.session({ systemPrompt: "x", tools: [] }));
  expect(error).toBeInstanceOf(AgyUnavailable);
  expect((error as Error).message).toBe("agy did not accept the agent file Shore wrote for it, so the turn was not sent. This agy version may be one Shore does not work with yet");
  expect((await connection.session({ systemPrompt: "y", tools: [] })).session.sessionId).toBe("fake-session-2");
  expect(fake.started).toHaveLength(1);
});

test("an agy that writes no log is taken at its word", async () => {
  const { connection, root } = open({ noLog: true, refuseAgent: 1 });
  expect((await connection.session({ systemPrompt: "x", tools: [] })).session.sessionId).toBe("fake-session-1");
  expect(existsSync(agyPaths(root).log)).toBe(false);
});

test("an agy that can't be started fails as unavailable with the reason, and the next session tries again", async () => {
  const fake = fakeAcp();
  let attempts = 0;
  const connection = new AgyConnection({
    root: () => testTmp("agy-connection-missing"),
    env: () => ({}),
    start: (command) => {
      attempts += 1;
      if (attempts === 1) throw new Error('Executable not found in $PATH: "agy"');
      return fake.start(command);
    },
  });
  const error = await rejectionOf(connection.session({ systemPrompt: "x", tools: [] }));
  expect(error).toBeInstanceOf(AgyUnavailable);
  expect(error).toMatchObject({
    kind: "launch_failed",
    message: 'agy could not be started (Executable not found in $PATH: "agy"). Install the Antigravity CLI and put agy on the daemon\'s PATH',
  });
  expect((await connection.session({ systemPrompt: "x", tools: [] })).session.sessionId).toBe("fake-session-1");
  expect(attempts).toBe(2);
});

test("an agy older than the oldest version Shore works with is stopped and refused by version", async () => {
  const { fake, connection } = open({ version: "1.5.21" });
  const error = await rejectionOf(connection.session({ systemPrompt: "x", tools: [] }));
  expect(error).toBeInstanceOf(AgyUnavailable);
  expect((error as Error).message).toBe("agy 1.5.21 is older than 1.5.22, the oldest version Shore works with. Update agy");
  expect(fake.kills).toBe(1);
  expect(fake.sessions).toEqual([]);
});

test("after agy exits, the next session starts it again", async () => {
  const { fake, connection } = open();
  const first = await connection.session({ systemPrompt: "x", tools: [] });
  first.client.close();
  await first.client.finished;
  await Bun.sleep(5);
  const second = await connection.session({ systemPrompt: "x", tools: [] });
  expect(second.client).not.toBe(first.client);
  expect(fake.started).toHaveLength(2);
  expect(fake.sessions.map((session) => session.sessionId)).toEqual(["fake-session-1", "fake-session-2"]);
});

test("left to itself, a connection starts agy with the narrow environment, not the daemon's own", async () => {
  setTestEnv("SHORE_AGY_TEST_SECRET", "sk-secret");
  const fake = fakeAcp();
  const connection = new AgyConnection({ start: fake.start, root: () => testTmp("agy-connection-env") });
  await connection.client();
  expect(fake.started[0]?.env).toEqual(agyEnvironment());
  expect(fake.started[0]?.env).not.toHaveProperty("SHORE_AGY_TEST_SECRET");
});

test("an agy that has not answered its first request after thirty seconds is stopped and reported with where its log is", async () => {
  const { fake, connection, root } = open({ silent: ["initialize"] });
  jest.useFakeTimers();
  try {
    const refused = rejectionOf(connection.session({ systemPrompt: "x", tools: [] }));
    jest.advanceTimersByTime(29_999);
    expect(fake.kills).toBe(0);
    jest.advanceTimersByTime(1);
    expect(fake.kills).toBe(1);
    const error = await refused;
    expect(error).toBeInstanceOf(AgyUnavailable);
    expect((error as Error).message).toBe(unanswered("initialize", root));
  } finally {
    jest.useRealTimers();
  }
});

test("an agy that does not answer a request for a session is stopped the same way, and the next session starts it again", async () => {
  const script: FakeAcpScript = { silent: ["session/new"] };
  const { fake, connection, root } = open(script, 50);
  const error = await rejectionOf(connection.session({ systemPrompt: "x", tools: [] }));
  expect(error).toBeInstanceOf(AgyUnavailable);
  expect((error as Error).message).toBe(unanswered("session/new", root));
  expect(fake.kills).toBe(1);
  script.silent = [];
  expect((await connection.session({ systemPrompt: "x", tools: [] })).session.sessionId).toBe("fake-session-1");
  expect(fake.started.length).toBe(2);
  expect(fake.kills).toBe(1);
});

test("an agy that answers in time is left running however long ago that was, and an error it answers with is passed on", async () => {
  const { fake, connection } = open();
  jest.useFakeTimers();
  try {
    const { client } = await connection.session({ systemPrompt: "x", tools: [] });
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
  const made = await connection.session({ systemPrompt: "x", tools: [] });
  expect(await connection.load("fake-session-1")).toBe(made);
  expect(asked(fake)).toEqual([]);
  made.client.close();
  await made.client.finished;
  await Bun.sleep(5);
  const loaded = await connection.load("fake-session-1");
  expect(loaded.client).toBe(await connection.client());
  expect(loaded.client).not.toBe(made.client);
  expect(loaded.session.sessionId).toBe("fake-session-1");
  expect(loaded.session.configOptions?.map((option) => option.id)).toEqual(["model", "thought_level", "mode"]);
  expect(await connection.load("fake-session-1", "/home/ada/ws")).toBe(loaded);
  expect(asked(fake)).toEqual([["session/load", { sessionId: "fake-session-1", cwd: agyPaths(root).cwd, mcpServers: [] }]]);
  const refused = await rejectionOf(connection.load("never-made", "/home/ada/ws"));
  expect(refused).toBeInstanceOf(AcpError);
  expect(asked(fake).slice(1)).toEqual([["session/load", { sessionId: "never-made", cwd: "/home/ada/ws", mcpServers: [] }]]);
  expect(connection.paths).toEqual(agyPaths(root));
});

test("an option is set on a session only when it differs from what the session has, and what agy answers is what the session has from then on", async () => {
  const { fake, connection } = open();
  const opened = await connection.session({ systemPrompt: "x", tools: [] });
  await connection.configure(opened, "thought_level", undefined);
  await connection.configure(opened, "thought_level", "high");
  await connection.configure(opened, "model", "gemini-4-hydrogen");
  expect(asked(fake)).toEqual([]);
  await connection.configure(opened, "thought_level", "low");
  await connection.configure(opened, "thought_level", "low");
  expect(asked(fake)).toEqual([["session/set_config_option", { sessionId: "fake-session-1", configId: "thought_level", value: "low" }]]);
  expect(opened.session.configOptions?.find((option) => option.id === "thought_level")?.currentValue).toBe("low");
  expect((await connection.load("fake-session-1")).session.configOptions?.find((option) => option.id === "thought_level")?.currentValue).toBe("low");
  await connection.configure(opened, "thought_level", "high");
  expect(asked(fake)).toHaveLength(2);
});

test("ending a session closes it in agy once, and a session agy is not holding is left alone", async () => {
  const { fake, connection } = open();
  await connection.session({ systemPrompt: "x", tools: [] });
  await connection.session({ systemPrompt: "y", tools: [] });
  connection.end("fake-session-1");
  connection.end("fake-session-1");
  connection.end("never-made");
  expect(asked(fake)).toEqual([["session/close", { sessionId: "fake-session-1" }]]);
  await connection.load("fake-session-1");
  expect(asked(fake).slice(1)).toEqual([["session/load", { sessionId: "fake-session-1", cwd: connection.paths.cwd, mcpServers: [] }]]);
  expect(await connection.load("fake-session-2")).toBe(await connection.load("fake-session-2"));
  expect(asked(fake)).toHaveLength(2);
});

test("closing a connection stops the agy it started, and one that never started agy has nothing to stop", async () => {
  const { fake, connection } = open();
  connection.close();
  expect(fake.started).toEqual([]);
  const { client } = await connection.session({ systemPrompt: "x", tools: [] });
  connection.close();
  await client.finished;
  expect(fake.kills).toBe(1);
  const missing = new AgyConnection({ root: () => testTmp("agy-connection-closed"), env: () => ({}), start: () => { throw new Error("no agy here"); } });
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

test("the daemon's providers share one connection", () => {
  const shared = sharedAgyConnection();
  expect(shared).toBeInstanceOf(AgyConnection);
  expect(sharedAgyConnection()).toBe(shared);
});
