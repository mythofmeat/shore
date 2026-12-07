import { join, resolve } from "node:path";
import { CharacterUserError } from "./character_user.ts";
import { asCharacterWorkspace, type CharacterWorkspace } from "./character_workspace.ts";
import { InvalidArgs, ToolIoError } from "./errors.ts";
import type { ProcessStreams } from "./process.ts";
import { characterGitIdentity, type ToolInput } from "./workspace.ts";
import type { Texts } from "../texts/texts.ts";
import { workspaceTexts } from "./character_workspace.ts";

export interface BashResult {
  workdir: string;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  prompt_files_changed: string[];
}

const UNREADABLE = new Set(["ENOENT", "EISDIR", "ENOTDIR", "EACCES", "ELOOP"]);

async function promptContents(workspace: CharacterWorkspace, root: string): Promise<(string | undefined)[]> {
  const reads = await workspace.call("readFiles", { paths: workspace.promptFiles.map((path) => join(root, path)) });
  return reads.map((read) => {
    if ("data" in read) return read.data;
    if (UNREADABLE.has(read.error.code ?? "")) return undefined;
    throw Object.assign(new Error(read.error.message), read.error.code === undefined ? {} : { code: read.error.code });
  });
}

async function changedPromptFiles(
  workspace: CharacterWorkspace,
  root: string,
  before: readonly (string | undefined)[],
  deferEdit?: (path: string) => Promise<void> | void,
): Promise<string[]> {
  const after = await promptContents(workspace, root);
  const changed: string[] = [];
  for (const [index, path] of workspace.promptFiles.entries()) {
    if (before[index] === after[index]) continue;
    changed.push(path);
    await deferEdit?.(path);
  }
  return changed;
}

export const BASH_ARGS: readonly string[] = ["--noprofile", "--norc", "-o", "pipefail", "-c"];

export function bashEnvironment(character: string, root: string, workdir: string, extra: Readonly<Record<string, string>> = {}): Record<string, string | undefined> {
  const [name, email] = characterGitIdentity(character);
  return {
    BASH_ENV: undefined, PWD: workdir, SHORE_WORKSPACE_DIR: root,
    GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email,
    ...extra,
  };
}

export function chatLogsEnvironment(chatLogs: string | undefined): Record<string, string> {
  return chatLogs === undefined ? {} : { SHORE_CHAT_LOGS: chatLogs };
}

export interface BashShell {
  env: Readonly<Record<string, string>>;
  pathFirst: string | undefined;
}

export async function handleBash(
  input: ToolInput,
  target: string | CharacterWorkspace,
  character: string,
  signal?: AbortSignal,
  deferEdit?: (path: string) => Promise<void> | void,
  stopped?: (output: ProcessStreams) => void,
  shell?: BashShell,
): Promise<BashResult> {
  signal?.throwIfAborted();
  const command = input["command"] as string;
  const texts = workspaceTexts(target);
  if (command.trim() === "" || command.includes("\0")) throw new InvalidArgs(texts.always("bash_command_form"));
  const requestedDir = input["workdir"] as string | undefined;
  if (requestedDir?.includes("\0") === true) throw new InvalidArgs(texts.always("bash_workdir_form"));
  const workspace = asCharacterWorkspace(target);
  if (workspace.dir === "") throw new InvalidArgs(texts.always("file_no_workspace"));
  const root = resolve(workspace.dir);
  const workdir = resolve(root, requestedDir ?? ".");
  try {
    await workspace.user();
  } catch (error) {
    if (error instanceof CharacterUserError) throw new ToolIoError(error.message);
    throw error;
  }
  await workspace.make(signal);
  const before = await promptContents(workspace, root);
  let changed: string[] = [];
  const execute = async () => {
    try {
      return await workspace.run("bash", [...BASH_ARGS, command], {
        cwd: workdir,
        env: bashEnvironment(character, root, workdir, shell?.env),
        pathFirst: shell?.pathFirst,
        signal,
        stopped,
      });
    } catch (error) {
      signal?.throwIfAborted();
      throw new ToolIoError(texts.always("bash_not_run", { workdir, error: String(error) }));
    }
  };
  let output;
  try {
    output = await execute();
  } finally {
    changed = await changedPromptFiles(workspace, root, before, deferEdit);
  }
  return { workdir, exit_code: output.code, stdout: output.stdout, stderr: output.stderr, prompt_files_changed: changed };
}

export async function withPromptChanges(
  texts: Texts,
  target: string | CharacterWorkspace,
  write: () => Promise<unknown>,
  deferEdit?: (path: string) => Promise<void> | void,
): Promise<unknown> {
  const workspace = asCharacterWorkspace(target);
  const root = resolve(workspace.dir);
  const before = await promptContents(workspace, root);
  let value: unknown;
  let changed: string[] = [];
  try {
    value = await write();
  } finally {
    changed = await changedPromptFiles(workspace, root, before, deferEdit);
  }
  if (changed.length === 0) return value;
  if (typeof value === "string") {
    const note = texts.render("prompt_reload", { files: changed.join(", ") });
    return note === undefined ? value : `${value}\n${note}`;
  }
  return { ...(value as Record<string, unknown>), prompt_files_changed: changed };
}
