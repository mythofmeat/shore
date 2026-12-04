import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Header } from "tar";

import { baseManifest, blockHash, commitUpdate, openBackup, parseManifest, PENDING, prepareFolder, writeRestoreArchive, type Backup } from "../src/cli/backups.ts";
import { readAt, tarEntries } from "../src/cli/tar_reader.ts";
import { required } from "../src/util/required.ts";
import { outcomeOf } from "./support/outcome.ts";
import { bytes, tar, type Member } from "./support/tar.ts";
import { testRunRoot } from "./support/tmp.ts";

type Json = Record<string, unknown>;
type Content = string | Uint8Array;
type Files = readonly (readonly [string, Content])[];

const DAY = "2026-10-21T00:00:00Z";
const DAY_SECONDS = 1_792_540_800;
const SOUL = "You are ada.\n";

function record(key: string, value: string): string {
  const rest = Buffer.byteLength(` ${key}=${value}\n`);
  let length = rest + 1;
  while (String(length).length + rest !== length) length = String(length).length + rest;
  return `${String(length)} ${key}=${value}\n`;
}

function scratch(): string {
  return mkdtempSync(join(testRunRoot(), "backups-"));
}

function written(folder: string, archive: Uint8Array): string {
  const path = join(folder, `.shore-download-${randomUUID()}`);
  writeFileSync(path, archive);
  return path;
}

function unpacked(path: string): [string, string, string][] {
  const fd = openSync(path, "r");
  try {
    return [...tarEntries(fd)].map((entry) => [entry.name, entry.type, Buffer.from(readAt(fd, entry.offset, entry.size)).toString()]);
  } finally {
    closeSync(fd);
  }
}

function failure(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("it went through");
}

function file(path: string, mode: number, content: string, mtime: string): Json {
  return { path, kind: "file", mode, size: bytes(content).length, mtime };
}

function blocks(db: Uint8Array): string[] {
  const hashes: string[] = [];
  for (let at = 0; at < db.length; at += 4096) hashes.push(blockHash(db.subarray(at, at + 4096)));
  return hashes;
}

function manifest(entries: readonly Json[], db: Uint8Array): Json {
  return {
    format: "shore-backup", version: 2, created_at: DAY, characters: ["ada"], source: { data: "/srv/data", cache: "/srv/cache" },
    entries, database: { bytes: db.length, block_bytes: 4096, blocks: blocks(db) },
  };
}

function delta(folder: string, files: Files, listed: Json): string {
  return written(folder, tar([...files.map(([name, content]) => ({ name, content })), { name: "manifest.json", content: JSON.stringify(listed) }]));
}

const ADA = { path: "workspace/ada", kind: "directory", mode: 0o755 };

function firstEntries(): Json[] {
  return [
    ADA,
    file("workspace/ada/SOUL.md", 0o644, SOUL, "1700000000000000000"),
    file("workspace/ada/notes.md", 0o600, "one\n", "1700000000000000001"),
    file("workspace/ada/gone.md", 0o644, "bye\n", "1700000000000000002"),
    { path: "workspace/ada/soul", kind: "symlink", target: "SOUL.md" },
  ];
}

const FIRST: Files = [["workspace/ada/SOUL.md", SOUL], ["workspace/ada/notes.md", "one\n"], ["workspace/ada/gone.md", "bye\n"]];

function first(folder: string, db: Uint8Array): void {
  mkdirSync(folder, { recursive: true });
  commitUpdate(folder, delta(folder, [...FIRST, ["data/shore.db", db]], manifest(firstEntries(), db)));
}

function database(length: number, fill: number): Uint8Array {
  return Uint8Array.from({ length }, (_, at) => ((at % 251) + fill) % 256);
}

function laterEntries(): Json[] {
  return [
    ADA,
    file("workspace/ada/SOUL.md", 0o644, SOUL, "1700000000000000000"),
    file("workspace/ada/notes.md", 0o600, "two\n", "1700000000000000005"),
    file("workspace/ada/new.md", 0o644, "hello\n", "1700000001000000006"),
    { path: "workspace/ada/soul", kind: "symlink", target: "notes.md" },
  ];
}

const LATER: Files = [["workspace/ada/notes.md", "two\n"], ["workspace/ada/new.md", "hello\n"]];

