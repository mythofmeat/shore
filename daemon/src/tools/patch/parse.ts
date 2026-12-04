export class PatchFailure extends Error {
  override toString(): string {
    return this.message;
  }
}

export interface Chunk {
  context: string | undefined;
  oldLines: string[];
  newLines: string[];
  endOfFile: boolean;
}

export interface AddHunk {
  kind: "add";
  path: string;
  contents: string;
}

export interface DeleteHunk {
  kind: "delete";
  path: string;
}

export interface UpdateHunk {
  kind: "update";
  path: string;
  moveTo: string | undefined;
  chunks: Chunk[];
}

export type Hunk = AddHunk | DeleteHunk | UpdateHunk;

const SPACE = /[\t-\r \u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/;

export function trimEnd(text: string): string {
  let end = text.length;
  while (SPACE.test(text.charAt(end - 1))) end--;
  return text.slice(0, end);
}

export function trim(text: string): string {
  const end = trimEnd(text);
  let start = 0;
  while (SPACE.test(end.charAt(start))) start++;
  return end.slice(start);
}

const BEGIN_PATCH = "*** Begin Patch";
const END_PATCH = "*** End Patch";
const ADD_FILE = "*** Add File: ";
const DELETE_FILE = "*** Delete File: ";
const UPDATE_FILE = "*** Update File: ";
const MOVE_TO = "*** Move to: ";
const END_OF_FILE = "*** End of File";
const CONTEXT = "@@ ";
const EMPTY_CONTEXT = "@@";
const ENVIRONMENT_ID = "*** Environment ID:";
const HEREDOCS: ReadonlySet<string | undefined> = new Set(["<<EOF", "<<'EOF'", "<<\"EOF\""]);
const FIRST_LINE = "The first line of the patch must be '*** Begin Patch'";
const LAST_LINE = "The last line of the patch must be '*** End Patch'";

function invalidPatch(message: string): PatchFailure {
  return new PatchFailure(`Invalid patch: ${message}`);
}

function invalidHunk(message: string, line: number): PatchFailure {
  return new PatchFailure(`Invalid patch hunk on line ${String(line)}: ${message}`);
}

function notAHeader(line: string): string {
  return `'${line}' is not a valid hunk header. Valid hunk headers: '*** Add File: {path}', '*** Delete File: {path}', '*** Update File: {path}'`;
}

function unexpected(line: string): string {
  return `Unexpected line found in update hunk: '${line}'. Every line should start with ' ' (context line), '+' (added line), or '-' (removed line)`;
}

function withoutCr(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

function isEmpty(chunk: Chunk): boolean {
  return chunk.oldLines.length === 0 && chunk.newLines.length === 0;
}

function checkBoundaries(lines: readonly string[]): void {
  if (trim(lines[0] ?? BEGIN_PATCH) !== BEGIN_PATCH) throw invalidPatch(FIRST_LINE);
  if (trim(lines.at(-1) ?? "") !== END_PATCH) throw invalidPatch(LAST_LINE);
}

function patchLines(lines: readonly string[]): readonly string[] {
  try {
    checkBoundaries(lines);
    return lines;
  } catch (error) {
    if (!(lines.length >= 4 && HEREDOCS.has(lines[0]) && lines.at(-1)?.endsWith("EOF") === true)) throw error;
    const inner = lines.slice(1, -1);
    checkBoundaries(inner);
    return inner;
  }
}

type Mode = { kind: "started" | "delete" | "ended" } | { kind: "add"; hunk: AddHunk } | { kind: "update"; hunk: UpdateHunk; line: number };

class Parser {
  readonly hunks: Hunk[] = [];
  #mode: Mode = { kind: "started" };
  #environment = false;
  #line = 1;

  line(text: string): void {
    this.#line += 1;
    const trimmed = trim(text);
    if (this.#mode.kind === "ended") {
      if (trimmed !== "") throw invalidPatch(LAST_LINE);
      return;
    }
    if (this.#mode.kind === "update") {
      this.#updateText(this.#mode.hunk, text);
      return;
    }
    if (this.#header(trimmed)) return;
    if (this.#mode.kind === "add" && text.startsWith("+")) {
      this.#mode.hunk.contents += `${text.slice(1)}\n`;
      return;
    }
    throw invalidHunk(notAHeader(trimmed), this.#line);
  }

  end(): void {
    this.#line += 1;
    this.#checkUpdate(END_PATCH);
  }

  #checkUpdate(line: string): void {
    if (this.#mode.kind !== "update") return;
    const { hunk } = this.#mode;
    if (hunk.chunks.length === 0) throw invalidHunk(`Update file hunk for path '${hunk.path}' is empty`, this.#mode.line);
    const last = hunk.chunks.at(-1);
    if (last === undefined || !isEmpty(last)) return;
    if (line === END_PATCH) throw invalidHunk("Update hunk does not contain any lines", this.#line);
    throw invalidHunk(unexpected(line), this.#line);
  }

  #header(trimmed: string): boolean {
    if (this.#mode.kind === "started" && trimmed.startsWith(ENVIRONMENT_ID)) {
      if (this.#environment) throw invalidPatch("apply_patch environment_id cannot be specified more than once");
      if (trim(trimmed.slice(ENVIRONMENT_ID.length)) === "") throw invalidPatch("apply_patch environment_id cannot be empty");
      this.#environment = true;
      return true;
    }
    if (trimmed === END_PATCH) {
      this.#checkUpdate(trimmed);
      this.#mode = { kind: "ended" };
      return true;
    }
    if (trimmed.startsWith(ADD_FILE)) {
      this.#checkUpdate(trimmed);
      const hunk: AddHunk = { kind: "add", path: trimmed.slice(ADD_FILE.length), contents: "" };
      this.hunks.push(hunk);
      this.#mode = { kind: "add", hunk };
      return true;
    }
    if (trimmed.startsWith(DELETE_FILE)) {
      this.#checkUpdate(trimmed);
      this.hunks.push({ kind: "delete", path: trimmed.slice(DELETE_FILE.length) });
      this.#mode = { kind: "delete" };
      return true;
    }
    if (!trimmed.startsWith(UPDATE_FILE)) return false;
    this.#checkUpdate(trimmed);
    const hunk: UpdateHunk = { kind: "update", path: trimmed.slice(UPDATE_FILE.length), moveTo: undefined, chunks: [] };
    this.hunks.push(hunk);
    this.#mode = { kind: "update", hunk, line: this.#line };
    return true;
  }

  #updateText(hunk: UpdateHunk, text: string): void {
    const line = trimEnd(text);
    if (this.#header(line)) return;
    const { chunks } = hunk;
    const last = chunks.at(-1);
    const marker = line === EMPTY_CONTEXT || line.startsWith(CONTEXT);
    if (last?.endOfFile === true) {
      if (line === "") return;
      if (!marker) throw invalidHunk(`Expected update hunk to start with a @@ context marker, got: '${text}'`, this.#line);
    }
    if (chunks.length === 0 && hunk.moveTo === undefined && line.startsWith(MOVE_TO)) {
      hunk.moveTo = line.slice(MOVE_TO.length);
      return;
    }
    if (marker && last !== undefined && isEmpty(last)) throw invalidHunk(unexpected(text), this.#line);
    if (marker) {
      chunks.push({ context: line === EMPTY_CONTEXT ? undefined : line.slice(CONTEXT.length), oldLines: [], newLines: [], endOfFile: false });
      return;
    }
    if (line === END_OF_FILE) {
      if (last === undefined) return;
      if (isEmpty(last)) throw invalidHunk("Update hunk does not contain any lines", this.#line);
      last.endOfFile = true;
      return;
    }
    if (text === "" || text.startsWith(" ") || text.startsWith("+") || text.startsWith("-")) {
      const chunk = last ?? { context: undefined, oldLines: [], newLines: [], endOfFile: false };
      if (last === undefined) chunks.push(chunk);
      const body = text.slice(1);
      if (!text.startsWith("+")) chunk.oldLines.push(body);
      if (!text.startsWith("-")) chunk.newLines.push(body);
      return;
    }
    if (last !== undefined && !isEmpty(last)) throw invalidHunk(`Expected update hunk to start with a @@ context marker, got: '${text}'`, this.#line);
    throw invalidHunk(unexpected(text), this.#line);
  }
}

export function parsePatch(patch: string): Hunk[] {
  const trimmed = trim(patch);
  const lines = patchLines(trimmed === "" ? [] : trimmed.split("\n").map(withoutCr));
  const parser = new Parser();
  for (const line of lines.slice(1, -1)) parser.line(withoutCr(line));
  parser.end();
  return parser.hunks;
}
