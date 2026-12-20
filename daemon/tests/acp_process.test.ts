import { expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { AcpClient } from "../src/llm/acp/client.ts";
import { linesOf, spawnAcp, STDERR_TAIL_CHARS } from "../src/llm/acp/process.ts";
import type { AcpWire, InitializeResult, SessionResult, SessionUpdate } from "../src/llm/acp/types.ts";
import type { FakeAcpScript, FakeAcpWhere } from "../src/testing/fake_acp_agent.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const FAKE = join(import.meta.dir, "..", "src", "testing", "fake_acp_agent.ts");

function folder(name: string): string {
  const path = testTmp(`acp-process-${name}`);
  mkdirSync(path, { recursive: true });
  return realpathSync(path);
}

function start(cwd: string, script: FakeAcpScript, env: Record<string, string> = {}): AcpWire {
  return spawnAcp({ command: [process.execPath, FAKE], cwd, env: { PATH: process.env["PATH"], FAKE_ACP_SCRIPT: JSON.stringify(script), ...env } });
}

async function* chunked(...chunks: Uint8Array[]): AsyncGenerator<Uint8Array> {
  for (const chunk of chunks) {
    await Promise.resolve();
    yield chunk;
  }
}

async function collected(lines: AsyncIterable<string>): Promise<string[]> {
  const all: string[] = [];
  for await (const line of lines) all.push(line);
  return all;
}

test("lines come out whole however the bytes were split, a character cut in two included, and an unfinished last line is dropped", async () => {
  const bytes = new TextEncoder().encode('{"a":"héllo"}\n{"b":2}\n\n{"c":3}\n{"cut":');
  const cuts = [3, 8, 9, 15, 22, 24];
  const chunks = [0, ...cuts].map((from, index) => bytes.slice(from, cuts[index] ?? bytes.length));
  expect(new TextDecoder().decode(chunks[1]).endsWith("�")).toBe(true);
  expect(await collected(linesOf(chunked(...chunks)))).toEqual(['{"a":"héllo"}', '{"b":2}', "", '{"c":3}']);
  expect(await collected(linesOf(chunked(bytes)))).toEqual(['{"a":"héllo"}', '{"b":2}', "", '{"c":3}']);
  expect(await collected(linesOf(chunked()))).toEqual([]);
});

test("a spawned agent runs in the folder and with exactly the environment it was given, and a turn goes both ways over its pipes", async () => {
  const cwd = folder("turn");
  const client = new AcpClient(start(cwd, { version: "9.9.9", turns: [{ steps: [{ text: "héllo " }, { text: "there" }] }] }, { FAKE_ACP_MARKER: "kept" }));
  try {
    const hello = await client.request<InitializeResult & { _meta: { fake: FakeAcpWhere } }>("initialize", { protocolVersion: 1 });
    expect(hello.agentInfo?.version).toBe("9.9.9");
    expect(hello._meta.fake.cwd).toBe(cwd);
    expect(hello._meta.fake.env["FAKE_ACP_MARKER"]).toBe("kept");
    expect(process.env["USER"]).toBe("peggy");
    expect(hello._meta.fake.env["USER"]).toBeUndefined();
    const { sessionId } = await client.request<SessionResult>("session/new", { cwd, mcpServers: [] });
    const updates: SessionUpdate[] = [];
    const result = await client.prompt(sessionId, [{ type: "text", text: "hi" }], {
      update: (update) => {
        updates.push(update);
      },
      permission: () => ({ outcome: "cancelled" }),
    }, { cancelGraceMs: 1000 });
    expect(result.stopReason).toBe("end_turn");
    expect(updates.flatMap((update) => (update.sessionUpdate === "agent_message_chunk" ? [(update.content as { text: string }).text] : []))).toEqual(["héllo ", "there"]);
  } finally {
    client.close();
  }
  expect((await client.finished).exit.code).toBe(143);
});

test("an agent that won't end when asked to is ended by force", async () => {
  const wire = spawnAcp({ command: ["/bin/sh", "-c", "trap 'echo asked' TERM; echo ready; while :; do sleep 0.05; done"], cwd: "/", env: { PATH: process.env["PATH"] } });
  const said: string[] = [];
  for await (const line of wire.lines) {
    said.push(line);
    wire.kill(line === "ready" ? undefined : "SIGKILL");
  }
  expect([said, (await wire.exited).code]).toEqual([["ready", "asked"], 137]);
});

test("an agent that exits reports its exit code and the end of what it wrote to stderr, and writing to it afterwards is harmless", async () => {
  const noise = `${"x".repeat(STDERR_TAIL_CHARS)}the end é`;
  const wire = start(folder("exit"), { turns: [{ steps: [{ exit: 7, stderr: noise }] }] });
  const client = new AcpClient(wire);
  const { sessionId } = await client.request<SessionResult>("session/new", { cwd: "/", mcpServers: [] });
  const error = await rejectionOf(client.prompt(sessionId, [{ type: "text", text: "hi" }], { update: () => {}, permission: () => ({ outcome: "cancelled" }) }, { cancelGraceMs: 1000 }));
  const exit = await wire.exited;
  expect(STDERR_TAIL_CHARS).toBe(2000);
  expect(exit.code).toBe(7);
  expect(exit.stderr).toHaveLength(2000);
  expect(exit.stderr).toBe(noise.slice(-2000));
  expect(error).toMatchObject({ name: "AcpClosed", exit });
  wire.write("{}");
  wire.kill();
});
