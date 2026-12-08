import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";

import type { ContentBlock } from "../../engine/types.ts";
import type { WireMessage } from "../types.ts";
import type { AgySessionSpec } from "./agy_connection.ts";

const BOOK_VERSION = 1;
const SEPARATOR = "\u0000";

export interface AgyThread {
  sessionId: string;
  agent: string;
  count: number;
  chain: string;
}

export type AgyBook = Record<string, AgyThread>;

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 32);
}

function fingerprint(block: ContentBlock): string[] {
  switch (block.type) {
    case "text":
      return block.text.trim() === "" ? [] : [`text:${block.text.trim()}`];
    case "image":
      return [`image:${block.source.media_type}:${digest(block.source.data)}`];
    case "tool_use":
      return [`tool_use:${block.name}:${JSON.stringify(block.input)}`];
    case "tool_result":
      return [`tool_result:${String(block.is_error === true)}:${typeof block.content === "string" ? block.content : block.content.flatMap(fingerprint).join(SEPARATOR)}`];
    default:
      return [];
  }
}

export function agyMessageHash(message: WireMessage): string {
  return digest([message.role, ...message.content.flatMap(fingerprint)].join(SEPARATOR));
}

export function agyChain(hashes: readonly string[]): string {
  return digest(hashes.join(SEPARATOR));
}

export function agyAgentHash(spec: AgySessionSpec): string {
  return digest([spec.systemPrompt, String(spec.mcp === true), (spec.tools ?? []).join(","), spec.cwd ?? ""].join(SEPARATOR));
}

export function continuesThread(thread: AgyThread, agent: string, hashes: readonly string[]): boolean {
  return thread.agent === agent && thread.count < hashes.length && agyChain(hashes.slice(0, thread.count)) === thread.chain;
}

export function readAgyBook(path: string): AgyBook {
  try {
    const stored = JSON.parse(readFileSync(path, "utf8")) as { version?: number; threads?: AgyBook };
    return stored.version === BOOK_VERSION ? stored.threads ?? {} : {};
  } catch {
    return {};
  }
}

export function writeAgyBook(path: string, book: AgyBook): void {
  writeFileSync(`${path}.tmp`, JSON.stringify({ version: BOOK_VERSION, threads: book }));
  renameSync(`${path}.tmp`, path);
}
