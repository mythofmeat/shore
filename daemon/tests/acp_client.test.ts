import { expect, jest, spyOn, test } from "bun:test";

import { ACP_END_WITHIN_MS, AcpClient, AcpClosed, AcpError } from "../src/llm/acp/client.ts";
import type { AcpExit, AcpWire, InitializeResult, PermissionOutcome, PermissionRequest, SessionListener, SessionResult, SessionUpdate } from "../src/llm/acp/types.ts";
import { AbortError } from "../src/llm/abort.ts";
import { fakeAcp, type FakeAcp, type FakeAcpScript } from "../src/testing/fake_acp_agent.ts";
import { rejectionOf } from "./support/outcome.ts";
import { until } from "./support/until.ts";

const GRACE_MS = 40;
const ALLOW: PermissionOutcome = { outcome: "selected", optionId: "allow" };
const DENY: PermissionOutcome = { outcome: "selected", optionId: "deny" };
const DEFAULT_USAGE = { inputTokens: 1355, outputTokens: 54, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 52, totalTokens: 1409 };
const ECHO = { name: "run_command", args: { CommandLine: "echo hello" }, title: "echo hello", ask: true, output: { output: "hello\n", exit_code: 0 } };

function open(script: FakeAcpScript = {}): { fake: FakeAcp; client: AcpClient } {
  const fake = fakeAcp(script);
  return { fake, client: new AcpClient(fake.start({ command: ["agy", "acp"], cwd: "/", env: {} })) };
}

async function session(client: AcpClient): Promise<string> {
  return (await client.request<SessionResult>("session/new", { cwd: "/", mcpServers: [] })).sessionId;
}

interface Heard {
  updates: SessionUpdate[];
  asked: PermissionRequest[];
  listener: SessionListener;
}

function hearing(decide: (request: PermissionRequest) => PermissionOutcome | Promise<PermissionOutcome> = () => ALLOW): Heard {
  const heard: Heard = {
    updates: [],
    asked: [],
    listener: {
      update: (update) => {
        heard.updates.push(update);
      },
      permission: (request) => {
        heard.asked.push(request);
        return decide(request);
      },
    },
  };
  return heard;
}

function said(heard: Heard): string[] {
  return heard.updates.flatMap((update) => (update.sessionUpdate === "agent_message_chunk" ? [(update.content as { text: string }).text] : []));
}

function toolStates(heard: Heard): (string | undefined)[] {
  return heard.updates.filter((update) => update.sessionUpdate.startsWith("tool_call")).map((update) => update.status);
}

function hello(sessionId: string): [string, [{ type: "text"; text: string }]] {
  return [sessionId, [{ type: "text", text: "hello" }]];
}

test("a request is numbered from 1, goes out as JSON-RPC 2.0 with its method and params, and resolves with the agent's result", async () => {
  const { fake, client } = open({ version: "1.5.30" });
  expect(client.inFlight).toBe(0);
  const first = client.request<InitializeResult>("initialize", { protocolVersion: 1 });
  expect(client.inFlight).toBe(1);
  expect((await first).agentInfo).toEqual({ name: "Antigravity ACP Server", version: "1.5.30" });
  expect(client.inFlight).toBe(0);
  expect(await client.request<object>("session/set_model", { sessionId: "s", modelId: "m" })).toEqual({});
  expect(fake.received).toEqual([
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } },
    { jsonrpc: "2.0", id: 2, method: "session/set_model", params: { sessionId: "s", modelId: "m" } },
  ]);
});

test("an error reply rejects with the method, the agent's message, its code and its data, and the request stops waiting", async () => {
  const { client } = open({ turns: [{ error: { code: -32603, message: "Internal error", data: { details: "quota" } } }] });
  const missing = await rejectionOf(client.request("session/load", { sessionId: "nope" }));
  expect(missing).toBeInstanceOf(AcpError);
  expect(missing).toMatchObject({ name: "AcpError", message: "session/load: Session not found: nope", code: -32002, data: undefined });
  const failed = await rejectionOf(client.prompt(...hello(await session(client)), hearing().listener, { cancelGraceMs: GRACE_MS }));
  expect(failed).toMatchObject({ message: "session/prompt: Internal error", code: -32603, data: { details: "quota" } });
  expect(client.inFlight).toBe(0);
});

