import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { textFile, type TextFile } from "../src/text_file.ts";

let parent = "";
const open: TextFile[] = [];

beforeEach(() => { parent = mkdtempSync(join(tmpdir(), "shore-text-file-")); });
afterEach(() => {
  for (const file of open.splice(0)) file.close();
  rmSync(parent, { recursive: true, force: true });
});

function edit(text: string): { path: string; heard: string[]; close(): void } {
  const heard: string[] = [];
  const file = textFile(text, (saved) => { heard.push(saved); }, parent);
  open.push(file);
  return { ...file, heard };
}

async function until(holds: () => boolean): Promise<void> {
  const deadline = performance.now() + 5_000;
  while (!holds()) {
    if (performance.now() > deadline) throw new Error("the save was never heard");
    await Bun.sleep(5);
  }
}

test("the text is in a Markdown file only this user can read, ending in a newline unless it is empty", () => {
  const file = edit("Dear Nova,\n\nHello");
  expect(file.path.endsWith("message.md")).toBe(true);
  expect(readFileSync(file.path, "utf8")).toBe("Dear Nova,\n\nHello\n");
  expect([statSync(file.path).mode & 0o777, statSync(dirname(file.path)).mode & 0o777]).toEqual([0o600, 0o700]);
  expect(readFileSync(edit("").path, "utf8")).toBe("");
});

test("each save is heard once, without the newline editors end a file with, however the editor writes it", async () => {
  const file = edit("Hello");
  writeFileSync(file.path, "Hello there\n");
  await until(() => file.heard.length === 1);
  writeFileSync(`${file.path}~`, "> quoted\n\n\n");
  renameSync(`${file.path}~`, file.path);
  await until(() => file.heard.length === 2);
  writeFileSync(file.path, "");
  await until(() => file.heard.length === 3);
  expect(file.heard).toEqual(["Hello there", "> quoted\n\n", ""]);
});

test("a save that changes nothing isn't heard, nor is a file that is gone", async () => {
  const file = edit("Hello");
  writeFileSync(file.path, "Hello\n");
  await Bun.sleep(150);
  rmSync(file.path);
  await Bun.sleep(150);
  expect(file.heard).toEqual([]);
  writeFileSync(file.path, "Back\n");
  await until(() => file.heard.length === 1);
  expect(file.heard).toEqual(["Back"]);
});

test("two edits have a file each, and closing one removes it and stops listening", async () => {
  const first = edit("One");
  const second = edit("Two");
  expect(readdirSync(parent)).toHaveLength(2);
  writeFileSync(first.path, "One, unheard\n");
  first.close();
  await Bun.sleep(150);
  expect([first.heard, readdirSync(parent).length]).toEqual([[], 1]);
  writeFileSync(second.path, "Two, heard\n");
  await until(() => second.heard.length === 1);
  expect(second.heard).toEqual(["Two, heard"]);
});
