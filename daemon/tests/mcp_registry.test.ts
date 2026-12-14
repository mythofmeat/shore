import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { shoreLog } from "../src/log.ts";
import { McpTransportError, type McpClient, type McpServerSpec } from "../src/mcp/client.ts";
import { Texts } from "../src/texts/texts.ts";
import type { McpServerConfig } from "../src/config/app.ts";
import { McpHolder, mcpServerKey } from "../src/tools/mcp_holder.ts";
import {
  McpRegistry,
  mcpRecoveryDelayMs,
  toSpec,
  type McpRegistryOptions,
  type McpServerConfigView,
  type RecoveryWait,
} from "../src/tools/mcp_registry.ts";
import { required } from "../src/util/required.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

const PLUGINS = "/plugins";
const HTTP: McpServerConfigView = { url: "http://mcp:8080" };
const STDIO: McpServerConfigView = { command: "serve" };

interface Listed {
  name: string;
  input_schema?: Record<string, unknown>;
}

interface Plan {
  tools?: (string | Listed)[];
  list?: Promise<void>;
  listFails?: string;
  answers?: (() => Promise<unknown>)[];
  arrives?: Promise<void>;
  shutdown?: () => Promise<void>;
}

interface Opened {
  client: McpClient;
  calls: unknown[][];
  listed: number;
  shutdowns: number;
  closed: number;
}

type Connection = "refuse" | Plan | { again: () => Opened };

function servers(defaults: Record<string, (string | Listed)[]> = {}) {
  const queues = new Map<string, Connection[]>();
  const opened = new Map<string, Opened[]>();
  const tried: string[] = [];

  const open = (spec: McpServerSpec, plan: Plan): Opened => {
    const record: Opened = { client: undefined as unknown as McpClient, calls: [], listed: 0, shutdowns: 0, closed: 0 };
    const answers = [...(plan.answers ?? [])];
    record.client = {
      listTools: async () => {
        record.listed += 1;
        await plan.list;
        if (plan.listFails !== undefined) throw new Error(plan.listFails);
        return (plan.tools ?? defaults[spec.name] ?? ["ping"]).map((tool) => {
          const { name, input_schema = {} } = typeof tool === "string" ? { name: tool } : tool;
          return { server: spec.name, name, description: `the ${name} tool`, input_schema, repeatable: name.startsWith("get") };
        });
      },
      call: async (...args: unknown[]) => {
        record.calls.push(args);
        return await (answers.shift() ?? (() => Promise.resolve(`${spec.name} answered`)))();
      },
      shutdown: async () => {
        record.shutdowns += 1;
        await (plan.shutdown ?? (() => Promise.resolve()))();
        record.closed += 1;
      },
    } as unknown as McpClient;
    return record;
  };

  const connect = async (spec: McpServerSpec): Promise<McpClient> => {
    tried.push(spec.name);
    const next = queues.get(spec.name)?.shift() ?? {};
    if (next === "refuse") throw new Error(`ECONNREFUSED ${spec.name}`);
    if ("again" in next) return next.again().client;
    await next.arrives;
    const record = open(spec, next);
    opened.set(spec.name, [...(opened.get(spec.name) ?? []), record]);
    return record.client;
  };

  return {
    connect,
    plan: (name: string, ...connections: Connection[]) => {
      queues.set(name, connections);
    },
    opened: (name: string) => opened.get(name) ?? [],
    client: (name: string, index: number) => required(opened.get(name)?.[index]),
    connects: (name: string) => tried.filter((n) => n === name).length,
  };
}

function waits(onStop: "resolve" | "reject" = "resolve") {
  const asked: number[] = [];
  const pending: PromiseWithResolvers<void>[] = [];
  const wait: RecoveryWait = async (ms, signal) => {
    asked.push(ms);
    const turn = Promise.withResolvers<void>();
    pending.push(turn);
    const stop = () => {
      if (onStop === "resolve") turn.resolve();
      else turn.reject(new Error("stopped"));
    };
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop);
    await turn.promise;
  };
  return {
    wait,
    asked,
    release: () => {
      required(pending.shift()).resolve();
    },
    fail: (message: string) => {
      required(pending.shift()).reject(new Error(message));
    },
  };
}

function slowly(): () => Promise<void> {
  return () => new Promise((resolve) => {
    setImmediate(resolve);
  });
}

let logged: string[] = [];