test("a turn's updates reach its own listener in order, and the prompt resolves with the stop reason and usage", async () => {
  const usage = { inputTokens: 10, outputTokens: 5, cachedReadTokens: 3, cachedWriteTokens: 0, thoughtTokens: 2, totalTokens: 18 };
  const { fake, client } = open({
    turns: [
      { steps: [{ thought: "thinking" }, { text: "one " }, { text: "two" }], stopReason: "max_tokens", usage },
      { steps: [{ text: "other" }] },
    ],
  });
  const [a, b] = [await session(client), await session(client)];
  const [heardA, heardB] = [hearing(), hearing()];
  const [resultA, resultB] = await Promise.all([
    client.prompt(a, [{ type: "text", text: "to a" }], heardA.listener, { cancelGraceMs: GRACE_MS }),
    client.prompt(b, [{ type: "text", text: "to b" }], heardB.listener, { cancelGraceMs: GRACE_MS }),
  ]);
  expect(resultA).toEqual({ stopReason: "max_tokens", usage });
  expect(resultB).toEqual({ stopReason: "end_turn", usage: DEFAULT_USAGE });
  expect(heardA.updates).toEqual([
    { sessionUpdate: "usage_update", used: 0, size: 1_048_576 },
    { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "one " } },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "two" } },
  ]);
  expect(said(heardB)).toEqual(["other"]);
  expect(fake.received.slice(2)).toEqual([
    { jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: a, prompt: [{ type: "text", text: "to a" }] } },
    { jsonrpc: "2.0", id: 4, method: "session/prompt", params: { sessionId: b, prompt: [{ type: "text", text: "to b" }] } },
  ]);
});

test("a permission request goes to the turn's listener, and its answer goes back under the agent's own request id", async () => {
  const { fake, client } = open({ turns: [{ steps: [{ tool: ECHO }] }, { steps: [{ tool: ECHO }] }] });
  const sessionId = await session(client);
  const allowing = hearing();
  await client.prompt(...hello(sessionId), allowing.listener, { cancelGraceMs: GRACE_MS });
  expect(allowing.asked).toHaveLength(1);
  expect(allowing.asked[0]).toMatchObject({
    sessionId,
    toolCall: { toolCallId: "call_1", name: "run_command", status: "pending", rawInput: { CommandLine: "echo hello" } },
    options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }],
  });
  expect(toolStates(allowing)).toEqual(["in_progress", "pending", "in_progress", "completed"]);
  expect(allowing.updates.at(-1)?.rawOutput).toEqual({ output: "hello\n", exit_code: 0 });
  const denying = hearing(() => Promise.resolve(DENY));
  await client.prompt(...hello(sessionId), denying.listener, { cancelGraceMs: GRACE_MS });
  expect(toolStates(denying)).toEqual(["in_progress", "pending", "failed"]);
  expect(fake.received.filter((message) => message.method === undefined)).toEqual([
    { jsonrpc: "2.0", id: "1", result: { outcome: ALLOW } },
    { jsonrpc: "2.0", id: "2", result: { outcome: DENY } },
  ]);
});

test("once a turn has ended its listener hears nothing more, and a permission request with nobody listening is answered as cancelled", async () => {
  const { fake, client } = open({ turns: [{ steps: [{ text: "reply" }], after: [{ text: "late" }, { tool: ECHO }] }] });
  const heard = hearing();
  await client.prompt(...hello(await session(client)), heard.listener, { cancelGraceMs: GRACE_MS });
  await until(() => fake.received.some((message) => message.id === "1"), "the late permission request to be answered");
  expect(fake.received.at(-1)).toEqual({ jsonrpc: "2.0", id: "1", result: { outcome: { outcome: "cancelled" } } });
  expect(said(heard)).toEqual(["reply"]);
  expect(heard.asked).toEqual([]);
});

