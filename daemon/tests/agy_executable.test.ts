import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  AGY_PATH_ENV,
  AGY_RELEASES,
  agyExecutable,
  agyPlatform,
  agyVersionReader,
  downloadedAgy,
  downloadedAgyPath,
  installedAgy,
  updatedAgy,
  withoutCapabilities,
  type AgyVersion,
} from "../src/llm/providers/agy_executable.ts";
import { AGY_MIN_VERSION, type AgyOutput, type AgyRead } from "../src/llm/providers/agy_profile.ts";
import { CharacterUserError } from "../src/tools/character_user.ts";
import { required } from "../src/util/required.ts";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(() => {
  restoreTestEnv();
});

const RUNS = "#!/bin/sh\necho 1.5.23\n";
const ADVICE = "Set SHORE_AGY_PATH to run an agy you installed yourself.";
const STRIPPED = ["--inh-caps=-all", "--ambient-caps=-all", "--"];

let folders = 0;
function folder(): string {
  folders += 1;
  const made = testTmp(`agy-executable-${String(folders)}`);
  mkdirSync(made, { recursive: true });
  return made;
}

function program(dir: string, name: string, text = RUNS): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, text);
  chmodSync(path, 0o755);
  return path;
}

function telling(known: Record<string, string>, probed: string[] = []): AgyVersion {
  return (path) => {
    probed.push(path);
    return Promise.resolve(known[path]);
  };
}

const runs = agyVersionReader({ PATH: process.env["PATH"] });

const served = new Map<string, () => Response>();
const requests: string[] = [];
const server = Bun.serve({
  port: 0,
  fetch: (request) => {
    const path = new URL(request.url).pathname;
    requests.push(path);
    return served.get(path)?.() ?? new Response("not found", { status: 404, statusText: "Not Found" });
  },
});
const RELEASES = server.url.origin;

afterAll(async () => {
  await server.stop(true);
});

function asked(path: string): number {
  return requests.filter((seen) => seen === path).length;
}

function sha512(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha512").update(bytes).digest("hex");
}

interface Release {
  platform: string;
  listing: string;
  url: string;
  payload: string;
}

let releases = 0;
async function release(packed: Record<string, string> | string, changes: Record<string, unknown> = {}, named?: string): Promise<Release> {
  releases += 1;
  const platform = `shore_test_${String(releases)}`;
  const payload = `/releases/${platform}/${named ?? (typeof packed === "string" ? "agy" : "agy.tar.gz")}`;
  const bytes = typeof packed === "string" ? new TextEncoder().encode(packed) : await new Bun.Archive(packed, { compress: "gzip" }).bytes();
  const url = `${RELEASES}${payload}`;
  const listing = `/manifests/${platform}.json`;
  served.set(listing, () => Response.json({ version: "1.5.23", url, sha512: sha512(bytes), ...changes }));
  served.set(payload, () => new Response(bytes));
  return { platform, listing: `${RELEASES}${listing}`, url, payload };
}

async function failure(root: string, platform: string, version: AgyVersion = runs): Promise<string> {
  const error = await rejectionOf(downloadedAgy({ root, version, platform, releases: RELEASES }));
  expect(error).toBeInstanceOf(Error);
  return (error as Error).message;
}

function kept(root: string): string[] {
  const bin = join(root, "bin");
  return existsSync(bin) ? readdirSync(bin) : [];
}

test("agy's downloads are named by system and processor the way its installer names them, with musl marked only on Linux", () => {
  expect(agyPlatform("linux", "x64", "2.39")).toBe("linux_amd64");
  expect(agyPlatform("linux", "arm64", "2.39")).toBe("linux_arm64");
  expect(agyPlatform("linux", "x64", null)).toBe("linux_amd64_musl");
  expect(agyPlatform("linux", "arm64", null)).toBe("linux_arm64_musl");
  expect(agyPlatform("darwin", "arm64", null)).toBe("darwin_arm64");
  expect(agyPlatform("darwin", "x64", null)).toBe("darwin_amd64");
  expect(agyPlatform()).toBe(`${process.platform}_${process.arch === "x64" ? "amd64" : process.arch}`);
  expect(AGY_RELEASES).toBe("https://antigravity-cli-auto-updater-974169037036.us-central1.run.app");
});

