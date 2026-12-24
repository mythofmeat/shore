import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  CLAUDE_CODE_PIN,
  ClaudeCodeLaunchFailed,
  NPM_REGISTRY,
  claudeCodeExecutable,
  claudeCodeLaunchFailure,
  claudeCodeOptions,
  claudeCodePlatform,
  hostPlatform,
  downloadedClaudeCode,
  isCompiledDaemon,
} from "../src/llm/providers/claude_code.ts";
import type { ClaudeCodePin } from "../src/llm/providers/claude_code_pin.ts";
import { restoreTestEnv, setTestEnv, unsetTestEnv } from "./support/env.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(() => {
  restoreTestEnv();
});

function failure(message: string, errorClass?: unknown): Error {
  return Object.assign(new Error(message), errorClass === undefined ? {} : { errorClass });
}

let caches = 0;
async function emptyCache(): Promise<string> {
  caches += 1;
  const cache = testTmp(`claude-code-cache-${String(caches)}`);
  await mkdir(cache, { recursive: true });
  return cache;
}

async function tarball(files: Record<string, string>): Promise<Uint8Array> {
  return new Bun.Archive(files, { compress: "gzip" }).bytes();
}

function integrityOf(bytes: Uint8Array): string {
  return `sha512-${new Bun.CryptoHasher("sha512").update(bytes).digest("base64")}`;
}

const served = new Map<string, () => Response>();
const requests: string[] = [];
const registry = Bun.serve({
  port: 0,
  fetch: (request) => {
    const path = new URL(request.url).pathname;
    requests.push(path);
    return served.get(path)?.() ?? new Response("not found", { status: 404, statusText: "Not Found" });
  },
});
const REGISTRY = registry.url.origin;

afterAll(async () => {
  await registry.stop(true);
});

function packagePath(platform: string, version: string): string {
  return `/@anthropic-ai/claude-agent-sdk-${platform}/-/claude-agent-sdk-${platform}-${version}.tgz`;
}

async function publish(platform: string, version: string, files: Record<string, string>): Promise<{ pin: ClaudeCodePin; path: string }> {
  const bytes = await tarball(files);
  const path = packagePath(platform, version);
  served.set(path, () => new Response(bytes));
  return { pin: { version, integrity: { [platform]: integrityOf(bytes) } }, path };
}

function requestsFor(path: string): number {
  return requests.filter((seen) => seen === path).length;
}

test("a compiled daemon is one whose code lives in Bun's own file system, on Unix or Windows", () => {
  expect(isCompiledDaemon("/$bunfs/root/shore")).toBe(true);
  expect(isCompiledDaemon("B:\\~BUN\\root\\shore.exe")).toBe(true);
  expect(isCompiledDaemon("/home/ada/shore/daemon/src/llm/providers/claude_code.ts")).toBe(false);
  expect(isCompiledDaemon("/srv/B:\\~BUN\\root")).toBe(false);
});

test("Claude Code's platform is the OS and CPU, with -musl on a Linux without glibc", () => {
  expect(claudeCodePlatform("linux", "x64", "2.39")).toBe("linux-x64");
  expect(claudeCodePlatform("linux", "arm64", undefined)).toBe("linux-arm64-musl");
  expect(claudeCodePlatform("darwin", "arm64", undefined)).toBe("darwin-arm64");
  expect(claudeCodePlatform("win32", "x64", undefined)).toBe("win32-x64");
  expect(hostPlatform()).toBe(`${process.platform}-${process.arch}`);
  const looked = spyOn(process.report, "getReport");
  expect(hostPlatform(), "looked up once").toBe(`${process.platform}-${process.arch}`);
  expect(looked).not.toHaveBeenCalled();
  looked.mockRestore();
});

