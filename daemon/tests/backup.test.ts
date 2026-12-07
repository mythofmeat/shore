import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { existsSync } from "node:fs";
import { appendFile, chmod, mkdir, mkdtemp, readFile, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import { create, entries as readTar } from "tar";

import { captureTree, finished, readTreeManifest, treeManifest, type TreeCapture, type TreeManifest, type TreeSources } from "../src/commands/backup.ts";
import { CommandError, invalidRequest } from "../src/commands/errors.ts";
import type { ShoreDirs } from "../src/config/dirs.ts";
import { imageBlobDir } from "../src/storage/image_blobs.ts";
import { attachmentCacheDir } from "../src/storage/image_cache.ts";
import { openStorage } from "../src/storage/store.ts";
import { TarWriter, type TarFile } from "../src/storage/tar_writer.ts";
import type { CharacterRunOptions } from "../src/tools/character_workspace.ts";
import { handlesUnder } from "./support/handles.ts";
import { rejectionOf } from "./support/outcome.ts";
import { StandInWorkspace } from "./support/stand_in_workspace.ts";
import { testTmp } from "./support/tmp.ts";

interface Entry {
  type: string;
  mode: number | undefined;
  mtime: Date | undefined;
  size: number;
  linkpath: string | undefined;
  data: Buffer;
}

type Content = AsyncIterable<Uint8Array> | Iterable<Uint8Array>;

async function entriesOf(bytes: Buffer): Promise<Map<string, Entry>> {
  const found = new Map<string, Entry>();
  for await (const entry of readTar(bytes)) {
    found.set(entry.path, { type: entry.type, mode: entry.mode, mtime: entry.mtime, size: entry.size, linkpath: entry.linkpath, data: Buffer.from(await entry.bytes()) });
  }
  return found;
}

async function layout(name: string): Promise<ShoreDirs & { workspace: string }> {
  const base = await mkdtemp(testTmp(`shore-backup-${name}-`));
  const dirs = { config: join(base, "config"), data: join(base, "data"), cache: join(base, "cache"), runtime: join(base, "runtime"), workspace: join(base, "workspace") };
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
  return dirs;
}

async function seeded(name: string): Promise<ShoreDirs & { workspace: string }> {
  const dirs = await layout(name);
  openStorage(dirs.data).close();
  await mkdir(join(dirs.config, "characters", "ada"), { recursive: true });
  await writeFile(join(dirs.config, "config.toml"), "[chat]\n");
  await writeFile(join(dirs.config, "characters", "ada", "config.toml"), "[chat]\nmodel = \"openai:gpt-test\"\n");
  await mkdir(join(dirs.data, "ada", "threads", "main"), { recursive: true });
  await writeFile(join(dirs.data, "ada", "flag"), "1");
  await mkdir(join(dirs.workspace, "ada"), { recursive: true });
  await writeFile(join(dirs.workspace, "ada", "SOUL.md"), "You are ada.\n");
  await symlink("SOUL.md", join(dirs.workspace, "ada", "soul-link"));
  await mkdir(imageBlobDir(dirs.cache, "ada"), { recursive: true });
  await writeFile(join(imageBlobDir(dirs.cache, "ada"), "abc.png"), "blob");
  await mkdir(attachmentCacheDir(dirs.cache, "ada"), { recursive: true });
  await writeFile(join(attachmentCacheDir(dirs.cache, "ada"), "pic.png"), "attachment");
  await mkdir(join(dirs.cache, "elsewhere"), { recursive: true });
  await writeFile(join(dirs.cache, "elsewhere", "skip.txt"), "not backed up");
  return dirs;
}

function sources(dirs: ShoreDirs, over: Partial<TreeSources> = {}): TreeSources {
  return { dirs, characters: ["ada"], isolated: () => undefined, withSnapshot: async (run) => await run(), ...over };
}

interface Backup {
  capture: TreeCapture;
  entries: Map<string, Entry>;
  manifest: TreeManifest;
}

async function backedUp(dirs: ShoreDirs, over: Partial<TreeSources> = {}, base?: TreeManifest, patch?: (writer: TarWriter) => void): Promise<Backup> {
  const file = join(dirs.runtime, `${crypto.randomUUID()}.tar`);
  const writer = await TarWriter.create(file);
  patch?.(writer);
  let capture: TreeCapture;
  try {
    capture = await captureTree(sources(dirs, over), writer, base);
  } catch (error) {
    await writer.abort();
    throw error;
  }
  await writer.close();
  const entries = await entriesOf(await readFile(file));
  const manifest = JSON.parse(entries.get("manifest.json")?.data.toString() ?? "") as TreeManifest;
  return { capture, entries, manifest };
}

function onDirectory(path: string, run: () => Promise<void>): (writer: TarWriter) => void {
  return (writer) => {
    const directory = writer.directory.bind(writer);
    writer.directory = async (at: string, mode: number) => {
      if (at === path) await run();
      await directory(at, mode);
    };
  };
}

function onAdd(path: string, wrap: (content: Content) => Content, after: () => Promise<void> = async () => {}): (writer: TarWriter) => void {
  return (writer) => {
    const add = writer.add.bind(writer);
    writer.add = async (entry: TarFile, content: Content) => {
      if (entry.path !== path) return await add(entry, content);
      await add(entry, wrap(content));
      await after();
    };
  };
}

const filesIn = (entries: Map<string, Entry>): string[] => [...entries].filter(([, entry]) => entry.type === "File").map(([path]) => path).sort();
const folders = (entries: Map<string, Entry>): string[] => [...entries].filter(([, entry]) => entry.type === "Directory").map(([path]) => path).sort();
const blockHashes = (data: Buffer, size: number): string[] => {
  const hashes: string[] = [];
  for (let offset = 0; offset < data.length; offset += size) hashes.push(new Bun.CryptoHasher("sha256").update(data.subarray(offset, offset + size)).digest("hex").slice(0, 32));
  return hashes;
};
const CHANGED = (path: string): string => `${path} changed while it was being backed up; run the backup again`;

describe("a full backup", () => {
  test("holds the config, data, workspace and picture caches with their folders, links, modes and times, and the database in hashed blocks", async () => {
    const dirs = await seeded("full");
    const old = new Date("2001-02-03T04:05:06Z");
    await chmod(join(dirs.workspace, "ada", "SOUL.md"), 0o640);
    await utimes(join(dirs.workspace, "ada", "SOUL.md"), old, old);
    const { capture, entries, manifest } = await backedUp(dirs);

    expect(filesIn(entries)).toEqual([
      "cache/characters/ada/images/attachments/pic.png",
      "cache/characters/ada/images/blobs/abc.png",
      "config/characters/ada/config.toml",
      "config/config.toml",
      "data/ada/flag",
      "data/shore.db",
      "manifest.json",
      "workspace/ada/SOUL.md",
    ]);
    expect(folders(entries)).toEqual([
      "cache/characters/ada/images/attachments/",
      "cache/characters/ada/images/blobs/",
      "config/",
      "config/characters/",
      "config/characters/ada/",
      "data/",
      "data/ada/",
      "data/ada/threads/",
      "data/ada/threads/main/",
      "workspace/ada/",
    ]);
    const soul = entries.get("workspace/ada/SOUL.md");
    expect([soul?.mode, soul?.mtime?.getTime(), soul?.data.toString()]).toEqual([0o640, old.getTime(), "You are ada.\n"]);
    expect(entries.get("data/ada/flag")?.data.toString()).toBe("1");
    expect(entries.get("workspace/ada/soul-link")).toMatchObject({ type: "SymbolicLink", linkpath: "SOUL.md" });

    const database = entries.get("data/shore.db");
    expect([database?.mode, entries.get("manifest.json")?.mode]).toEqual([0o600, 0o600]);
    expect(database?.data.subarray(0, 15).toString()).toBe("SQLite format 3");
    const hashes = blockHashes(database?.data ?? Buffer.alloc(0), 16 * 1024);
    expect(hashes.length).toBeGreaterThan(1);
    expect(manifest.database).toEqual({ bytes: database?.size ?? -1, block_bytes: 16 * 1024, blocks: hashes });
    expect(manifest).toMatchObject({ format: "shore-backup", version: 2, characters: ["ada"], source: { data: resolve(dirs.data), cache: resolve(dirs.cache) } });
    expect(manifest.entries.filter((entry) => entry.kind === "file")).toHaveLength(6);
    expect(capture).toStrictEqual({ characters: ["ada"], files: 6, files_sent: 6, blocks: hashes.length, blocks_sent: hashes.length });
    expect(handlesUnder(dirs.data)).toBe(0);
  });

  test("made before there is a database makes an empty one first, and lets go of it", async () => {
    const dirs = await layout("fresh");
    const { entries, capture } = await backedUp(dirs, { characters: [] });

    expect(existsSync(join(dirs.data, "shore.db"))).toBe(true);
    expect(entries.get("data/shore.db")?.data.subarray(0, 15).toString()).toBe("SQLite format 3");
    expect(capture).toMatchObject({ characters: [], files: 0, files_sent: 0 });
    expect(handlesUnder(dirs.data)).toBe(0);
  });

  test("leaves out agy's sign-in and sessions in the data folder, even when it takes the provider keys", async () => {
    const dirs = await seeded("agy");
    await mkdir(join(dirs.data, ".agy", "home", ".gemini", "antigravity-cli"), { recursive: true });
    await writeFile(join(dirs.data, ".agy", "home", ".gemini", "oauth_creds.json"), "{\"refresh_token\":\"secret\"}");
    await writeFile(join(dirs.data, ".agy", "home", ".gemini", "antigravity-cli", "conversation_summaries.db"), "live");
    await writeFile(join(dirs.data, ".agy", "sessions.json"), "{}");
    await writeFile(join(dirs.data, "provider_secrets.json"), "{}");
    await writeFile(join(dirs.data, ".agyish"), "kept");

    const without = await backedUp(dirs);
    const withKeys = await backedUp(dirs, { includeSecrets: true });

    const backedUpData = (backup: Backup): string[] => [...backup.entries.keys()].filter((path) => path.startsWith("data/") && !path.startsWith("data/ada/")).sort();
    expect(backedUpData(without)).toEqual(["data/", "data/.agyish", "data/shore.db"]);
    expect(backedUpData(withKeys)).toEqual(["data/", "data/.agyish", "data/provider_secrets.json", "data/shore.db"]);
    for (const backup of [without, withKeys]) expect(backup.manifest.entries.filter((entry) => entry.path.startsWith("data/.agy/") || entry.path === "data/.agy")).toEqual([]);
  });

  test("takes each folder nested inside another once, under its own name", async () => {
    const base = await mkdtemp(testTmp("shore-backup-nested-"));
    const dirs: ShoreDirs = { config: join(base, "config"), data: join(base, "data"), cache: join(base, "data", "cache"), runtime: join(base, "data", "run") };
    for (const dir of [dirs.config, dirs.cache, dirs.runtime]) await mkdir(dir, { recursive: true });
    openStorage(dirs.data).close();
    await mkdir(join(dirs.config, "characters", "ada", "workspace"), { recursive: true });
    await writeFile(join(dirs.config, "characters", "ada", "config.toml"), "[chat]\n");
    await writeFile(join(dirs.config, "characters", "ada", "workspace", "SOUL.md"), "You are ada.\n");
    await mkdir(imageBlobDir(dirs.cache, "ada"), { recursive: true });
    await writeFile(join(imageBlobDir(dirs.cache, "ada"), "abc.png"), "blob");
    await writeFile(join(dirs.runtime, "daemon.pid"), "123");
    const { entries } = await backedUp(dirs);

    expect(filesIn(entries)).toEqual(["cache/characters/ada/images/blobs/abc.png", "config/characters/ada/config.toml", "data/shore.db", "manifest.json", "workspace/ada/SOUL.md"]);
  });
});

describe("a backup against the last one's manifest", () => {
  test("sends only the files and database blocks that changed, and no folders or links", async () => {
    const dirs = await seeded("incremental");
    const first = await backedUp(dirs);
    await writeFile(join(dirs.workspace, "ada", "SOUL.md"), "You are ada, still.\n");
    const db = new Database(join(dirs.data, "shore.db"));
    db.run("CREATE TABLE notes (text TEXT)");
    db.run("INSERT INTO notes VALUES ('changed')");
    db.close();

    const second = await backedUp(dirs, {}, first.manifest);
    const blocks = [...second.entries.keys()].filter((path) => path.startsWith("shore.db.blocks/"));
    expect([...second.entries.keys()].filter((path) => !path.startsWith("shore.db.blocks/"))).toEqual(["workspace/ada/SOUL.md", "manifest.json"]);
    expect(second.entries.get("workspace/ada/SOUL.md")?.data.toString()).toBe("You are ada, still.\n");
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks.length).toBeLessThan(second.capture.blocks);
    expect(blocks.every((path) => second.entries.get(path)?.mode === 0o600)).toBe(true);
    expect(second.capture).toMatchObject({ files: 6, files_sent: 1, blocks_sent: blocks.length });

    const third = await backedUp(dirs, {}, second.manifest);
    expect([...third.entries.keys()]).toEqual(["manifest.json"]);
    expect(third.capture).toMatchObject({ files_sent: 0, blocks_sent: 0 });
  });
});

