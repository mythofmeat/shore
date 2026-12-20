import { expect, jest, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { AcpClosed } from "../src/llm/acp/client.ts";
import type { AcpWire } from "../src/llm/acp/types.ts";
import { AgyProvider } from "../src/llm/providers/agy.ts";
import type { AgyConnection, AgyConnectionDeps } from "../src/llm/providers/agy_connection.ts";
import { discoverAgy } from "../src/llm/providers/agy_models.ts";
import type { AgyOutput } from "../src/llm/providers/agy_profile.ts";
import { AGY_SIGNED_OUT } from "../src/llm/providers/agy_usage.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { shoreLog } from "../src/log.ts";
import { fakeAcp, type FakeAcpScript, type FakeAcpTurn } from "../src/testing/fake_acp_agent.ts";
import type { ToolPhase } from "../src/tools/execute.ts";
import { agyTokenIn, signAgyIn, standInAgy, usageLeft, type StandInAgy } from "./support/agy_logins.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

let folders = 0;

function stand(script: FakeAcpScript = {}, deps: Partial<AgyConnectionDeps> = {}): StandInAgy {
  folders += 1;
  const agy = standInAgy(testTmp(`agy-logins-${String(folders)}`), script, deps);
  signAgyIn(agy.home, "ada@example.com");
  return agy;
}

async function added(connection: AgyConnection, email: string): Promise<string> {
  const { staging, submit } = await connection.signIn();
  await submit(`4/${email}`);
  return await connection.add(staging);
}

function inUse({ logins }: AgyConnection): string | undefined {
  return logins.find((login) => login.inUse)?.name;
}

function next({ logins }: AgyConnection): string | undefined {
  return logins.find((login) => login.next)?.name;
}

async function turnOfTheLoop(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

const HELLO: SidecarRequest = {
  sdk: "agy", model: "gemini-4-hydrogen", api_key: "", messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }], system: [], max_tokens: 1000, reasoning_replay: "none",
};
const NO_TOOLS: ToolPhase = { messages: [], beforeTurn: () => {}, onTurn: () => {}, afterTurn: () => {}, recordTurn: () => {}, runTool: () => Promise.reject(new Error("there are no tools")) };

test("a login is added beside the one in use without stopping agy, and picking it stops agy so the next session runs as that account", async () => {
  const { connection, agent, startedAs } = stand();
  const first = await connection.session({ systemPrompt: "x" });
  const bea = await added(connection, "bea@example.com");
  await turnOfTheLoop();
  expect([agent.kills, inUse(connection), next(connection)]).toStrictEqual([0, "ada@example.com", undefined]);
  expect(connection.use(bea)).toBe(0);
  expect([inUse(connection), next(connection)]).toStrictEqual(["bea@example.com", undefined]);
  await first.client.finished;
  expect(agent.kills).toBe(1);
  await connection.session({ systemPrompt: "x" });
  expect([startedAs, inUse(connection), connection.accounts.waiting]).toStrictEqual([["ada@example.com", "bea@example.com"], "bea@example.com", false]);
});

test("the first login added to an agy nobody is signed in to is used by the next session, and the agy that ran without one is stopped", async () => {
  folders += 1;
  const { connection, agent, startedAs } = standInAgy(testTmp(`agy-logins-${String(folders)}`));
  await connection.session({ systemPrompt: "x" });
  await added(connection, "ada@example.com");
  await turnOfTheLoop();
  expect([agent.kills, inUse(connection)]).toStrictEqual([1, "ada@example.com"]);
  await connection.session({ systemPrompt: "x" });
  expect(startedAs).toStrictEqual([undefined, "ada@example.com"]);
});

test("a login picked while replies are running is used once the last of them has finished, and picking the one in use again takes that back", async () => {
  const { connection, agent, startedAs } = stand();
  const bea = await added(connection, "bea@example.com");
  await connection.session({ systemPrompt: "x" });
  expect(connection.running).toBe(0);
  connection.begin();
  connection.begin();
  expect([connection.use(bea), connection.running, inUse(connection), next(connection)]).toStrictEqual([2, 2, "ada@example.com", "bea@example.com"]);
  expect([connection.use("login-1"), next(connection), connection.use(bea)]).toStrictEqual([0, undefined, 2]);
  connection.over();
  await turnOfTheLoop();
  expect([agent.kills, inUse(connection)]).toStrictEqual([0, "ada@example.com"]);
  connection.over();
  await turnOfTheLoop();
  expect([agent.kills, inUse(connection), next(connection)]).toStrictEqual([1, "bea@example.com", undefined]);
  await connection.session({ systemPrompt: "x" });
  connection.begin();
  connection.over();
  await turnOfTheLoop();
  expect([startedAs, agent.kills]).toStrictEqual([["ada@example.com", "bea@example.com"], 1]);
});