beforeEach(() => {
  logged = [];
  for (const level of ["info", "warn", "error"] as const) {
    spyOn(shoreLog, level).mockImplementation((...args: unknown[]) => {
      logged.push(`${level}: ${args.map(String).join(" ")}`);
    });
  }
});

afterEach(() => {
  for (const level of ["info", "warn", "error"] as const) (shoreLog[level] as unknown as { mockRestore(): void }).mockRestore();
});

const texts = new Texts();

function build(
  config: Record<string, McpServerConfigView>,
  world: ReturnType<typeof servers>,
  options: McpRegistryOptions = {},
): Promise<McpRegistry> {
  return McpRegistry.fromConfig(config, PLUGINS, world.connect, () => Promise.resolve(), { random: () => 0.5, now: () => 50_000, ...options });
}

function statusOf(registry: McpRegistry, name: string) {
  return required(registry.serverStatus().find((status) => status.name === name));
}

function names(registry: McpRegistry): string[] {
  return registry.allTools().map((tool) => tool.full_name);
}

describe("an MCP server's definition", () => {
  test("a command runs from its working folder under the plugins folder, and a bare command name is left to PATH", () => {
    expect(toSpec("files", { command: "./bin//serve", args: ["-v"], env: { A: "1" }, cwd: "./data/./x/", user: "ada" }, PLUGINS)).toStrictEqual({
      name: "files",
      transport: { kind: "stdio", command: "/plugins/data/x/bin/serve", args: ["-v"], env: { A: "1" }, cwd: "/plugins/data/x", user: "ada" },
    });
    expect(toSpec("plain", { command: "node" }, PLUGINS)).toStrictEqual({ name: "plain", transport: { kind: "stdio", command: "node", args: [], env: {} } });
    expect(toSpec("here", { command: "bin/serve", cwd: "." }, PLUGINS)).toStrictEqual({ name: "here", transport: { kind: "stdio", command: "/plugins/bin/serve", args: [], env: {}, cwd: "/plugins" } });
    expect(toSpec("slash", { command: "bin/serve" }, "/plugins/")).toStrictEqual({ name: "slash", transport: { kind: "stdio", command: "/plugins/bin/serve", args: [], env: {} } });
    expect(toSpec("abs", { command: "/opt/serve", cwd: "/srv" }, PLUGINS)).toStrictEqual({ name: "abs", transport: { kind: "stdio", command: "/opt/serve", args: [], env: {}, cwd: "/srv" } });
  });

  test("a URL keeps its headers, and a server with neither a command nor a URL has no transport", () => {
    expect(toSpec("web", { url: "http://mcp:8080", headers: { Authorization: "Bearer t" } }, PLUGINS)).toStrictEqual({ name: "web", transport: { kind: "http", url: "http://mcp:8080", headers: { Authorization: "Bearer t" } } });
    expect(toSpec("web", { url: "http://mcp:8080" }, PLUGINS)).toStrictEqual({ name: "web", transport: { kind: "http", url: "http://mcp:8080", headers: {} } });
    expect(toSpec("none", {}, PLUGINS)).toBeUndefined();
  });
});

test("a retry waits a second, doubling with each failure up to a minute, give or take a fifth", () => {
  const delays = [[0, 0.5], [0, 0], [1, 0.5], [3, 0.25], [10, 0.5], [10, 0.99], [-2, 0.5], [0, -5]] as const;
  expect(delays.map(([failures, random]) => mcpRecoveryDelayMs(failures, () => random))).toEqual([1000, 800, 2000, 7200, 60_000, 60_000, 1000, 1]);
});