describe("a file that changes while it is backed up", () => {
  const later = new Date("2030-01-01T00:00:00Z");

  test("stops the backup when it was touched after it was listed, even at the same size", async () => {
    const dirs = await seeded("touched");
    const soul = join(dirs.workspace, "ada", "SOUL.md");
    const error = await rejectionOf(backedUp(dirs, {}, undefined, onDirectory("workspace/ada", async () => { await utimes(soul, later, later); })));

    expect(error).toBeInstanceOf(CommandError);
    expect((error as Error).message).toBe(CHANGED("workspace/ada/SOUL.md"));
    expect(handlesUnder(dirs.data)).toBe(0);
  });

  test("stops the backup when it shrank after it was listed, before it was read", async () => {
    const dirs = await seeded("shrunk-early");
    const error = await rejectionOf(backedUp(dirs, {}, undefined, onDirectory("workspace/ada", async () => { await truncate(join(dirs.workspace, "ada", "SOUL.md"), 3); })));

    expect(error).toBeInstanceOf(CommandError);
    expect((error as Error).message).toBe(CHANGED("workspace/ada/SOUL.md"));
  });

  test("stops the backup when it was touched while it was read", async () => {
    const dirs = await seeded("touched-late");
    const soul = join(dirs.workspace, "ada", "SOUL.md");
    const error = await rejectionOf(backedUp(dirs, {}, undefined, onAdd("workspace/ada/SOUL.md", (content) => content, async () => { await utimes(soul, later, later); })));

    expect((error as Error).message).toBe(CHANGED("workspace/ada/SOUL.md"));
  });

  test("stops the backup when it shrank while it was read, without passing on an empty read", async () => {
    const dirs = await seeded("shrunk");
    const soul = join(dirs.workspace, "ada", "SOUL.md");
    const error = await rejectionOf(backedUp(dirs, {}, undefined, onAdd("workspace/ada/SOUL.md", (content) => (async function* () {
      await truncate(soul, 3);
      for await (const chunk of content) {
        if (chunk.length === 0) throw new Error("an empty read was passed on");
        yield chunk;
      }
    })())));

    expect((error as Error).message).toBe("workspace/ada/SOUL.md shrank while it was being backed up");
  });

  test("stops the backup when it grew while it was read, after reading it in 1 MiB pieces", async () => {
    const dirs = await seeded("grown");
    const big = join(dirs.workspace, "ada", "big.bin");
    await writeFile(big, Buffer.alloc(1024 * 1024 + 512 * 1024, 7));
    const pieces: number[] = [];
    const error = await rejectionOf(backedUp(dirs, {}, undefined, onAdd("workspace/ada/big.bin", (content) => (async function* () {
      for await (const chunk of content) {
        pieces.push(chunk.length);
        if (pieces.length === 1) await appendFile(big, Buffer.alloc(1024 * 1024, 8));
        if (pieces.length > 4) throw new Error("read in too many pieces");
        yield chunk;
      }
    })())));

    expect(pieces).toEqual([1024 * 1024, 512 * 1024]);
    expect((error as Error).message).toBe(CHANGED("workspace/ada/big.bin"));
  });
});

