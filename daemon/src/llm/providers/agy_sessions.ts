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

export interface AgyStore {
  threads: AgyBook;
  snapshots: Record<string, AgyThread[]>;
}

export const AGY_SNAPSHOTS_KEPT = 5;

const FOOTPRINT_SEPARATOR = "\u0001";

export function agyTurnFootprint(key: string, before: number): string {
  return `${key}${FOOTPRINT_SEPARATOR}${String(before)}`;
}

export function agyFootprintParts(value: string): { key: string; before: number } | undefined {
  const cut = value.lastIndexOf(FOOTPRINT_SEPARATOR);
  const before = Number(value.slice(cut + 1));
  return cut === -1 || !Number.isInteger(before) ? undefined : { key: value.slice(0, cut), before };
}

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

export function samePoint(a: AgyThread, b: AgyThread): boolean {
  return a.agent === b.agent && a.chain === b.chain;
}

export function snapshotFor(snapshots: readonly AgyThread[], agent: string, hashes: readonly string[]): AgyThread | undefined {
  return snapshots.filter((snapshot) => continuesThread(snapshot, agent, hashes)).toSorted((a, b) => b.count - a.count)[0];
}

export function keptSnapshots(snapshots: readonly AgyThread[], added: AgyThread): { kept: AgyThread[]; dropped: AgyThread[] } {
  const all = [...snapshots, added];
  const cut = Math.max(0, all.length - AGY_SNAPSHOTS_KEPT);
  return { kept: all.slice(cut), dropped: all.slice(0, cut) };
}

export function readAgyStore(path: string): AgyStore {
  try {
    const stored = JSON.parse(readFileSync(path, "utf8")) as { version?: number; threads?: AgyBook; snapshots?: Record<string, AgyThread[]> };
    if (stored.version !== BOOK_VERSION) return { threads: {}, snapshots: {} };
    return { threads: stored.threads ?? {}, snapshots: stored.snapshots ?? {} };
  } catch {
    return { threads: {}, snapshots: {} };
  }
}

export function readAgyBook(path: string): AgyBook {
  return readAgyStore(path).threads;
}

export function writeAgyStore(path: string, store: AgyStore): void {
  writeFileSync(`${path}.tmp`, JSON.stringify({ version: BOOK_VERSION, threads: store.threads, snapshots: store.snapshots }));
  renameSync(`${path}.tmp`, path);
}