describe("connecting the configured servers", () => {
  test("an HTTP server is tried six times with growing pauses, and a command that fails to start only once", async () => {
    const world = servers();
    world.plan("dead", ...Array.from({ length: 6 }, (): Connection => "refuse"));
    world.plan("gone", "refuse");
    const pauses: number[] = [];
    const registry = await McpRegistry.fromConfig({ dead: HTTP, gone: STDIO }, PLUGINS, world.connect, async (ms) => {
      pauses.push(ms);
    }, { recoveryWait: waits().wait, random: () => 0.5, now: () => 50_000 });
    expect(pauses).toEqual([200, 500, 1000, 2000, 4000]);
    expect([world.connects("dead"), world.connects("gone")]).toEqual([6, 1]);
    expect(registry.serverStatus()).toEqual([
      { name: "dead", transport: "http", state: "unavailable", connected_tools: 0, last_error: "Error: ECONNREFUSED dead", next_retry_at: 51_000 },
      { name: "gone", transport: "stdio", state: "unavailable", connected_tools: 0, last_error: "Error: ECONNREFUSED gone", next_retry_at: 51_000 },
    ]);
    expect(logged.filter((line) => !line.includes("retrying in 1000ms"))).toEqual([
      "error: shore: mcp server 'dead' unreachable after 6 attempts; running without its tools and retrying in the background: Error: ECONNREFUSED dead",
      "error: shore: mcp server 'gone' failed to start; running without its tools and retrying in the background: Error: ECONNREFUSED gone",
    ]);
    await registry.shutdown();
  });

  test("each server reports how it stands, and the tools of those that answered are offered in order", async () => {
    const world = servers({ hue: ["set_light", "get_light"], files: ["read"] });
    world.plan("flaky", "refuse", { tools: ["ping"] });
    world.plan("broken", { listFails: "tools/list broke" });
    const registry = await build({ none: {}, hue: HTTP, broken: STDIO, flaky: HTTP, files: STDIO }, world, { recoveryWait: waits().wait });
    expect(names(registry)).toEqual(["mcp__files__read", "mcp__flaky__ping", "mcp__hue__get_light", "mcp__hue__set_light"]);
    expect(registry.connectedServers()).toBe(3);
    expect(registry.serverStatus()).toEqual([
      { name: "broken", transport: "stdio", state: "unavailable", connected_tools: 0, last_error: "Error: tools/list broke", next_retry_at: 51_000 },
      { name: "files", transport: "stdio", state: "connected", connected_tools: 1, last_error: null, next_retry_at: null },
      { name: "flaky", transport: "http", state: "connected", connected_tools: 1, last_error: null, next_retry_at: null },
      { name: "hue", transport: "http", state: "connected", connected_tools: 2, last_error: null, next_retry_at: null },
      { name: "none", transport: null, state: "invalid", connected_tools: 0, last_error: "no valid transport", next_retry_at: null },
    ]);
    expect(world.client("broken", 0).shutdowns).toBe(1);
    expect(logged).toEqual([
      "warn: shore: mcp tools/list failed for 'broken'; retrying in the background: Error: tools/list broke",
      "info: shore: mcp server 'flaky' connected on attempt 2",
      "warn: mcp server has no valid transport; skipping: none",
      "info: connected MCP tools: 4",
      "warn: shore: mcp server 'broken' unavailable; retrying in 1000ms: Error: tools/list broke",
    ]);
    await registry.shutdown();
  });

  test("one tool is counted, and no tools are not", async () => {
    const one = await build({ files: STDIO }, servers({ files: ["read"] }));
    const none = await build({ files: STDIO }, servers({ files: [] }));
    expect(logged).toEqual(["info: connected MCP tools: 1"]);
    await one.shutdown();
    await none.shutdown();
  });

  test("a tool listed twice is offered once, and one whose input schema can't be compiled is not offered", async () => {
    const world = servers({ files: ["read", "read", { name: "bad", input_schema: { type: "nonsense" } }] });
    const registry = await build({ files: STDIO }, world);
    expect(names(registry)).toEqual(["mcp__files__read"]);
    expect(logged[0]).toBe("warn: shore: rejecting duplicate MCP tool mcp__files__read");
    expect(logged[1]).toStartWith("warn: shore: rejecting mcp__files__bad: InvalidToolSchema: invalid JSON Schema for tool 'mcp__files__bad'");
    await registry.shutdown();
  });

  test("tools are offered by pattern as definitions a model can be given", async () => {
    const registry = await build({ hue: HTTP }, servers({ hue: ["set_light", "get_light"] }));
    expect(registry.toolDefsFiltered(["mcp__hue__set_*"])).toStrictEqual([{ name: "mcp__hue__set_light", description: "the set_light tool", input_schema: {} }]);
    await registry.shutdown();
  });

  test("a registry matches the configuration it was built from in any order, and nothing else", async () => {
    const config = { b: { command: "x", env: { B: "2", A: "1" } }, a: { url: "http://a", headers: { Y: "y", X: "x" } } };
    const registry = await build(config, servers());
    expect(registry.matchesConfig({ a: { url: "http://a", headers: { X: "x", Y: "y" } }, b: { command: "x", env: { A: "1", B: "2" } } })).toBe(true);
    expect(registry.matchesConfig({ ...config, b: { ...config.b, args: ["-v"] } })).toBe(false);
    expect(registry.matchesConfig({ a: config.a })).toBe(false);
    await registry.shutdown();
  });
});