class Workspace extends StandInWorkspace {
  spawned = 0;
  exited: Promise<unknown> = Promise.resolve();
  readonly #fake: string | undefined;

  constructor(dir: string, home: string, fake?: string) {
    super(dir, home);
    this.#fake = fake;
  }

  override async spawn(program: string, args: readonly string[], options: Pick<CharacterRunOptions, "cwd" | "env"> = {}): Promise<ChildProcessWithoutNullStreams> {
    this.spawned += 1;
    const child = this.#fake === undefined ? await super.spawn(program, args, options) : await super.spawn("sh", ["-c", this.#fake], options);
    this.exited = once(child, "exit");
    return child;
  }
}

describe("a workspace whose tools run as the character's user", () => {
  async function isolated(name: string, fake?: string): Promise<{ dirs: ShoreDirs & { workspace: string }; workspace: Workspace; over: Partial<TreeSources> }> {
    const dirs = await seeded(name);
    const workspace = new Workspace(join(dirs.workspace, "ada"), await mkdtemp(join(dirs.runtime, "home-")), fake);
    return { dirs, workspace, over: { isolated: (character) => character === "ada" ? workspace : undefined } };
  }

  test("is read through that user, and one with nothing changed starts no reader the next time", async () => {
    const { dirs, workspace, over } = await isolated("isolated");
    const old = new Date("2001-02-03T04:05:06Z");
    await writeFile(join(dirs.workspace, "ada", "notes.md"), "notes\n");
    await chmod(join(dirs.workspace, "ada", "SOUL.md"), 0o640);
    await utimes(join(dirs.workspace, "ada", "SOUL.md"), old, old);
    const first = await backedUp(dirs, over);

    expect(filesIn(first.entries).filter((path) => path.startsWith("workspace/"))).toEqual(["workspace/ada/SOUL.md", "workspace/ada/notes.md"]);
    const soul = first.entries.get("workspace/ada/SOUL.md");
    expect([soul?.mode, soul?.mtime?.getTime(), soul?.data.toString()]).toEqual([0o640, old.getTime(), "You are ada.\n"]);
    expect(first.entries.get("workspace/ada/soul-link")).toMatchObject({ type: "SymbolicLink", linkpath: "SOUL.md" });
    expect(first.capture.files_sent).toBe(7);
    expect([workspace.spawned, workspace.calls.includes("index")]).toEqual([1, true]);

    const second = await backedUp(dirs, over, first.manifest);
    expect(second.capture.files_sent).toBe(0);
    expect(workspace.spawned).toBe(1);

    await writeFile(join(dirs.workspace, "ada", "notes.md"), "more notes\n");
    const third = await backedUp(dirs, over, second.manifest);
    expect(filesIn(third.entries)).toEqual(["manifest.json", "workspace/ada/notes.md"]);
    expect(third.entries.get("workspace/ada/notes.md")?.data.toString()).toBe("more notes\n");
    expect(workspace.spawned).toBe(2);
  });

  test("stops the backup when a file in it changed size after it was listed", async () => {
    const { dirs, over } = await isolated("isolated-grown");
    const error = await rejectionOf(backedUp(dirs, over, undefined, onDirectory("workspace/ada", async () => { await appendFile(join(dirs.workspace, "ada", "SOUL.md"), "more\n"); })));

    expect(error).toBeInstanceOf(CommandError);
    expect((error as Error).message).toBe(CHANGED("workspace/ada/SOUL.md"));
  });

  test("stops the backup with the failure to write a file it read, even once its reader has finished", async () => {
    const { dirs, workspace, over } = await isolated("isolated-unwritten");
    const full = new Error("the backup disk is full");
    const error = await rejectionOf(backedUp(dirs, over, undefined, (writer) => {
      const add = writer.add.bind(writer);
      writer.add = async (entry: TarFile, content: Content) => {
        if (entry.path !== "workspace/ada/SOUL.md") return await add(entry, content);
        await workspace.exited;
        throw full;
      };
    }));

    expect(error).toBe(full);
  });

  test("stops the backup and its reader with the failure to write a file it read, while the reader still has file names to take", async () => {
    const base = await isolated("isolated-unwritten-early");
    const archive = await fakeArchive(base.dirs, { "SOUL.md": "You are ada.\n" });
    const { dirs, over } = await isolated("isolated-unwritten-early-run", `cat ${archive}; exec sleep 60`);
    const deep = join(dirs.workspace, "ada", ...Array.from({ length: 12 }, () => "d".repeat(200)));
    await mkdir(deep, { recursive: true });
    for (let index = 0; index < 500; index += 1) await writeFile(join(deep, `f${String(index)}`), "");
    const full = new Error("the backup disk is full");
    const error = await rejectionOf(backedUp(dirs, over, undefined, (writer) => {
      const add = writer.add.bind(writer);
      writer.add = async (entry: TarFile, content: Content) => {
        if (entry.path !== "workspace/ada/SOUL.md") return await add(entry, content);
        throw full;
      };
    }));

    expect(error).toBe(full);
  }, 10_000);

  test("stops the backup with what tar said when a file in it is gone before it is read", async () => {
    const { dirs, over } = await isolated("isolated-gone");
    await writeFile(join(dirs.workspace, "ada", "gone.md"), "soon gone\n");
    const error = await rejectionOf(backedUp(dirs, over, undefined, onDirectory("workspace/ada", async () => { await rm(join(dirs.workspace, "ada", "gone.md")); })));

    expect(error).not.toBeInstanceOf(CommandError);
    expect((error as Error).message).toStartWith(`could not read ${join(dirs.workspace, "ada")} as stand-in: tar exited with 2: `);
    expect((error as Error).message).toContain("gone.md");
  });

  async function fakeArchive(dirs: ShoreDirs, files: Record<string, string>, links: Record<string, string> = {}): Promise<string> {
    const stage = await mkdtemp(join(dirs.runtime, "fake-"));
    for (const [path, target] of Object.entries(links)) await symlink(target, join(stage, path));
    for (const [path, text] of Object.entries(files)) await writeFile(join(stage, path), text);
    const archive = join(dirs.runtime, `${crypto.randomUUID()}.tar`);
    await create({ cwd: stage, file: archive, portable: true }, [...Object.keys(links), ...Object.keys(files)]);
    return archive;
  }

  test("stops the backup when its reader sends something that isn't an archive", async () => {
    const { dirs, over } = await isolated("isolated-garbage", `head -c 2048 /dev/urandom; cat > /dev/null`);
    const error = await rejectionOf(backedUp(dirs, over));

    expect(error).not.toBeInstanceOf(CommandError);
    expect(error).toBeInstanceOf(Error);
  });

  test("stops the backup when its reader leaves a file out", async () => {
    const base = await isolated("isolated-short");
    const archive = await fakeArchive(base.dirs, { "SOUL.md": "You are ada.\n" });
    const { dirs, over } = await isolated("isolated-short-run", `cat ${archive}; cat > /dev/null`);
    await writeFile(join(dirs.workspace, "ada", "notes.md"), "notes\n");
    const error = await rejectionOf(backedUp(dirs, over));

    expect(error).toBeInstanceOf(CommandError);
    expect((error as Error).message).toBe(CHANGED("workspace/ada/notes.md"));
  });

  for (const [what, files, links, blamed] of [
    ["a file it wasn't asked for", { "stray.md": "stray\n", "SOUL.md": "You are ada.\n" }, {}, "stray.md"],
    ["a link where a file was", { "SOUL.md": "You are ada.\n" }, { "empty.md": "SOUL.md" }, "empty.md"],
  ] as const) {
    test(`stops the backup and its reader when the reader sends ${what}`, async () => {
      const base = await isolated(`isolated-stray-${blamed}`);
      const archive = await fakeArchive(base.dirs, files, links);
      const { dirs, workspace, over } = await isolated(`isolated-stray-run-${blamed}`, `cat ${archive}; exec sleep 60`);
      await writeFile(join(dirs.workspace, "ada", "empty.md"), "");
      const error = await rejectionOf(backedUp(dirs, over));

      expect(error).toBeInstanceOf(CommandError);
      expect((error as Error).message).toBe(CHANGED(`workspace/ada/${blamed}`));
      expect(workspace.spawned).toBe(1);
    }, 10_000);
  }
});

