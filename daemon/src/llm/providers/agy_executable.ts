import { randomUUID } from "node:crypto";
import { chmod, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";

import { shoreLog } from "../../log.ts";
import { hasAmbientCapabilities, setprivArgs, setprivFor } from "../../tools/character_user.ts";
import { describeError } from "../errors.ts";
import { AGY_MIN_VERSION, readAgy, versionAtLeast, type AgyRead } from "./agy_profile.ts";

export const AGY_PATH_ENV = "SHORE_AGY_PATH";
export const AGY_RELEASES = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app";

const PACKED_NAME = "antigravity";

export function withoutCapabilities(command: string[], path: string | undefined, ambient: boolean = hasAmbientCapabilities()): string[] {
  return ambient ? [setprivFor(path), ...setprivArgs(undefined), "--", ...command] : command;
}

export function agyPlatform(
  platform: string = process.platform,
  arch: string = process.arch,
  glibc: string | null = (process.report.getReport() as { header?: { glibcVersionRuntime?: string } }).header?.glibcVersionRuntime ?? null,
): string {
  return `${platform}_${arch === "x64" ? "amd64" : arch}${platform === "linux" && glibc === null ? "_musl" : ""}`;
}

export type AgyVersion = (path: string) => Promise<string | undefined>;

export function agyVersionReader(env: Record<string, string | undefined>, read: AgyRead = readAgy, ambient: () => boolean = hasAmbientCapabilities): AgyVersion {
  return async (path) => {
    const command = withoutCapabilities([path, "--version"], env["PATH"], ambient());
    const said = await read(command, env).catch(() => undefined);
    return said?.code === 0 ? /\d+(?:\.\d+)+/.exec(said.out)?.[0] : undefined;
  };
}

export interface AgyLocation {
  root: string;
  version: AgyVersion;
  env?: NodeJS.ProcessEnv;
  platform?: string;
  releases?: string;
}

export function downloadedAgyPath(root: string): string {
  return join(root, "bin", "agy");
}

export async function installedAgy({ root, version, env = process.env }: AgyLocation): Promise<string | undefined> {
  const override = env[AGY_PATH_ENV];
  if (override !== undefined && override !== "") {
    if (!isAbsolute(override)) throw new Error(`${AGY_PATH_ENV} must be an absolute path to an agy executable, not ${JSON.stringify(override)}`);
    return override;
  }
  for (const candidate of [Bun.which("agy", { PATH: env["PATH"] ?? "" }), downloadedAgyPath(root)]) {
    if (candidate !== null && versionAtLeast(await version(candidate) ?? "0", AGY_MIN_VERSION)) return candidate;
  }
  return undefined;
}

const downloads = new Map<string, Promise<string>>();

export function downloadedAgy({ root, version, platform = agyPlatform(), releases = AGY_RELEASES }: AgyLocation): Promise<string> {
  const path = downloadedAgyPath(root);
  let download = downloads.get(path);
  if (download === undefined) {
    download = agyRelease(platform, releases)
      .then((release) => fetchAgy(path, version, release))
      .catch((error: unknown) => {
        throw new Error(`agy could not be downloaded: ${describeError(error)}. Set ${AGY_PATH_ENV} to run an agy you installed yourself.`, { cause: error });
      })
      .finally(() => downloads.delete(path));
    downloads.set(path, download);
  }
  return download;
}

export async function agyExecutable(location: AgyLocation): Promise<string> {
  return await installedAgy(location) ?? await downloadedAgy(location);
}

export async function updatedAgy(location: AgyLocation, stop?: AbortSignal): Promise<string | undefined> {
  const { root, version, platform = agyPlatform(), releases = AGY_RELEASES } = location;
  const path = downloadedAgyPath(root);
  if (await installedAgy(location) !== path) return undefined;
  const release = await agyRelease(platform, releases, stop);
  if (release.version === undefined || versionAtLeast(await version(path) ?? "0", release.version)) return undefined;
  await fetchAgy(path, version, release, stop);
  return release.version;
}

async function fetched(url: string, stop?: AbortSignal): Promise<Response> {
  const response = await fetch(url, { signal: stop ?? null });
  if (!response.ok) throw new Error(`${url} answered ${String(response.status)}`);
  return response;
}

interface AgyRelease {
  listing: string;
  url: string;
  checksum: string;
  version: string | undefined;
}

async function agyRelease(platform: string, releases: string, stop?: AbortSignal): Promise<AgyRelease> {
  const listing = `${releases}/manifests/${platform}.json`;
  const manifest = await (await fetched(listing, stop)).json().catch(() => undefined) as { url?: unknown; sha512?: unknown; version?: unknown } | null | undefined;
  const url = manifest?.url;
  const checksum = manifest?.sha512;
  if (typeof url !== "string" || typeof checksum !== "string") throw new Error(`${listing} names no download with a checksum`);
  return { listing, url, checksum, version: typeof manifest?.version === "string" ? manifest.version : undefined };
}

async function fetchAgy(path: string, version: AgyVersion, { listing, url, checksum }: AgyRelease, stop?: AbortSignal): Promise<string> {
  shoreLog.log("info", "Downloading agy", { url });
  const payload = await (await fetched(url, stop)).bytes();
  if (new Bun.CryptoHasher("sha512").update(payload).digest("hex") !== checksum) throw new Error(`${url} doesn't match its checksum in ${listing}`);
  const staging = join(dirname(path), `.${randomUUID()}`);
  const staged = join(staging, PACKED_NAME);
  try {
    if (new URL(url).pathname.endsWith(".tar.gz")) await new Bun.Archive(payload).extract(staging, { glob: PACKED_NAME });
    else await Bun.write(staged, payload);
    if (!(await Bun.file(staged).exists())) throw new Error(`${url} holds no program named ${PACKED_NAME}`);
    await chmod(staged, 0o755);
    const holds = await version(staged);
    if (holds === undefined) throw new Error(`what ${url} holds doesn't run as agy`);
    if (!versionAtLeast(holds, AGY_MIN_VERSION)) throw new Error(`${url} holds agy ${holds}, older than ${AGY_MIN_VERSION}, the oldest version Shore works with`);
    await rename(staged, path);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  shoreLog.log("info", "Downloaded agy", { path });
  return path;
}
