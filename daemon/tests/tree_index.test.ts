import { expect, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { indexTree } from "../src/tools/tree_index.ts";
import { outcomeOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

function tree(): string {
  mkdirSync(testTmp(""), { recursive: true });
  const root = mkdtempSync(testTmp("tree-index-"));
  mkdirSync(join(root, "b"));
  writeFileSync(join(root, "a.txt"), "hello");
  writeFileSync(join(root, "b", "inner.txt"), "xyz");
  symlinkSync("a.txt", join(root, "link"));
  chmodSync(join(root, "a.txt"), 0o640);
  chmodSync(join(root, "b"), 0o700);
  chmodSync(root, 0o750);
  return root;
}

function mtime(path: string): string {
  return statSync(path, { bigint: true }).mtimeNs.toString();
}

function failing(code: string): Error {
  return Object.assign(new Error(`${code}: made up`), { code });
}

test("indexes a folder: itself, then each entry by name, with what is inside a folder after it", async () => {
  const root = tree();
  expect(await indexTree(root)).toEqual([
    { path: "", kind: "directory", mode: 0o750 },
    { path: "a.txt", kind: "file", mode: 0o640, size: 5, mtime: mtime(join(root, "a.txt")) },
    { path: "b", kind: "directory", mode: 0o700 },
    { path: "b/inner.txt", kind: "file", mode: statSync(join(root, "b", "inner.txt")).mode & 0o7777, size: 3, mtime: mtime(join(root, "b", "inner.txt")) },
    { path: "link", kind: "symlink", target: "a.txt" },
  ]);
  expect((await indexTree(root, [join(root, "b")]))?.map((entry) => entry.path)).toEqual(["", "a.txt", "link"]);
});

test("there is no index of a file, or of something that isn't there", async () => {
  const root = tree();
  expect(await indexTree(join(root, "a.txt"))).toBeNull();
  expect(await indexTree(join(root, "gone"))).toBeNull();
  expect(await indexTree(join(root, "a.txt", "inside"))).toBeNull();
});

test("an entry removed while the folder is indexed is left out, but any other failure to look at one fails the index", async () => {
  const root = tree();
  const list = fsPromises.readdir;
  const listing = spyOn(fsPromises, "readdir").mockImplementation((async (path: string) => {
    const names = await list(path);
    await rm(join(root, "a.txt"), { force: true });
    return names;
  }) as never);
  try {
    expect((await indexTree(root))?.map((entry) => entry.path)).toEqual(["", "b", "b/inner.txt", "link"]);
  } finally {
    listing.mockRestore();
  }
  const look = fsPromises.lstat;
  for (const broken of [join(root, "b"), root]) {
    const looking = spyOn(fsPromises, "lstat").mockImplementation((async (path: string, options: never) => {
      if (path === broken) throw failing("EIO");
      return await look(path, options);
    }) as never);
    try {
      expect(await outcomeOf(indexTree(root))).toThrow("EIO: made up");
    } finally {
      looking.mockRestore();
    }
  }
});
