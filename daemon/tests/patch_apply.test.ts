import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, lstatSync } from "node:fs";
import { chmod, mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { applyPatch, osError, patchedText, patchMain, seekSequence } from "../src/tools/patch/apply.ts";
import { parsePatch, PatchFailure, trim, trimEnd, type Chunk } from "../src/tools/patch/parse.ts";
import { testTmp } from "./support/tmp.ts";

const MAIN = join(import.meta.dir, "..", "src", "main.ts");

async function dir(): Promise<string> {
  const path = testTmp(`patch-${crypto.randomUUID()}`);
  await mkdir(path, { recursive: true });
  return await realpath(path);
}

function chunks(body: string): Chunk[] {
  const [hunk] = parsePatch(`*** Begin Patch\n*** Update File: f\n${body}\n*** End Patch`);
  if (hunk?.kind !== "update") throw new Error("not an update");
  return hunk.chunks;
}

function updated(original: string, body: string): string {
  return patchedText(original, "/w/f", chunks(body));
}

function updateFailure(original: string, body: string): string {
  try {
    updated(original, body);
  } catch (error) {
    expect(error).toBeInstanceOf(PatchFailure);
    return String(error);
  }
  throw new Error("the update applied");
}

async function failure(patch: string, cwd: string): Promise<string> {
  try {
    await applyPatch(patch, cwd);
  } catch (error) {
    expect(error).toBeInstanceOf(PatchFailure);
    return String(error);
  }
  throw new Error("the patch applied");
}

describe("seekSequence", () => {
  test("Codex's cases: exact, then without trailing space, then trimmed, and never past the end", () => {
    expect(seekSequence(["foo", "bar", "baz"], ["bar", "baz"], 0, false)).toBe(1);
    expect(seekSequence(["foo   ", "bar\t\t"], ["foo", "bar"], 0, false)).toBe(0);
    expect(seekSequence(["    foo   ", "   bar\t"], ["foo", "bar"], 0, false)).toBe(0);
    expect(seekSequence(["just one line"], ["too", "many", "lines"], 0, false)).toBeUndefined();
  });

  test("an empty pattern is found where the search starts, and a pattern as long as the file can match it all", () => {
    expect(seekSequence(["a"], [], 5, false)).toBe(5);
    expect(seekSequence(["a", "b"], ["a", "b"], 0, false)).toBe(0);
    expect(seekSequence([], [""], 0, true)).toBeUndefined();
    expect(seekSequence(["x", "y"], ["y"], 0, false)).toBe(1);
    expect(seekSequence(["a", "b", "c", "b", "d"], ["b", "d"], 0, false)).toBe(3);
  });

  test("the search starts at the given line, or at the end for an end-of-file chunk", () => {
    expect(seekSequence(["a", "b", "a"], ["a"], 0, false)).toBe(0);
    expect(seekSequence(["a", "b", "a"], ["a"], 1, false)).toBe(2);
    expect(seekSequence(["a", "b", "a"], ["a"], 0, true)).toBe(2);
    expect(seekSequence(["a", "b", "c"], ["a"], 0, true)).toBeUndefined();
  });

  test("a closer match anywhere wins over a looser one earlier", () => {
    expect(seekSequence(["a ", "a"], ["a"], 0, false)).toBe(1);
    expect(seekSequence([" a", "a "], ["a"], 0, false)).toBe(1);
  });

  test("typographic dashes, quotes and spaces match their ASCII forms", () => {
    expect(seekSequence(["x\u2014y \u2018q\u2019 \u201Cw\u201D\u00A0z"], ["x-y 'q' \"w\" z"], 0, false)).toBe(0);
    expect(seekSequence(["x\u2212y"], ["x-y"], 0, false)).toBe(0);
    expect(seekSequence(["x_y"], ["x-y"], 0, false)).toBeUndefined();
  });
});

describe("trim", () => {
  test("trims what Rust counts as white space: not a byte order mark, but a next-line character", () => {
    expect(trim(" \t\u0085a b\u3000\r\n")).toBe("a b");
    expect(trimEnd(" a \u2003")).toBe(" a");
    expect(trim("\uFEFFa\uFEFF")).toBe("\uFEFFa\uFEFF");
    expect(trim("  ")).toBe("");
    expect(trimEnd("")).toBe("");
  });
});

describe("patchedText", () => {
  test("Codex's legacy cases: CRLF lines come out as LF, and overlapping end-of-file chunks apply in turn", () => {
    expect(updated("one\r\n", "@@\n-one\n+uno")).toBe("uno\n");
    expect(updated("one\n", "@@\n-one\n+first\n@@\n-one\n+second\n*** End of File")).toBe("first\n");
    expect(updated("line1\nline2\nline3\nline4\n", "@@\n-line2\n+changed2\n@@\n-line4\n+changed4")).toBe("line1\nchanged2\nline3\nchanged4\n");
    expect(updated("a\nb\n", "@@\n-a\n-b\n+b\n+b\n+a")).toBe("b\nb\na\n");
  });

  test("the result always ends with a newline", () => {
    expect(updated("a", "@@\n-a\n+b")).toBe("b\n");
    expect(updated("", "@@\n+x")).toBe("x\n");
    expect(updated("a\nb\n", "@@\n-b")).toBe("a\n");
  });

  test("an addition with nothing removed goes at the end, before a trailing blank line", () => {
    expect(updated("a\nb\n", "@@\n+c")).toBe("a\nb\nc\n");
    expect(updated("a\n\n", "@@\n+new")).toBe("a\nnew\n");
    expect(updated("a\n\n", "@@\n+X\n+")).toBe("a\nX\n\n");
  });

  test("changes are made in file order whatever order the chunks come in", () => {
    expect(updated("a\nb\n", "@@\n+c\n@@\n-a\n+A1\n+A2")).toBe("A1\nA2\nb\nc\n");
    expect(updated("a\nb\n\n", "@@\n+d\n@@\n-a\n-b\n+X")).toBe("X\nd\n");
    expect(updated("a\nb\nc\n", "@@\n+d\n@@\n-a\n+A1\n+A2\n@@\n-c\n+C1\n+C2\n*** End of File")).toBe("A1\nA2\nb\nC1\nC2\nd\n");
  });

  test("a context line moves the search past it, and each chunk searches after the last", () => {
    expect(updated("x\na\ny\na\n", "@@ y\n-a\n+b")).toBe("x\na\ny\nb\n");
    expect(updated("a\nb\na\nb\n", "@@\n-a\n+1\n@@\n-a\n+2")).toBe("1\nb\n2\nb\n");
    expect(updated("a\nb\na\nb\n", "@@\n-a\n-b\n+1\n@@\n-b\n+2")).toBe("1\na\n2\n");
    expect(updated("a\nb\na\n", "@@\n-a\n+c\n*** End of File")).toBe("a\nb\nc\n");
  });

  test("a trailing empty line that stands for the file's last newline is dropped from both sides when nothing else matches", () => {
    expect(updated("a\nz\n", "@@\n-a\n-\n+b\n+")).toBe("b\nz\n");
    expect(updated("a\nz\n", "@@\n-a\n-\n+b")).toBe("b\nz\n");
    expect(updated("a\n\nz\n", "@@\n-a\n-\n+b\n+")).toBe("b\n\nz\n");
    expect(updated("a\n\nz\n", "@@\n-a\n-\n+b")).toBe("b\nz\n");
  });

  test("context or lines that aren't there are refused with the file's path", () => {
    expect(updateFailure("a\n", "@@ zzz\n-a\n+b")).toBe("Failed to find context 'zzz' in /w/f");
    expect(updateFailure("a\n", "@@\n-missing\n-more\n+b")).toBe("Failed to find expected lines in /w/f:\nmissing\nmore");
    expect(updateFailure("\uFEFFa\n", "@@\n-a\n+b")).toBe("Failed to find expected lines in /w/f:\na");
  });
});

describe("osError", () => {
  test("a known error reads as Rust prints it, and any other as it is", () => {
    expect(osError(Object.assign(new Error("x"), { code: "EACCES" }))).toBe("Permission denied (os error 13)");
    expect(osError(Object.assign(new Error("boom"), { code: "EWHAT" }))).toBe("Error: boom");
  });
});

describe("applyPatch", () => {
  test("Codex's case: adds, updates and deletes, and lists them in that order", async () => {
    const cwd = await dir();
    await writeFile(join(cwd, "modify.txt"), "line1\nline2\n");
    await writeFile(join(cwd, "delete.txt"), "obsolete\n");
    const patch = "*** Begin Patch\n*** Add File: nested/new.txt\n+created\n*** Delete File: delete.txt\n*** Update File: modify.txt\n@@\n-line2\n+changed\n*** End Patch";
    expect(await applyPatch(patch, cwd)).toBe("Success. Updated the following files:\nA nested/new.txt\nM modify.txt\nD delete.txt\n");
    expect(await readFile(join(cwd, "nested/new.txt"), "utf8")).toBe("created\n");
    expect(await readFile(join(cwd, "modify.txt"), "utf8")).toBe("line1\nchanged\n");
    expect(existsSync(join(cwd, "delete.txt"))).toBe(false);
  });

  test("Codex's case: a move writes the new path, even over a file, and removes the old one", async () => {
    const cwd = await dir();
    await mkdir(join(cwd, "old"));
    await writeFile(join(cwd, "old/name.txt"), "old content\n");
    await mkdir(join(cwd, "renamed"));
    await writeFile(join(cwd, "renamed/name.txt"), "taken\n");
    expect(await applyPatch("*** Begin Patch\n*** Update File: old/name.txt\n*** Move to: renamed/dir/name.txt\n@@\n-old content\n+new content\n*** End Patch", cwd)).toBe("Success. Updated the following files:\nM renamed/dir/name.txt\n");
    expect(await readFile(join(cwd, "renamed/dir/name.txt"), "utf8")).toBe("new content\n");
    expect(existsSync(join(cwd, "old/name.txt"))).toBe(false);
    expect(await applyPatch("*** Begin Patch\n*** Update File: renamed/dir/name.txt\n*** Move to: renamed/name.txt\n@@\n-new content\n+newer\n*** End Patch", cwd)).toBe("Success. Updated the following files:\nM renamed/name.txt\n");
    expect(await readFile(join(cwd, "renamed/name.txt"), "utf8")).toBe("newer\n");
  });

  test("Codex's case: an added file replaces one already there", async () => {
    const cwd = await dir();
    await writeFile(join(cwd, "duplicate.txt"), "old content\n");
    expect(await applyPatch("*** Begin Patch\n*** Add File: duplicate.txt\n+new content\n*** End Patch", cwd)).toBe("Success. Updated the following files:\nA duplicate.txt\n");
    expect(await readFile(join(cwd, "duplicate.txt"), "utf8")).toBe("new content\n");
  });

  test("Codex's cases: what can't be done is refused, and earlier hunks stay done", async () => {
    const cwd = await dir();
    await writeFile(join(cwd, "modify.txt"), "line1\nline2\n");
    await mkdir(join(cwd, "dir"));
    expect(await failure("*** Begin Patch\n*** End Patch", cwd)).toBe("No files were modified.");
    expect(await failure("*** Begin Patch\n*** Update File: modify.txt\n@@\n-missing\n+changed\n*** End Patch", cwd)).toBe(`Failed to find expected lines in ${cwd}/modify.txt:\nmissing`);
    expect(await failure("*** Begin Patch\n*** Delete File: missing.txt\n*** End Patch", cwd)).toBe(`Failed to delete file ${cwd}/missing.txt`);
    expect(await failure("*** Begin Patch\n*** Delete File: dir\n*** End Patch", cwd)).toBe(`Failed to delete file ${cwd}/dir`);
    expect(await failure("*** Begin Patch\n*** Update File: missing.txt\n@@\n-x\n+y\n*** End Patch", cwd)).toBe(`Failed to read file to update ${cwd}/missing.txt: No such file or directory (os error 2)`);
    expect(await failure("*** Begin Patch\n*** Add File: created.txt\n+hello\n*** Update File: missing.txt\n@@\n-old\n+new\n*** End Patch", cwd)).toBe(`Failed to read file to update ${cwd}/missing.txt: No such file or directory (os error 2)`);
    expect(await readFile(join(cwd, "created.txt"), "utf8")).toBe("hello\n");
    expect(await readFile(join(cwd, "modify.txt"), "utf8")).toBe("line1\nline2\n");
    expect(existsSync(join(cwd, "dir"))).toBe(true);
  });

  test("paths resolve against the folder, and absolute paths are kept", async () => {
    const cwd = await dir();
    await mkdir(join(cwd, "inner"));
    expect(await applyPatch(`*** Begin Patch\n*** Add File: inner/../a.txt\n+a\n*** Add File: ${cwd}/b.txt\n+b\n*** End Patch`, join(cwd, "inner"))).toBe(`Success. Updated the following files:\nA inner/../a.txt\nA ${cwd}/b.txt\n`);
    expect(await readFile(join(cwd, "inner/a.txt"), "utf8")).toBe("a\n");
    expect(await readFile(join(cwd, "b.txt"), "utf8")).toBe("b\n");
  });

  test("a file can't be written under a file or over a folder, and a folder can't be made where a file is", async () => {
    const cwd = await dir();
    await writeFile(join(cwd, "file"), "x\n");
    await mkdir(join(cwd, "folder"));
    expect(await failure("*** Begin Patch\n*** Add File: file/new.txt\n+x\n*** End Patch", cwd)).toBe(`Failed to write file ${cwd}/file/new.txt`);
    expect(await failure("*** Begin Patch\n*** Add File: folder\n+x\n*** End Patch", cwd)).toBe(`Failed to write file ${cwd}/folder`);
    expect(await failure("*** Begin Patch\n*** Add File: file/deeper/new.txt\n+x\n*** End Patch", cwd)).toBe(`Failed to write file ${cwd}/file/deeper/new.txt`);
    expect(await failure("*** Begin Patch\n*** Update File: file\n*** Move to: file/inner\n@@\n-x\n+y\n*** End Patch", cwd)).toBe(`Failed to write file ${cwd}/file/inner`);
    expect(await readFile(join(cwd, "file"), "utf8")).toBe("x\n");
  });

  test.skipIf(process.getuid?.() === 0)("a folder that can't be written to stops a write, a new folder and a delete", async () => {
    const cwd = await dir();
    await mkdir(join(cwd, "locked"));
    await writeFile(join(cwd, "locked/file.txt"), "old\n");
    await writeFile(join(cwd, "readonly.txt"), "old\n");
    await chmod(join(cwd, "readonly.txt"), 0o444);
    await chmod(join(cwd, "locked"), 0o555);
    try {
      expect(await failure("*** Begin Patch\n*** Add File: locked/sub/new.txt\n+x\n*** End Patch", cwd)).toBe(`Failed to create parent directories for ${cwd}/locked/sub/new.txt`);
      expect(await failure("*** Begin Patch\n*** Delete File: locked/file.txt\n*** End Patch", cwd)).toBe(`Failed to delete file ${cwd}/locked/file.txt`);
      expect(await failure("*** Begin Patch\n*** Update File: readonly.txt\n@@\n-old\n+new\n*** End Patch", cwd)).toBe(`Failed to write file ${cwd}/readonly.txt`);
      expect(await readFile(join(cwd, "locked/file.txt"), "utf8")).toBe("old\n");
      expect(await readFile(join(cwd, "readonly.txt"), "utf8")).toBe("old\n");
    } finally {
      await chmod(join(cwd, "locked"), 0o755);
    }
  });

  test("only a regular file is updated: a folder or a pipe is refused without waiting on it", async () => {
    const cwd = await dir();
    await mkdir(join(cwd, "folder"));
    expect(await failure("*** Begin Patch\n*** Update File: folder\n@@\n-x\n+y\n*** End Patch", cwd)).toBe(`Failed to read file to update ${cwd}/folder: path \`${cwd}/folder\` is not a file`);
    expect(Bun.spawnSync(["mkfifo", join(cwd, "pipe")]).exitCode).toBe(0);
    expect(await failure("*** Begin Patch\n*** Update File: pipe\n@@\n-x\n+y\n*** End Patch", cwd)).toBe(`Failed to read file to update ${cwd}/pipe: path \`${cwd}/pipe\` is not a file`);
  });

  test("an update keeps a byte order mark and refuses a file that isn't UTF-8", async () => {
    const cwd = await dir();
    await writeFile(join(cwd, "bom.txt"), "\uFEFFfirst\nsecond\n");
    expect(await applyPatch("*** Begin Patch\n*** Update File: bom.txt\n@@\n-second\n+changed\n*** End Patch", cwd)).toBe("Success. Updated the following files:\nM bom.txt\n");
    expect(await readFile(join(cwd, "bom.txt"))).toEqual(Buffer.from("\uFEFFfirst\nchanged\n"));
    await writeFile(join(cwd, "binary"), Buffer.from([0xff, 0x0a]));
    expect(await failure("*** Begin Patch\n*** Update File: binary\n@@\n+x\n*** End Patch", cwd)).toBe(`Failed to read file to update ${cwd}/binary: stream did not contain valid UTF-8`);
  });

  test("deleting a link removes the link, and a link to nothing can't be deleted", async () => {
    const cwd = await dir();
    await writeFile(join(cwd, "target.txt"), "kept\n");
    await symlink("target.txt", join(cwd, "link"));
    await symlink("nowhere", join(cwd, "dangling"));
    expect(await applyPatch("*** Begin Patch\n*** Delete File: link\n*** End Patch", cwd)).toBe("Success. Updated the following files:\nD link\n");
    expect(existsSync(join(cwd, "link"))).toBe(false);
    expect(await readFile(join(cwd, "target.txt"), "utf8")).toBe("kept\n");
    expect(await failure("*** Begin Patch\n*** Delete File: dangling\n*** End Patch", cwd)).toBe(`Failed to delete file ${cwd}/dangling`);
    expect(lstatSync(join(cwd, "dangling")).isSymbolicLink()).toBe(true);
  });

  test("a move whose old file is gone by then is refused after writing the new one", async () => {
    const cwd = await dir();
    await mkdir(join(cwd, "folder"));
    await symlink("folder", join(cwd, "link"));
    await writeFile(join(cwd, "folder/inner"), "x\n");
    expect(await failure("*** Begin Patch\n*** Update File: link/inner\n*** Move to: moved\n@@\n-x\n+y\n*** Update File: moved\n*** Move to: folder\n@@\n-y\n+z\n*** End Patch", cwd)).toBe(`Failed to write file ${cwd}/folder`);
    expect(await readFile(join(cwd, "moved"), "utf8")).toBe("y\n");
    expect(existsSync(join(cwd, "folder/inner"))).toBe(false);
  });
});

describe("patchMain", () => {
  async function main(cwd: string, patch: string): Promise<{ code: number | string | null | undefined; stdout: string; stderr: string }> {
    const written = { stdout: "", stderr: "" };
    const stdout = spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      written.stdout += String(chunk);
      return true;
    });
    const stderr = spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      written.stderr += String(chunk);
      return true;
    });
    const before = process.exitCode;
    process.exitCode = 0;
    try {
      await patchMain(cwd, patch);
      return { code: process.exitCode, ...written };
    } finally {
      process.exitCode = before ?? 0;
      stdout.mockRestore();
      stderr.mockRestore();
    }
  }

  test("writes the summary on success and the reason on failure, then fails the process", async () => {
    const cwd = await dir();
    await mkdir(join(cwd, "real"));
    await symlink("real", join(cwd, "via"));
    expect(await main(join(cwd, "via"), "*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch")).toEqual({ code: 0, stdout: "Success. Updated the following files:\nA a.txt\n", stderr: "" });
    expect(await readFile(join(cwd, "real/a.txt"), "utf8")).toBe("hi\n");
    expect(await main(join(cwd, "via"), "*** Begin Patch\n*** Delete File: gone\n*** End Patch")).toEqual({ code: 1, stdout: "", stderr: `Failed to delete file ${cwd}/real/gone\n` });
  });
});