test("a reply, a reply with tools and a listing of agy's models each finish on the login they began with", async () => {
  const held: FakeAcpTurn = { steps: [{ hold: true }] };
  const { connection, agent, startedAs } = stand({ turns: [held, held] });
  const bea = await added(connection, "bea@example.com");
  const provider = new AgyProvider({ connection });
  expect(provider.agyLogins).toBe(connection);
  const replies = [
    (signal: AbortSignal) => provider.stream(HELLO, signal),
    (signal: AbortSignal) => provider.streamWithTools(HELLO, NO_TOOLS, signal),
  ];
  for (const [at, reply] of replies.entries()) {
    const stop = new AbortController();
    const running = (async () => {
      for await (const _event of reply(stop.signal)) continue;
    })();
    await until(() => agent.received.filter((message) => message.method === "session/prompt").length > at, "the reply");
    expect([connection.running, connection.use(at === 0 ? bea : "login-1"), inUse(connection)]).toStrictEqual([1, 1, at === 0 ? "ada@example.com" : "bea@example.com"]);
    stop.abort();
    await outcomeOf(running);
    expect(connection.running).toBe(0);
  }
  const listing = discoverAgy("agy", connection);
  expect(connection.running).toBe(1);
  expect("ok" in (await listing)).toBe(true);
  expect([connection.running, startedAs]).toStrictEqual([0, ["ada@example.com", "bea@example.com", "ada@example.com"]]);
});

test("a listing that fails is over all the same", async () => {
  const { connection } = stand({ sessionError: { code: -32603, message: "Internal error" } });
  expect("err" in (await discoverAgy("agy", connection))).toBe(true);
  expect(connection.running).toBe(0);
});

test("signing the login in use in again stops agy, and the next session runs with the new sign-in", async () => {
  const { connection, agent, home } = stand();
  signAgyIn(home);
  await connection.session({ systemPrompt: "x" });
  const { staging, submit } = await connection.signIn();
  await submit("4/ada@example.com");
  await connection.renew("login-1", staging);
  await turnOfTheLoop();
  expect([agent.kills, agyTokenIn(home)]).toStrictEqual([1, "made up for nobody"]);
  await connection.session({ systemPrompt: "x" });
  expect([agyTokenIn(home), existsSync(staging)]).toStrictEqual(["ada@example.com", false]);
});

test("each login's account is read with that login's own sign-in, and one without a sign-in is signed out without asking agy", async () => {
  const { connection, read, usage } = stand();
  const bea = await added(connection, "bea@example.com");
  usage.set("bea@example.com", usageLeft(5));
  const left = async (id?: string): Promise<number | undefined> => (await connection.account(id)).limits[0]?.percentLeft;
  expect([await left(), await left("login-1"), await left(bea)]).toStrictEqual([77, 77, 5]);
  expect(read).toStrictEqual(["ada@example.com", "ada@example.com", "bea@example.com"]);
  connection.use(bea);
  expect([await left(bea), await left("login-1")]).toStrictEqual([5, 77]);
  await connection.session({ systemPrompt: "x" });
  expect([await left(bea), await left("login-1"), await left()]).toStrictEqual([5, 77, 5]);
  await connection.remove(bea);
  read.length = 0;
  connection.accounts.add(connection.accounts.staging(), "empty");
  expect(await connection.account("login-2")).toStrictEqual({ signedIn: false, detail: AGY_SIGNED_OUT, limits: [] });
  expect(read).toStrictEqual([]);
});

test("a login is renamed where it stands", () => {
  const { connection } = stand();
  connection.rename("login-1", "work");
  expect(inUse(connection)).toBe("work");
});

test("removing a login agy isn't using leaves agy running, and removing the one in use waits for agy to end, so it can't write the sign-in back, and hands over to the other", async () => {
  const { connection, agent, startedAs, home } = stand();
  const [bea, cy] = [await added(connection, "bea@example.com"), await added(connection, "cy@example.com")];
  const { client } = await connection.session({ systemPrompt: "x" });
  await connection.remove(bea);
  expect([agent.kills, connection.logins.map((login) => login.name)]).toStrictEqual([0, ["ada@example.com", "cy@example.com"]]);
  let ended = false;
  void client.finished.then(() => {
    ended = true;
  });
  const removing = connection.remove("login-1", cy);
  expect(connection.logins).toHaveLength(2);
  await removing;
  expect([ended, agent.kills, agyTokenIn(home), connection.logins.map((login) => login.name), inUse(connection)]).toStrictEqual([true, 1, undefined, ["cy@example.com"], "cy@example.com"]);
  await connection.session({ systemPrompt: "x" });
  expect(startedAs).toStrictEqual(["ada@example.com", "cy@example.com"]);
});