describe("a server that stops answering", () => {
  test("a command server is marked unavailable and retried in the background, not on the spot", async () => {
    const world = servers();
    const failure = new McpTransportError("pipe closed");
    world.plan("files", { answers: [() => Promise.reject(failure)] }, { tools: ["ping", "pong"], answers: [() => Promise.resolve("pong"), () => Promise.reject(new McpTransportError("pipe closed again"))] });
    const wait = waits();
    const changed: string[] = [];
    const registry = await build({ files: STDIO, hue: HTTP }, world, { recoveryWait: wait.wait, onToolsChanged: (_registry, server) => { changed.push(server); } });
    expect(await rejectionOf(registry.call("mcp__files__ping", {}, texts))).toBe(failure);
    expect(statusOf(registry, "files")).toEqual({ name: "files", transport: "stdio", state: "unavailable", connected_tools: 0, last_error: String(failure), next_retry_at: 51_000 });
    expect(String(await rejectionOf(registry.call("mcp__files__ping", {}, texts)))).toContain("MCP server 'files' is unavailable");
    expect([world.connects("files"), wait.asked]).toEqual([1, [1000]]);

    wait.release();
    await until(() => statusOf(registry, "files").state === "connected", "the server to recover");
    expect(statusOf(registry, "files")).toEqual({ name: "files", transport: "stdio", state: "connected", connected_tools: 2, last_error: null, next_retry_at: null });
    expect(names(registry)).toEqual(["mcp__files__ping", "mcp__files__pong", "mcp__hue__ping"]);
    expect(world.opened("files").map((client) => client.shutdowns)).toEqual([1, 0]);
    expect(changed).toEqual(["files"]);
    expect(await registry.call("mcp__files__pong", {}, texts)).toBe("pong");
    await rejectionOf(registry.call("mcp__files__ping", {}, texts));
    expect(wait.asked).toEqual([1000, 1000]);
    await registry.shutdown();
  });

  test("an HTTP server is reconnected on the spot, keeping the tools it had, and each old connection is closed", async () => {
    const world = servers();
    world.plan("web",
      { answers: [() => Promise.reject(new McpTransportError("socket closed"))] },
      { tools: ["ping", "extra"], answers: [() => Promise.reject(new McpTransportError("socket closed again"))] },
      {});
    const wait = waits();
    const changed: string[] = [];
    const registry = await build({ web: HTTP }, world, { recoveryWait: wait.wait, onToolsChanged: (_registry, server) => { changed.push(server); } });
    expect(String(await rejectionOf(registry.call("mcp__web__ping", {}, texts)))).toContain("socket closed");
    expect(statusOf(registry, "web")).toEqual({ name: "web", transport: "http", state: "connected", connected_tools: 1, last_error: null, next_retry_at: null });
    expect(String(await rejectionOf(registry.call("mcp__web__ping", {}, texts)))).toContain("socket closed again");
    expect(await registry.call("mcp__web__ping", {}, texts)).toBe("web answered");
    expect(names(registry)).toEqual(["mcp__web__ping"]);
    expect(world.opened("web").map((client) => client.shutdowns)).toEqual([1, 1, 0]);
    expect([world.connects("web"), wait.asked, changed]).toEqual([3, [], []]);
    expect(logged.filter((line) => line.startsWith("info:"))).toEqual([
      "info: connected MCP tools: 1",
      "info: shore: mcp server 'web' reconnected; its tool surface is unchanged",
      "info: shore: mcp server 'web' reconnected; its tool surface is unchanged",
    ]);
    await registry.shutdown();
  });

  test("an HTTP server that can't be reconnected on the spot is retried in the background, and a later try settles that retry only if it works", async () => {
    const world = servers();
    world.plan("web", { answers: [() => Promise.reject(new McpTransportError("socket closed"))] }, "refuse", "refuse", {});
    const wait = waits();
    const registry = await build({ web: HTTP }, world, { recoveryWait: wait.wait });
    await rejectionOf(registry.call("mcp__web__ping", {}, texts));
    expect(statusOf(registry, "web")).toEqual({ name: "web", transport: "http", state: "unavailable", connected_tools: 0, last_error: "Error: ECONNREFUSED web", next_retry_at: 51_000 });
    expect(wait.asked).toEqual([1000]);
    await rejectionOf(registry.call("mcp__web__ping", {}, texts));
    expect([world.connects("web"), wait.asked, statusOf(registry, "web").next_retry_at]).toEqual([3, [1000], 51_000]);
    await rejectionOf(registry.call("mcp__web__ping", {}, texts));
    expect(statusOf(registry, "web")).toEqual({ name: "web", transport: "http", state: "connected", connected_tools: 1, last_error: null, next_retry_at: null });
    await registry.shutdown();
  });

  test("calls to a server being reconnected share one attempt", async () => {
    const world = servers();
    const lands = Promise.withResolvers<void>();
    world.plan("web", { answers: [() => Promise.reject(new McpTransportError("socket closed"))] }, { arrives: lands.promise, answers: [() => Promise.reject(new McpTransportError("socket closed again"))] }, {});
    const registry = await build({ web: HTTP }, world, { recoveryWait: waits().wait });
    const first = rejectionOf(registry.call("mcp__web__ping", {}, texts));
    await until(() => world.connects("web") === 2, "the reconnection");
    const second = rejectionOf(registry.call("mcp__web__ping", {}, texts));
    lands.resolve();
    expect(String(await first)).toContain("socket closed");
    expect(String(await second)).toContain("MCP server 'web' is unavailable");
    expect(world.connects("web")).toBe(2);
    await rejectionOf(registry.call("mcp__web__ping", {}, texts));
    expect([world.connects("web"), statusOf(registry, "web").state]).toEqual([3, "connected"]);
    await registry.shutdown();
  });

  test("a reconnection that hands back the same client keeps it open", async () => {
    const world = servers();
    world.plan("web", { answers: [() => Promise.reject(new McpTransportError("socket closed"))] }, { again: () => world.client("web", 0) });
    const registry = await build({ web: HTTP }, world, { recoveryWait: waits().wait });
    await rejectionOf(registry.call("mcp__web__ping", {}, texts));
    expect(await registry.call("mcp__web__ping", {}, texts)).toBe("web answered");
    expect(world.client("web", 0).shutdowns).toBe(0);
    await registry.shutdown();
  });

  test("any other failure is passed on and leaves the server as it was", async () => {
    const world = servers();
    world.plan("web", { answers: [() => Promise.reject(new Error("the tool said no"))] });
    const registry = await build({ web: HTTP }, world, { recoveryWait: waits().wait });
    expect(String(await rejectionOf(registry.call("mcp__web__ping", {}, texts)))).toBe("Error: the tool said no");
    expect([statusOf(registry, "web").state, world.connects("web")]).toEqual(["connected", 1]);
    await registry.shutdown();
  });

  test("a registry made from tools alone has no server to reach", async () => {
    const registry = McpRegistry.fromTools([{ full_name: "mcp__web__ping", description: "ping", input_schema: {}, server: "web", tool: "ping", repeatable: false }]);
    expect(String(await rejectionOf(registry.call("mcp__web__ping", {}, texts)))).toContain("MCP server 'web' is unavailable");
    expect(registry.serverStatus()).toEqual([{ name: "web", transport: null, state: "unavailable", connected_tools: 0, last_error: null, next_retry_at: null }]);
  });
});

