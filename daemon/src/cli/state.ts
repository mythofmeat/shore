import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { resolveShoreDirs } from "../config/dirs.ts";
import type { Env } from "./terminal.ts";

function readTrimmed(path: string): string | undefined {
  try {
    const text = readFileSync(path, "utf8").trim();
    return text === "" ? undefined : text;
  } catch {
    return undefined;
  }
}

function threadPath(env: Env, character: string): string | undefined {
  if (character === "" || character === "." || character === ".." || /[/\\]/.test(character)) return undefined;
  return join(resolveShoreDirs(env).data, "active_thread", character);
}

export function readActiveCharacter(env: Env): string | undefined {
  return readTrimmed(join(resolveShoreDirs(env).data, "active_character"));
}

export function readActiveThread(env: Env, character: string): string | undefined {
  const path = threadPath(env, character);
  return path === undefined ? undefined : readTrimmed(path);
}

export function writeActiveThread(env: Env, character: string, thread: string): void {
  const path = threadPath(env, character);
  if (path === undefined) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, thread);
}