test("a listener that fails to answer a permission request leaves it cancelled, and agy ends the turn there", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const { fake, client } = open({ turns: [{ steps: [{ tool: ECHO }, { text: "after" }] }] });
    const heard = hearing(() => {
      throw new Error("no policy");
    });
    const result = await client.prompt(...hello(await session(client)), heard.listener, { cancelGraceMs: GRACE_MS });
    expect(result.stopReason).toBe("end_turn");
    expect(fake.received.at(-1)).toEqual({ jsonrpc: "2.0", id: "1", result: { outcome: { outcome: "cancelled" } } });
    expect(toolStates(heard)).toEqual(["in_progress", "pending", "failed"]);
    expect(said(heard)).toEqual([]);
    expect(warn.mock.calls.map((call) => String(call[0]))).toEqual(["acp: answering a permission request failed: Error: no policy"]);
  } finally {
    warn.mockRestore();
  }
});

test("a request the client doesn't serve is refused by name with -32601, and other notifications and stray replies are ignored without an answer", async () => {
  const { fake, client } = open({
    turns: [{
      steps: [
        { line: JSON.stringify({ jsonrpc: "2.0", id: "77", method: "fs/read_text_file", params: { path: "/etc/passwd" } }) },
        { line: JSON.stringify({ jsonrpc: "2.0", method: "session/other", params: { sessionId: "fake-session-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "not an update" } } } }) },
        { line: JSON.stringify({ jsonrpc: "2.0", id: 999, result: {} }) },
        { text: "real" },
      ],
    }],
  });
  const sessionId = await session(client);
  const heard = hearing();
  await client.prompt(...hello(sessionId), heard.listener, { cancelGraceMs: GRACE_MS });
  expect(said(heard)).toEqual(["real"]);
  expect(fake.received).toEqual([
    { jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: "/", mcpServers: [] } },
    { jsonrpc: "2.0", id: 2, method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text: "hello" }] } },
    { jsonrpc: "2.0", id: "77", error: { code: -32601, message: "Method not found: fs/read_text_file" } },
  ]);
});

test("a line that isn't JSON, a line that isn't a message and a listener that throws don't stop the lines after them", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const { client } = open({ turns: [{ steps: [{ line: "Warning: something on stdout" }, { line: "null" }, { text: "first" }, { text: "second" }] }] });
    const texts: string[] = [];
    const result = await client.prompt(...hello(await session(client)), {
      update: (update) => {
        if (update.sessionUpdate !== "agent_message_chunk") return;
        texts.push((update.content as { text: string }).text);
        if (texts.length === 1) throw new Error("listener broke");
      },
      permission: () => ALLOW,
    }, { cancelGraceMs: GRACE_MS });
    expect(result.stopReason).toBe("end_turn");
    expect(texts).toEqual(["first", "second"]);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(String(warn.mock.calls[2]?.[0])).toBe("acp: could not handle a line from the agent: Error: listener broke");
  } finally {
    warn.mockRestore();
  }
});

test("aborting a turn sends session/cancel once and the prompt resolves with the agent's cancelled stop reason, and the agent is left running", async () => {
  const { fake, client } = open({ turns: [{ steps: [{ text: "partial" }, { hold: true }] }] });
  const sessionId = await session(client);
  const heard = hearing();
  const abort = new AbortController();
  const turn = client.prompt(...hello(sessionId), heard.listener, { signal: abort.signal, cancelGraceMs: GRACE_MS });
  await until(() => said(heard).length === 1, "the first chunk");
  expect(fake.received.some((message) => message.method === "session/cancel")).toBe(false);
  abort.abort();
  expect(await turn).toEqual({ stopReason: "cancelled", usage: DEFAULT_USAGE });
  expect(fake.received.filter((message) => message.method === "session/cancel")).toEqual([
    { jsonrpc: "2.0", method: "session/cancel", params: { sessionId } },
  ]);
  await Bun.sleep(GRACE_MS * 3);
  expect(fake.kills).toBe(0);
  expect(await client.request<object>("session/set_model", {})).toEqual({});
});

test("aborting after the turn has ended sends nothing and kills nothing", async () => {
  const { fake, client } = open();
  const abort = new AbortController();
  const heard = hearing();
  await client.prompt(...hello(await session(client)), heard.listener, { signal: abort.signal, cancelGraceMs: GRACE_MS });
  expect(said(heard)).toEqual(["ok"]);
  abort.abort();
  await Bun.sleep(GRACE_MS * 3);
  expect(fake.received.map((message) => message.method)).toEqual(["session/new", "session/prompt"]);
  expect(fake.kills).toBe(0);
});

