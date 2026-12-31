import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isFile, resolveShoreDirs, rustJoin, workspaceRoot } from "../src/config/dirs.ts";
import { testTmp } from "./support/tmp.ts";

describe("Shore's folders", () => {
  test("are under $HOME when it is set and not empty, and else under the home the system knows", () => {
    const configOf = (env: Record<string, string>) => resolveShoreDirs(env, () => "/home/known").config;
    expect([configOf({ HOME: "/home/env" }), configOf({ HOME: "" }), configOf({})]).toEqual(["/home/env/.config/shore", "/home/known/.config/shore", "/home/known/.config/shore"]);
  });

  test("are the user's standard ones when the environment names none, with the runtime files among the system's temporary ones", () => {
    expect(resolveShoreDirs({ HOME: "/home/ren" })).toEqual({
      config: "/home/ren/.config/shore", data: "/home/ren/.local/share/shore", cache: "/home/ren/.cache/shore", runtime: join(tmpdir(), "shore"),
    });
  });

  test("can't be found for a user with no home, and saying so names what to set", () => {
    const refusal = (home: string | undefined): string => {
      try {
        resolveShoreDirs({}, () => home);
      } catch (error) {
        return String(error);
      }
      return "found";
    };
    const said = "NoHomeDirectoryError: shore cannot determine a home directory: $XDG_CONFIG_HOME is unset and this user has no home " +
      "(no $HOME and no passwd entry for the uid). Set $SHORE_CONFIG_DIR to an explicit path, or $XDG_CONFIG_HOME, or run as a user the passwd database knows.";
    expect([refusal(undefined), refusal("")]).toEqual([said, said]);
  });

  test("put the characters' workspaces where SHORE_WORKSPACE_DIR says, unless it is empty", () => {
    expect([workspaceRoot({ SHORE_WORKSPACE_DIR: "/srv/work" }), workspaceRoot({ SHORE_WORKSPACE_DIR: "" }), workspaceRoot({})]).toEqual(["/srv/work", undefined, undefined]);
  });
});

describe("joining paths", () => {
  test("adds a slash only where there isn't one, and an absolute part starts again", () => {
    expect([rustJoin("a", "b"), rustJoin("a/", "b"), rustJoin("", "b"), rustJoin("a", "/b", "c")]).toEqual(["a/b", "a/b", "b", "/b/c"]);
  });
});

describe("isFile", () => {
  test("is true for a file and false for a folder or nothing", () => {
    const root = mkdtempSync(testTmp("shore-dirs-"));
    writeFileSync(join(root, "file"), "");
    mkdirSync(join(root, "folder"));
    expect(["file", "folder", "missing"].map((name) => isFile(join(root, name)))).toEqual([true, false, false]);
  });
});
