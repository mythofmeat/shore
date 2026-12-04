import { constants } from "node:os";
import { constants as fsConstants } from "node:fs";
import { mkdir, open, realpath, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { parsePatch, PatchFailure, trim, trimEnd, type Chunk } from "./parse.ts";

type Replacement = readonly [start: number, length: number, lines: readonly string[]];

const OS_ERRORS: Readonly<Record<string, string>> = {
  EACCES: "Permission denied",
  EIO: "Input/output error",
  EISDIR: "Is a directory",
  ELOOP: "Too many levels of symbolic links",
  ENAMETOOLONG: "File name too long",
  ENOENT: "No such file or directory",
  ENOSPC: "No space left on device",
  ENOTDIR: "Not a directory",
  EPERM: "Operation not permitted",
  EROFS: "Read-only file system",
};

function normalised(line: string): string {
  return trim(line)
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u2018-\u201B]/g, "'")
    .replace(/[\u201C-\u201F]/g, "\"")
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ");
}

const MATCHERS: readonly ((line: string) => string)[] = [(line) => line, trimEnd, trim, normalised];

export function seekSequence(lines: readonly string[], pattern: readonly string[], start: number, endOfFile: boolean): number | undefined {
  if (pattern.length === 0) return start;
  if (pattern.length > lines.length) return undefined;
  const last = lines.length - pattern.length;
  for (const form of MATCHERS) {
    for (let at = endOfFile ? last : start; at <= last; at++) {
      if (pattern.every((line, offset) => form(lines[at + offset] ?? "") === form(line))) return at;
    }
  }
  return undefined;
}

function replacements(lines: readonly string[], path: string, chunks: readonly Chunk[]): Replacement[] {
  const found: Replacement[] = [];
  let next = 0;
  for (const chunk of chunks) {
    if (chunk.context !== undefined) {
      const at = seekSequence(lines, [chunk.context], next, false);
      if (at === undefined) throw new PatchFailure(`Failed to find context '${chunk.context}' in ${path}`);
      next = at + 1;
    }
    if (chunk.oldLines.length === 0) {
      found.push([lines.at(-1) === "" ? lines.length - 1 : lines.length, 0, chunk.newLines]);
      continue;
    }
    let pattern: readonly string[] = chunk.oldLines;
    let replacement: readonly string[] = chunk.newLines;
    let at = seekSequence(lines, pattern, next, chunk.endOfFile);
    if (at === undefined && pattern.at(-1) === "") {
      pattern = pattern.slice(0, -1);
      if (replacement.at(-1) === "") replacement = replacement.slice(0, -1);
      at = seekSequence(lines, pattern, next, chunk.endOfFile);
    }
    if (at === undefined) throw new PatchFailure(`Failed to find expected lines in ${path}:\n${chunk.oldLines.join("\n")}`);
    found.push([at, pattern.length, replacement]);
    next = at + pattern.length;
  }
  return found.sort((a, b) => a[0] - b[0]);
}

export function patchedText(original: string, path: string, chunks: readonly Chunk[]): string {
  const lines = original.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const [start, length, segment] of replacements(lines, path, chunks).reverse()) lines.splice(start, length, ...segment);
  if (lines.at(-1) !== "") lines.push("");
  return lines.join("\n");
}

export function osError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code ?? "";
  const text = OS_ERRORS[code];
  const number = constants.errno[code as keyof typeof constants.errno];
  return text === undefined ? String(error) : `${text} (os error ${String(number)})`;
}

async function readBytes(path: string): Promise<Uint8Array> {
  await using file = await open(path, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
  if (!(await file.stat()).isFile()) throw new PatchFailure(`path \`${path}\` is not a file`);
  return await file.readFile();
}

async function readForUpdate(path: string): Promise<string> {
  const failure = (reason: string): PatchFailure => new PatchFailure(`Failed to read file to update ${path}: ${reason}`);
  const bytes = await readBytes(path).catch((error: unknown) => {
    throw failure(osError(error));
  });
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw failure("stream did not contain valid UTF-8");
  }
}

async function writeText(path: string, text: string): Promise<void> {
  await writeFile(path, text).catch(() => {
    throw new PatchFailure(`Failed to write file ${path}`);
  });
}

async function create(path: string, text: string): Promise<void> {
  try {
    await writeFile(path, text);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new PatchFailure(`Failed to write file ${path}`);
    await mkdir(dirname(path), { recursive: true }).catch(() => {
      throw new PatchFailure(`Failed to create parent directories for ${path}`);
    });
    await writeText(path, text);
  }
}

async function remove(path: string, failure: string): Promise<void> {
  const file = await stat(path).then((info) => !info.isDirectory(), () => false);
  if (!file) throw new PatchFailure(failure);
  await unlink(path).catch(() => {
    throw new PatchFailure(failure);
  });
}

export async function applyPatch(patch: string, cwd: string): Promise<string> {
  const hunks = parsePatch(patch);
  if (hunks.length === 0) throw new PatchFailure("No files were modified.");
  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];
  for (const hunk of hunks) {
    const path = resolve(cwd, hunk.path);
    if (hunk.kind === "add") {
      await create(path, hunk.contents);
      added.push(hunk.path);
    } else if (hunk.kind === "delete") {
      await remove(path, `Failed to delete file ${path}`);
      deleted.push(hunk.path);
    } else {
      const text = patchedText(await readForUpdate(path), path, hunk.chunks);
      if (hunk.moveTo === undefined) {
        await writeText(path, text);
        modified.push(hunk.path);
      } else {
        await create(resolve(cwd, hunk.moveTo), text);
        await remove(path, `Failed to remove original ${path}`);
        modified.push(hunk.moveTo);
      }
    }
  }
  return ["Success. Updated the following files:", ...added.map((p) => `A ${p}`), ...modified.map((p) => `M ${p}`), ...deleted.map((p) => `D ${p}`), ""].join("\n");
}

export async function patchMain(dir: string, patch: string): Promise<void> {
  try {
    process.stdout.write(await applyPatch(patch, await realpath(dir)));
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
    process.exitCode = 1;
  }
}