describe("finishing a tar process", () => {
  function shell(script: string): ChildProcessWithoutNullStreams {
    return spawn("sh", ["-c", script], { stdio: ["pipe", "pipe", "pipe"] });
  }

  test("a tar that fails says what it was doing, its exit code and the end of what it printed", async () => {
    const error = await rejectionOf(finished(shell("head -c 5000 /dev/zero | tr '\\0' x >&2; printf END >&2; exit 2"), Promise.resolve(), "could not read /w"));
    expect((error as Error).message).toBe(`could not read /w: tar exited with 2: ${"x".repeat(3997)}END`);

    const quiet = await rejectionOf(finished(shell("exit 3"), Promise.resolve(), "could not read /w"));
    expect((quiet as Error).message).toBe("could not read /w: tar exited with 3");
  });

  test("a transfer that fails with a refusal is that refusal, whatever tar did", async () => {
    const refusal = invalidRequest("refused here");
    expect(await rejectionOf(finished(shell("exit 1"), Promise.reject(refusal), "x"))).toBe(refusal);
    expect(await rejectionOf(finished(shell("exit 0"), Promise.reject(refusal), "x"))).toBe(refusal);
  });

  test("a transfer that fails otherwise is that failure once tar exited cleanly", async () => {
    const failure = new Error("pipe broke");
    expect(await rejectionOf(finished(shell("exit 0"), Promise.reject(failure), "x"))).toBe(failure);
    expect(await finished(shell("exit 0"), Promise.resolve(), "x")).toBeUndefined();
  });

  test("a process that reports an error while the transfer runs fails with that error", async () => {
    const child = Object.assign(new EventEmitter(), { stderr: new PassThrough() }) as unknown as ChildProcessWithoutNullStreams;
    const broken = new Error("spawn went wrong");
    const transfer = (async () => {
      await nextTurn();
      child.emit("error", broken);
      await nextTurn();
    })();
    expect(await rejectionOf(finished(child, transfer, "x"))).toBe(broken);
  });
});