test("a command is started through setpriv with no capabilities to inherit only when the daemon has some to pass on", () => {
  const tools = folder();
  const setpriv = program(tools, "setpriv");
  expect(withoutCapabilities(["/opt/agy", "usage"], tools, true)).toStrictEqual([setpriv, ...STRIPPED, "/opt/agy", "usage"]);
  expect(withoutCapabilities(["/opt/agy", "usage"], tools, false)).toStrictEqual(["/opt/agy", "usage"]);
  expect(withoutCapabilities(["/opt/agy", "usage"], join(tools, "nothing"))).toStrictEqual(["/opt/agy", "usage"]);
  expect(() => withoutCapabilities(["/opt/agy"], join(tools, "nothing"), true)).toThrow(CharacterUserError);
});

test("agy's version is read by running it with --version in the environment given, and is the number it prints when it ends well", async () => {
  const seen: unknown[] = [];
  const answers: (AgyOutput | Error)[] = [
    { code: 0, out: "1.5.23\n", err: "" },
    { code: 0, out: "agy version 1.6.0 (build 7)\n", err: "" },
    { code: 1, out: "1.5.23\n", err: "" },
    { code: 0, out: "no number here\n", err: "1.5.23" },
    new Error("spawn ENOENT"),
  ];
  const read: AgyRead = (command, env) => {
    seen.push([command, env]);
    const answer = required(answers.shift());
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  const version = agyVersionReader({ PATH: "/usr/bin", HOME: "/home/ada" }, read, () => false);
  expect(await version("/opt/agy")).toBe("1.5.23");
  expect(await version("/opt/agy")).toBe("1.6.0");
  expect(await version("/opt/agy")).toBeUndefined();
  expect(await version("/opt/agy")).toBeUndefined();
  expect(await version("/opt/agy")).toBeUndefined();
  expect(seen[0]).toStrictEqual([["/opt/agy", "--version"], { PATH: "/usr/bin", HOME: "/home/ada" }]);
});

test("agy's version is read without the daemon's capabilities when it has some, and from the real program when no reader is given", async () => {
  const tools = folder();
  const setpriv = program(tools, "setpriv");
  const seen: string[][] = [];
  const version = agyVersionReader({ PATH: tools }, (command) => {
    seen.push(command);
    return Promise.resolve({ code: 0, out: "1.5.23\n", err: "" });
  }, () => true);
  expect(await version("/opt/agy")).toBe("1.5.23");
  expect(seen).toStrictEqual([[setpriv, ...STRIPPED, "/opt/agy", "--version"]]);
  const real = program(folder(), "agy", '#!/bin/sh\necho "agy $1 1.7.3"\n');
  expect(await agyVersionReader({ PATH: join(tools, "nothing") })(real)).toBe("1.7.3");
  expect(await agyVersionReader({})(join(tools, "no-such-agy"))).toBeUndefined();
  expect(await rejectionOf(agyVersionReader({ PATH: join(tools, "nothing") }, undefined, () => true)(real))).toBeInstanceOf(CharacterUserError);
});

test("the agy SHORE_AGY_PATH names is the one Shore runs, as it is, and a path that is not absolute is refused", async () => {
  const root = folder();
  const bin = folder();
  program(bin, "agy");
  const never: AgyVersion = () => Promise.reject(new Error("the version was asked for"));
  expect(AGY_PATH_ENV).toBe("SHORE_AGY_PATH");
  expect(await installedAgy({ root, version: never, env: { SHORE_AGY_PATH: "/opt/agy/bin/agy", PATH: bin } })).toBe("/opt/agy/bin/agy");
  const refused = await rejectionOf(installedAgy({ root, version: never, env: { SHORE_AGY_PATH: "bin/agy", PATH: bin } }));
  expect(refused).toBeInstanceOf(Error);
  expect((refused as Error).message).toBe('SHORE_AGY_PATH must be an absolute path to an agy executable, not "bin/agy"');
  setTestEnv("SHORE_AGY_PATH", "/srv/agy");
  expect(await installedAgy({ root, version: never })).toBe("/srv/agy");
});

test("without SHORE_AGY_PATH Shore runs the agy on PATH when it is new enough, else the one it downloaded when that is, else none", async () => {
  const root = folder();
  const bin = folder();
  const onPath = program(bin, "agy");
  const downloaded = downloadedAgyPath(root);
  expect(downloaded).toBe(join(root, "bin", "agy"));
  const first: string[] = [];
  expect(await installedAgy({ root, version: telling({ [onPath]: AGY_MIN_VERSION, [downloaded]: "9.0.0" }, first), env: { SHORE_AGY_PATH: "", PATH: bin } })).toBe(onPath);
  expect(first).toStrictEqual([onPath]);
  expect(await installedAgy({ root, version: telling({ [onPath]: "1.5.21", [downloaded]: AGY_MIN_VERSION }), env: { PATH: bin } })).toBe(downloaded);
  expect(await installedAgy({ root, version: telling({ [downloaded]: "9.0.0" }), env: { PATH: bin } })).toBe(downloaded);
  expect(await installedAgy({ root, version: telling({ [onPath]: "1.5.21", [downloaded]: "1.5.21" }), env: { PATH: bin } })).toBeUndefined();
  expect(await installedAgy({ root, version: telling({ [onPath]: "9.0.0" }), env: { PATH: join(bin, "nothing") } })).toBeUndefined();
  const last: string[] = [];
  setTestEnv("PATH", bin);
  expect(await installedAgy({ root, version: telling({ [onPath]: "9.0.0" }, last), env: {} })).toBeUndefined();
  expect(last).toStrictEqual([downloaded]);
});

test("Shore downloads the agy its release server lists for the platform, checks it against the listing, and keeps it in its cache as a program that runs", async () => {
  const root = folder();
  const { platform, listing, payload } = await release({ antigravity: RUNS, "README.md": "not wanted" });
  const path = await downloadedAgy({ root, version: runs, platform, releases: RELEASES });
  expect(path).toBe(join(root, "bin", "agy"));
  expect(readFileSync(path, "utf8")).toBe(RUNS);
  expect(statSync(path).mode & 0o777).toBe(0o755);
  expect(kept(root)).toStrictEqual(["agy"]);
  expect([asked(new URL(listing).pathname), asked(payload)]).toStrictEqual([1, 1]);
  expect(await runs(path)).toBe("1.5.23");
});

test("however many ask for agy at the same moment it is downloaded once, and asking again later downloads it afresh", async () => {
  const root = folder();
  const { platform, payload } = await release({ antigravity: RUNS });
  const where = { root, version: runs, platform, releases: RELEASES };
  const first = downloadedAgy(where);
  const second = downloadedAgy(where);
  expect(second).toBe(first);
  expect(await Promise.all([first, second])).toStrictEqual([downloadedAgyPath(root), downloadedAgyPath(root)]);
  expect(asked(payload)).toBe(1);
  await downloadedAgy(where);
  expect(asked(payload)).toBe(2);
});

test("a release that is the bare program is kept as it comes, in place of the agy downloaded before", async () => {
  const root = folder();
  program(join(root, "bin"), "agy", "an older agy");
  const newer = "#!/bin/sh\necho 1.6.0\n";
  const { platform } = await release(newer);
  const path = await downloadedAgy({ root, version: runs, platform, releases: RELEASES });
  expect(readFileSync(path, "utf8")).toBe(newer);
  expect(await runs(path)).toBe("1.6.0");
  expect(kept(root)).toStrictEqual(["agy"]);
});

test("a platform with no listing, a listing that is not one, and a download that is gone each fail saying so and how to run an agy of your own", async () => {
  const root = folder();
  expect(await failure(root, "shore_test_none")).toBe(`agy could not be downloaded: ${RELEASES}/manifests/shore_test_none.json answered 404. ${ADVICE}`);
  const page = await release({ antigravity: RUNS });
  served.set(new URL(page.listing).pathname, () => new Response("<html>not a listing</html>"));
  expect(await failure(root, page.platform)).toBe(`agy could not be downloaded: ${page.listing} names no download with a checksum. ${ADVICE}`);
  const nothing = await release({ antigravity: RUNS });
  served.set(new URL(nothing.listing).pathname, () => Response.json(null));
  expect(await failure(root, nothing.platform)).toBe(`agy could not be downloaded: ${nothing.listing} names no download with a checksum. ${ADVICE}`);
  const unnamed = await release({ antigravity: RUNS }, { url: 7 });
  expect(await failure(root, unnamed.platform)).toBe(`agy could not be downloaded: ${unnamed.listing} names no download with a checksum. ${ADVICE}`);
  const unchecked = await release({ antigravity: RUNS }, { sha512: 7 });
  expect(await failure(root, unchecked.platform)).toBe(`agy could not be downloaded: ${unchecked.listing} names no download with a checksum. ${ADVICE}`);
  expect(asked(unchecked.payload)).toBe(0);
  const gone = await release({ antigravity: RUNS });
  served.delete(gone.payload);
  expect(await failure(root, gone.platform)).toBe(`agy could not be downloaded: ${gone.url} answered 404. ${ADVICE}`);
  expect(existsSync(join(root, "bin"))).toBe(false);
});

test("a download that does not match its checksum is not kept, the failure carries its cause, and the next try downloads again", async () => {
  const root = folder();
  const { platform, listing, url, payload } = await release({ antigravity: RUNS }, { sha512: sha512(new TextEncoder().encode("something else")) });
  const error = await rejectionOf(downloadedAgy({ root, version: runs, platform, releases: RELEASES }));
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toBe(`agy could not be downloaded: ${url} doesn't match its checksum in ${listing}. ${ADVICE}`);
  expect(((error as Error).cause as Error).message).toBe(`${url} doesn't match its checksum in ${listing}`);
  expect(existsSync(join(root, "bin"))).toBe(false);
  const bytes = await new Bun.Archive({ antigravity: RUNS }, { compress: "gzip" }).bytes();
  served.set(new URL(listing).pathname, () => Response.json({ url, sha512: sha512(bytes) }));
  served.set(payload, () => new Response(bytes));
  expect(await downloadedAgy({ root, version: runs, platform, releases: RELEASES })).toBe(downloadedAgyPath(root));
  expect(asked(payload)).toBe(2);
});

test("an archive with no agy in it, and one that cannot be read, fail and leave nothing behind", async () => {
  const root = folder();
  const empty = await release({ agy: RUNS, "bin/antigravity": RUNS });
  expect(await failure(root, empty.platform)).toBe(`agy could not be downloaded: ${empty.url} holds no program named antigravity. ${ADVICE}`);
  expect(kept(root)).toStrictEqual([]);
  const broken = await release("not an archive", {}, "agy.tar.gz");
  const message = await failure(root, broken.platform);
  expect(message.startsWith("agy could not be downloaded: ")).toBe(true);
  expect(message).not.toContain("ENOENT");
  expect(kept(root)).toStrictEqual([]);
});

test("a download that does not run as agy, or is older than Shore works with, fails and leaves the agy that was there alone", async () => {
  const root = folder();
  const older = program(join(root, "bin"), "agy", "the agy that was there");
  const silent = await release({ antigravity: "#!/bin/sh\nexit 3\n" });
  expect(await failure(root, silent.platform)).toBe(`agy could not be downloaded: what ${silent.url} holds doesn't run as agy. ${ADVICE}`);
  const old = await release({ antigravity: "#!/bin/sh\necho 1.5.21\n" });
  expect(await failure(root, old.platform)).toBe(`agy could not be downloaded: ${old.url} holds agy 1.5.21, older than ${AGY_MIN_VERSION}, the oldest version Shore works with. ${ADVICE}`);
  expect(readFileSync(older, "utf8")).toBe("the agy that was there");
  expect(kept(root)).toStrictEqual(["agy"]);
  const exact = await release({ antigravity: `#!/bin/sh\necho ${AGY_MIN_VERSION}\n` });
  expect(await downloadedAgy({ root, version: runs, platform: exact.platform, releases: RELEASES })).toBe(older);
  expect(await runs(older)).toBe(AGY_MIN_VERSION);
});

test("with nothing else said, agy comes from its own release server, for the platform the daemon runs on", async () => {
  const fetching = spyOn(globalThis, "fetch").mockResolvedValue(new Response("gone", { status: 410 }));
  try {
    const error = await rejectionOf(downloadedAgy({ root: folder(), version: runs }));
    expect((error as Error).message).toBe(`agy could not be downloaded: ${AGY_RELEASES}/manifests/${agyPlatform()}.json answered 410. ${ADVICE}`);
    expect(fetching.mock.calls.map(([url]) => url)).toStrictEqual([`${AGY_RELEASES}/manifests/${agyPlatform()}.json`]);
  } finally {
    fetching.mockRestore();
  }
});

test("Shore runs an agy that is already there and downloads one only when there is none", async () => {
  const root = folder();
  const { platform, payload } = await release({ antigravity: RUNS });
  const where = { root, version: runs, platform, releases: RELEASES, env: { PATH: "" } };
  expect(await installedAgy(where)).toBeUndefined();
  const path = await agyExecutable(where);
  expect(path).toBe(downloadedAgyPath(root));
  expect(asked(payload)).toBe(1);
  expect(await agyExecutable(where)).toBe(path);
  expect(asked(payload)).toBe(1);
  expect(await agyExecutable({ ...where, env: { SHORE_AGY_PATH: "/opt/agy/bin/agy" } })).toBe("/opt/agy/bin/agy");
  expect(asked(payload)).toBe(1);
});

const NEWER = "#!/bin/sh\necho 1.5.25\n";

test("Shore fetches a newer agy for the copy it downloaded itself when the release server lists a later version than that copy's, and nothing once it has it", async () => {
  const root = folder();
  const path = program(join(root, "bin"), "agy");
  const { platform, listing, payload } = await release({ antigravity: NEWER }, { version: "1.5.25" });
  const where = { root, version: runs, platform, releases: RELEASES, env: { PATH: "" } };
  expect(path).toBe(downloadedAgyPath(root));
  expect(await updatedAgy(where)).toBe("1.5.25");
  expect(readFileSync(path, "utf8")).toBe(NEWER);
  expect(statSync(path).mode & 0o777).toBe(0o755);
  expect(kept(root)).toStrictEqual(["agy"]);
  expect([asked(new URL(listing).pathname), asked(payload)]).toStrictEqual([1, 1]);
  expect(await updatedAgy(where)).toBeUndefined();
  expect([asked(new URL(listing).pathname), asked(payload)]).toStrictEqual([2, 1]);
});

test("no newer agy is looked for when Shore runs the one SHORE_AGY_PATH names or one on PATH, or has downloaded none", async () => {
  const root = folder();
  program(join(root, "bin"), "agy");
  const bin = folder();
  program(bin, "agy");
  const { platform, listing, payload } = await release({ antigravity: NEWER }, { version: "1.5.25" });
  const where = { root, version: runs, platform, releases: RELEASES };
  expect(await updatedAgy({ ...where, env: { SHORE_AGY_PATH: "/opt/agy/bin/agy", PATH: "" } })).toBeUndefined();
  expect(await updatedAgy({ ...where, env: { PATH: bin } })).toBeUndefined();
  expect(await updatedAgy({ ...where, root: folder(), env: { PATH: "" } })).toBeUndefined();
  expect([asked(new URL(listing).pathname), asked(payload)]).toStrictEqual([0, 0]);
});

test("the copy Shore has is kept when the release server lists the same version, an older one, or none it can read", async () => {
  const root = folder();
  const path = program(join(root, "bin"), "agy");
  for (const version of ["1.5.23", "1.5.21", "1.4.99", 7, null]) {
    const { platform, listing, payload } = await release({ antigravity: NEWER }, { version });
    expect(await updatedAgy({ root, version: runs, platform, releases: RELEASES, env: { PATH: "" } })).toBeUndefined();
    expect([version, asked(new URL(listing).pathname), asked(payload)]).toStrictEqual([version, 1, 0]);
  }
  const unversioned = await release({ antigravity: NEWER });
  served.set(new URL(unversioned.listing).pathname, () => Response.json({ url: unversioned.url, sha512: "0" }));
  expect(await updatedAgy({ root, version: runs, platform: unversioned.platform, releases: RELEASES, env: { PATH: "" } })).toBeUndefined();
  expect(asked(unversioned.payload)).toBe(0);
  expect(readFileSync(path, "utf8")).toBe(RUNS);
});

test("a newer agy that can't be listed or fetched, or a look that is stopped, fails with the reason and leaves the copy Shore has", async () => {
  const root = folder();
  const path = program(join(root, "bin"), "agy");
  const where = { root, version: runs, releases: RELEASES, env: { PATH: "" } };
  expect((await rejectionOf(updatedAgy({ ...where, platform: "shore_test_none" })) as Error).message).toBe(`${RELEASES}/manifests/shore_test_none.json answered 404`);
  const wrong = await release({ antigravity: NEWER }, { version: "1.5.25", sha512: sha512(new TextEncoder().encode("something else")) });
  expect((await rejectionOf(updatedAgy({ ...where, platform: wrong.platform })) as Error).message).toBe(`${wrong.url} doesn't match its checksum in ${wrong.listing}`);
  const old = await release({ antigravity: "#!/bin/sh\necho 1.5.21\n" }, { version: "1.5.25" });
  expect((await rejectionOf(updatedAgy({ ...where, platform: old.platform })) as Error).message).toBe(`${old.url} holds agy 1.5.21, older than ${AGY_MIN_VERSION}, the oldest version Shore works with`);
  const stopped = await release({ antigravity: NEWER }, { version: "1.5.25" });
  const before = new AbortController();
  before.abort();
  expect((await rejectionOf(updatedAgy({ ...where, platform: stopped.platform }, before.signal)) as Error).name).toBe("AbortError");
  expect(asked(new URL(stopped.listing).pathname)).toBe(0);
  const during = new AbortController();
  const bytes = await new Bun.Archive({ antigravity: NEWER }, { compress: "gzip" }).bytes();
  served.set(stopped.payload, () => {
    during.abort();
    return new Response(bytes);
  });
  expect((await rejectionOf(updatedAgy({ ...where, platform: stopped.platform }, during.signal)) as Error).name).toBe("AbortError");
  expect(asked(stopped.payload)).toBe(1);
  expect(readFileSync(path, "utf8")).toBe(RUNS);
  expect(kept(root)).toStrictEqual(["agy"]);
});

test("with nothing else said, a newer agy is looked for on agy's own release server, for the platform the daemon runs on", async () => {
  const root = folder();
  program(join(root, "bin"), "agy");
  const fetching = spyOn(globalThis, "fetch").mockResolvedValue(new Response("gone", { status: 410 }));
  try {
    const error = await rejectionOf(updatedAgy({ root, version: runs, env: { PATH: "" } }));
    expect((error as Error).message).toBe(`${AGY_RELEASES}/manifests/${agyPlatform()}.json answered 410`);
    expect(fetching.mock.calls.map(([url]) => url)).toStrictEqual([`${AGY_RELEASES}/manifests/${agyPlatform()}.json`]);
  } finally {
    fetching.mockRestore();
  }
});