test("an agent that doesn't answer the cancel within the grace period is killed, and the turn fails with its exit", async () => {
  const { fake, client } = open({ turns: [{ steps: [{ hold: true }], ignoreCancel: true }] });
  const abort = new AbortController();
  const turn = client.prompt(...hello(await session(client)), hearing().listener, { signal: abort.signal, cancelGraceMs: GRACE_MS });
  const failed = rejectionOf(turn);
  await until(() => fake.received.length === 2, "the prompt to arrive");
  const aborted = performance.now();
  abort.abort();
  expect(fake.kills).toBe(0);
  const error = await failed;
  expect(performance.now() - aborted).toBeGreaterThanOrEqual(GRACE_MS - 5);
  expect(error).toBeInstanceOf(AcpClosed);
  expect(error).toMatchObject({ message: "the agent process ended with exit code 143", exit: { code: 143, stderr: "" } });
  expect(fake.kills).toBe(1);
});

test("a turn whose signal is already aborted fails as aborted and sends nothing", async () => {
  const { fake, client } = open();
  const sessionId = await session(client);
  const heard = hearing();
  const error = await rejectionOf(client.prompt(...hello(sessionId), heard.listener, { signal: AbortSignal.abort(), cancelGraceMs: GRACE_MS }));
  expect(error).toBeInstanceOf(AbortError);
  expect(fake.received.map((message) => message.method)).toEqual(["session/new"]);
  expect(heard.updates).toEqual([]);
});

test("a permission request that arrives after the abort is answered as cancelled without asking the listener", async () => {
  const { fake, client } = open({ turns: [{ steps: [{ hold: true }, { tool: ECHO }] }] });
  const heard = hearing();
  const abort = new AbortController();
  const turn = client.prompt(...hello(await session(client)), heard.listener, { signal: abort.signal, cancelGraceMs: GRACE_MS });
  await until(() => heard.updates.some((update) => update.sessionUpdate === "usage_update"), "the turn to start");
  abort.abort();
  expect((await turn).stopReason).toBe("cancelled");
  expect(heard.asked).toEqual([]);
  expect(fake.received.at(-1)).toEqual({ jsonrpc: "2.0", id: "1", result: { outcome: { outcome: "cancelled" } } });
  expect(toolStates(heard)).toEqual(["in_progress", "pending", "failed"]);
});

test("when the agent exits, waiting requests fail with its exit code and what it last said on stderr, and later requests fail the same way without being sent", async () => {
  const { fake, client } = open({ turns: [{ steps: [{ hold: true }] }, { steps: [{ exit: 3, stderr: "  fatal: out of luck\n" }] }] });
  const other = rejectionOf(client.prompt(...hello(await session(client)), hearing().listener, { cancelGraceMs: GRACE_MS }));
  const turn = rejectionOf(client.prompt(...hello(await session(client)), hearing().listener, { cancelGraceMs: GRACE_MS }));
  expect(client.inFlight).toBe(2);
  const error = await turn;
  expect(error).toBeInstanceOf(AcpClosed);
  expect(error).toMatchObject({ name: "AcpClosed", message: "the agent process ended with exit code 3: fatal: out of luck", exit: { code: 3, stderr: "  fatal: out of luck\n" } });
  expect(await other).toBe(error);
  expect(await client.finished).toBe(error as AcpClosed);
  expect(client.inFlight).toBe(0);
  const sent = fake.received.length;
  expect(await rejectionOf(client.request("initialize", {}))).toBe(error);
  expect(fake.received).toHaveLength(sent);
  expect(client.inFlight).toBe(0);
});

test("close kills the agent process", async () => {
  const { fake, client } = open();
  client.close();
  expect(fake.kills).toBe(1);
  expect((await client.finished).exit).toEqual({ code: 143, stderr: "" });
});