function base(backup: Backup | undefined): Json {
  return JSON.parse(Buffer.from(baseManifest(required(backup))).toString()) as Json;
}

function stamp(path: string, seconds: number): void {
  utimesSync(path, seconds, seconds);
}

function onDisk(path: string): Uint8Array {
  return new Uint8Array(readFileSync(path));
}

function backupFolder(): { dir: string; folder: string } {
  const dir = scratch();
  return { dir, folder: join(dir, "shore-backup") };
}

function leftovers(folder: string): string[] {
  return readdirSync(folder).filter((name) => name.startsWith("."));
}

function text(path: string): string {
  return readFileSync(path, "utf8");
}

describe("the tar reader", () => {
  test("lists each entry's name, type and bytes, taking a long name from the extended header before it", () => {
    const dir = scratch();
    const long = `workspace/ada/${"é".repeat(60)}.md`;
    const path = written(dir, tar([
      { name: "a.md", content: "a".repeat(513) },
      { name: "PaxHeader/x", type: "ExtendedHeader", content: record("mtime", "1") + record("path", long) },
      { name: "short-name", content: "beta" },
      { name: "workspace/ada/", type: "Directory" },
      { name: "PaxHeader/y", type: "ExtendedHeader", content: record("mtime", "2") },
      { name: "link", type: "SymbolicLink", linkpath: "a.md" },
      { name: "old", type: "OldFile", content: "gamma" },
    ]));
    expect(unpacked(path)).toEqual([
      ["a.md", "0", "a".repeat(513)],
      [long, "0", "beta"],
      ["workspace/ada/", "5", ""],
      ["link", "2", ""],
      ["old", "0", "gamma"],
    ]);
  });

  test("an archive may end without its closing blocks", () => {
    expect(unpacked(written(scratch(), tar([{ name: "a.md", content: "alpha" }], false)))).toEqual([["a.md", "0", "alpha"]]);
  });

  test("a damaged header or an archive cut short is refused", () => {
    const dir = scratch();
    const archive = tar([{ name: "a.md", content: "alpha" }]);
    const flipped = archive.slice();
    flipped[0] = 0x62;
    expect(failure(() => unpacked(written(dir, flipped)))).toBe("the archive has a damaged header");
    const sizeless = archive.slice();
    sizeless.set(bytes("zzzzzzzzzzz\0"), 124);
    sizeless.fill(32, 148, 156);
    sizeless.set(bytes(`${sizeless.subarray(0, 512).reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `), 148);
    expect(failure(() => unpacked(written(dir, sizeless)))).toBe("the archive has a damaged header");
    expect(failure(() => unpacked(written(dir, archive.subarray(0, 300))))).toBe("the archive has a damaged header");
    const extended = tar([{ name: "PaxHeader/x", type: "ExtendedHeader", content: record("path", "workspace/a.md") }, { name: "x", content: "x" }]);
    expect(failure(() => unpacked(written(dir, extended.subarray(0, 520))))).toBe("the archive ends before its last entry does");
  });
});