describe("the apply-patch subcommand", () => {
  async function helper(cwd: string, patch: string): Promise<{ code: number; stdout: string; stderr: string }> {
    const child = Bun.spawn([process.execPath, MAIN, "--apply-patch", cwd], { cwd: "/", stdin: new Blob([patch]), stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { code, stdout, stderr };
  }

  test("reads the patch on stdin, applies it in the folder it's given, and reports as Codex's apply_patch does", async () => {
    const cwd = await dir();
    await mkdir(join(cwd, "real"));
    await symlink("real", join(cwd, "via"));
    expect(await helper(join(cwd, "via"), "*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch")).toEqual({ code: 0, stdout: "Success. Updated the following files:\nA a.txt\n", stderr: "" });
    expect(await readFile(join(cwd, "real/a.txt"), "utf8")).toBe("hi\n");
    expect(await helper(join(cwd, "via"), "*** Begin Patch\n*** Delete File: gone\n*** End Patch")).toEqual({ code: 1, stdout: "", stderr: `Failed to delete file ${cwd}/real/gone\n` });
  });

  test("a folder that isn't there fails before anything is read", async () => {
    const cwd = await dir();
    const result = await helper(join(cwd, "absent"), "*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("ENOENT");
    expect(existsSync(join(cwd, "a.txt"))).toBe(false);
  });
});