describe("a server that is down at the start", () => {
  test("is retried with growing waits, shows when it is being tried, and offers its tools once it answers", async () => {
    const world = servers({ hue: ["set_light"] });
    const lands = Promise.withResolvers<void>();
    world.plan("files", "refuse", "refuse", { arrives: lands.promise, tools: ["read"] });
    const wait = waits();
    const changed: string[] = [];
    let now = 5000;
    const registry = await build({ files: STDIO, hue: HTTP }, world, { recoveryWait: wait.wait, now: () => now, onToolsChanged: (_registry, server) => { changed.push(server); } });
    expect(statusOf(registry, "files")).toEqual({ name: "files", transport: "stdio", state: "unavailable", connected_tools: 0, last_error: "Error: ECONNREFUSED files", next_retry_at: 6000 });
    now = 9000;
    wait.release();
    await until(() => wait.asked.length === 2, "the second wait");
    expect(statusOf(registry, "files")).toEqual({ name: "files", transport: "stdio", state: "unavailable", connected_tools: 0, last_error: "Error: ECONNREFUSED files", next_retry_at: 11_000 });
    wait.release();
    await until(() => statusOf(registry, "files").state === "retrying", "the third try");
    expect(statusOf(registry, "files").next_retry_at).toBeNull();
    lands.resolve();
    await until(() => statusOf(registry, "files").state === "connected", "the server to recover");
    expect(statusOf(registry, "files")).toEqual({ name: "files", transport: "stdio", state: "connected", connected_tools: 1, last_error: null, next_retry_at: null });
    expect(names(registry)).toEqual(["mcp__files__read", "mcp__hue__set_light"]);
    expect([wait.asked, changed, world.connects("files")]).toEqual([[1000, 2000], ["files"], 3]);
    expect(logged.filter((line) => !line.startsWith("warn: shore: mcp server 'files' unavailable") && !line.startsWith("warn: shore: mcp server 'files' is still unavailable"))).toEqual([
      "error: shore: mcp server 'files' failed to start; running without its tools and retrying in the background: Error: ECONNREFUSED files",
      "info: connected MCP tools: 1",
      "info: shore: mcp server 'files' recovered with 1 tool(s); the tool surface was updated",
    ]);
    await registry.shutdown();
  });

  test("a retry whose wait fails is counted as a failure and waited out longer, without trying the server", async () => {
    const world = servers();
    world.plan("files", "refuse");
    const wait = waits();
    const registry = await build({ files: STDIO }, world, { recoveryWait: wait.wait });
    wait.fail("timer broke");
    await until(() => wait.asked.length === 2, "the second wait");
    expect([wait.asked, world.connects("files"), statusOf(registry, "files").last_error]).toEqual([[1000, 2000], 1, "recovery wait failed: Error: timer broke"]);
    await registry.shutdown();
  });

  test("a connection whose tools can't be listed is closed, and the server waited out longer", async () => {
    const world = servers();
    world.plan("files", "refuse", { listFails: "list broke" });
    const wait = waits();
    const registry = await build({ files: STDIO }, world, { recoveryWait: wait.wait });
    wait.release();
    await until(() => wait.asked.length === 2, "the second wait");
    expect([statusOf(registry, "files").state, statusOf(registry, "files").last_error, world.client("files", 0).shutdowns]).toEqual(["unavailable", "Error: list broke", 1]);
    await registry.shutdown();
  });

  test("a change of tools is still adopted when telling the caches about it fails", async () => {
    const world = servers();
    world.plan("files", "refuse", {});
    const wait = waits();
    const registry = await build({ files: STDIO }, world, { recoveryWait: wait.wait, onToolsChanged: () => Promise.reject(new Error("cache gone")) });
    wait.release();
    await until(() => statusOf(registry, "files").state === "connected", "the server to recover");
    expect(names(registry)).toEqual(["mcp__files__ping"]);
    await until(() => logged.includes("warn: shore: mcp server 'files' recovered, but cache refresh failed: Error: cache gone"), "the warning");
    await registry.shutdown();
  });
});

