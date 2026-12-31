import { expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { Texts } from "../src/texts/texts.ts";
import { embeddedPicture, linkedFile, listedWorkspaceFiles, namedFile, workspaceNames } from "../src/tools/workspace_names.ts";
import { outcomeOf } from "./support/outcome.ts";
import { transparentPng } from "./support/test_images.ts";
import { testTmp } from "./support/tmp.ts";

const texts = new Texts();

async function workspaceWith(files: Record<string, string | Buffer>): Promise<string> {
  const root = testTmp(`workspace-names-${crypto.randomUUID()}`);
  await mkdir(root, { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

function notes(...stems: string[]): Record<string, string> {
  return Object.fromEntries(stems.map((name) => [`${name}.md`, name]));
}

async function found(root: string, link: string): Promise<string> {
  const names = await workspaceNames(root);
  try {
    return (await namedFile(texts, names, link.split("/"), true)).link;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

test("a link nothing fits offers the five nearest names, nearest first, none further off than a third of its length", async () => {
  expect(await found(await workspaceWith(notes("abdefghi", "cdefghij", "defgxi", "fghi", "ghi", "xdefghi")), "defghi"))
    .toBe("tried as [[defghi]]: no file or folder matches; did you mean [[defgxi]], [[xdefghi]], [[abdefghi]], [[cdefghij]], [[fghi]]?");
  expect(await found(await workspaceWith(notes("arbour", "habour", "harbor", "harbours", "hrbour", "harboured")), "harbour"))
    .toBe("tried as [[harbour]]: no file or folder matches; did you mean [[arbour]], [[habour]], [[harbor]], [[harbours]], [[hrbour]]?");
  expect(await found(await workspaceWith(notes("abcdaa")), "abcdef")).toBe("tried as [[abcdef]]: no file or folder matches; did you mean [[abcdaa]]?");
  expect(await found(await workspaceWith(notes("cog")), "cat")).toBe("tried as [[cat]]: no file or folder matches");
});

test("a link nothing fits offers folders by their own links, but a picture link offers only pictures", async () => {
  const root = await workspaceWith({ "boats/log.md": "a log", "boat.png": transparentPng(2, 2) });
  const names = await workspaceNames(root);
  expect(await outcomeOf(linkedFile(texts, names, false, "boatz/"))).toThrow(/^no folder matches; did you mean \[\[boats\/\]\]\?$/);
  expect(await outcomeOf(embeddedPicture(texts, names, "boatz", 5))).toThrow(/^no file matches; did you mean !\[\[boat.png\]\]\?$/);
});

test("a link to a file in a folder fits it by any trailing run of its folders, or from the top when anchored", async () => {
  const root = await workspaceWith({ "a/notes/one.md": "one", "notes/two.md": "two", "b/notes/two.md": "also two" });
  expect(await found(root, "a/notes/one")).toBe("[[one]]");
  expect(await found(root, "notes/one")).toBe("[[one]]");
  const names = await workspaceNames(root);
  expect(await linkedFile(texts, names, false, "/a/notes/one")).toBe(join(root, "a/notes/one.md"));
  expect(await outcomeOf(linkedFile(texts, names, false, "/notes/one"))).toThrow(/^no file matches/);
  expect(await linkedFile(texts, names, false, "/notes/two")).toBe(join(root, "notes/two.md"));
  expect(await found(root, "two")).toBe("tried as [[two]]: 2 files match: [[b/notes/two]], [[/notes/two]]");
});

test("a link fits a name only as it is written, capitals included", async () => {
  const root = await workspaceWith({ "garden/beds.md": "beans" });
  expect(await found(root, "beds")).toBe("[[beds]]");
  expect(await found(root, "Beds")).toBe("tried as [[Beds]]: no file or folder matches; did you mean [[beds]]?");
  expect(await outcomeOf(linkedFile(texts, await workspaceNames(root), false, "Beds"))).toThrow(/^no file matches; did you mean \[\[beds\]\]\?$/);
});

test("a file no shorter link picks out on its own is linked by its whole path from the top", async () => {
  const root = await workspaceWith({ "notes/plan.txt": "one", "b/notes/plan.txt": "two" });
  expect(await found(root, "plan.txt")).toBe("tried as [[plan.txt]]: 2 files match: [[b/notes/plan.txt]], [[/notes/plan.txt]]");
});

test("among several files a link fits, the text ones win, judged by the start of each file", async () => {
  const head = Buffer.alloc(8192, "a");
  const root = await workspaceWith({
    "late.md": "notes",
    "late.dat": Buffer.concat([head, Buffer.from([0])]),
    "early.md": "notes",
    "early.dat": Buffer.concat([Buffer.from([0]), head]),
    "ones.md": "notes",
    "ones.dat": Buffer.from([1, 1, 1]),
    "pair.md": "a note",
    "pair.jpg": "not really a jpeg",
    "pair.png": transparentPng(2, 2),
  });
  expect(await found(root, "late")).toBe("tried as [[late]]: 2 files match: [[late.dat]], [[late.md]]");
  expect(await found(root, "early")).toBe("[[early]]");
  expect(await found(root, "ones")).toBe("tried as [[ones]]: 2 files match: [[ones.dat]], [[ones.md]]");
  expect(await found(root, "pair")).toBe("[[pair]]");
});

test("a file that is gone, or became a folder, after the workspace was looked at doesn't count as text", async () => {
  const root = await workspaceWith({ "gone.md": "notes", "gone.txt": "notes", "moved.md": "notes", "moved.txt": "notes" });
  const names = await workspaceNames(root);
  await rm(join(root, "gone.txt"));
  await rm(join(root, "moved.txt"));
  await mkdir(join(root, "moved.txt"));
  expect((await namedFile(texts, names, ["gone"], false)).path).toBe(join(root, "gone.md"));
  expect((await namedFile(texts, names, ["moved"], false)).path).toBe(join(root, "moved.md"));
});

test("the workspace's own git folder is not looked into", async () => {
  const root = await workspaceWith({ ".git/config": "git", "notes.md": "notes" });
  expect(await found(root, "config")).toBe("tried as [[config]]: no file or folder matches");
  expect(await found(root, ".git")).toBe("tried as [[.git]]: no file or folder matches");
});

test("a note in a hidden folder, or hidden itself, is found by no link and offered by none", async () => {
  const root = await workspaceWith({ ".drafts/plan.md": "a draft", "garden/.beds.md": "a draft", "garden/roof.md": "notes" });
  expect(await found(root, "plan")).toBe("tried as [[plan]]: no file or folder matches");
  expect(await found(root, ".drafts/plan")).toBe("tried as [[.drafts/plan]]: no file or folder matches");
  expect(await found(root, ".beds")).toBe("tried as [[.beds]]: no file or folder matches");
  expect(await found(root, "roof")).toBe("[[roof]]");
});

test("a git worktree inside the workspace offers neither its files nor itself, but a submodule and a nested clone do", async () => {
  const root = await workspaceWith({
    "photos/boat.png": transparentPng(2, 2),
    "test/plan.txt": "plan",
    ".worktrees/test/.git": "gitdir: /home/someone/workspace/.git/worktrees/test\n",
    ".worktrees/test/photos/boat.png": transparentPng(2, 2),
    ".worktrees/test/test/plan.txt": "plan",
    "copy/.git": "gitdir: ../.git/worktrees/copy\n",
    "copy/photos/boat.png": transparentPng(2, 2),
    "bare/.git": "gitdir: ../.git/worktrees/bare\n",
    "assets/.git": "gitdir: ../.git/modules/assets\n",
    "assets/harbour.png": transparentPng(2, 2),
    "clone/.git/config": "git",
    "clone/island.png": transparentPng(2, 2),
  });
  const names = await workspaceNames(root);
  expect(await embeddedPicture(texts, names, "boat.png", 5)).toBe(join(root, "photos/boat.png"));
  expect(await embeddedPicture(texts, names, "boat", 5)).toBe(join(root, "photos/boat.png"));
  expect(await linkedFile(texts, names, false, "photos/")).toBe(join(root, "photos"));
  expect(await linkedFile(texts, names, false, "test/")).toBe(join(root, "test"));
  expect(names.byFolder.has("copy")).toBe(false);
  expect(names.byFolder.has("bare")).toBe(false);
  expect(await embeddedPicture(texts, names, "harbour.png", 5)).toBe(join(root, "assets/harbour.png"));
  expect(await embeddedPicture(texts, names, "island.png", 5)).toBe(join(root, "clone/island.png"));
  expect(await listedWorkspaceFiles(root)).toEqual(["test/plan.txt"]);
});

test("a workspace that is itself a git worktree still offers its files", async () => {
  const root = await workspaceWith({ ".git": "gitdir: /home/someone/repo/.git/worktrees/workspace\n", "notes.md": "notes" });
  expect(await found(root, "notes")).toBe("[[notes]]");
});

test("looking at the workspace stops when asked to", async () => {
  const root = await workspaceWith(notes("one"));
  const controller = new AbortController();
  const reason = new Error("enough");
  controller.abort(reason);
  expect(await outcomeOf(workspaceNames(root, controller.signal))).toThrow(reason);
});

test("the workspace listing stops at two thousand files", async () => {
  const root = await workspaceWith(Object.fromEntries(Array.from({ length: 2001 }, (_, index) => [`notes/${String(index).padStart(4, "0")}.md`, ""])));
  const listed = await listedWorkspaceFiles(root);
  expect(listed).toHaveLength(2000);
  expect(listed.at(-1)).toBe("notes/1999.md");
});
