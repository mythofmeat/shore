import { afterEach, describe, expect, test } from "bun:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";

import { McpClient, McpError, McpTransportError, stdioLaunch, type Transport } from "../src/mcp/client.ts";
import { Texts } from "../src/texts/texts.ts";
import { CharacterUserError, systemPasswd } from "../src/tools/character_user.ts";
import { required } from "../src/util/required.ts";
import { restoreTestEnv, setTestEnv, unsetTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const FIXTURE = join(import.meta.dir, "support", "mcp_tool_fixture.ts");
const NOBODY = "4000000123:4000000123";
const CAN_SWITCH = { effective: (1n << 7n) | (1n << 6n), ambient: 0n };
const NO_CAPABILITIES = { effective: 0n, ambient: 0n };
const UNNAMED = { HOME: undefined, LOGNAME: undefined, PATH: undefined, SHELL: undefined, TERM: undefined, USER: undefined };
const texts = new Texts();

afterEach(restoreTestEnv);

async function folder(name: string): Promise<string> {
  const dir = testTmp(`${name}-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}

async function setprivIn(): Promise<string> {
  const dir = await folder("setpriv");
  await writeFile(join(dir, "setpriv"), "#!/bin/sh\n");
  await chmod(join(dir, "setpriv"), 0o755);
  return dir;
}

function fixture(cwd?: string) {
  return McpClient.connect({ name: "fixture", transport: { kind: "stdio", command: process.execPath, args: ["run", FIXTURE], env: {}, ...(cwd === undefined ? {} : { cwd }) } });
}

function httpFixture() {
  const seen: (string | null)[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      seen.push(request.headers.get("x-shore-test"));
      const mcp = new McpServer({ name: "http-fixture", version: "1.0.0" });
      mcp.registerTool("ping", { description: "Answer pong.", inputSchema: {} }, () => ({ content: [{ type: "text" as const, text: "pong" }] }));
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
      await mcp.connect(transport);
      return await transport.handleRequest(request);
    },
  });
  return { url: `http://127.0.0.1:${String(server.port)}/mcp`, seen, stop: () => server.stop(true) };
}

describe("an MCP server's tools", () => {
  test("are listed with whether each may be repeated, which those that only read or are idempotent may", async () => {
    const client = await fixture();
    const tools = await client.listTools();
    await client.shutdown();
    expect(Object.fromEntries(tools.map((tool) => [tool.name, tool.repeatable]))).toEqual({
      three_images: false, nested: false, cancel_late: false, every_kind: false, fails: false, where: true, settle: true,
    });
    const where = tools.find((tool) => tool.name === "where");
    expect([where?.server, where?.description, where?.input_schema["type"]]).toEqual(["fixture", "Say which folder the server runs in.", "object"]);
    const failure = await rejectionOf(client.listTools());
    expect(failure).toBeInstanceOf(McpTransportError);
    expect((failure as Error).message).toStartWith("MCP request to 'fixture': ");
  });
});

describe("connecting to an MCP server", () => {
  test("starts a command in the folder it is given, or in the daemon's own", async () => {
    const dir = await folder("mcp-cwd");
    const placed = await fixture(dir);
    const unplaced = await fixture();
    try {
      expect(realpathSync(String(await placed.call("where", {}, texts, undefined, true)))).toBe(realpathSync(dir));
      expect(realpathSync(String(await unplaced.call("where", {}, texts, undefined, true)))).toBe(realpathSync(process.cwd()));
    } finally {
      await placed.shutdown();
      await unplaced.shutdown();
    }
  });

  test("a command gets the variables it is given, and few of the daemon's", async () => {
    setTestEnv("SHORE_TEST_KEY", "sk-secret");
    setTestEnv("LOGNAME", "keeper");
    unsetTestEnv("USER");
    const failure = await rejectionOf(McpClient.connect({ name: "env", transport: { kind: "stdio", command: "/bin/sh", args: ["-c", "exec env >&2"], env: { BED: "3", TERM: "dumb" } } }));
    const seen = new Map((failure as Error).message.split("\nstderr: ")[1]?.trim().split("\n").map((line) => line.split("=") as [string, string]));
    expect([seen.get("BED"), seen.get("TERM"), seen.get("LOGNAME"), seen.get("HOME")]).toEqual(["3", "dumb", "keeper", process.env["HOME"]]);
    const shells = ["PWD", "OLDPWD", "SHLVL", "_"];
    expect([...seen.keys()].filter((name) => !["BED", "HOME", "LOGNAME", "PATH", "SHELL", "TERM", ...shells].includes(name))).toEqual([]);
  });

  test("a command that can't be started says so", async () => {
    const failure = await rejectionOf(McpClient.connect({ name: "gone", transport: { kind: "stdio", command: "/nonexistent/shore-mcp", args: [], env: {} } }));
    expect(failure).toBeInstanceOf(McpError);
    expect((failure as Error).message).toStartWith("connect to MCP server 'gone': ");
    expect((failure as Error).message).not.toContain("stderr");
  });

  test("a command that quits says so with the last of what it wrote to stderr", async () => {
    const script = "process.stderr.write('A' + 'b'.repeat(8192)); process.stdin.once('data', () => process.exit(1));";
    const failure = await rejectionOf(McpClient.connect({ name: "noisy", transport: { kind: "stdio", command: process.execPath, args: ["-e", script], env: {} } }));
    expect(failure).toBeInstanceOf(McpError);
    const message = (failure as Error).message;
    expect(message).toStartWith("connect to MCP server 'noisy': ");
    expect(message.slice(message.indexOf("\nstderr: "))).toBe(`\nstderr: ${"b".repeat(8192)}`);
  });

  test("an HTTP server is sent the configured headers with every request", async () => {
    const http = httpFixture();
    try {
      const client = await McpClient.connect({ name: "web", transport: { kind: "http", url: http.url, headers: { "X-Shore-Test": "yes" } } });
      expect((await client.listTools()).map((tool) => tool.name)).toEqual(["ping"]);
      expect(await client.call("ping", {}, texts, undefined, false)).toBe("pong");
      await client.shutdown();
      expect(http.seen.length).toBeGreaterThan(2);
      expect(http.seen.every((header) => header === "yes")).toBe(true);
    } finally {
      await http.stop();
    }
  });

  test("an HTTP server that isn't there can't be connected to", async () => {
    const http = httpFixture();
    await http.stop();
    const failure = await rejectionOf(McpClient.connect({ name: "web", transport: { kind: "http", url: http.url, headers: {} } }));
    expect(failure).toBeInstanceOf(McpError);
    expect((failure as Error).message).toStartWith("connect to MCP server 'web': ");
    expect((failure as Error).message).not.toContain("stderr");
  });
});

describe("how a command server is started", () => {
  const server: Extract<Transport, { kind: "stdio" }> = { kind: "stdio", command: "node", args: ["a"], env: { T: "1" } };

  test("without a user of its own, it gets few of the daemon's variables and its own, in its own folder", async () => {
    const parent = { PATH: "/bin", HOME: "/h", SECRET: "x" };
    expect(await stdioLaunch({ ...server, cwd: "/srv" }, parent, NO_CAPABILITIES)).toStrictEqual({ command: "node", args: ["a"], env: { PATH: "/bin", HOME: "/h", T: "1" }, cwd: "/srv" });
    expect(await stdioLaunch(server, parent, null)).toStrictEqual({ command: "node", args: ["a"], env: { PATH: "/bin", HOME: "/h", T: "1" } });
  });

  test("a daemon with ambient capabilities drops them through setpriv first", async () => {
    const tools = await setprivIn();
    expect(await stdioLaunch(server, { PATH: tools }, { effective: 0n, ambient: 1n })).toStrictEqual({
      command: join(tools, "setpriv"), args: ["--inh-caps=-all", "--ambient-caps=-all", "--", "node", "a"], env: { PATH: tools, T: "1" },
    });
  });

  test("with a user of its own, it runs as that user from its folder, its home or the root", async () => {
    const tools = await setprivIn();
    const as = ["--reuid=4000000123", "--regid=4000000123", "--clear-groups", "--no-new-privs", "--inh-caps=-all", "--ambient-caps=-all", "--", "env"];
    expect(await stdioLaunch({ ...server, user: NOBODY }, { PATH: tools }, CAN_SWITCH)).toStrictEqual({
      command: join(tools, "setpriv"), args: [...as, "--chdir=/", "--", "node", "a"], env: { ...UNNAMED, PATH: tools, T: "1" }, cwd: "/",
    });
    expect((await stdioLaunch({ ...server, user: NOBODY, cwd: "/srv" }, { PATH: tools }, CAN_SWITCH)).args).toEqual([...as, "--chdir=/srv", "--", "node", "a"]);
    const me = required(await systemPasswd({ uid: userInfo().uid }));
    const daemons = { PATH: tools, HOME: "/daemon", LOGNAME: "daemon", SHELL: "/bin/daemon", TERM: "xterm", USER: "daemon", LANG: "C", SECRET: "x" };
    const mine = await stdioLaunch({ ...server, user: String(me.uid) }, daemons, CAN_SWITCH);
    expect([mine.args.includes("--init-groups"), mine.args.includes(`--chdir=${me.home}`)]).toEqual([true, true]);
    const { PATH: path, XDG_RUNTIME_DIR: _runtime, ...named } = mine.env;
    expect([path?.endsWith(tools), named], "the user it runs as, not the daemon's").toEqual([true, { HOME: me.home, LOGNAME: me.name, SHELL: me.shell, TERM: "xterm", USER: me.name, T: "1" }]);
    expect((await stdioLaunch({ ...server, user: NOBODY }, daemons, CAN_SWITCH)).env).toStrictEqual({ ...UNNAMED, PATH: tools, TERM: "xterm", T: "1" });
  });

  test.skipIf(Bun.which("setpriv") === null)("with a user of its own and no PATH, it is given none", async () => {
    expect(await stdioLaunch({ ...server, user: NOBODY }, {}, CAN_SWITCH)).toStrictEqual({
      command: required(Bun.which("setpriv")), args: ["--reuid=4000000123", "--regid=4000000123", "--clear-groups", "--no-new-privs", "--inh-caps=-all", "--ambient-caps=-all", "--", "env", "--chdir=/", "--", "node", "a"], env: { ...UNNAMED, T: "1" }, cwd: "/",
    });
  });

  test.skipIf(process.platform !== "linux")("with a user the daemon can't switch to, it is refused in the server's words", async () => {
    const failure = await rejectionOf(stdioLaunch({ ...server, user: NOBODY }, { PATH: "/bin" }, NO_CAPABILITIES));
    expect(failure).toBeInstanceOf(CharacterUserError);
    expect((failure as Error).message).toStartWith("the server's user is 4000000123:4000000123, but the daemon cannot switch users");
  });
});