describe("shutting down", () => {
  test("a wait that ends when the registry stops does not lead to another try", async () => {
    const world = servers();
    world.plan("files", "refuse");
    const wait = waits();
    const registry = await build({ files: STDIO }, world, { recoveryWait: wait.wait });
    await registry.shutdown();
    expect([world.connects("files"), statusOf(registry, "files").state, wait.asked]).toEqual([1, "unavailable", [1000]]);
  });

  test("closes every connection before it finishes, stops the retries and leaves nothing to call", async () => {
    const world = servers();
    world.plan("hue", { shutdown: slowly() });
    world.plan("stuck", { shutdown: () => Promise.reject(new Error("will not close")) });
    world.plan("files", "refuse");
    const wait = waits("reject");
    const registry = await build({ files: STDIO, hue: HTTP, stuck: HTTP }, world, { recoveryWait: wait.wait });
    await registry.shutdown();
    expect([world.client("hue", 0).closed, world.client("stuck", 0).shutdowns, registry.connectedServers()]).toEqual([1, 1, 0]);
    expect(registry.serverStatus().map((status) => [status.name, status.state, status.last_error, status.next_retry_at])).toEqual([
      ["files", "unavailable", "Error: ECONNREFUSED files", null],
      ["hue", "connected", null, null],
      ["stuck", "connected", null, null],
    ]);
    expect(logged.filter((line) => line.includes("shutting down"))).toEqual(["warn: shore: shutting down an mcp client failed: Error: will not close"]);
    expect(String(await rejectionOf(registry.call("mcp__hue__ping", {}, texts)))).toContain("MCP server 'hue' is unavailable");
    await registry.shutdown();
    expect([world.connects("hue"), world.connects("files"), world.client("hue", 0).shutdowns, wait.asked]).toEqual([1, 1, 1, [1000]]);
  });

  test("a connection that lands as the registry stops is closed without being asked for its tools", async () => {
    const world = servers();
    const lands = Promise.withResolvers<void>();
    world.plan("files", "refuse", { arrives: lands.promise, shutdown: slowly() });
    const wait = waits();
    const registry = await build({ files: STDIO }, world, { recoveryWait: wait.wait });
    wait.release();
    await until(() => world.connects("files") === 2, "the retry");
    const stopping = registry.shutdown();
    lands.resolve();
    await stopping;
    expect([world.client("files", 0).closed, world.client("files", 0).listed, wait.asked]).toEqual([1, 0, [1000]]);
  });

  test("tools that arrive after the registry stopped are not adopted", async () => {
    const world = servers();
    const listed = Promise.withResolvers<void>();
    world.plan("files", "refuse", { list: listed.promise });
    const wait = waits();
    const registry = await build({ files: STDIO }, world, { recoveryWait: wait.wait });
    wait.release();
    await until(() => world.opened("files").length === 1 && world.client("files", 0).listed === 1, "the tool listing");
    const stopping = registry.shutdown();
    listed.resolve();
    await stopping;
    expect([world.client("files", 0).shutdowns, statusOf(registry, "files").state === "connected", names(registry)]).toEqual([1, false, []]);
  });
});

