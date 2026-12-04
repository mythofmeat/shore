import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

function characterPath(env: Env): string {
  return join(resolveShoreDirs(env).data, "active_character");
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function remove(path: string): void {
  rmSync(path, { force: true });
}

export function readActiveCharacter(env: Env): string | undefined {
  return readTrimmed(characterPath(env));
}

export function writeActiveCharacter(env: Env, character: string): void {
  write(characterPath(env), character);
}

export function clearActiveCharacter(env: Env): void {
  remove(characterPath(env));
}

export function readActiveThread(env: Env, character: string): string | undefined {
  const path = threadPath(env, character);
  return path === undefined ? undefined : readTrimmed(path);
}

export function writeActiveThread(env: Env, character: string, thread: string): void {
  const path = threadPath(env, character);
  if (path !== undefined) write(path, thread);
}

export function clearActiveThread(env: Env, character: string): void {
  const path = threadPath(env, character);
  if (path !== undefined) remove(path);
}
