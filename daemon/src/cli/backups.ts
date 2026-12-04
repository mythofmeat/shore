import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, fsyncSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, renameSync, rmdirSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeSync, type BigIntStats, type Stats } from "node:fs";
import { dirname, join, relative } from "node:path";

import { treeManifest, type TreeManifest } from "../commands/backup.ts";
import { TarWriter } from "../storage/tar_writer.ts";
import type { IndexedEntry } from "../tools/tree_index.ts";
import { field, isRecord } from "./fields.ts";
import { readAt, tarEntries, type TarEntry } from "./tar_reader.ts";

const FORMAT = "shore-backup";
const VERSION = 2;
const MANIFEST = "manifest.json";
const DATABASE = "data/shore.db";
const BLOCKS = "shore.db.blocks";
export const PENDING = ".shore-update.tar";
const TOP_LEVEL = ["config", "data", "workspace", "cache"];
const SLACK_NS = 2_000_000_000n;

export type Manifest = TreeManifest;

export interface Backup {
  readonly root: string;
  readonly manifest: Manifest;
  readonly manifestBytes: Uint8Array;
}

type Part = { readonly kind: "manifest" | "database" } | { readonly kind: "block"; readonly offset: number } | { readonly kind: "file"; readonly path: string };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function lstat(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

function lstatNs(path: string): BigIntStats | undefined {
  try {
    return lstatSync(path, { bigint: true });
  } catch {
    return undefined;
  }
}

function isFile(path: string): boolean {
  return lstat(path)?.isFile() === true;
}

function isDirectory(path: string): boolean {
  return lstat(path)?.isDirectory() === true;
}

function syncFolder(path: string): void {
  withFile(path, fsyncSync);
}

export function parseManifest(bytes: Uint8Array): Manifest {
  let value: unknown;
  let manifest: Manifest | undefined;
  try {
    value = JSON.parse(Buffer.from(bytes).toString("utf8"));
    if (!isRecord(value)) throw new Error("it is not a JSON object");
    manifest = treeManifest(value);
  } catch (error) {
    throw new Error(`not a Shore backup manifest: ${message(error)}`, { cause: error });
  }
  if (manifest === undefined) throw new Error(`this is a ${String(field(value, "format"))} version ${String(field(value, "version"))} manifest; this shore reads ${FORMAT} version ${String(VERSION)}`);
  for (const entry of manifest.entries) treePath("", entry.path);
  if (Number.isNaN(Date.parse(manifest.created_at))) throw new Error(`the manifest's time cannot be read: ${manifest.created_at}`);
  if (manifest.database.block_bytes === 0) throw new Error("the manifest's database has no block size");
  return manifest;
}

export function treePath(root: string, path: string): string {
  const [top = "", ...rest] = path.split("/");
  if (!TOP_LEVEL.includes(top) || path.includes("\0") || rest.includes("..")) throw new Error(`the backup names an unsafe path: ${path}`);
  return join(root, path);
}

export function blockHash(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 32);
}

function blockLength(database: Manifest["database"], index: number): number {
  const last = database.blocks.length - 1;
  if (index < last) return database.block_bytes;
  const bytes = database.bytes - database.block_bytes * last;
  if (bytes < 1 || bytes > database.block_bytes) throw new Error("the manifest's database size does not match its blocks");
  return bytes;
}

function blockIndex(database: Manifest["database"], offset: number): number {
  const index = Math.floor(offset / database.block_bytes);
  if (offset % database.block_bytes !== 0 || index >= database.blocks.length) throw new Error(`the backup sent a database block at ${String(offset)} it does not list`);
  return index;
}

function hashesOf(fd: number, start: number, length: number, blockBytes: number): string[] {
  const hashes: string[] = [];
  for (let at = 0; at < length; at += blockBytes) hashes.push(blockHash(readAt(fd, start + at, Math.min(blockBytes, length - at))));
  return hashes;
}

function sameTime(actual: bigint, expected: bigint): boolean {
  const gap = actual - expected;
  return gap <= SLACK_NS && gap >= -SLACK_NS;
}

function matchesLocal(root: string, entry: IndexedEntry): boolean {
  if (entry.kind !== "file") return true;
  const info = lstatNs(treePath(root, entry.path));
  return info?.isFile() === true && info.size === BigInt(entry.size) && sameTime(info.mtimeNs, BigInt(entry.mtime));
}

function stampNs(manifest: Manifest): bigint {
  return BigInt(Date.parse(manifest.created_at)) * 1_000_000n;
}

function databaseUnchanged(path: string, manifest: Manifest): boolean {
  const info = lstatNs(path);
  return info?.isFile() === true && info.size === BigInt(manifest.database.bytes) && sameTime(info.mtimeNs, stampNs(manifest));
}

function localDatabase(root: string, manifest: Manifest): Manifest["database"] {
  const path = join(root, DATABASE);
  if (!isFile(path)) return { bytes: 0, block_bytes: 0, blocks: [] };
  if (databaseUnchanged(path, manifest)) return manifest.database;
  const bytes = lstatSync(path).size;
  return { bytes, block_bytes: manifest.database.block_bytes, blocks: withFile(path, (fd) => hashesOf(fd, 0, bytes, manifest.database.block_bytes)) };
}

