import { describe, expect, test } from "bun:test";

import { parsePatch, PatchFailure, type Chunk, type Hunk } from "../src/tools/patch/parse.ts";

const HEADERS = "Valid hunk headers: '*** Add File: {path}', '*** Delete File: {path}', '*** Update File: {path}'";
const FIRST_LINE = "Invalid patch: The first line of the patch must be '*** Begin Patch'";
const LAST_LINE = "Invalid patch: The last line of the patch must be '*** End Patch'";

function failure(patch: string): string {
  try {
    parsePatch(patch);
  } catch (error) {
    expect(error).toBeInstanceOf(PatchFailure);
    return String(error);
  }
  throw new Error("the patch parsed");
}

function chunk(oldLines: string[], newLines: string[], context?: string, endOfFile = false): Chunk {
  return { context, oldLines, newLines, endOfFile };
}

function update(path: string, chunks: Chunk[], moveTo?: string): Hunk {
  return { kind: "update", path, moveTo, chunks };
}

describe("Codex's parser cases", () => {
  test("a patch must start with Begin Patch and end with End Patch, with spaces around either allowed", () => {
    expect(failure("bad")).toBe(FIRST_LINE);
    expect(failure("*** Begin Patch\nbad")).toBe(LAST_LINE);
    expect(parsePatch("*** Begin Patch \n*** Add File: foo\n+hi\n *** End Patch")).toEqual([{ kind: "add", path: "foo", contents: "hi\n" }]);
    expect(parsePatch("*** Begin Patch\n*** End Patch")).toEqual([]);
  });

  test("an update hunk with no chunks is refused at its header's line", () => {
    expect(failure("*** Begin Patch\n*** Update File: test.py\n*** End Patch")).toBe("Invalid patch hunk on line 2: Update file hunk for path 'test.py' is empty");
  });

  test("add, delete and update hunks with a move and a context line are read in order", () => {
    const patch = "*** Begin Patch\n*** Add File: path/add.py\n+abc\n+def\n*** Delete File: path/delete.py\n*** Update File: path/update.py\n*** Move to: path/update2.py\n@@ def f():\n-    pass\n+    return 123\n*** End Patch";
    expect(parsePatch(patch)).toEqual([
      { kind: "add", path: "path/add.py", contents: "abc\ndef\n" },
      { kind: "delete", path: "path/delete.py" },
      update("path/update.py", [chunk(["    pass"], ["    return 123"], "def f():")], "path/update2.py"),
    ]);
  });

  test("an update hunk ends at the next hunk's header", () => {
    expect(parsePatch("*** Begin Patch\n*** Update File: file.py\n@@\n+line\n*** Add File: other.py\n+content\n*** End Patch")).toEqual([
      update("file.py", [chunk([], ["line"])]),
      { kind: "add", path: "other.py", contents: "content\n" },
    ]);
  });

  test("the first chunk of an update needs no @@ line", () => {
    expect(parsePatch("*** Begin Patch\n*** Update File: file2.py\n import foo\n+bar\n*** End Patch")).toEqual([update("file2.py", [chunk(["import foo"], ["import foo", "bar"])])]);
  });

  test("End of File marks the chunk, and blank lines after it are ignored", () => {
    expect(parsePatch("*** Begin Patch\n*** Update File: file.txt\n@@\n+quux\n*** End of File\n\n*** End Patch")).toEqual([update("file.txt", [chunk([], ["quux"], undefined, true)])]);
  });

  test("a patch wrapped in a heredoc is unwrapped when the quotes match", () => {
    const patch = "*** Begin Patch\n*** Update File: file2.py\n import foo\n+bar\n*** End Patch";
    const hunks = [update("file2.py", [chunk(["import foo"], ["import foo", "bar"])])];
    expect(parsePatch(`<<EOF\n${patch}\nEOF\n`)).toEqual(hunks);
    expect(parsePatch(`<<'EOF'\n${patch}\nEOF\n`)).toEqual(hunks);
    expect(parsePatch(`<<"EOF"\n${patch}\nEOF\n`)).toEqual(hunks);
    expect(failure(`<<"EOF'\n${patch}\nEOF\n`)).toBe(FIRST_LINE);
    expect(failure("<<EOF\n*** Begin Patch\n*** Update File: file2.py\nEOF\n")).toBe(LAST_LINE);
  });

  test("an environment ID after Begin Patch is accepted once and must not be blank", () => {
    expect(parsePatch("*** Begin Patch\n*** Environment ID: remote\n*** Add File: hello.txt\n+hello\n*** End Patch")).toEqual([{ kind: "add", path: "hello.txt", contents: "hello\n" }]);
    expect(failure("*** Begin Patch\n*** Environment ID:   \n*** Add File: hello.txt\n+hello\n*** End Patch")).toBe("Invalid patch: apply_patch environment_id cannot be empty");
  });

  test("an indented update header inside an update hunk is a context line", () => {
    expect(parsePatch("*** Begin Patch\n*** Update File: a.txt\n@@\n-old a\n+new a\n *** Update File: b.txt\n@@\n-old b\n+new b\n*** End Patch")).toEqual([
      update("a.txt", [chunk(["old a", "*** Update File: b.txt"], ["new a", "*** Update File: b.txt"]), chunk(["old b"], ["new b"])]),
    ]);
  });

  test("a bare empty line in an update hunk is an empty context line", () => {
    expect(parsePatch("*** Begin Patch\n*** Update File: file.txt\n@@\n context before\n\n context after\n*** End Patch")).toEqual([
      update("file.txt", [chunk(["context before", "", "context after"], ["context before", "", "context after"])]),
    ]);
  });

  test("CRLF line endings are read as LF, and a doubled CR is stripped twice as Codex's line reader does", () => {
    const hunks = [update("file.txt", [chunk(["old"], ["new"])])];
    expect(parsePatch("*** Begin Patch\r\n*** Update File: file.txt\r\n@@\r\n-old\r\n+new\r\n*** End Patch\r\n")).toEqual(hunks);
    expect(parsePatch("*** Begin Patch\r\n*** Update File: file.txt\r\n@@\r\n-old\r\r\n+new\r\n*** End Patch\r\n")).toEqual(hunks);
    expect(parsePatch("*** Begin Patch\n*** Update File: file.txt\n@@\n-old\r\r\r\n+new\n*** End Patch")).toEqual([update("file.txt", [chunk(["old\r"], ["new"])])]);
  });

  test("anything but blank lines after End Patch is refused", () => {
    expect(failure("*** Begin Patch\n*** Add File: file.txt\n+hello\n*** End Patch\nextra\n*** End Patch")).toBe(LAST_LINE);
    expect(parsePatch("*** Begin Patch\n*** Add File: file.txt\n+hello\n*** End Patch\n \t\n*** End Patch")).toEqual([{ kind: "add", path: "file.txt", contents: "hello\n" }]);
  });

  test("each malformed hunk is refused with its line number", () => {
    expect(failure("*** Begin Patch\nbad\n*** End Patch")).toBe(`Invalid patch hunk on line 2: 'bad' is not a valid hunk header. ${HEADERS}`);
    expect(failure("*** Begin Patch\n*** Add File: file.txt\nbad\n*** End Patch")).toBe(`Invalid patch hunk on line 3: 'bad' is not a valid hunk header. ${HEADERS}`);
    expect(failure("*** Begin Patch\n*** Delete File: file.txt\nbad\n*** End Patch")).toBe(`Invalid patch hunk on line 3: 'bad' is not a valid hunk header. ${HEADERS}`);
    expect(failure("*** Begin Patch\n*** Update File: old.txt\n*** Move to: new.txt\n*** Delete File: other.txt\n*** End Patch")).toBe("Invalid patch hunk on line 2: Update file hunk for path 'old.txt' is empty");
    expect(failure("*** Begin Patch\n*** Update File: file.txt\n@@\n*** End Patch")).toBe("Invalid patch hunk on line 4: Update hunk does not contain any lines");
    expect(failure("*** Begin Patch\n*** Update File: file.txt\n@@\n*** End of File\n*** End Patch")).toBe("Invalid patch hunk on line 4: Update hunk does not contain any lines");
    expect(failure("*** Begin Patch\n*** Update File: file.txt\n@@\n@@\n*** End Patch")).toBe("Invalid patch hunk on line 4: Unexpected line found in update hunk: '@@'. Every line should start with ' ' (context line), '+' (added line), or '-' (removed line)");
    expect(failure("*** Begin Patch\n*** Update File: file.txt\n@@\n-old\nbad\n*** End Patch")).toBe("Invalid patch hunk on line 5: Expected update hunk to start with a @@ context marker, got: 'bad'");
    expect(failure("*** Begin Patch\n*** Update File: file.txt\n@@\n*** Update File: other.txt\n*** End Patch")).toBe("Invalid patch hunk on line 4: Unexpected line found in update hunk: '*** Update File: other.txt'. Every line should start with ' ' (context line), '+' (added line), or '-' (removed line)");
  });
});