test("a retry on the real timer waits out its delay, and stopping the registry ends the wait without another try", async () => {
  const world = servers();
  world.plan("files", "refuse");
  const registry = await McpRegistry.fromConfig({ files: STDIO }, PLUGINS, world.connect, () => Promise.resolve(), { random: () => 0, now: () => 50_000 });
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  expect([world.connects("files"), statusOf(registry, "files").state, statusOf(registry, "files").next_retry_at]).toEqual([1, "unavailable", 50_800]);
  await registry.shutdown();
  expect([world.connects("files"), statusOf(registry, "files").state, statusOf(registry, "files").next_retry_at]).toEqual([1, "unavailable", null]);
});

test("a registry nobody shut down does not keep the process alive while it waits to retry a server", async () => {
  const script = join(testTmp(`mcp-unref-${crypto.randomUUID()}`), "left.ts");
  await mkdir(dirname(script), { recursive: true });
  await writeFile(script, [
    `import { McpRegistry } from ${JSON.stringify(join(import.meta.dir, "..", "src", "tools", "mcp_registry.ts"))};`,
    "let tries = 0;",
    "await McpRegistry.fromConfig({ gone: { command: \"gone\" } }, \"/plugins\", () => {",
    "  tries += 1;",
    "  if (tries > 1) process.exit(3);",
    "  return Promise.reject(new Error(\"down\"));",
    "}, undefined, { random: () => 0 });",
  ].join("\n"));
  const child = Bun.spawn([process.execPath, "run", script], { stdout: "ignore", stderr: "ignore" });
  expect(await child.exited).toBe(0);
});

function serverConfig(definition: Partial<McpServerConfig>): McpServerConfig {
  return { command: undefined, args: [], env: new Map(), working_dir: undefined, url: undefined, headers: new Map(), bearer_token_env: undefined, ...definition };
}

