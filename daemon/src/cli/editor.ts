import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Env } from "./terminal.ts";

const SHELL_METACHARACTERS = /[|&;<>()$`\\"' \t\n*?[#~=%]/;

export function chosenEditor(env: Env): string {
  return [env["VISUAL"], env["EDITOR"]].map((value) => value?.trim() ?? "").find((value) => value !== "") ?? "vi";
}

export function editorCommand(editor: string, path: string): string[] {
  return SHELL_METACHARACTERS.test(editor) ? ["sh", "-c", `${editor} "$@"`, editor, path] : [editor, path];
}

function contents(path: string): string {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

export async function editText(editor: string, seed: string, folder: string = tmpdir()): Promise<string> {
  const path = join(folder, `shore-${randomUUID()}.md`);
  const start = seed.trimEnd();
  writeFileSync(path, start === "" ? "" : `${start}\n`, { flag: "wx", mode: 0o600 });
  try {
    let child: Bun.Subprocess;
    try {
      child = Bun.spawn(editorCommand(editor, path), { stdio: ["inherit", "inherit", "inherit"] });
    } catch (error) {
      throw new Error(`could not run the editor \`${editor}\`: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    return (await child.exited) === 0 ? contents(path) : "";
  } finally {
    rmSync(path, { force: true });
  }
}

export function editedText(current: string, edited: string): string | undefined {
  const saved = edited.trim();
  return saved === "" || saved === current.trim() ? undefined : saved;
}
