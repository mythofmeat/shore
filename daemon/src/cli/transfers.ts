import { randomUUID } from "node:crypto";
import { rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import type { ArchiveImported, BackupExported } from "../protocol/operations.ts";
import { archiveTarget, exportTo, fetched, status, uploaded } from "./archives.ts";
import type { Connection } from "./connection.ts";
import { connect } from "./session.ts";
import { flag, optional, text, type CommandSpec, type Invocation } from "./spec.ts";
import { printJson, type Terminal } from "./terminal.ts";
import { bytes } from "./vocab.ts";

const BACKUP_FOLDER = "shore-backup";

function saved(data: object, archive: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries({ ...data, archive }).filter(([key]) => key !== "transfer"));
}

export function backupSummary(data: BackupExported, incremental: boolean): string {
  if (!incremental) return `Downloaded everything (${bytes(data.bytes)}); exporting to this folder again only sends what changed`;
  return `Changed since the last export: ${String(data.files_sent)} of ${String(data.files)} files and ${String(data.blocks_sent)} of ${String(data.blocks)} database blocks (${bytes(data.bytes)} downloaded)`;
}

export function importText(data: ArchiveImported, archive: string): string {
  const lines = data.characters.map((character) => `Imported character ${character}`);
  if (data.skipped.length > 0) lines.push(`Left alone, already here: ${data.skipped.join(", ")}`);
  if (data.restored.length > 0) lines.push("Restored:", ...data.restored.map((path) => `  ${path}`));
  if (data.kept.length > 0) lines.push("Kept the daemon's own copy of:", ...data.kept.map((path) => `  ${path}`));
  if (data.secrets_left_out === true) lines.push("This backup left out the provider keys stored on the daemon; add them again with `shore provider auth add <provider>`");
  if (data.characters.length === 0 && data.restored.length === 0) lines.push(`Nothing to import: everything in ${archive} is already here`);
  return lines.map((line) => `${line}\n`).join("");
}

async function exportCharacter(invocation: Invocation, asked: string | undefined): Promise<void> {
  const { terminal } = invocation;
  const { connection, character } = await connect(invocation);
  const name = asked ?? character;
  const target = archiveTarget(text(invocation, "output"), name);
  const data = await exportTo(connection, terminal, name, target);
  if (flag(invocation, "json")) printJson(terminal, saved(data, target));
  else terminal.out(`Exported ${name} to ${target} (${bytes(data.bytes)})\n`);
}

async function backUp(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const { baseManifest, commitUpdate, prepareFolder } = await import("./backups.ts");
  const folder = resolve(text(invocation, "output") ?? BACKUP_FOLDER);
  status(terminal, `Checking the backup in ${folder}...`);
  const previous = prepareFolder(folder, flag(invocation, "full"));
  const listing = previous === undefined ? undefined : baseManifest(previous);
  const base = listing === undefined ? undefined : await uploaded(connection, terminal, new Blob([listing]).stream(), listing.length, "Sending what the folder holds");
  status(terminal, previous === undefined ? "Collecting everything for the first export into this folder..." : "Collecting what changed since the last export...");
  const data = await connection.operation("export_backup", { ...optional("base", base), ...optional("include_secrets", flag(invocation, "include-secrets") || undefined) }, terminal);
  const delta = await fetched(connection, terminal, data.transfer, data.bytes, folder);
  status(terminal, "Updating the folder...");
  const manifest = commitUpdate(folder, delta);
  if (flag(invocation, "json")) {
    printJson(terminal, saved(data, folder));
    return;
  }
  const names = manifest.characters.length === 0 ? "no characters" : manifest.characters.join(", ");
  terminal.out(`Backed up ${names} and the global configuration to ${folder}\n${backupSummary(data, previous !== undefined)}\n`);
  if (data.secrets_left_out === true) terminal.out("The provider keys stored on the daemon were left out; --include-secrets backs them up too, in plain text\n");
}

async function uploadFile(connection: Connection, terminal: Terminal, path: string): Promise<string> {
  return await uploaded(connection, terminal, Bun.file(path).stream(), statSync(path).size, "Uploading");
}

async function uploadFolder(connection: Connection, terminal: Terminal, folder: string): Promise<string> {
  const { openBackup, writeRestoreArchive } = await import("./backups.ts");
  const backup = openBackup(folder);
  if (backup === undefined) throw new Error(`${folder} is not a Shore backup folder`);
  const archive = join(dirname(resolve(folder)), `.shore-restore-${randomUUID()}`);
  status(terminal, "Packing the backup...");
  await writeRestoreArchive(backup, archive);
  try {
    return await uploadFile(connection, terminal, archive);
  } finally {
    rmSync(archive);
  }
}

async function importArchive(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const archive = text(invocation, "file") ?? "";
  const { connection } = await connect(invocation);
  const transfer = statSync(archive).isDirectory() ? await uploadFolder(connection, terminal, archive) : await uploadFile(connection, terminal, archive);
  const data = await connection.operation("import_archive", { transfer }, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(importText(data, archive));
}

export const EXPORT: CommandSpec = {
  name: "export",
  about: "Export a character to a file, or back up everything",
  more: "A backup holds every character and the global configuration. Backing up into the same folder again only sends what changed.",
  examples: ["shore export", "shore export aria -o aria.tar", "shore export --all -o ~/shore-backup"],
  args: [{ name: "CHARACTER", optional: true, completes: "characters", help: "The character to export; defaults to the one you're talking to" }],
  options: [
    { long: "all", conflicts: ["character"], help: "Back up everything into a folder" },
    { long: "full", requires: "all", help: "With --all, send everything again instead of only what changed" },
    { long: "include-secrets", requires: "all", help: "With --all, also back up the provider keys stored on the daemon; the backup then holds them in plain text" },
    { long: "output", short: "o", value: "PATH", help: "Where to save it on this machine; defaults to <character>.shore.tar, or the folder shore-backup with --all" },
    { long: "json", help: "Output raw JSON" },
  ],
  run: async (invocation) => {
    await (flag(invocation, "all") ? backUp(invocation) : exportCharacter(invocation, text(invocation, "character")));
  },
};

export const IMPORT: CommandSpec = {
  name: "import",
  about: "Import a character's export, or a backup",
  more: "Characters and files that are already on the daemon are never overwritten.",
  args: [{ name: "FILE", help: "An export file or backup folder that `shore export` made, on this machine" }],
  options: [{ long: "json", help: "Output raw JSON" }],
  run: importArchive,
};