test("Claude Code comes from npm at the version bun.lock pins, with a checksum for every platform Anthropic publishes", () => {
  expect(NPM_REGISTRY).toBe("https://registry.npmjs.org");
  expect(CLAUDE_CODE_PIN.version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(CLAUDE_CODE_PIN.integrity[hostPlatform()]).toMatch(/^sha512-[A-Za-z0-9+/]+=*$/);
});

test("Claude Code runs from SHORE_CLAUDE_PATH when it is set, else from the cache of a compiled daemon, else from the SDK's own copy", async () => {
  const cache = await emptyCache();
  const cached = join(cache, "claude-code", CLAUDE_CODE_PIN.version, "claude");
  await mkdir(join(cache, "claude-code", CLAUDE_CODE_PIN.version), { recursive: true });
  await writeFile(cached, "");
  expect(await claudeCodeExecutable({ SHORE_CACHE_DIR: cache }, true)).toBe(cached);
  expect(await claudeCodeExecutable({ SHORE_CACHE_DIR: cache, SHORE_CLAUDE_PATH: "" }, true)).toBe(cached);
  expect(await claudeCodeExecutable({ SHORE_CACHE_DIR: cache }, false)).toBeUndefined();
  expect(await claudeCodeExecutable({ SHORE_CLAUDE_PATH: "/usr/local/bin/claude" }, true)).toBe("/usr/local/bin/claude");
  expect(await claudeCodeExecutable({ SHORE_CLAUDE_PATH: "/usr/local/bin/claude" }, false)).toBe("/usr/local/bin/claude");
  expect(await outcomeOf(claudeCodeExecutable({ SHORE_CLAUDE_PATH: "bin/claude" }, false))).toThrow(
    new ClaudeCodeLaunchFailed("SHORE_CLAUDE_PATH must be an absolute path to a Claude Code executable, not \"bin/claude\""),
  );
});

test("the SDK is told where Claude Code is only when Shore has its own", async () => {
  unsetTestEnv("SHORE_CLAUDE_PATH");
  expect(await claudeCodeOptions()).toStrictEqual({});
  setTestEnv("SHORE_CLAUDE_PATH", "/usr/local/bin/claude");
  expect(await claudeCodeOptions()).toStrictEqual({ pathToClaudeCodeExecutable: "/usr/local/bin/claude" });
});

test("Claude Code is downloaded once into the cache, checked, made executable, and older versions are cleared away", async () => {
  const cache = await emptyCache();
  const { pin, path } = await publish("linux-x64", "9.0.1", { "package/claude": "#!/bin/sh\necho claude\n", "package/README.md": "readme" });
  await mkdir(join(cache, "claude-code", "9.0.0"), { recursive: true });
  await writeFile(join(cache, "claude-code", "9.0.0", "claude"), "old");
  await writeFile(join(cache, "claude-code", "stray"), "");

  const binary = await downloadedClaudeCode(cache, { pin, platform: "linux-x64", registry: REGISTRY });

  expect(binary).toBe(join(cache, "claude-code", "9.0.1", "claude"));
  expect(await readFile(binary, "utf8")).toBe("#!/bin/sh\necho claude\n");
  expect((await stat(binary)).mode & 0o777).toBe(0o755);
  expect(await readdir(join(cache, "claude-code"))).toEqual(["9.0.1"]);
  expect(await readdir(join(cache, "claude-code", "9.0.1"))).toEqual(["claude"]);
  expect(await downloadedClaudeCode(cache, { pin, platform: "linux-x64", registry: REGISTRY })).toBe(binary);
  expect(requestsFor(path)).toBe(1);
});

test("callers that ask for Claude Code at once share one download", async () => {
  const cache = await emptyCache();
  const { pin, path } = await publish("darwin-arm64", "9.0.2", { "package/claude": "claude" });
  const asks = [1, 2, 3].map(() => downloadedClaudeCode(cache, { pin, platform: "darwin-arm64", registry: REGISTRY }));
  expect(await Promise.all(asks)).toEqual(Array.from({ length: 3 }, () => join(cache, "claude-code", "9.0.2", "claude")));
  expect(requestsFor(path)).toBe(1);
});

test("Windows gets claude.exe", async () => {
  const cache = await emptyCache();
  const { pin } = await publish("win32-x64", "9.0.3", { "package/claude.exe": "exe", "package/claude": "not this" });
  const binary = await downloadedClaudeCode(cache, { pin, platform: "win32-x64", registry: REGISTRY });
  expect(binary).toBe(join(cache, "claude-code", "9.0.3", "claude.exe"));
  expect(await readFile(binary, "utf8")).toBe("exe");
});

test("a cached Claude Code is used without asking npm", async () => {
  const cache = await emptyCache();
  const binary = join(cache, "claude-code", CLAUDE_CODE_PIN.version, process.platform === "win32" ? "claude.exe" : "claude");
  await mkdir(join(cache, "claude-code", CLAUDE_CODE_PIN.version), { recursive: true });
  await writeFile(binary, "cached");
  const before = requests.length;
  expect(await downloadedClaudeCode(cache)).toBe(binary);
  expect(requests.length).toBe(before);
});

test("a platform Anthropic doesn't publish Claude Code for fails without asking npm", async () => {
  const cache = await emptyCache();
  const before = requests.length;
  expect(await outcomeOf(downloadedClaudeCode(cache, { pin: { version: "9.0.4", integrity: {} }, platform: "freebsd-x64", registry: REGISTRY }))).toThrow(new ClaudeCodeLaunchFailed(
    "Claude Code could not be downloaded: Anthropic doesn't publish it for freebsd-x64. Set SHORE_CLAUDE_PATH to run a Claude Code you installed yourself.",
  ));
  expect(requests.length).toBe(before);
});

test("a download npm refuses leaves nothing behind, and the next ask tries again", async () => {
  const cache = await emptyCache();
  const bytes = await tarball({ "package/claude": "claude" });
  const path = packagePath("linux-arm64", "9.0.5");
  let refuse = true;
  served.set(path, () => (refuse ? new Response("gone", { status: 503 }) : new Response(bytes)));
  const options = { pin: { version: "9.0.5", integrity: { "linux-arm64": integrityOf(bytes) } }, platform: "linux-arm64", registry: REGISTRY };

  const refused = await rejectionOf(downloadedClaudeCode(cache, options));
  expect(refused).toBeInstanceOf(ClaudeCodeLaunchFailed);
  expect((refused as Error).message).toBe(
    `Claude Code could not be downloaded: ${REGISTRY}${path} answered 503. Set SHORE_CLAUDE_PATH to run a Claude Code you installed yourself.`,
  );
  expect((refused as Error).cause).toBeInstanceOf(Error);
  expect(existsSync(join(cache, "claude-code"))).toBe(false);

  refuse = false;
  expect(await downloadedClaudeCode(cache, options)).toBe(join(cache, "claude-code", "9.0.5", "claude"));
  expect(requestsFor(path)).toBe(2);
});

test("a download that doesn't match bun.lock's checksum is thrown away", async () => {
  const cache = await emptyCache();
  const { path } = await publish("linux-x64", "9.0.6", { "package/claude": "tampered" });
  const pin = { version: "9.0.6", integrity: { "linux-x64": integrityOf(await tarball({ "package/claude": "genuine" })) } };
  expect(await outcomeOf(downloadedClaudeCode(cache, { pin, platform: "linux-x64", registry: REGISTRY }))).toThrow(new ClaudeCodeLaunchFailed(
    `Claude Code could not be downloaded: ${REGISTRY}${path} doesn't match its checksum in bun.lock. Set SHORE_CLAUDE_PATH to run a Claude Code you installed yourself.`,
  ));
  expect(existsSync(join(cache, "claude-code"))).toBe(false);
});

test("a package without the claude binary in it fails and leaves no half-unpacked folder", async () => {
  const cache = await emptyCache();
  const { pin } = await publish("linux-x64-musl", "9.0.7", { "package/README.md": "no binary" });
  const missing = await rejectionOf(downloadedClaudeCode(cache, { pin, platform: "linux-x64-musl", registry: REGISTRY }));
  expect(missing).toBeInstanceOf(ClaudeCodeLaunchFailed);
  expect((missing as Error).message).toStartWith("Claude Code could not be downloaded: ");
  const folder = join(cache, "claude-code", "9.0.7");
  expect(existsSync(folder) ? await readdir(folder) : []).toEqual([]);
});

test("a download that isn't an archive at all fails with the archive's own error", async () => {
  const cache = await emptyCache();
  const empty = new Uint8Array();
  served.set(packagePath("linux-x64", "9.0.8"), () => new Response(empty));
  const pin = { version: "9.0.8", integrity: { "linux-x64": integrityOf(empty) } };
  expect(await outcomeOf(downloadedClaudeCode(cache, { pin, platform: "linux-x64", registry: REGISTRY }))).toThrow(new ClaudeCodeLaunchFailed(
    "Claude Code could not be downloaded: ReadError. Set SHORE_CLAUDE_PATH to run a Claude Code you installed yourself.",
  ));
});

test("a launch failure is an error of its own kind, named for it, carrying its cause", () => {
  const cause = new Error("spawn ENOENT");
  const failed = new ClaudeCodeLaunchFailed("Claude Code could not start", { cause });
  expect([failed instanceof Error, failed.name, failed.message, failed.kind, failed.cause]).toEqual([true, "ClaudeCodeLaunchFailed", "Claude Code could not start", "launch_failed", cause]);
});

test("an SDK error that says Claude Code couldn't start becomes a launch failure naming SHORE_CLAUDE_PATH, and others are left alone", () => {
  const missing = failure("Claude Code executable not found at /x. Is options.pathToClaudeCodeExecutable set?", "executable_not_found");
  const launch = claudeCodeLaunchFailure(missing);
  expect(launch).toBeInstanceOf(ClaudeCodeLaunchFailed);
  expect([launch?.message, launch?.cause]).toEqual(["Claude Code could not start: Claude Code executable not found at /x. Is SHORE_CLAUDE_PATH set?", missing]);
  expect(claudeCodeLaunchFailure(failure("spawn EACCES", "executable_launch_failed"))?.message).toBe("Claude Code could not start: spawn EACCES");
  expect(claudeCodeLaunchFailure(failure("Native CLI binary for linux-arm64 not found"))?.message)
    .toBe("Claude Code could not start: Native CLI binary for linux-arm64 not found");

  const already = new ClaudeCodeLaunchFailed("already");
  expect(claudeCodeLaunchFailure(already)).toBe(already);
  expect(claudeCodeLaunchFailure(failure("the model refused", "rate_limited"))).toBeUndefined();
  expect(claudeCodeLaunchFailure(failure("the model refused", 7))).toBeUndefined();
  expect(claudeCodeLaunchFailure(failure("the model refused"))).toBeUndefined();
  expect(claudeCodeLaunchFailure("Native CLI binary for linux")).toBeUndefined();
  expect(claudeCodeLaunchFailure({ message: "Native CLI binary for linux", errorClass: "executable_not_found" })).toBeUndefined();
});
