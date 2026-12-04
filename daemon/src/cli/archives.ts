import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, linkSync, lstatSync, openSync, rmSync, statSync, writeSync, type Stats } from "node:fs";
import { dirname, join, resolve } from "node:path";

import type { Connection } from "./connection.ts";
import type { Terminal } from "./terminal.ts";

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
  if (stat(dirname(target), true)?.isDirectory() !== true) throw new Error(`no directory to write ${target} into`);
  return target;
}

export function status(terminal: Terminal, text: string): void {
  if (terminal.errIsTerminal) terminal.err(`${text}\n`);
}

export function progress(terminal: Terminal, verb: string, done: number, total: number): void {
  if (!terminal.errIsTerminal) return;
  const percent = total === 0 ? 100 : Math.min(Math.floor((done * 100) / total), 100);
  terminal.err(`\r${verb} ${String(Math.floor(done / 1_000_000))} of ${String(Math.floor(total / 1_000_000))} MB (${String(percent)}%)${done >= total ? "\n" : ""}`);
}

async function download(connection: Connection, terminal: Terminal, transfer: string, total: number, target: string): Promise<void> {
  const partial = join(dirname(target), `.shore-download-${randomUUID()}`);
  const file = openSync(partial, "wx", 0o600);
  try {
    try {
      let received = 0;
      for await (const chunk of await connection.download(transfer)) {
        writeSync(file, chunk);
        received += chunk.byteLength;
        progress(terminal, "Downloading", received, total);
      }
      if (received !== total) throw new Error(`the daemon sent ${String(received)} of the export's ${String(total)} bytes`);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    linkSync(partial, target);
  } finally {
    rmSync(partial);
  }
}

export async function exportTo(connection: Connection, terminal: Terminal, character: string, target: string): Promise<void> {
  status(terminal, `Packing ${character} on the daemon...`);
  const data = await connection.operation("export_character", { character }, terminal);
  const transfer = data.transfer ?? undefined;
  if (transfer === undefined) throw new Error("the daemon kept the export instead of offering it for download");
  await download(connection, terminal, transfer, data.bytes, target);
}
