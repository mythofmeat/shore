import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, linkSync, lstatSync, openSync, rmSync, statSync, writeSync, type Stats } from "node:fs";
import { dirname, join, resolve } from "node:path";

import type { ExportCharacterResult } from "../protocol/operations.ts";
import type { Connection } from "./connection.ts";
import type { Terminal } from "./terminal.ts";
import { bytes } from "./vocab.ts";

function stat(path: string, follow: boolean): Stats | undefined {
  try {
    return follow ? statSync(path) : lstatSync(path);
  } catch {
    return undefined;
  }
}

export function archiveTarget(output: string | undefined, character: string): string {
  const target = resolve(output ?? `${character}.shore.tar`);
  if (stat(target, false) !== undefined) throw new Error(`refusing to overwrite ${target}`);
  if (stat(dirname(target), true)?.isDirectory() !== true) throw new Error(`parent directory does not exist for ${target}`);
  return target;
}

export function status(terminal: Terminal, text: string): void {
  if (terminal.errIsTerminal) terminal.err(`${text}\n`);
}

export function progress(terminal: Terminal, verb: string, done: number, total: number): void {
  if (!terminal.errIsTerminal) return;
  const percent = total === 0 ? 100 : Math.min(Math.floor((done * 100) / total), 100);
  terminal.err(`\r\u001B[2K${verb} ${bytes(done)} of ${bytes(total)} (${String(percent)}%)${done >= total ? "\n" : ""}`);
}

export async function fetched(connection: Connection, terminal: Terminal, transfer: string, total: number, directory: string): Promise<string> {
  const partial = join(directory, `.shore-download-${randomUUID()}`);
  const file = openSync(partial, "wx", 0o600);
  try {
    try {
      let received = 0;
      for await (const chunk of await connection.download(transfer)) {
        writeSync(file, chunk);
        received += chunk.byteLength;
        progress(terminal, "Downloading", received, total);
      }
      if (received !== total) throw new Error(`incomplete download: received ${String(received)} of ${String(total)} bytes`);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
  } catch (error) {
    rmSync(partial);
    throw error;
  }
  return partial;
}

async function download(connection: Connection, terminal: Terminal, transfer: string, total: number, target: string): Promise<void> {
  const partial = await fetched(connection, terminal, transfer, total, dirname(target));
  try {
    linkSync(partial, target);
  } finally {
    rmSync(partial);
  }
}

export async function exportTo(connection: Connection, terminal: Terminal, character: string, target: string): Promise<ExportCharacterResult> {
  status(terminal, `Preparing export for ${character}...`);
  const data = await connection.operation("export_character", { character }, terminal);
  const transfer = data.transfer ?? undefined;
  if (transfer === undefined) throw new Error("daemon did not return a download transfer token");
  await download(connection, terminal, transfer, data.bytes, target);
  return data;
}

export function withProgress(terminal: Terminal, source: ReadableStream<Uint8Array>, total: number, verb: string, before = 0): ReadableStream<Uint8Array> {
  let sent = before;
  return source.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform: (chunk, controller) => {
      sent += chunk.byteLength;
      progress(terminal, verb, sent, total);
      controller.enqueue(chunk);
    },
  }));
}

export async function uploaded(connection: Connection, terminal: Terminal, source: ReadableStream<Uint8Array>, total: number, verb: string): Promise<string> {
  if (total === 0) throw new Error("cannot upload empty payload");
  return await connection.upload(withProgress(terminal, source, total, verb));
}