test("an agent that hasn't ended five seconds after it was closed is ended by force, once, and one that has ended isn't", async () => {
  const signals: unknown[] = [];
  const closing = (ends: boolean, exited = Promise.withResolvers<AcpExit>()) => {
    return new AcpClient({
      write: () => {},
      lines: (async function* (): AsyncGenerator<string> {
        await exited.promise;
        yield "{}";
      })(),
      exited: exited.promise,
      kill: (signal) => {
        signals.push(signal);
        if (ends || signal === "SIGKILL") exited.resolve({ code: 143, stderr: "" });
      },
    });
  };
  jest.useFakeTimers();
  try {
    expect(ACP_END_WITHIN_MS).toBe(5000);
    const stubborn = closing(false);
    stubborn.close();
    stubborn.close();
    jest.advanceTimersByTime(4999);
    expect(signals).toEqual([undefined, undefined]);
    jest.advanceTimersByTime(1);
    expect(signals).toEqual([undefined, undefined, "SIGKILL"]);
    expect((await stubborn.finished).exit.code).toBe(143);
    signals.length = 0;
    const willing = closing(true);
    willing.close();
    await willing.finished;
    willing.close();
    jest.advanceTimersByTime(60_000);
    expect(signals).toEqual([undefined, undefined]);
    signals.length = 0;
    const exited = Promise.withResolvers<AcpExit>();
    const ended = closing(false, exited);
    exited.resolve({ code: 0, stderr: "" });
    await ended.finished;
    ended.close();
    jest.advanceTimersByTime(60_000);
    expect(signals).toEqual([undefined]);
  } finally {
    jest.useRealTimers();
  }
});

test("waiting to end an agent by force holds no process open", async () => {
  const set = spyOn(globalThis, "setTimeout");
  try {
    const { client } = open();
    client.close();
    const waits = set.mock.results.filter((_, at) => set.mock.calls[at]?.[1] === ACP_END_WITHIN_MS).map((result) => (result.value as ReturnType<typeof setTimeout>).hasRef());
    expect(waits).toEqual([false]);
    await client.finished;
  } finally {
    set.mockRestore();
  }
});

test("a wire that fails while being read is killed, and its waiting requests fail with the exit", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    let exited = (_exit: AcpExit): void => {};
    let kills = 0;
    const wire: AcpWire = {
      write: () => {},
      lines: (async function* (): AsyncGenerator<string> {
        await Bun.sleep(1);
        yield "{}";
        throw new Error("pipe broke");
      })(),
      exited: new Promise<AcpExit>((resolve) => {
        exited = resolve;
      }),
      kill: () => {
        kills += 1;
        exited({ code: 137, stderr: "" });
      },
    };
    const client = new AcpClient(wire);
    const error = await rejectionOf(client.request("initialize", {}));
    expect(error).toMatchObject({ name: "AcpClosed", exit: { code: 137, stderr: "" } });
    expect(kills).toBe(1);
    expect(warn.mock.calls.map((call) => String(call[0]))).toEqual(["acp: reading from the agent failed: Error: pipe broke"]);
  } finally {
    warn.mockRestore();
  }
});

test("a client tells whoever started it when it starts waiting for the agent and when it has nothing left to wait for, and not as requests overlap in between", async () => {
  const fake = fakeAcp({ turns: [{ steps: [{ hold: true }] }] });
  const told: boolean[] = [];
  const client = new AcpClient(fake.start({ command: ["agy", "acp"], cwd: "/", env: {} }), (quiet) => {
    told.push(quiet);
  });
  expect(told).toEqual([]);
  const first = client.request<InitializeResult>("initialize", { protocolVersion: 1 });
  expect(told).toEqual([false]);
  await first;
  expect(told).toEqual([false, true]);
  const sessionId = await session(client);
  expect(told).toEqual([false, true, false, true]);
  const stop = new AbortController();
  const prompted = client.prompt(...hello(sessionId), hearing().listener, { signal: stop.signal, cancelGraceMs: GRACE_MS });
  await until(() => fake.received.some((message) => message.method === "session/prompt"), "the prompt reaching the agent");
  expect(told).toEqual([false, true, false, true, false]);
  expect(await client.request<object>("session/set_model", { sessionId, modelId: "m" })).toEqual({});
  await rejectionOf(client.request("session/unknown", {}));
  expect(told).toEqual([false, true, false, true, false]);
  stop.abort();
  expect((await prompted).stopReason).toBe("cancelled");
  expect(told).toEqual([false, true, false, true, false, true]);
  await rejectionOf(client.request("session/unknown", {}));
  expect(told).toEqual([false, true, false, true, false, true, false, true]);
});
