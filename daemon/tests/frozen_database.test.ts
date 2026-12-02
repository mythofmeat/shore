import { Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { freezeDatabase, type FrozenDatabase } from "../src/storage/frozen_database.ts";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

const PAGE = 4096;

afterEach(() => {
  restoreTestEnv();
});

function freshDir(): string {
  const dir = testTmp(`frozen-database-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function database(dir: string, journal: "WAL" | "DELETE"): string {
  const path = join(dir, "shore.db");
  const db = new Database(path);
  db.run(`PRAGMA journal_mode = ${journal}`);
  db.run("CREATE TABLE rows (data BLOB)");
  for (let i = 0; i < 3; i++) db.run("INSERT INTO rows VALUES (?1)", [crypto.getRandomValues(new Uint8Array(3000))]);
  db.close();
  return path;
}

async function readAll(frozen: FrozenDatabase, size: number): Promise<Buffer[]> {
  const blocks: Buffer[] = [];
  for await (const block of frozen.blocks(size)) {
    if (block.length === 0) throw new Error("an empty block");
    blocks.push(Buffer.from(block));
  }
  return blocks;
}

function rowsIn(bytes: Buffer, dir: string): number {
  const copy = join(dir, `copy-${crypto.randomUUID()}.db`);
  writeFileSync(copy, bytes);
  const db = new Database(copy);
  try {
    return Number(db.query("SELECT count(*) FROM rows").values()[0]?.[0]);
  } finally {
    db.close();
  }
}

function checkpointBusy(db: Database): number {
  return Number(db.query("PRAGMA wal_checkpoint(TRUNCATE)").values()[0]?.[0]);
}

function fakeCat(dir: string, script: string): void {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "cat"), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, "cat"), 0o755);
  setTestEnv("PATH", `${bin}:${process.env["PATH"] ?? ""}`);
}

function lockFor(path: string, ms: number, locked: string): Bun.Subprocess {
  return Bun.spawn([process.execPath, "-e", [
    `const { Database } = require("bun:sqlite");`,
    `const db = new Database(${JSON.stringify(path)});`,
    `db.run("BEGIN EXCLUSIVE");`,
    `db.run("INSERT INTO rows VALUES (zeroblob(10))");`,
    `require("node:fs").writeFileSync(${JSON.stringify(locked)}, "");`,
    `setTimeout(() => { db.run("COMMIT"); db.close(); }, ${String(ms)});`,
  ].join("\n")]);
}

function waitWithoutYielding(holds: () => boolean): void {
  const cell = new Int32Array(new SharedArrayBuffer(4));
  const deadline = performance.now() + 10_000;
  while (!holds()) {
    if (performance.now() > deadline) throw new Error("the other writer never took its lock");
    Atomics.wait(cell, 0, 0, 5);
  }
}

test("a database that keeps no write-ahead log is read back whole, in blocks of the size asked for, the last holding what is left", async () => {
  const dir = freshDir();
  const path = database(dir, "DELETE");
  const frozen = await freezeDatabase(path);
  try {
    const whole = readFileSync(path);
    expect(frozen.bytes).toBe(whole.length);

    const pages = await readAll(frozen, PAGE);
    expect(pages.map((block) => block.length)).toEqual(Array.from({ length: whole.length / PAGE }, () => PAGE));
    expect(Buffer.concat(pages).equals(whole)).toBe(true);

    const odd = await readAll(frozen, 3000);
    const full = Math.floor(whole.length / 3000);
    expect(odd.map((block) => block.length)).toEqual([...Array.from({ length: full }, () => 3000), whole.length - full * 3000]);
    expect(Buffer.concat(odd).equals(whole)).toBe(true);
  } finally {
    frozen.release();
  }
});

test("keeps trying while the write-ahead log beside the database holds anything, a tenth of a second apart, and gives up after twenty tries with every connection closed", async () => {
  const dir = freshDir();
  const real = database(dir, "WAL");
  const linked = join(dir, "linked.db");
  symlinkSync(real, linked);
  writeFileSync(`${linked}-wal`, "frames");
  const pauses: number[] = [];
  const sleep = spyOn(Bun, "sleep").mockImplementation((ms) => {
    pauses.push(Number(ms));
    return Promise.resolve();
  });
  try {
    expect(await outcomeOf(freezeDatabase(linked))).toThrow("The database never went quiet long enough to take a consistent snapshot");
  } finally {
    sleep.mockRestore();
  }
  expect(pauses).toEqual(Array.from({ length: 20 }, () => 100));
  expect(existsSync(`${real}-wal`)).toBe(false);
});

test("a write-ahead log that can't be looked at fails the snapshot instead of passing for empty", async () => {
  const dir = freshDir();
  const path = database(dir, "DELETE");
  symlinkSync(`${path}-wal`, `${path}-wal`);
  const sleep = spyOn(Bun, "sleep").mockImplementation(() => Promise.resolve());
  try {
    expect(await rejectionOf(freezeDatabase(path))).toMatchObject({ code: "ELOOP" });
  } finally {
    sleep.mockRestore();
  }
});

test("waits for a writer holding the database locked, and the snapshot holds what it wrote", async () => {
  const dir = freshDir();
  const path = database(dir, "DELETE");
  const locked = join(dir, "locked");
  const writer = lockFor(path, 300, locked);
  await until(() => existsSync(locked), "the other writer took its lock");

  const frozen = await freezeDatabase(path);
  try {
    expect(rowsIn(Buffer.concat(await readAll(frozen, PAGE)), dir)).toBe(4);
  } finally {
    frozen.release();
  }
  await writer.exited;
});

test("waits for a writer that locks the database just as the snapshot starts to read it", async () => {
  const dir = freshDir();
  const path = database(dir, "DELETE");
  const locked = join(dir, "locked");
  const run = Object.getOwnPropertyDescriptor(Database.prototype, "run")?.value as Database["run"];
  let writer: Bun.Subprocess | undefined;
  const begins = spyOn(Database.prototype, "run").mockImplementation(function (this: Database, ...args: Parameters<Database["run"]>) {
    const result = run.apply(this, args);
    if (args[0] === "BEGIN" && writer === undefined) {
      writer = lockFor(path, 500, locked);
      waitWithoutYielding(() => existsSync(locked));
    }
    return result;
  });
  let frozen: FrozenDatabase;
  try {
    frozen = await freezeDatabase(path);
  } finally {
    begins.mockRestore();
  }
  try {
    expect(rowsIn(Buffer.concat(await readAll(frozen, PAGE)), dir)).toBe(4);
  } finally {
    frozen.release();
  }
  await writer?.exited;
});

test("a held snapshot keeps a checkpoint from rewriting the database file until it is released, and releasing it again does nothing", async () => {
  const dir = freshDir();
  const path = database(dir, "WAL");
  const frozen = await freezeDatabase(path);
  const writer = new Database(path);
  writer.run("INSERT INTO rows VALUES (zeroblob(10))");

  expect(checkpointBusy(writer)).toBe(1);
  frozen.release();
  expect(checkpointBusy(writer)).toBe(0);
  frozen.release();
  writer.close();

  expect(existsSync(`${path}-wal`)).toBe(false);
});

test("a database file that grows while it is read fails the read and says by how much", async () => {
  const dir = freshDir();
  const path = database(dir, "DELETE");
  const frozen = await freezeDatabase(path);
  try {
    appendFileSync(path, Buffer.alloc(10));
    expect(await outcomeOf(readAll(frozen, PAGE))).toThrow(`The database snapshot changed size while it was read (${String(frozen.bytes + 10)} of ${String(frozen.bytes)} bytes)`);
  } finally {
    frozen.release();
  }
});

test("a cat that fails is reported with its exit code and the end of what it said", async () => {
  const dir = freshDir();
  const path = database(dir, "DELETE");
  const said = `cat: ${"x".repeat(2400)} could not be read`;
  fakeCat(dir, `printf '%s\\n' '${said}' >&2\nexit 2`);
  const frozen = await freezeDatabase(path);
  try {
    expect(await outcomeOf(readAll(frozen, PAGE))).toThrow(`Could not read the database snapshot: cat exited with 2: ${`${said}\n`.slice(-2000).trim()}`);
  } finally {
    frozen.release();
  }
});

test("a cat that fails without a word is reported with its exit code alone", async () => {
  const dir = freshDir();
  const path = database(dir, "DELETE");
  fakeCat(dir, "exit 3");
  const frozen = await freezeDatabase(path);
  try {
    expect(((await rejectionOf(readAll(frozen, PAGE))) as Error).message).toBe("Could not read the database snapshot: cat exited with 3");
  } finally {
    frozen.release();
  }
});

test("without a cat to run, reading the snapshot fails", async () => {
  const dir = freshDir();
  const path = database(dir, "DELETE");
  const frozen = await freezeDatabase(path);
  setTestEnv("PATH", join(dir, "nothing"));
  try {
    expect(await outcomeOf(readAll(frozen, PAGE))).toThrow();
  } finally {
    frozen.release();
  }
});

test("hands on each block as soon as it is whole, before cat has written the rest", async () => {
  const dir = freshDir();
  const path = database(dir, "DELETE");
  const go = join(dir, "go");
  const late = join(dir, "late");
  fakeCat(dir, [
    `head -c ${String(PAGE)} "$2"`,
    "i=0",
    `while [ ! -e '${go}' ] && [ $i -lt 100 ]; do sleep 0.05; i=$((i+1)); done`,
    `[ -e '${go}' ] || : > '${late}'`,
    `tail -c +${String(PAGE + 1)} "$2"`,
  ].join("\n"));
  const frozen = await freezeDatabase(path);
  try {
    const blocks = frozen.blocks(PAGE);
    const first = await blocks.next();
    expect(existsSync(late)).toBe(false);
    writeFileSync(go, "");
    const rest: Buffer[] = [];
    for await (const block of blocks) rest.push(Buffer.from(block));
    expect(Buffer.concat([Buffer.from(first.value ?? []), ...rest]).equals(readFileSync(path))).toBe(true);
  } finally {
    frozen.release();
  }
});

test("stopping partway through stops cat, even one that is waiting on its input", async () => {
  const dir = freshDir();
  const path = database(dir, "DELETE");
  const stopped = join(dir, "stopped");
  fakeCat(dir, [
    `trap ': > '"'"'${stopped}'"'"'; kill $! 2>/dev/null; exit 143' TERM`,
    `head -c ${String(PAGE)} /dev/zero`,
    "sleep 30 &",
    "wait",
  ].join("\n"));
  const frozen = await freezeDatabase(path);
  try {
    for await (const block of frozen.blocks(PAGE)) {
      expect(block.length).toBe(PAGE);
      break;
    }
    await until(() => existsSync(stopped), "cat was stopped", 5000);
  } finally {
    frozen.release();
  }
});

test("a cat that closes its output a moment before it exits is waited for, not stopped", async () => {
  const dir = freshDir();
  const path = database(dir, "DELETE");
  fakeCat(dir, ['tail -c +1 "$2"', "exec >&-", "sleep 1"].join("\n"));
  const frozen = await freezeDatabase(path);
  try {
    expect(Buffer.concat(await readAll(frozen, PAGE)).equals(readFileSync(path))).toBe(true);
  } finally {
    frozen.release();
  }
});