test("a switch waits for a command of agy's to finish before it moves any sign-in, and a start without a switch doesn't wait", async () => {
  const gates: PromiseWithResolvers<AgyOutput>[] = [];
  const { connection, startedAs, home } = stand({}, {
    read: () => {
      const gate = Promise.withResolvers<AgyOutput>();
      gates.push(gate);
      return gate.promise;
    },
  });
  const bea = await added(connection, "bea@example.com");
  const reading = connection.account();
  await until(() => gates.length === 1, "the first reading");
  await connection.session({ systemPrompt: "x" });
  connection.use(bea);
  const switched = connection.session({ systemPrompt: "x" });
  const adding = added(connection, "cy@example.com");
  for (let turn = 0; turn < 20; turn += 1) await turnOfTheLoop();
  expect([startedAs, agyTokenIn(home), connection.logins.length]).toStrictEqual([["ada@example.com"], "ada@example.com", 2]);
  gates[0]?.resolve(usageLeft(1));
  await Promise.all([reading, switched, adding]);
  expect([startedAs, agyTokenIn(home), connection.logins.length]).toStrictEqual([["ada@example.com", "bea@example.com"], "bea@example.com", 3]);
});

test("a switch made just before agy's ten idle minutes are over stops agy once, and the agy started after it gets ten minutes of its own", async () => {
  const { connection, agent, startedAs } = stand();
  const bea = await added(connection, "bea@example.com");
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  jest.useFakeTimers();
  try {
    await connection.session({ systemPrompt: "x" });
    jest.advanceTimersByTime(599_999);
    connection.use(bea);
    jest.advanceTimersByTime(1);
    await turnOfTheLoop();
    expect([agent.kills, info.mock.calls.length]).toStrictEqual([1, 0]);
    await connection.session({ systemPrompt: "x" });
    jest.advanceTimersByTime(599_999);
    expect([agent.kills, startedAs]).toStrictEqual([1, ["ada@example.com", "bea@example.com"]]);
    jest.advanceTimersByTime(1);
    expect([agent.kills, info.mock.calls.length]).toStrictEqual([2, 1]);
  } finally {
    jest.useRealTimers();
    info.mockRestore();
  }
});

test("an agy that ended by itself is not stopped when its ten idle minutes would have been over", async () => {
  const { connection, agent } = stand({ turns: [{ steps: [{ exit: 7 }] }] });
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  jest.useFakeTimers();
  try {
    const { client, session } = await connection.session({ systemPrompt: "x" });
    expect(await rejectionOf(client.request("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: "hello" }] }))).toBeInstanceOf(AcpClosed);
    expect((await client.finished).exit.code).toBe(7);
    await turnOfTheLoop();
    jest.advanceTimersByTime(600_000);
    expect([agent.kills, info.mock.calls.length]).toStrictEqual([0, 0]);
  } finally {
    jest.useRealTimers();
    info.mockRestore();
  }
});

test("an agy that ended while it had nothing to do is not stopped ten minutes later either", async () => {
  const agent = fakeAcp();
  const wires: AcpWire[] = [];
  const { connection } = stand({}, {
    start: (command) => {
      const wire = agent.start(command);
      wires.push(wire);
      return wire;
    },
  });
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  jest.useFakeTimers();
  try {
    const { client } = await connection.session({ systemPrompt: "x" });
    wires[0]?.kill();
    await client.finished;
    await turnOfTheLoop();
    jest.advanceTimersByTime(600_000);
    expect([wires.length, agent.kills, info.mock.calls.length]).toStrictEqual([1, 1, 0]);
  } finally {
    jest.useRealTimers();
    info.mockRestore();
  }
});

test("the logins are kept where agy's conversations are, also when agy itself is run from another folder", async () => {
  folders += 1;
  const data = testTmp(`agy-logins-${String(folders)}`);
  const { connection } = standInAgy(testTmp(`agy-logins-run-${String(folders)}`), {}, { data: () => data });
  const { staging, submit } = await connection.signIn();
  mkdirSync(join(staging, "scratch"));
  writeFileSync(join(staging, "scratch", "agy.log"), "signed in");
  await submit("4/ada@example.com");
  const id = await connection.add(staging, "home");
  expect([existsSync(join(data, "accounts", id, "scratch", "agy.log")), agyTokenIn(join(data, "accounts", id)), existsSync(join(data, "accounts.json"))]).toStrictEqual([true, "ada@example.com", true]);
});