describe("a previous backup's manifest", () => {
  const valid = (): Record<string, unknown> => ({
    format: "shore-backup",
    version: 2,
    created_at: "2026-10-20T00:00:00Z",
    characters: ["ada", "bea"],
    source: { data: "/data", cache: "/cache" },
    entries: [
      { path: "config", kind: "directory", mode: 0o755 },
      { path: "config/config.toml", kind: "file", mode: 0o644, size: 7, mtime: "1700000000000000000" },
      { path: "workspace/ada/link", kind: "symlink", target: "SOUL.md" },
    ],
    database: { bytes: 32768, block_bytes: 16384, blocks: ["0123456789abcdef0123456789abcdef", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"] },
  });

  test("is taken as it is when every part is well formed", () => {
    const manifest = valid();
    expect(treeManifest(manifest)).toBe(manifest as unknown as TreeManifest);
  });

  test("of another kind or version is not a tree manifest at all", () => {
    for (const value of [null, "shore-backup", 5, [], { ...valid(), format: "shore-character" }, { ...valid(), version: 1 }, { format: "other", version: 2 }]) {
      expect(treeManifest(value)).toBeUndefined();
    }
  });

  test("with any part malformed is refused as malformed", () => {
    const file = { path: "f", kind: "file", mode: 0o644, size: 1, mtime: "1" };
    const broken: Record<string, unknown>[] = [
      { created_at: 5 },
      { characters: null },
      { characters: "ada" },
      { characters: ["ada", 5] },
      { characters: ["../ada"] },
      { characters: ["ada", "ada"] },
      { source: null },
      { source: { data: 5, cache: "/cache" } },
      { source: { data: "/data", cache: 5 } },
      { entries: null },
      { entries: [null] },
      { entries: [{ ...file, path: 5 }] },
      { entries: [{ ...file, mode: "644" }] },
      { entries: [{ ...file, size: 1.5 }] },
      { entries: [{ ...file, mtime: 1 }] },
      { entries: [{ ...file, mtime: "soon" }] },
      { entries: [{ path: "d", kind: "directory", mode: "755" }] },
      { entries: [{ path: "l", kind: "symlink", target: 5 }] },
      { entries: [{ path: "s", kind: "socket" }] },
      { database: null },
      { database: { bytes: 1.5, block_bytes: 16384, blocks: [] } },
      { database: { bytes: 1, block_bytes: "16384", blocks: [] } },
      { database: { bytes: 1, block_bytes: 16384, blocks: null } },
      { database: { bytes: 1, block_bytes: 16384, blocks: [5] } },
      { database: { bytes: 1, block_bytes: 16384, blocks: ["not a hash"] } },
    ];
    for (const change of broken) {
      let thrown: unknown;
      try {
        treeManifest({ ...valid(), ...change });
      } catch (error) {
        thrown = error;
      }
      expect([change, thrown instanceof CommandError ? thrown.message : String(thrown)]).toEqual([change, "Malformed Shore backup manifest"]);
    }
  });

  test("is read from the uploaded file, which must be JSON, a manifest, and at most 256 MiB", async () => {
    const dir = await mkdtemp(testTmp("shore-manifest-"));
    const at = (name: string): string => join(dir, name);
    await writeFile(at("good.json"), JSON.stringify(valid()));
    await writeFile(at("bad.json"), "{ not json");
    await writeFile(at("other.json"), JSON.stringify({ format: "shore-character" }));
    await writeFile(at("limit.json"), "");
    await truncate(at("limit.json"), 256 * 1024 * 1024);
    await writeFile(at("over.json"), "");
    await truncate(at("over.json"), 256 * 1024 * 1024 + 1);
    const why = async (name: string): Promise<string> => {
      const error = await rejectionOf(readTreeManifest(at(name)));
      return error instanceof CommandError ? error.message : String(error);
    };

    expect(await readTreeManifest(at("good.json"))).toEqual(valid() as unknown as TreeManifest);
    expect(await why("bad.json")).toBe("The previous backup's manifest is not JSON");
    expect(await why("other.json")).toBe("The previous backup's manifest is not a Shore backup manifest");
    expect(await why("limit.json")).toBe("The previous backup's manifest is not JSON");
    expect(await why("over.json")).toBe("The previous backup's manifest is too large");
  });
});
