import { expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { Parser } from "tar";

import { TarWriter } from "../src/storage/tar_writer.ts";
import { handlesUnder } from "./support/handles.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const MIB = 1024 * 1024;
const MTIME = new Date("2026-11-01T10:00:00.250Z");

interface Entry {
  type: string;
  mode: number | undefined;
  mtime: number | undefined;
  linkpath: string | undefined;
  data: string;
}

function freshDir(): string {
  const dir = testTmp(`tar-writer-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

async function entriesOf(bytes: Buffer): Promise<Map<string, Entry>> {
  const entries = new Map<string, Entry>();
  const pending: Promise<void>[] = [];
  const parser = new Parser({
    onReadEntry: (entry) => {
      pending.push(entry.concat().then((data) => {
        entries.set(entry.path, { type: entry.type, mode: entry.mode, mtime: entry.mtime?.getTime(), linkpath: entry.linkpath, data: Buffer.from(data).toString() });
      }));
    },
  });
  parser.end(bytes);
  await Promise.all(pending);
  return entries;
}

function sizeField(header: Buffer): number {
  return Number.parseInt(header.subarray(124, 136).toString("ascii"), 8);
}

async function filled(dir: string, size: number): Promise<{ writer: TarWriter; file: string }> {
  const file = join(dir, "archive.tar");
  const writer = await TarWriter.create(file);
  await writer.add({ path: "first", size, mode: 0o644, mtime: MTIME }, [new Uint8Array(size)]);
  return { writer, file };
}

test("folders, files and links read back with their paths, kinds, modes, times and contents, in a file only its owner can read", async () => {
  const dir = freshDir();
  const file = join(dir, "archive.tar");
  const writer = await TarWriter.create(file);
  await writer.directory("notes", 0o40755);
  await writer.add({ path: "notes/today.md", size: 5, mode: 0o100640, mtime: MTIME }, [Buffer.from("he"), Buffer.from("llo")]);
  await writer.symlink("notes/latest", "today.md");
  const written = await writer.close();

  expect(written).toBe(statSync(file).size);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(Object.fromEntries(await entriesOf(readFileSync(file)))).toEqual({
    "notes/": { type: "Directory", mode: 0o755, mtime: undefined, linkpath: undefined, data: "" },
    "notes/today.md": { type: "File", mode: 0o640, mtime: Date.parse("2026-11-01T10:00:00Z"), linkpath: undefined, data: "hello" },
    "notes/latest": { type: "SymbolicLink", mode: 0o777, mtime: undefined, linkpath: "today.md", data: "" },
  });
});

test("long paths, long link targets and times to the millisecond survive in extended headers", async () => {
  const dir = freshDir();
  const file = join(dir, "archive.tar");
  const long = "n".repeat(120);
  const writer = await TarWriter.create(file);
  await writer.directory(long, 0o755);
  await writer.add({ path: `${long}/${long}.md`, size: 2, mode: 0o644, mtime: MTIME }, [Buffer.from("hi")]);
  await writer.symlink(`${long}/link`, `${long}/${long}.md`);
  await writer.close();

  const entries = await entriesOf(readFileSync(file));
  expect([...entries.keys()]).toEqual([`${long}/`, `${long}/${long}.md`, `${long}/link`]);
  expect(entries.get(`${long}/${long}.md`)).toMatchObject({ mtime: MTIME.getTime(), data: "hi" });
  expect(entries.get(`${long}/link`)?.linkpath).toBe(`${long}/${long}.md`);
});

test("closing ends the archive with two empty blocks, after a folder header that claims no content, and says how many bytes it wrote", async () => {
  const dir = freshDir();
  const empty = join(dir, "empty.tar");
  expect(await (await TarWriter.create(empty)).close()).toBe(1024);
  expect(readFileSync(empty).equals(Buffer.alloc(1024))).toBe(true);

  const folder = join(dir, "folder.tar");
  const writer = await TarWriter.create(folder);
  await writer.directory("only", 0o755);
  expect(await writer.close()).toBe(1536);
  expect(readFileSync(folder).subarray(512).equals(Buffer.alloc(1024))).toBe(true);
  expect(sizeField(readFileSync(folder))).toBe(0);
  expect([...(await entriesOf(readFileSync(folder))).keys()]).toEqual(["only/"]);
});

test("a file that grows while it is added fails as having grown, and one that shrinks as having shrunk", async () => {
  const dir = freshDir();
  const writer = await TarWriter.create(join(dir, "archive.tar"));
  try {
    expect((await rejectionOf(writer.add({ path: "grew.md", size: 3, mode: 0o644, mtime: MTIME }, [Buffer.from("hello")]))) as Error).toMatchObject({ message: "grew.md grew while it was being backed up" });
    expect((await rejectionOf(writer.add({ path: "shrank.md", size: 5, mode: 0o644, mtime: MTIME }, [Buffer.from("hi")]))) as Error).toMatchObject({ message: "shrank.md shrank while it was being backed up" });
  } finally {
    await writer.abort();
  }
});

test("reaches the disk a mebibyte at a time, holding back anything less until it closes", async () => {
  const dir = freshDir();
  const { writer, file } = await filled(dir, MIB - 513);
  expect(statSync(file).size).toBe(MIB);

  await writer.add({ path: "second", size: 100, mode: 0o644, mtime: MTIME }, [new Uint8Array(100)]);
  expect(statSync(file).size).toBe(MIB);

  await writer.add({ path: "third", size: MIB - 1537, mode: 0o644, mtime: MTIME }, [new Uint8Array(MIB - 1537)]);
  expect(statSync(file).size).toBe(2 * MIB);

  expect(await writer.close()).toBe(2 * MIB + 1024);
  expect(statSync(file).size).toBe(2 * MIB + 1024);
  expect([...(await entriesOf(readFileSync(file))).keys()]).toEqual(["first", "second", "third"]);
});

test("a disk that takes only part of each write still gets the whole archive", async () => {
  const dir = freshDir();
  const probe = await open(join(dir, "probe"), "w");
  const handles = Object.getPrototypeOf(probe) as { write: (buffer: Uint8Array, offset: number, length: number) => Promise<{ bytesWritten: number }> };
  await probe.close();
  const write = handles.write;
  const partly = spyOn(handles, "write").mockImplementation(function (this: unknown, buffer: Uint8Array, offset: number, length: number) {
    return write.call(this, buffer, offset, Math.min(length, 1000));
  });
  const file = join(dir, "archive.tar");
  try {
    const writer = await TarWriter.create(file);
    await writer.add({ path: "notes.md", size: 3000, mode: 0o644, mtime: MTIME }, [Buffer.alloc(3000, "x")]);
    expect(await writer.close()).toBe(4608);
  } finally {
    partly.mockRestore();
  }
  expect(statSync(file).size).toBe(4608);
  expect((await entriesOf(readFileSync(file))).get("notes.md")?.data).toBe("x".repeat(3000));
});

test("aborting closes the file, and aborting after closing is harmless", async () => {
  const dir = freshDir();
  const aborted = await TarWriter.create(join(dir, "aborted.tar"));
  expect(handlesUnder(dir)).toBe(1);
  await aborted.abort();
  expect(handlesUnder(dir)).toBe(0);

  const closed = await TarWriter.create(join(dir, "closed.tar"));
  await closed.close();
  await closed.abort();
  expect(handlesUnder(dir)).toBe(0);
});
