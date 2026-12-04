import { expect, spyOn, test } from "bun:test";
import { mkdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";

import { handleApplyPatch } from "../src/tools/apply_patch.ts";
import { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

async function workspace(): Promise<CharacterWorkspace> {
  const dir = testTmp(`apply-patch-${crypto.randomUUID()}`);
  await mkdir(dir, { recursive: true });
  return new CharacterWorkspace(dir);
}

const message = async (work: Promise<unknown>): Promise<string> => String(await rejectionOf(work));

test("a patch that is blank or has a NUL byte, or one with no workspace to go in, is refused", async () => {
  const at = await workspace();
  const form = "InvalidArgs: invalid args: patch must be a non-empty string without NUL bytes";
  expect(await message(handleApplyPatch({ patch: "  \n" }, at))).toBe(form);
  expect(await message(handleApplyPatch({ patch: "*** Begin Patch\0" }, at))).toBe(form);
  expect(await message(handleApplyPatch({ patch: "*** Begin Patch" }, ""))).toBe("InvalidArgs: invalid args: workspace not configured");
});

test("a stop before the patch starts is passed on as it is", async () => {
  const stop = new Error("stopped");
  expect(await rejectionOf(handleApplyPatch({ patch: "*** Begin Patch" }, await workspace(), AbortSignal.abort(stop)))).toBe(stop);
});

test("the daemon applies the patch itself, started from / with the workspace as its argument", async () => {
  const at = await workspace();
  const dir = await realpath(at.dir);
  const patch = "*** Begin Patch\n*** Add File: new.txt\n+hi\n*** End Patch";
  const run = spyOn(at, "run");
  try {
    expect(await handleApplyPatch({ patch }, at)).toEqual({ workdir: at.dir, exit_code: 0, stdout: "Success. Updated the following files:\nA new.txt\n", stderr: "" });
    expect(run).toHaveBeenCalledWith(process.execPath, [join(import.meta.dir, "../src/daemon/main.ts"), "--apply-patch", at.dir], { cwd: "/", stdin: patch, signal: undefined });
  } finally {
    run.mockRestore();
  }
  expect(await readFile(join(dir, "new.txt"), "utf8")).toBe("hi\n");
  expect(await handleApplyPatch({ patch: "*** Begin Patch\n*** Delete File: absent\n*** End Patch" }, at)).toEqual({
    workdir: at.dir, exit_code: 1, stdout: "", stderr: `Failed to delete file ${dir}/absent\n`,
    warning: "Patch failed. Native patch application is sequential: earlier changes may remain. Inspect affected files before retrying.",
  });
});

test("a patch helper that can't be started is refused saying so", async () => {
  const at = await workspace();
  const run = spyOn(at, "run").mockRejectedValueOnce(new Error("spawn failed"));
  try {
    expect(await message(handleApplyPatch({ patch: "*** Begin Patch" }, at))).toBe("ToolIoError: io: Patch helper failed: Error: spawn failed. Earlier changes may remain if application started; inspect affected files before retrying.");
  } finally {
    run.mockRestore();
  }
});

test("a patch for a character whose tools user can't be found changes nothing and says why, and any other failure to look the user up is passed on", async () => {
  const dir = (await workspace()).dir;
  const elsewhere = new CharacterWorkspace(dir, { user: "no-such-user-shore-test", passEnv: [], noNewPrivs: true, checkLimitMs: 1000 });
  expect(await message(handleApplyPatch({ patch: "*** Begin Patch" }, elsewhere))).toBe("ToolIoError: io: tools.user names no-such-user-shore-test, but this system has no user by that name No files changed.");
  const at = new CharacterWorkspace(join(dir, "."));
  const broken = new Error("passwd is unreadable");
  const user = spyOn(at, "user").mockRejectedValueOnce(broken);
  try {
    expect(await rejectionOf(handleApplyPatch({ patch: "*** Begin Patch" }, at))).toBe(broken);
  } finally {
    user.mockRestore();
  }
});