describe("a holder", () => {
  const web = serverConfig({ url: "http://mcp:8080" });
  const ownNotes = serverConfig({ command: "notes", args: ["--mine"] });
  const otherNotes = serverConfig({ command: "notes", args: ["--theirs"] });

  async function holding(world: ReturnType<typeof servers>, definitions: [string, McpServerConfig][]): Promise<McpHolder> {
    const registries = new Map<string, McpRegistry>();
    for (const [name, definition] of definitions) {
      registries.set(mcpServerKey(name, definition), await build({ [name]: definition.url === undefined ? { command: definition.command ?? "", args: definition.args } : { url: definition.url } }, world));
    }
    return new McpHolder(registries);
  }

  test("a character sees and calls only the servers its own config defines, each as its own config defines it", async () => {
    const world = servers({ web: ["ping", "fetch"], notes: ["find"] });
    const holder = await holding(world, [["web", web], ["notes", ownNotes], ["notes", otherNotes]]);
    const qifei = new Map([["web", web], ["notes", ownNotes]]);
    const ada = new Map([["notes", otherNotes]]);
    const signal = new AbortController().signal;
    expect(holder.toolDefsFiltered(["mcp__*"], qifei).map((tool) => tool.name)).toEqual(["mcp__notes__find", "mcp__web__fetch", "mcp__web__ping"]);
    expect(holder.toolDefsFiltered(["mcp__web__p*"], qifei).map((tool) => tool.name)).toEqual(["mcp__web__ping"]);
    expect(holder.toolDefsFiltered(["mcp__*"], ada).map((tool) => tool.name)).toEqual(["mcp__notes__find"]);
    expect(holder.toolDefsFiltered(["mcp__*"], new Map()).map((tool) => tool.name)).toEqual([]);
    expect(holder.serverStatus(ada).map((status) => [status.name, status.connected_tools])).toEqual([["notes", 1]]);
    expect(holder.serverStatus(qifei).map((status) => status.name)).toEqual(["notes", "web"]);

    expect(await holder.call("mcp__notes__find", { q: 1 }, texts, qifei, signal)).toBe("notes answered");
    expect(await holder.call("mcp__notes__find", { q: 2 }, texts, ada)).toBe("notes answered");
    expect([world.client("notes", 0).calls, world.client("notes", 1).calls]).toEqual([
      [["find", { q: 1 }, texts, signal, false]],
      [["find", { q: 2 }, texts, undefined, false]],
    ]);
    expect(String(await rejectionOf(holder.call("mcp__web__ping", {}, texts, ada)))).toContain("mcp__web__ping");
    expect(world.client("web", 0).calls).toEqual([]);
    await holder.shutdown();
    expect([world.client("web", 0).closed, world.client("notes", 0).closed, world.client("notes", 1).closed]).toEqual([1, 1, 1]);
  });

  test("a call goes to the server with the longest name its tool starts with", async () => {
    const world = servers({ web: ["admin__ping"], web__admin: ["ping"] });
    const admin = serverConfig({ url: "http://admin:8080" });
    const holder = await holding(world, [["web", web], ["web__admin", admin]]);
    await holder.call("mcp__web__admin__ping", {}, texts, new Map([["web__admin", admin], ["web", web]]));
    await holder.call("mcp__web__admin__ping", {}, texts, new Map([["web", web], ["web__admin", admin]]));
    await holder.call("mcp__web__admin__ping", {}, texts, new Map([["web", web]]));
    expect([world.client("web__admin", 0).calls.length, world.client("web", 0).calls.length]).toEqual([2, 1]);
    await holder.shutdown();
  });

  test("replacing what it holds gives back only the registries no longer held", async () => {
    const world = servers();
    const first = await build({ web: HTTP }, world);
    const second = await build({ notes: STDIO }, world);
    const holder = new McpHolder(new Map([["web", first], ["notes", second]]));
    expect(holder.replace(new Map([["notes", second]]))).toEqual([first]);
    expect([holder.holds(first), holder.holds(second), [...holder.registries.keys()]]).toEqual([false, true, ["notes"]]);
    await first.shutdown();
    await second.shutdown();
  });

  test("the same definition makes the same key, whatever order its maps were written in, and any difference makes another", () => {
    const one = serverConfig({ command: "notes", env: new Map([["A", "1"], ["B", "2"]]), headers: new Map([["X", "1"], ["Y", "2"]]) });
    const reordered = serverConfig({ command: "notes", env: new Map([["B", "2"], ["A", "1"]]), headers: new Map([["Y", "2"], ["X", "1"]]) });
    expect(mcpServerKey("notes", one)).toBe(mcpServerKey("notes", reordered));
    const variants: Partial<McpServerConfig>[] = [
      { command: "other" }, { args: ["-v"] }, { env: new Map([["A", "9"], ["B", "2"]]) }, { working_dir: "here" }, { user: "qifei" },
      { url: "http://notes" }, { headers: new Map([["X", "9"], ["Y", "2"]]) }, { bearer_token_env: "TOKEN" },
    ];
    const keys = new Set([mcpServerKey("notes", one), mcpServerKey("notebook", one), ...variants.map((variant) => mcpServerKey("notes", { ...one, ...variant }))]);
    expect(keys.size).toBe(variants.length + 2);
  });
});