export function baseManifest(backup: Backup): Uint8Array {
  const { manifest, root } = backup;
  const base = {
    format: manifest.format,
    version: manifest.version,
    created_at: manifest.created_at,
    characters: manifest.characters,
    source: { data: manifest.source.data, cache: manifest.source.cache },
    entries: manifest.entries.filter((entry) => matchesLocal(root, entry)),
    database: localDatabase(root, manifest),
  };
  return Buffer.from(JSON.stringify(base));
}

export function isBackup(path: string): boolean {
  return isFile(join(path, MANIFEST)) || isFile(join(path, PENDING));
}

export function openBackup(root: string): Backup | undefined {
  if (isFile(join(root, PENDING))) applyPending(root);
  const path = join(root, MANIFEST);
  if (!isFile(path)) return undefined;
  const manifestBytes = readFileSync(path);
  return { root, manifest: parseManifest(manifestBytes), manifestBytes };
}

export function prepareFolder(root: string, full: boolean): Backup | undefined {
  mkdirSync(root, { recursive: true });
  if (!isBackup(root) && readdirSync(root).length > 0) throw new Error(`${root} holds other files and no Shore backup; choose a new or empty folder`);
  if (!full) return openBackup(root);
  rmSync(join(root, PENDING), { force: true });
  return undefined;
}

function partOf(name: string): Part {
  if (name === MANIFEST) return { kind: "manifest" };
  if (name === DATABASE) return { kind: "database" };
  if (name.startsWith(`${BLOCKS}/`)) {
    const offset = name.slice(BLOCKS.length + 1);
    if (!/^\d+$/.test(offset)) throw new Error(`the backup names a database block it cannot place: ${name}`);
    return { kind: "block", offset: Number(offset) };
  }
  treePath("", name);
  return { kind: "file", path: name };
}

function* parts(fd: number): Generator<{ readonly entry: TarEntry; readonly part: Part }> {
  for (const entry of tarEntries(fd)) {
    if (entry.type === "5" || entry.type === "2") continue;
    if (entry.type !== "0" && entry.type !== "7") throw new Error("the backup holds something other than files, folders and links");
    yield { entry, part: partOf(entry.name) };
  }
}

function withFile<T>(path: string, use: (fd: number) => T): T {
  const fd = openSync(path, "r");
  try {
    return use(fd);
  } finally {
    closeSync(fd);
  }
}

function deltaManifest(path: string): { readonly manifest: Manifest; readonly bytes: Uint8Array } {
  return withFile(path, (fd) => {
    for (const entry of tarEntries(fd)) {
      if (entry.name !== MANIFEST) continue;
      const bytes = readAt(fd, entry.offset, entry.size);
      return { manifest: parseManifest(bytes), bytes };
    }
    throw new Error("the backup has no manifest.json");
  });
}

function verifyDelta(path: string, manifest: Manifest): void {
  const files = new Map(manifest.entries.flatMap((entry) => (entry.kind === "file" ? [[entry.path, entry.size] as const] : [])));
  const { database } = manifest;
  withFile(path, (fd) => {
    for (const { entry, part } of parts(fd)) {
      if (part.kind === "database") {
        const hashes = hashesOf(fd, entry.offset, entry.size, database.block_bytes);
        if (entry.size !== database.bytes || hashes.join() !== database.blocks.join()) throw new Error("the database arrived damaged");
      } else if (part.kind === "block") {
        const index = blockIndex(database, part.offset);
        if (entry.size !== blockLength(database, index) || database.blocks[index] !== blockHash(readAt(fd, entry.offset, entry.size))) throw new Error(`database block ${String(index)} arrived damaged`);
      } else if (part.kind === "file" && files.get(part.path) !== entry.size) {
        throw new Error(`the backup sent ${part.path}, which its manifest does not list at that size`);
      }
    }
  });
}

export function commitUpdate(root: string, delta: string): Manifest {
  try {
    verifyDelta(delta, deltaManifest(delta).manifest);
    renameSync(delta, join(root, PENDING));
  } catch (error) {
    rmSync(delta);
    throw error;
  }
  syncFolder(root);
  return applyPending(root);
}

function makeDirs(root: string, path: string): void {
  let current = root;
  for (const part of relative(root, path).split("/").filter((piece) => piece !== "")) {
    current = join(current, part);
    const info = lstat(current);
    if (info?.isDirectory() === true) continue;
    if (info !== undefined) unlinkSync(current);
    mkdirSync(current);
  }
}

function clear(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

function copyRange(from: number, entry: TarEntry, to: number, at: number, piece: number): void {
  for (let done = 0; done < entry.size;) {
    const chunk = readAt(from, entry.offset + done, Math.min(piece, entry.size - done));
    writeSync(to, chunk, 0, chunk.length, at + done);
    done += chunk.length;
  }
}

function place(root: string, write: (fd: number) => void, target: string): void {
  const parent = dirname(target);
  makeDirs(root, parent);
  const temporary = join(parent, `.shore-new-${randomUUID()}`);
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try {
      write(fd);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (isDirectory(target)) clear(target);
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary);
    throw error;
  }
}

