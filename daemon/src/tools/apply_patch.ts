import { CharacterUserError } from "./character_user.ts";
import { asCharacterWorkspace, type CharacterWorkspace } from "./character_workspace.ts";
import { InvalidArgs, ToolIoError } from "./errors.ts";
import { helperCommand } from "./workspace_helper.ts";
import { APPLY_PATCH_FLAG } from "./workspace_helper_flag.ts";
import { isCompiledDaemon } from "../llm/providers/claude_code.ts";
import { resolve } from "node:path";

export async function handleApplyPatch(input: Record<string, unknown>, target: string | CharacterWorkspace, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted();
  const patch = input.patch as string;
  const workspace = asCharacterWorkspace(target);
  const texts = workspace.texts;
  if (patch.trim() === "" || patch.includes("\0")) throw new InvalidArgs(texts.always("patch_form"));
  if (workspace.dir === "") throw new InvalidArgs(texts.always("file_no_workspace"));
  const workdir = resolve(workspace.dir);
  try {
    await workspace.user();
  } catch (error) {
    if (error instanceof CharacterUserError) throw new ToolIoError(texts.always("patch_user_error", { error: error.message }));
    throw error;
  }
  await workspace.make(signal);
  const [command = process.execPath, ...args] = helperCommand(isCompiledDaemon(), APPLY_PATCH_FLAG);
  try {
    const result = await workspace.run(command, [...args, workdir], { cwd: "/", stdin: patch, signal });
    return {
      workdir, exit_code: result.code, stdout: result.stdout, stderr: result.stderr,
      ...(result.code === 0 ? {} : { warning: texts.render("patch_warning") }),
    };
  } catch (error) {
    throw new ToolIoError(texts.always("patch_helper_failed", { error: String(error) }));
  }
}
