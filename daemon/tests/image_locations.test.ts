import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { sha256Hex } from "../src/engine/picture_files.ts";
import { imageDirsFor, ImageLocator, insideWorkspace, loadedImage, storedImage, useWorkspacesFor } from "../src/storage/image_locations.ts";
import { testTmp } from "./support/tmp.ts";

function freshRoot(): string {
  const root = testTmp(`image-locations-${crypto.randomUUID()}`);
  mkdirSync(root, { recursive: true });
  return root;
}

function put(path: string, content: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

test("an archive's pictures are looked for in the workspace of the character the archive belongs to", () => {
  const data = join(freshRoot(), "data");
  useWorkspacesFor(data, (character) => `/workspaces/${character}`);
  expect([imageDirsFor(data, "ada/side").workspace, imageDirsFor(data, "ada").workspace]).toEqual(["/workspaces/ada", "/workspaces/ada"]);
});

test("a picture is stored against the most specific folder it sits in", () => {
  const data = join(freshRoot(), "data");
  const dirs = { data, cache: join(data, "cache"), workspace: join(data, "cache", "ada", "workspace") };

  expect(storedImage({ path: join(data, "cache", "a.png") }, dirs)).toEqual({ path: "a.png", root: "cache" });
  expect(storedImage({ path: join(data, "cache", "ada", "workspace", "b.png") }, dirs)).toEqual({ path: "b.png", root: "workspace" });
  expect(storedImage({ path: join(data, "media", "c.png") }, dirs)).toEqual({ path: "media/c.png", root: "data" });
});

test("a picture with a relative path, or one that is a root folder itself, is stored as it is", () => {
  const dirs = { data: process.cwd(), cache: undefined };
  expect(storedImage({ path: "a.png" }, dirs)).toStrictEqual({ path: "a.png" });
  expect(storedImage({ path: process.cwd() }, dirs)).toStrictEqual({ path: process.cwd() });
  expect(loadedImage({ path: "", root: "data" }, dirs)).toStrictEqual({ path: "" });
});

test("the workspace itself is not inside the workspace, and a file not made yet can be", () => {
  const workspace = freshRoot();
  expect(insideWorkspace(".", workspace)).toBe(false);
  expect(insideWorkspace("not/made/yet.png", workspace)).toBe(true);
  expect(insideWorkspace("../elsewhere.png", workspace)).toBe(false);
});

test("a moved picture with a known hash is found by that hash among pictures of the same name, or under another name", () => {
  const root = freshRoot();
  const data = join(root, "data");
  put(join(data, "media", "ada", "a", "cat.png"), "another cat");
  const match = put(join(data, "media", "ada", "b", "cat.png"), "the cat");
  const renamed = put(join(data, "media", "ada", "c", "dog.png"), "the dog");
  const locator = new ImageLocator({ data, cache: undefined });

  expect(locator.locate({ path: "/gone/cat.png", sha256: sha256Hex(Buffer.from("the cat")) })).toEqual({ image: { path: match, sha256: sha256Hex(Buffer.from("the cat")) }, location: "repointed" });
  expect(locator.locate({ path: "/gone/puppy.png", sha256: sha256Hex(Buffer.from("the dog")) })).toEqual({ image: { path: renamed, sha256: sha256Hex(Buffer.from("the dog")) }, location: "repointed" });
  expect(locator.locate({ path: "/gone/cat.png" })).toEqual({ image: { path: "/gone/cat.png" }, location: "missing" });
});

test("a file named by its hash is taken at its word, without being read", () => {
  const data = join(freshRoot(), "data");
  const kept = put(join(data, "media", "ada", `${"a".repeat(64)}.png`), "not what the name says");
  const bare = put(join(data, "media", "ada", "b".repeat(64)), "nor this");
  const near = put(join(data, "media", "ada", `${"c".repeat(63)}.png`), "a name one short of a hash");
  const locator = new ImageLocator({ data, cache: undefined });
  const found = (sha256: string) => locator.locate({ path: "/gone/cat.png", sha256 }).image.path;
  expect([found("a".repeat(64)), found("b".repeat(64)), found(sha256Hex(Buffer.from("a name one short of a hash")))]).toEqual([kept, bare, near]);
  expect(found(sha256Hex(Buffer.from("not what the name says")))).toBe("/gone/cat.png");
});

test("a locator reads the folders and each picture's hash once, so what changes during its sweep does not move what it finds", () => {
  const root = freshRoot();
  const data = join(root, "data");
  const cat = put(join(data, "media", "ada", "cat.png"), "the cat");
  const locator = new ImageLocator({ data, cache: undefined });
  expect(locator.locate({ path: "/gone/cat.png", sha256: sha256Hex(Buffer.from("the cat")) }).location).toBe("repointed");

  put(join(data, "media", "ada", "dog.png"), "the dog");
  writeFileSync(cat, "a changed cat");

  expect(locator.locate({ path: "/gone/dog.png" }).location).toBe("missing");
  expect(locator.locate({ path: "/gone/cat.png", sha256: sha256Hex(Buffer.from("a changed cat")) }).location).toBe("missing");
  expect(locator.locate({ path: "/gone/cat.png" })).toEqual({ image: { path: cat, sha256: sha256Hex(Buffer.from("the cat")) }, location: "repointed" });
});