describe("a backup folder", () => {
  test("a database block is named by the first half of its SHA-256", () => {
    expect(blockHash(bytes("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223");
  });

  test("backing up into the same folder again updates its one copy in place", async () => {
    const { dir, folder } = backupFolder();
    expect(prepareFolder(folder, false)).toBeUndefined();
    const before = database(10240, 0);
    first(folder, before);
    const notes = join(folder, "workspace/ada/notes.md");
    const db = join(folder, "data/shore.db");
    expect(text(notes)).toBe("one\n");
    expect(statSync(notes).mode & 0o777).toBe(0o600);
    expect(statSync(join(folder, "workspace/ada")).mode & 0o777).toBe(0o755);
    expect(onDisk(db)).toEqual(before);
    expect(statSync(db).mtimeMs).toBe(DAY_SECONDS * 1000);
    expect(statSync(db).mode & 0o777).toBe(0o600);
    writeFileSync(join(folder, "workspace/ada/mine.txt"), "kept\n");

    expect(base(prepareFolder(folder, false))["database"]).toEqual(manifest([], before)["database"]);

    const after = new Uint8Array(Buffer.concat([before.subarray(0, 8192), database(3808, 9)]));
    after[5000] = 0xff;
    commitUpdate(folder, delta(folder, [...LATER, ["shore.db.blocks/4096", after.subarray(4096, 8192)], ["shore.db.blocks/8192", after.subarray(8192)]], manifest(laterEntries(), after)));
    const fresh = join(folder, "workspace/ada/new.md");
    expect(text(notes)).toBe("two\n");
    expect(text(fresh)).toBe("hello\n");
    expect(statSync(fresh).mode & 0o777).toBe(0o644);
    expect(statSync(fresh).mtimeMs).toBe(1_700_000_001_000);
    expect(statSync(join(folder, "workspace/ada/SOUL.md")).mtimeMs).toBe(1_700_000_000_000);
    expect(existsSync(join(folder, "workspace/ada/gone.md"))).toBe(false);
    expect(onDisk(db)).toEqual(after);
    expect(readlinkSync(join(folder, "workspace/ada/soul"))).toBe("notes.md");
    expect(text(join(folder, "workspace/ada/mine.txt"))).toBe("kept\n");
    expect(JSON.parse(text(join(folder, "manifest.json")))).toEqual(manifest(laterEntries(), after));
    expect(leftovers(folder)).toEqual([]);

    const restore = join(dir, "restore.tar");
    await writeRestoreArchive(required(openBackup(folder)), restore);
    const fd = openSync(restore, "r");
    try {
      const packed = [...tarEntries(fd)];
      expect(packed.map(({ name, type }) => [name, type])).toEqual([
        ["workspace/ada/", "5"], ["workspace/ada/SOUL.md", "0"], ["workspace/ada/notes.md", "0"], ["workspace/ada/new.md", "0"],
        ["workspace/ada/soul", "2"], ["data/shore.db", "0"], ["manifest.json", "0"],
      ]);
      const entry = (name: string): { header: Header; content: Uint8Array } => {
        const found = required(packed.find((each) => each.name === name));
        return { header: new Header(Buffer.from(readAt(fd, found.offset - 512, 512))), content: readAt(fd, found.offset, found.size) };
      };
      expect(entry("data/shore.db").content).toEqual(after);
      expect(entry("data/shore.db").header.mtime).toEqual(new Date(DAY_SECONDS * 1000));
      expect(entry("workspace/ada/").header.mode).toBe(0o755);
      expect(entry("workspace/ada/new.md").header.mode).toBe(0o644);
      expect(entry("workspace/ada/new.md").header.mtime).toEqual(new Date(1_700_000_001_000));
      expect(entry("workspace/ada/soul").header.linkpath).toBe("notes.md");
      expect(entry("manifest.json").header.mode).toBe(0o600);
      expect(entry("manifest.json").header.mtime).toEqual(new Date(DAY));
      expect(Buffer.from(entry("manifest.json").content).toString()).toBe(text(join(folder, "manifest.json")));
    } finally {
      closeSync(fd);
    }
  });

  test("an update interrupted after it arrived is finished by the next backup", () => {
    const { folder } = backupFolder();
    first(folder, database(10240, 0));
    const after = database(10240, 3);
    renameSync(delta(folder, [...LATER, ["data/shore.db", after]], manifest(laterEntries(), after)), join(folder, PENDING));
    expect<unknown>(prepareFolder(folder, false)?.manifest).toEqual(manifest(laterEntries(), after));
    expect(onDisk(join(folder, "data/shore.db"))).toEqual(after);
    expect(existsSync(join(folder, "workspace/ada/gone.md"))).toBe(false);
    expect(existsSync(join(folder, PENDING))).toBe(false);
  });

  test("a folder holding only an update that never finished is still a backup", () => {
    const { folder } = backupFolder();
    mkdirSync(folder);
    const db = database(100, 0);
    renameSync(delta(folder, [...FIRST, ["data/shore.db", db]], manifest(firstEntries(), db)), join(folder, PENDING));
    expect<unknown>(prepareFolder(folder, false)?.manifest.entries).toEqual(firstEntries());
  });

  test("--full starts the folder over and drops an unfinished update", () => {
    const { folder } = backupFolder();
    first(folder, database(10240, 0));
    renameSync(delta(folder, LATER, manifest(laterEntries(), database(10240, 0))), join(folder, PENDING));
    expect(prepareFolder(folder, true)).toBeUndefined();
    expect(existsSync(join(folder, PENDING))).toBe(false);
    expect(text(join(folder, "workspace/ada/notes.md"))).toBe("one\n");
  });

  test("a damaged or unsafe update is refused before the folder changes", () => {
    const { dir, folder } = backupFolder();
    const before = database(10240, 0);
    first(folder, before);
    expect(failure(() => commitUpdate(folder, delta(folder, [["shore.db.blocks/4096", new Uint8Array(4096)]], manifest(laterEntries(), database(10240, 3)))))).toBe("database block 1 arrived damaged");
    for (const name of ["../escape.md", "workspace/../../escape.md", "elsewhere/escape.md"]) {
      expect(failure(() => commitUpdate(folder, delta(folder, [[name, "x"]], manifest(laterEntries(), before))))).toBe(`the backup names an unsafe path: ${name}`);
      expect(existsSync(join(dir, "escape.md"))).toBe(false);
    }
    expect(onDisk(join(folder, "data/shore.db"))).toEqual(before);
    expect(text(join(folder, "workspace/ada/notes.md"))).toBe("one\n");
    expect(leftovers(folder)).toEqual([]);
  });

  test("a database changed in the folder is described as it now is", () => {
    const { folder } = backupFolder();
    const before = database(10240, 0);
    first(folder, before);
    const touched = before.slice();
    touched[10] = (touched[10] ?? 0) + 1;
    writeFileSync(join(folder, "data/shore.db"), touched);
    expect(base(prepareFolder(folder, false))["database"]).toEqual(manifest([], touched)["database"]);
    const whole = database(8192, 3);
    writeFileSync(join(folder, "data/shore.db"), whole);
    expect(base(prepareFolder(folder, false))["database"]).toEqual(manifest([], whole)["database"]);
  });

  test("a database with the backup's own size and time is taken as unchanged without reading it", () => {
    const { folder } = backupFolder();
    const before = database(10240, 0);
    first(folder, before);
    const path = join(folder, "data/shore.db");
    const described = (): unknown => base(prepareFolder(folder, false))["database"];
    writeFileSync(path, database(10240, 7));
    stamp(path, DAY_SECONDS + 1);
    expect(described()).toEqual(manifest([], before)["database"]);
    stamp(path, DAY_SECONDS + 3);
    expect(described()).toEqual(manifest([], database(10240, 7))["database"]);
    writeFileSync(path, database(9000, 7));
    stamp(path, DAY_SECONDS);
    expect(described()).toEqual(manifest([], database(9000, 7))["database"]);
    unlinkSync(path);
    expect(described()).toEqual({ bytes: 0, block_bytes: 0, blocks: [] });
  });

  test("the base lists only files whose size and time still match, and every folder and link", () => {
    const { folder } = backupFolder();
    first(folder, database(10240, 0));
    const ada = join(folder, "workspace/ada");
    writeFileSync(join(ada, "notes.md"), "longer now\n");
    stamp(join(ada, "notes.md"), 1_700_000_000);
    stamp(join(ada, "SOUL.md"), 1_700_000_010);
    stamp(join(ada, "gone.md"), 1_700_000_001);
    const entries = base(prepareFolder(folder, false))["entries"] as Json[];
    expect(entries.map((entry) => entry["path"])).toEqual(["workspace/ada", "workspace/ada/gone.md", "workspace/ada/soul"]);
  });

  test("a file two seconds off its listed time still counts as unchanged, and three seconds off does not", () => {
    const { folder } = backupFolder();
    mkdirSync(folder);
    const db = database(100, 0);
    const names = ["a", "b", "c", "d", "e"];
    const files = names.map((name) => file(`workspace/${name}.md`, 0o644, name, "1700000000000000000"));
    commitUpdate(folder, delta(folder, [...names.map((name): [string, string] => [`workspace/${name}.md`, name]), ["data/shore.db", db]], { ...manifest(files, db), secrets_left_out: true }));
    stamp(join(folder, "workspace/a.md"), 1_700_000_002);
    stamp(join(folder, "workspace/b.md"), 1_699_999_998);
    stamp(join(folder, "workspace/c.md"), 1_700_000_003);
    stamp(join(folder, "workspace/d.md"), 1_699_999_997);
    rmSync(join(folder, "workspace/e.md"));
    mkdirSync(join(folder, "workspace/e.md"));
    expect(base(prepareFolder(folder, false))).toEqual(manifest(files.slice(0, 2), db));
  });

  test("a manifest of another format or version, or naming an unsafe path, is refused", () => {
    const good = manifest([file("workspace/ada/a.md", 0o644, "a", "1")], bytes("db"));
    const refusal = (listed: unknown): string => failure(() => parseManifest(bytes(typeof listed === "string" ? listed : JSON.stringify(listed))));
    expect<unknown>(parseManifest(bytes(JSON.stringify(good))).entries).toEqual(good["entries"]);
    expect(refusal({ ...good, format: "tarball" })).toBe("this is a tarball version 2 manifest; this shore reads shore-backup version 2");
    expect(refusal({ ...good, version: 1 })).toBe("this is a shore-backup version 1 manifest; this shore reads shore-backup version 2");
    for (const path of ["etc/passwd", "workspace/a\0b", "workspace/../escape", "/workspace/a"]) {
      expect(refusal(manifest([file(path, 0o644, "a", "1")], bytes("db")))).toBe(`the backup names an unsafe path: ${path}`);
    }
    expect(refusal({ ...good, database: { bytes: 2, block_bytes: 0, blocks: [] } })).toBe("the manifest's database has no block size");
    expect(refusal({ ...good, created_at: "yesterday" })).toBe("the manifest's time cannot be read: yesterday");
    expect(refusal([good])).toBe("not a Shore backup manifest: it is not a JSON object");
    expect(refusal({ ...good, entries: "none" })).toBe("not a Shore backup manifest: Malformed Shore backup manifest");
    expect(refusal("{")).toStartWith("not a Shore backup manifest: ");
  });

  test("database bytes that do not match the manifest are refused", () => {
    const { folder } = backupFolder();
    const before = database(10240, 0);
    first(folder, before);
    const refused = (files: Files, listed = manifest(laterEntries(), before)): string => failure(() => commitUpdate(folder, delta(folder, files, listed)));
    const block = before.subarray(0, 4096);
    expect(refused([["shore.db.blocks/100", block]])).toBe("the backup sent a database block at 100 it does not list");
    expect(refused([["shore.db.blocks/12288", block]])).toBe("the backup sent a database block at 12288 it does not list");
    expect(refused([["data/shore.db", database(10240, 1)]])).toBe("the database arrived damaged");
    expect(refused([["shore.db.blocks/8192", block]])).toBe("database block 2 arrived damaged");
    const listing = (bytesListed: number, count: number): Json => ({ ...manifest(laterEntries(), before), database: { bytes: bytesListed, block_bytes: 4096, blocks: blocks(database(4096 * count, 0)) } });
    expect(refused([["shore.db.blocks/12288", block]], listing(10240, 4))).toBe("the manifest's database size does not match its blocks");
    expect(refused([["shore.db.blocks/4096", block]], listing(10240, 2))).toBe("the manifest's database size does not match its blocks");
    expect(onDisk(join(folder, "data/shore.db"))).toEqual(before);
  });

  test("the database's last block may be one byte or a whole block, and the file shrinks to fit", () => {
    const { folder } = backupFolder();
    first(folder, database(10240, 0));
    const shorter = database(8193, 0);
    commitUpdate(folder, delta(folder, [...LATER, ["shore.db.blocks/8192", shorter.subarray(8192)]], manifest(laterEntries(), shorter)));
    expect(onDisk(join(folder, "data/shore.db"))).toEqual(shorter);
    const whole = database(8192, 5);
    commitUpdate(folder, delta(folder, [["shore.db.blocks/0", whole.subarray(0, 4096)], ["shore.db.blocks/4096", whole.subarray(4096)]], manifest(laterEntries(), whole)));
    expect(onDisk(join(folder, "data/shore.db"))).toEqual(whole);
    const sentWhole = database(8192, 7);
    commitUpdate(folder, delta(folder, [["data/shore.db", sentWhole]], manifest(laterEntries(), sentWhole)));
    expect(onDisk(join(folder, "data/shore.db"))).toEqual(sentWhole);
  });

  test("a folder lacking its database, or holding one of the wrong size, needs a full export", () => {
    const { folder } = backupFolder();
    const before = database(10240, 0);
    first(folder, before);
    const db = join(folder, "data/shore.db");
    writeFileSync(db, "short");
    expect(failure(() => commitUpdate(folder, delta(folder, LATER, manifest(laterEntries(), before))))).toBe("data/shore.db in the backup folder is the wrong size; run the export again with --full");
    rmSync(join(folder, PENDING));
    unlinkSync(db);
    expect(failure(() => commitUpdate(folder, delta(folder, [["shore.db.blocks/0", before.subarray(0, 4096)]], manifest(firstEntries(), before))))).toBe("the backup folder lost data/shore.db; run the export again with --full");
  });

  test("folders and links in an update are passed over and made from the manifest instead", () => {
    const { folder } = backupFolder();
    const before = database(10240, 0);
    first(folder, before);
    commitUpdate(folder, written(folder, tar([
      { name: "workspace/ada/", type: "Directory" },
      { name: "workspace/ada/soul", type: "SymbolicLink", linkpath: "SOUL.md" },
      { name: "workspace/ada/notes.md", content: "two\n", type: "OldFile" },
      { name: "workspace/ada/new.md", content: "hello\n", type: "ContiguousFile" },
      { name: "manifest.json", content: JSON.stringify(manifest(laterEntries(), before)) },
    ])));
    expect(readlinkSync(join(folder, "workspace/ada/soul"))).toBe("notes.md");
    expect(text(join(folder, "workspace/ada/notes.md"))).toBe("two\n");
    expect(text(join(folder, "workspace/ada/new.md"))).toBe("hello\n");
  });

  test("an update holding anything but files, folders and links, or a part it cannot place, is refused", () => {
    const { folder } = backupFolder();
    const before = database(10240, 0);
    first(folder, before);
    const listed = { name: "manifest.json", content: JSON.stringify(manifest(laterEntries(), before)) };
    const refused = (members: readonly Member[]): string => failure(() => commitUpdate(folder, written(folder, tar(members))));
    expect(refused([{ name: "workspace/ada/hard", type: "Link", linkpath: "workspace/ada/SOUL.md" }, listed])).toBe("the backup holds something other than files, folders and links");
    expect(refused([{ name: "shore.db.blocks/first", content: "x" }, listed])).toBe("the backup names a database block it cannot place: shore.db.blocks/first");
    expect(refused([{ name: "workspace/ada/notes.md", content: "two, longer\n" }, listed])).toBe("the backup sent workspace/ada/notes.md, which its manifest does not list at that size");
    expect(refused([{ name: "workspace/ada/extra.md", content: "x" }, listed])).toBe("the backup sent workspace/ada/extra.md, which its manifest does not list at that size");
    expect(refused([{ name: "workspace/ada/notes.md", content: "two\n" }])).toBe("the backup has no manifest.json");
    expect(leftovers(folder)).toEqual([]);
    expect(text(join(folder, "workspace/ada/notes.md"))).toBe("one\n");
  });

  test("an update whose last file is cut short leaves no half-written copy", () => {
    const { folder } = backupFolder();
    const before = database(10240, 0);
    first(folder, before);
    const archive = tar([{ name: "manifest.json", content: JSON.stringify(manifest(laterEntries(), before)) }, { name: "workspace/ada/new.md", content: "hello\n" }], false);
    expect(failure(() => commitUpdate(folder, written(folder, archive.subarray(0, archive.length - 510))))).toBe("the archive ends before its last entry does");
    expect(readdirSync(join(folder, "workspace/ada")).filter((name) => name.startsWith("."))).toEqual([]);
  });

  test("a kept file that no longer matches the manifest stops the update", () => {
    const attempt = (spoil: (path: string) => void): string => {
      const { folder } = backupFolder();
      const before = database(10240, 0);
      first(folder, before);
      spoil(join(folder, "workspace/ada/SOUL.md"));
      return failure(() => commitUpdate(folder, delta(folder, LATER, manifest(laterEntries(), before))));
    };
    const changed = "workspace/ada/SOUL.md in the backup folder is not what the backup says; run the export again with --full";
    expect(attempt((path) => writeFileSync(path, "changed"))).toBe(changed);
    expect(attempt((path) => {
      unlinkSync(path);
      symlinkSync("a".repeat(SOUL.length), path);
    })).toBe(changed);
    expect(attempt((path) => unlinkSync(path))).toBe("the backup folder lost workspace/ada/SOUL.md; run the export again with --full");
  });

  test("whatever stands where the backup puts a folder, file or link is replaced", () => {
    const { folder } = backupFolder();
    const before = database(10240, 0);
    first(folder, before);
    writeFileSync(join(folder, "workspace/bo"), "a file in the way");
    unlinkSync(join(folder, "workspace/ada/soul"));
    writeFileSync(join(folder, "workspace/ada/soul"), "a file in the way");
    mkdirSync(join(folder, "workspace/ada/muse/deep"), { recursive: true });
    mkdirSync(join(folder, "workspace/ada/new.md/deep"), { recursive: true });
    const entries = [
      ...laterEntries(),
      file("workspace/bo/a.md", 0o644, "bo\n", "1700000000000000007"),
      { path: "workspace/ada/muse", kind: "symlink", target: "SOUL.md" },
      { path: "workspace/ada/private", kind: "directory", mode: 0o700 },
      { path: "workspace/cy/link", kind: "symlink", target: "../ada" },
    ];
    commitUpdate(folder, delta(folder, [...LATER, ["workspace/bo/a.md", "bo\n"]], manifest(entries, before)));
    expect(text(join(folder, "workspace/bo/a.md"))).toBe("bo\n");
    expect(text(join(folder, "workspace/ada/new.md"))).toBe("hello\n");
    expect(readlinkSync(join(folder, "workspace/ada/soul"))).toBe("notes.md");
    expect(readlinkSync(join(folder, "workspace/ada/muse"))).toBe("SOUL.md");
    expect(readlinkSync(join(folder, "workspace/cy/link"))).toBe("../ada");
    expect(statSync(join(folder, "workspace/ada/private")).mode & 0o777).toBe(0o700);
  });

  test("what the daemon no longer has leaves the folder, unless the folder's owner put something there", () => {
    const { folder } = backupFolder();
    mkdirSync(folder);
    const db = database(100, 0);
    const old = [
      { path: "workspace/old", kind: "directory", mode: 0o755 },
      file("workspace/old/a.md", 0o644, "a", "1700000000000000000"),
      { path: "workspace/busy", kind: "directory", mode: 0o755 },
      { path: "workspace/swapped", kind: "directory", mode: 0o755 },
      file("workspace/turned.md", 0o644, "t", "1700000000000000000"),
      { path: "workspace/link", kind: "symlink", target: "old" },
      { path: "workspace/still", kind: "symlink", target: "busy" },
    ];
    commitUpdate(folder, delta(folder, [["workspace/old/a.md", "a"], ["workspace/turned.md", "t"], ["data/shore.db", db]], manifest(old, db)));
    writeFileSync(join(folder, "workspace/busy/mine.txt"), "mine");
    rmdirSync(join(folder, "workspace/swapped"));
    writeFileSync(join(folder, "workspace/swapped"), "a file now");
    unlinkSync(join(folder, "workspace/turned.md"));
    mkdirSync(join(folder, "workspace/turned.md"));
    lutimesSync(join(folder, "workspace/still"), 1000, 1000);
    commitUpdate(folder, delta(folder, [], manifest([{ path: "workspace/still", kind: "symlink", target: "busy" }], db)));
    expect(readdirSync(join(folder, "workspace")).sort()).toEqual(["busy", "still", "swapped", "turned.md"]);
    expect(lstatSync(join(folder, "workspace/still")).mtimeMs).toBe(1_000_000);
    expect(text(join(folder, "workspace/busy/mine.txt"))).toBe("mine");
  });

  test("a folder holding other things is not used as a backup", () => {
    const dir = scratch();
    writeFileSync(join(dir, "photo.jpg"), "not a backup");
    const refusal = `${dir} holds other files and no Shore backup; choose a new or empty folder`;
    expect(failure(() => prepareFolder(dir, false))).toBe(refusal);
    expect(failure(() => prepareFolder(dir, true))).toBe(refusal);
    mkdirSync(join(dir, "empty"));
    expect(prepareFolder(join(dir, "empty"), false)).toBeUndefined();
  });

  test("a restore is not packed from a folder whose database is not what its manifest says", async () => {
    const { dir, folder } = backupFolder();
    first(folder, database(10240, 0));
    writeFileSync(join(folder, "data/shore.db"), "short");
    expect(await outcomeOf(writeRestoreArchive(required(openBackup(folder)), join(dir, "restore.tar")))).toThrow("data/shore.db in the backup folder is not what the backup says");
    expect(readdirSync(dir)).toEqual(["shore-backup"]);
  });
});