describe("the rest of the format", () => {
  test("a blank patch, or one of only spaces, is missing its End Patch", () => {
    expect(failure("")).toBe(LAST_LINE);
    expect(failure(" \n\t")).toBe(LAST_LINE);
    expect(failure("*** Begin Patch")).toBe(LAST_LINE);
  });

  test("a heredoc needs four lines and a last line ending in EOF", () => {
    expect(parsePatch("<<EOF\n*** Begin Patch\n*** End Patch\nEOF")).toEqual([]);
    expect(parsePatch("<<EOF\n*** Begin Patch\n*** End Patch\nREOF")).toEqual([]);
    expect(failure("<<EOF\n*** Begin Patch\n*** End Patch\nEND")).toBe(FIRST_LINE);
    expect(failure("<<EOF\n*** End Patch\nEOF")).toBe(FIRST_LINE);
    expect(failure("<< EOF\n*** Begin Patch\n*** End Patch\nEOF")).toBe(FIRST_LINE);
    expect(failure("<<EOF\nbad\n*** End Patch\nEOF")).toBe(FIRST_LINE);
  });

  test("an environment ID is read only right after Begin Patch, and only once", () => {
    expect(failure("*** Begin Patch\n*** Environment ID: a\n*** Environment ID: b\n*** End Patch")).toBe("Invalid patch: apply_patch environment_id cannot be specified more than once");
    expect(failure("*** Begin Patch\n*** Delete File: a\n*** Environment ID: b\n*** End Patch")).toBe(`Invalid patch hunk on line 3: '*** Environment ID: b' is not a valid hunk header. ${HEADERS}`);
    expect(parsePatch("*** Begin Patch\n  *** Environment ID: a  \n*** End Patch")).toEqual([]);
  });

  test("an added file takes only + lines, kept as they are, and its header may be padded", () => {
    expect(parsePatch("*** Begin Patch\n  *** Add File: a b.txt  \n+ one \n+\n*** End Patch")).toEqual([{ kind: "add", path: "a b.txt", contents: " one \n\n" }]);
    expect(parsePatch("*** Begin Patch\n*** Add File: empty\n*** End Patch")).toEqual([{ kind: "add", path: "empty", contents: "" }]);
    expect(failure("*** Begin Patch\n*** Add File: a\n -x\n*** End Patch")).toBe(`Invalid patch hunk on line 3: '-x' is not a valid hunk header. ${HEADERS}`);
    expect(failure("*** Begin Patch\n*** Delete File: a\n+x\n*** End Patch")).toBe(`Invalid patch hunk on line 3: '+x' is not a valid hunk header. ${HEADERS}`);
    expect(failure("*** Begin Patch\n+x\n*** End Patch")).toBe(`Invalid patch hunk on line 2: '+x' is not a valid hunk header. ${HEADERS}`);
  });

  test("+ lines after an update hunk and a later add belong to the add", () => {
    expect(parsePatch("*** Begin Patch\n*** Update File: a\n-x\n*** Add File: b\n+y\n*** Delete File: c\n*** End Patch")).toEqual([
      update("a", [chunk(["x"], [])]),
      { kind: "add", path: "b", contents: "y\n" },
      { kind: "delete", path: "c" },
    ]);
  });

  test("hunk headers inside an update hunk are read with only their end trimmed", () => {
    expect(parsePatch("*** Begin Patch\n*** Update File: a\n-x\n*** Delete File: b  \n*** End Patch  ")).toEqual([update("a", [chunk(["x"], [])]), { kind: "delete", path: "b" }]);
    expect(failure("*** Begin Patch\n*** Update File: a\n-x\n\t*** End Patch\n*** End Patch")).toBe("Invalid patch hunk on line 4: Expected update hunk to start with a @@ context marker, got: '\t*** End Patch'");
  });

  test("an update hunk left with no chunks is refused at whichever header follows it", () => {
    const empty = "Invalid patch hunk on line 2: Update file hunk for path 'a' is empty";
    expect(failure("*** Begin Patch\n*** Update File: a\n*** End Patch\n\n*** End Patch")).toBe(empty);
    expect(failure("*** Begin Patch\n*** Update File: a\n*** Add File: b\n+x\n*** End Patch")).toBe(empty);
    expect(failure("*** Begin Patch\n*** Update File: a\n*** Update File: b\n-x\n*** End Patch")).toBe(empty);
  });

  test("after an end-of-file chunk only a new @@ chunk may follow", () => {
    expect(parsePatch("*** Begin Patch\n*** Update File: f\n@@\n-a\n+A\n*** End of File\n@@\n-b\n+B\n*** End Patch")).toEqual([update("f", [chunk(["a"], ["A"], undefined, true), chunk(["b"], ["B"])])]);
    expect(failure("*** Begin Patch\n*** Update File: f\n@@\n-a\n+A\n*** End of File\n-b\n*** End Patch")).toBe("Invalid patch hunk on line 7: Expected update hunk to start with a @@ context marker, got: '-b'");
  });

  test("an End of File before any chunk is ignored", () => {
    expect(parsePatch("*** Begin Patch\n*** Update File: f\n*** End of File\n-a\n*** End Patch")).toEqual([update("f", [chunk(["a"], [])])]);
  });

  test("a move is read only before the first chunk, and only once", () => {
    expect(parsePatch("*** Begin Patch\n*** Update File: a\n*** Move to: b  \n-x\n*** End Patch")).toEqual([update("a", [chunk(["x"], [])], "b")]);
    expect(failure("*** Begin Patch\n*** Update File: a\n*** Move to: b\n*** Move to: c\n-x\n*** End Patch")).toBe("Invalid patch hunk on line 4: Unexpected line found in update hunk: '*** Move to: c'. Every line should start with ' ' (context line), '+' (added line), or '-' (removed line)");
    expect(failure("*** Begin Patch\n*** Update File: a\n-x\n*** Move to: b\n*** End Patch")).toBe("Invalid patch hunk on line 4: Expected update hunk to start with a @@ context marker, got: '*** Move to: b'");
  });
});
