import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { chmod, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";

import { resolveShoreDirs } from "../../config/dirs.ts";
import { shoreLog } from "../../log.ts";
import { describeError } from "../errors.ts";
import type { ClaudeCodePin } from "./claude_code_pin.ts";
import { claudeCodePin } from "./claude_code_pin.ts" with { type: "macro" };

const CLAUDE_CODE_PATH_ENV = "SHORE_CLAUDE_PATH";

export const CLAUDE_CODE_PIN: ClaudeCodePin = claudeCodePin();

export const NPM_REGISTRY = "https://registry.npmjs.org";

const LAUNCH_FAILURES: ReadonlySet<string> = new Set(["executable_not_found", "executable_launch_failed"]);

export class ClaudeCodeLaunchFailed extends Error {
  readonly kind = "launch_failed" as const;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ClaudeCodeLaunchFailed";
  }
}

export function isCompiledDaemon(modulePath: string = import.meta.path): boolean {
  return modulePath.startsWith("/$bunfs/") || /^[A-Za-z]:\\~BUN\\/.test(modulePath);
}

let hostPlatform: string | undefined;

export function claudeCodePlatform(
  platform?: string,
  arch?: string,
  glibc?: string | null,
): string {
  if (platform === undefined && arch === undefined && glibc === undefined) {
    hostPlatform ??= claudeCodePlatform(
      process.platform,
      process.arch,
      (process.report.getReport() as { header?: { glibcVersionRuntime?: string } }).header?.glibcVersionRuntime ?? null,
    );
    return hostPlatform;
  }
  const os = platform ?? process.platform;
  const cpu = arch ?? process.arch;
  const runtime = glibc === undefined
    ? (process.report.getReport() as { header?: { glibcVersionRuntime?: string } }).header?.glibcVersionRuntime ?? null
    : glibc;
  return `${os}-${cpu}${os === "linux" && runtime === null ? "-musl" : ""}`;
}

export interface ClaudeCodeDownload {
  readonly pin?: ClaudeCodePin;
  readonly platform?: string;
  readonly registry?: string;
}

const downloads = new Map<string, Promise<string>>();

export function downloadedClaudeCode(
  cache: string,
  { pin = CLAUDE_CODE_PIN, platform = claudeCodePlatform(), registry = NPM_REGISTRY }: ClaudeCodeDownload = {},
): Promise<string> {
  const path = join(cache, "claude-code", pin.version, platform.startsWith("win32-") ? "claude.exe" : "claude");
  if (existsSync(path)) return Promise.resolve(path);
  let download = downloads.get(path);
  if (download === undefined) {
    download = fetchClaudeCode(path, pin, platform, registry)
      .catch((error: unknown) => {
        throw new ClaudeCodeLaunchFailed(
          `Claude Code could not be downloaded: ${describeError(error)}. Set ${CLAUDE_CODE_PATH_ENV} to run a Claude Code you installed yourself.`,
          { cause: error },
        );
      })
      .finally(() => downloads.delete(path));
    downloads.set(path, download);
  }
  return download;
}

async function fetchClaudeCode(path: string, pin: ClaudeCodePin, platform: string, registry: string): Promise<string> {
  const integrity = pin.integrity[platform];
  if (integrity === undefined) throw new Error(`Anthropic doesn't publish it for ${platform}`);
  const name = `claude-agent-sdk-${platform}`;
  const url = `${registry}/@anthropic-ai/${name}/-/${name}-${pin.version}.tgz`;
  shoreLog.log("info", "Downloading Claude Code", { url });
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const tarball = await response.bytes();
  if (`sha512-${new Bun.CryptoHasher("sha512").update(tarball).digest("base64")}` !== integrity) {
    throw new Error(`${url} doesn't match its checksum in bun.lock`);
  }
  const staging = join(dirname(path), `.${randomUUID()}`);
  const unpacked = join(staging, "package", basename(path));
  try {
    await new Bun.Archive(tarball).extract(staging, { glob: `package/${basename(path)}` });
    await chmod(unpacked, 0o755);
    await rename(unpacked, path);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  const versions = dirname(dirname(path));
  for (const version of await readdir(versions)) {
    if (version !== pin.version) {
      await rm(join(versions, version), { recursive: true }).catch((error: unknown) => {
        shoreLog.log("warn", "Couldn't remove an older Claude Code", { path: join(versions, version), error: describeError(error) });
      });
    }
  }
  shoreLog.log("info", "Downloaded Claude Code", { path });
  return path;
}

export async function claudeCodeExecutable(
  env: NodeJS.ProcessEnv = process.env,
  compiled: boolean = isCompiledDaemon(),
): Promise<string | undefined> {
  const override = env[CLAUDE_CODE_PATH_ENV];
  if (override !== undefined && override !== "") {
    if (!isAbsolute(override)) {
      throw new ClaudeCodeLaunchFailed(
        `${CLAUDE_CODE_PATH_ENV} must be an absolute path to a Claude Code executable, not ${JSON.stringify(override)}`,
      );
    }
    return override;
  }
  return compiled ? await downloadedClaudeCode(resolveShoreDirs(env).cache) : undefined;
}

export async function claudeCodeOptions(): Promise<{ pathToClaudeCodeExecutable?: string }> {
  const path = await claudeCodeExecutable();
  return path === undefined ? {} : { pathToClaudeCodeExecutable: path };
}

export function claudeCodeLaunchFailure(error: unknown): ClaudeCodeLaunchFailed | undefined {
  if (error instanceof ClaudeCodeLaunchFailed) return error;
  if (!(error instanceof Error)) return undefined;
  const errorClass = (error as { errorClass?: unknown }).errorClass;
  const launch = typeof errorClass === "string" && LAUNCH_FAILURES.has(errorClass);
  if (!launch && !error.message.startsWith("Native CLI binary for ")) return undefined;
  const detail = error.message.replaceAll("options.pathToClaudeCodeExecutable", CLAUDE_CODE_PATH_ENV);
  return new ClaudeCodeLaunchFailed(`Claude Code could not start: ${detail}`, { cause: error });
}
