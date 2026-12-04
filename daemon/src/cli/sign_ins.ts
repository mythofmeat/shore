import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { resolveShoreDirs } from "../config/dirs.ts";
import { compareByCodePoint } from "../util/sort.ts";
import { DaemonError } from "./failure.ts";
import type { Env } from "./terminal.ts";

export function signInsPath(env: Env): string {
  return join(resolveShoreDirs(env).config, "sign-ins.toml");
}

function readSignIns(path: string): Map<string, string> {
  try {
    const parsed = Bun.TOML.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const entries = Object.entries(parsed);
    return entries.every((entry): entry is [string, string] => typeof entry[1] === "string") ? new Map(entries) : new Map<string, string>();
  } catch {
    return new Map<string, string>();
  }
}

export function credentialFor(path: string, origin: string): string {
  const token = readSignIns(path).get(origin)?.trim() ?? "";
  if (token === "") throw new DaemonError("unauthorized", `this CLI isn't signed in to ${origin}. Run \`shore sign-in ${origin}\` and give the daemon's password.`);
  return token;
}

const ESCAPES: Readonly<Record<string, string>> = { "\b": "\\b", "\t": "\\t", "\n": "\\n", "\f": "\\f", "\r": "\\r", "\"": "\\\"", "\\": "\\\\" };

function quoted(text: string): string {
  let escaped = "";
  for (const character of text) {
    const code = character.charCodeAt(0);
    escaped += ESCAPES[character] ?? (code < 0x20 || code === 0x7F ? `\\u${code.toString(16).toUpperCase().padStart(4, "0")}` : character);
  }
  return `"${escaped}"`;
}

export function tomlTable(entries: ReadonlyMap<string, string>): string {
  return [...entries]
    .sort(([a], [b]) => compareByCodePoint(a, b))
    .map(([key, value]) => `${/^[A-Za-z0-9_-]+$/.test(key) ? key : quoted(key)} = ${quoted(value)}\n`)
    .join("");
}

export function saveSignIn(path: string, origin: string, token: string): void {
  const signIns = readSignIns(path);
  signIns.set(origin, token);
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.sign-ins-${randomUUID()}.toml`);
  try {
    writeFileSync(temporary, tomlTable(signIns), { mode: 0o600, flush: true });
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}