function setTime(path: string, ns: bigint): void {
  const seconds = Number(ns) / 1e9;
  utimesSync(path, seconds, seconds);
}

function receive(root: string, pending: string, databasePath: string, manifest: Manifest): Set<string> {
  const received = new Set<string>();
  withFile(pending, (fd) => {
    let database: number | undefined;
    try {
      for (const { entry, part } of parts(fd)) {
        const copy = (to: number): void => copyRange(fd, entry, to, 0, manifest.database.block_bytes);
        if (part.kind === "database") place(root, copy, databasePath);
        else if (part.kind === "file") {
          place(root, copy, treePath(root, part.path));
          received.add(part.path);
        } else if (part.kind === "block") {
          if (database === undefined && !isFile(databasePath)) throw new Error("the backup folder lost data/shore.db; run the export again with --full");
          database ??= openSync(databasePath, "r+");
          copyRange(fd, entry, database, part.offset, manifest.database.block_bytes);
        }
      }
      if (database !== undefined) {
        ftruncateSync(database, manifest.database.bytes);
        fsyncSync(database);
      }
    } finally {
      if (database !== undefined) closeSync(database);
    }
  });
  return received;
}

function removeGone(root: string, previous: Manifest | undefined, manifest: Manifest): void {
  const listed = new Set(manifest.entries.map((entry) => entry.path));
  for (const entry of (previous?.entries ?? []).filter((old) => !listed.has(old.path)).reverse()) {
    const target = treePath(root, entry.path);
    const info = lstat(target);
    if (entry.kind === "directory") {
      if (info?.isDirectory() === true && readdirSync(target).length === 0) rmdirSync(target);
    } else if (info !== undefined && !info.isDirectory()) unlinkSync(target);
  }
}

function previousManifest(root: string): Manifest | undefined {
  try {
    return parseManifest(readFileSync(join(root, MANIFEST)));
  } catch {
    return undefined;
  }
}

function linkTarget(path: string): string | undefined {
  try {
    return readlinkSync(path);
  } catch {
    return undefined;
  }
}

function settle(root: string, manifest: Manifest, received: ReadonlySet<string>): void {
  const directories: [string, number][] = [];
  for (const entry of manifest.entries) {
    const target = treePath(root, entry.path);
    if (entry.kind === "directory") {
      makeDirs(root, target);
      directories.push([target, entry.mode]);
    } else if (entry.kind === "symlink") {
      makeDirs(root, dirname(target));
      if (linkTarget(target) !== entry.target) {
        clear(target);
        symlinkSync(entry.target, target);
      }
    } else {
      const info = lstat(target);
      if (info === undefined) throw new Error(`the backup folder lost ${entry.path}; run the export again with --full`);
      if (!info.isFile() || info.size !== entry.size) throw new Error(`${entry.path} in the backup folder is not what the backup says; run the export again with --full`);
      if (received.has(entry.path)) {
        setTime(target, BigInt(entry.mtime));
        chmodSync(target, entry.mode);
      }
    }
  }
  for (const [target, mode] of directories.reverse()) chmodSync(target, mode);
}

function applyPending(root: string): Manifest {
  const pending = join(root, PENDING);
  const { manifest, bytes } = deltaManifest(pending);
  const previous = previousManifest(root);
  const databasePath = treePath(root, DATABASE);
  const received = receive(root, pending, databasePath, manifest);
  if (lstatSync(databasePath).size !== manifest.database.bytes) throw new Error("data/shore.db in the backup folder is the wrong size; run the export again with --full");
  setTime(databasePath, stampNs(manifest));
  removeGone(root, previous, manifest);
  settle(root, manifest, received);
  place(root, (fd) => writeSync(fd, bytes), join(root, MANIFEST));
  unlinkSync(pending);
  syncFolder(root);
  return manifest;
}

export async function writeRestoreArchive(backup: Backup, out: string): Promise<void> {
  const { root, manifest } = backup;
  const writer = await TarWriter.create(out);
  try {
    for (const entry of manifest.entries) {
      const path = treePath(root, entry.path);
      if (entry.kind === "directory") await writer.directory(entry.path, lstatSync(path).mode);
      else if (entry.kind === "symlink") await writer.symlink(entry.path, entry.target);
      else {
        const info = lstatSync(path);
        await writer.add({ path: entry.path, size: info.size, mode: info.mode, mtime: info.mtime }, Bun.file(path).stream());
      }
    }
    const database = treePath(root, DATABASE);
    const info = lstatSync(database);
    if (info.size !== manifest.database.bytes) throw new Error("data/shore.db in the backup folder is not what the backup says");
    await writer.add({ path: DATABASE, size: info.size, mode: info.mode, mtime: info.mtime }, Bun.file(database).stream());
    await writer.add({ path: MANIFEST, size: backup.manifestBytes.length, mode: 0o600, mtime: new Date(manifest.created_at) }, [backup.manifestBytes]);
    await writer.close();
  } catch (error) {
    await writer.abort();
    rmSync(out);
    throw error;
  }
}
