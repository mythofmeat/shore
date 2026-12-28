import { exportUnifiedDatabase, importUnifiedDatabase, removeStoredCharacter } from "../storage/archive.ts";
import { databasePath, withStorage } from "../storage/store.ts";
import { characterMediaDir } from "../storage/media.ts";
import { attachmentCacheDir } from "../storage/image_cache.ts";
import { imageBlobDir } from "../storage/image_blobs.ts";
import { activeImagePaths, copyAttachment, insideDir, legacyAttachmentsDir, moveCharacterImagesToCache, repointActiveImages } from "../storage/image_migration.ts";
import { repointArchivedImageRows } from "../storage/archived_images.ts";
import { modelCopies } from "../llm/images.ts";
import { Database } from "bun:sqlite";
import { chmod, cp, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { create, extract } from "tar";

import type { ShoreDirs } from "../config/dirs.ts";
import {
  characterCacheDir,
  characterConfigDir,
  characterDataDir,
  characterWorkspaceDir,
  isUsableCharacterName,
  SIGN_INS_FILE,
} from "../config/dirs.ts";
import { DEFAULT_CONFIG_TOML } from "../config/loader.ts";
import type { CharacterWorkspace } from "../tools/character_workspace.ts";
import { isolatedTurnsRepo } from "../tools/workspace_turns.ts";
import type { ArchiveSpool, SpoolEntry } from "./archive_spool.ts";
import { TarWriter } from "../storage/tar_writer.ts";
import { BACKUP_FORMAT, captureTree, DATABASE_ENTRY, finished, readTreeManifest, TREE_TOP_LEVEL, treeManifest, type TreeManifest } from "./backup.ts";
import { SECRET_STORE_FILE, secretStorePath } from "../llm/secret_store.ts";
import { CommandError, internalError, invalidRequest, notFound } from "./errors.ts";
import { required } from "../util/required.ts";
import type { Args } from "./navigation.ts";
import type { ArchiveImported, BackupExported, DeleteCharacterResult, ExportCharacterResult, ImportCharacterResult } from "../protocol/operations.ts";

const FORMAT = "shore-character";
const VERSION = 2;
const MAX_EXTRACTED_BYTES = 4 * 1024 * 1024 * 1024 * 1024;
const TOP_LEVEL = new Set(["manifest.json", "config", "workspace", "data", "shore.db", "media"]);
const BACKUP_VERSION = 1;
const BACKUP_TOP_LEVEL = ["manifest.json", "config", "data", "characters"];
const BACKUP_DATA = ["preferences", "plugins"];
const IMPORT_TOP_LEVEL = new Set([...TOP_LEVEL, ...BACKUP_TOP_LEVEL, ...TREE_TOP_LEVEL]);
const CHARACTER_ARCHIVE = ".shore.tar";
const MAIN_CONFIG = "config/config.toml";

class NameTaken extends CommandError {
  constructor(character: string) {
    super("invalid_request", `Refusing to overwrite existing character '${character}'`);
  }
}

export interface ArchiveContext {
  readonly dirs: ShoreDirs;
  readonly limits?: ArchiveLimits;
  readonly spool?: ArchiveSpool;
  readonly owner?: string;
  characters(): readonly string[];
  hasCharacter(name: string): boolean;
  withSnapshot<T>(run: () => Promise<T>): Promise<T>;
  refreshDiscovery(): Promise<void>;
  releaseCharacter(name: string): Promise<void>;
  workspace?(name: string): CharacterWorkspace;
}

function isolatedWorkspace(ctx: ArchiveContext, character: string): CharacterWorkspace | undefined {
  const workspace = ctx.workspace?.(character);
  return workspace?.isolated === true ? workspace : undefined;
}

export interface ArchiveLimits { readonly bytes: number; readonly entries: number; readonly temporaryDirectory?: string }

interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  created_at: string;
  characters: string[];
}

interface Manifest {
  format: typeof FORMAT;
  version: typeof VERSION;
  source_data: string;
  character: string;
  created_at: string;
  contents: {
    config: boolean;
    workspace: true;
    data: boolean;
    history: true;
    ledger: true;
    call_diagnostics: boolean;
    external_memory_bank: false;
  };
}

export async function exportCharacter(ctx: ArchiveContext, args: Args): Promise<ExportCharacterResult> {
  const character = requiredCharacter(args["character"]);
  if (!ctx.hasCharacter(character)) throw notFound(`Character not found: ${character}`);
  if (args["output"] === undefined) {
    const { entry, bytes } = await spooled(ctx, async (spool) => await writeCharacterArchive(ctx, character, spool.file, spool.directory));
    return { ...exported(character, entry.file, bytes), transfer: entry.id };
  }
  const output = requiredAbsolutePath(args["output"], "output");
  if (await exists(output)) throw invalidRequest(`Refusing to overwrite an existing file: ${output}`);
  if (!await exists(dirname(output))) throw invalidRequest(`Export directory does not exist on the daemon host: ${dirname(output)}`);
  return exported(character, output, await writeCharacterArchive(ctx, character, output, ctx.limits?.temporaryDirectory ?? tmpdir()));
}

function exported(character: string, archive: string, bytes: number): ExportCharacterResult {
  return {
    character,
    archive,
    bytes,
    live: true,
    call_diagnostics: "included",
    external_memory: "rebuild_from_archived_segments",
  };
}

async function writeCharacterArchive(ctx: ArchiveContext, character: string, output: string, scratch: string): Promise<number> {
  const stage = await mkdtemp(join(scratch, "shore-export-"));
  const temporaryOutput = join(
    dirname(output),
    `.${basename(output)}.${crypto.randomUUID()}.tmp`,
  );
  try {
    await ctx.withSnapshot(async () => {
      await stageCharacter(ctx.dirs, character, stage, ctx.limits, isolatedWorkspace(ctx, character));
    });
    await create(
      {
        cwd: stage,
        file: temporaryOutput,
        portable: true,
        noMtime: false,
        strict: true,
      },
      ["manifest.json", "config", "workspace", "data", "shore.db", "media"],
    );
    await chmod(temporaryOutput, 0o600);
    try {
      await link(temporaryOutput, output);
    } catch (error) {
      if (await exists(output)) {
        throw invalidRequest(`Refusing to overwrite an existing file: ${output}`);
      }
      throw error;
    }
    return (await stat(output)).size;
  } finally {
    await unlink(temporaryOutput).catch(() => {});
    await rm(stage, { recursive: true, force: true });
  }
}

export async function exportBackup(ctx: ArchiveContext, args: Args = {}): Promise<BackupExported> {
  const base = args["base"] === undefined ? undefined : await uploadedManifest(ctx, requiredTransfer(args["base"]));
  let capture: Awaited<ReturnType<typeof captureTree>> | undefined;
  const { entry, bytes } = await spooled(ctx, async (spool) => {
    const writer = await TarWriter.create(spool.file);
    try {
      capture = await captureTree({
        dirs: ctx.dirs,
        characters: ctx.characters(),
        includeSecrets: args["include_secrets"] === true,
        isolated: (character) => isolatedWorkspace(ctx, character),
        withSnapshot: async (run) => await ctx.withSnapshot(run),
      }, writer, base);
    } catch (error) {
      await writer.abort();
      throw error;
    }
    return await writer.close();
  });
  return { ...required(capture), archive: entry.file, bytes, transfer: entry.id };
}

async function uploadedManifest(ctx: ArchiveContext, transfer: string): Promise<TreeManifest> {
  const { spool, owner } = transfers(ctx);
  const entry = spool.claim(owner, transfer);
  try {
    return await readTreeManifest(entry.file);
  } finally {
    await spool.discard(entry);
  }
}

async function spooled(ctx: ArchiveContext, write: (entry: SpoolEntry) => Promise<number>): Promise<{ entry: SpoolEntry; bytes: number }> {
  const { spool, owner } = transfers(ctx);
  const entry = await spool.reserve(owner);
  try {
    const bytes = await write(entry);
    spool.publish(entry, "download", bytes);
    return { entry, bytes };
  } catch (error) {
    await spool.discard(entry);
    throw error;
  }
}

function transfers(ctx: ArchiveContext): { spool: ArchiveSpool; owner: string } {
  if (ctx.spool === undefined || ctx.owner === undefined) throw internalError("Browser-based export and import are unavailable");
  return { spool: ctx.spool, owner: ctx.owner };
}

export async function importArchive(ctx: ArchiveContext, args: Args): Promise<ArchiveImported> {
  const { spool, owner } = transfers(ctx);
  const entry = spool.claim(owner, requiredTransfer(args["transfer"]));
  try {
    const stage = await mkdtemp(join(entry.directory, "shore-import-"));
    await extractArchive(entry.file, stage, ctx.limits, IMPORT_TOP_LEVEL);
    const backup = await readBackupManifest(stage);
    if (backup?.version === 2) return await restoreTree(ctx, stage, backup, entry.directory);
    if (backup !== undefined) return await restoreBackup(ctx, stage, backup, entry.directory);
    return { characters: [await installStaged(ctx, stage)], skipped: [], restored: [], kept: [] };
  } finally {
    await spool.discard(entry);
  }
}

async function restoreBackup(ctx: ArchiveContext, stage: string, manifest: BackupManifest, scratch: string): Promise<ArchiveImported> {
  const restored: string[] = [];
  const kept: string[] = [];
  await restoreMissing(join(stage, "config"), ctx.dirs.config, "config", restored, kept, new Set([SIGN_INS_FILE]));
  await restoreMissing(join(stage, "data"), ctx.dirs.data, "data", restored, kept);
  return await restoreCharacters(ctx, manifest.characters, scratch, restored, kept, async (name, inner) => {
    await extractArchive(await backedUpArchive(stage, name), inner, ctx.limits);
    const { character } = await readManifest(inner);
    if (character !== name) throw invalidRequest(`Backup lists character ${name}, but archive contains ${character}`);
  });
}

async function restoreCharacters(
  ctx: ArchiveContext,
  names: readonly string[],
  scratch: string,
  restored: string[],
  kept: string[],
  stageOne: (name: string, inner: string) => Promise<void>,
): Promise<ArchiveImported> {
  const characters: string[] = [];
  const skipped: string[] = [];
  for (const name of names) {
    const prepared = await onlyItsWorkspace(ctx.dirs, name);
    if (ctx.hasCharacter(name) && !prepared) {
      skipped.push(name);
      continue;
    }
    const inner = await mkdtemp(join(scratch, "shore-import-"));
    try {
      await stageOne(name, inner);
      await installStaged(ctx, inner);
      characters.push(name);
    } catch (error) {
      if (prepared && error instanceof NameTaken) {
        skipped.push(name);
        continue;
      }
      if (characters.length === 0) throw error;
      const message = `Restored ${characters.join(", ")}, then ${name} failed: ${error instanceof Error ? error.message : String(error)}`;
      throw error instanceof CommandError ? new CommandError(error.code, message) : internalError(message);
    } finally {
      await rm(inner, { recursive: true });
    }
  }
  if (characters.length === 0 && restored.length > 0) await ctx.refreshDiscovery();
  return { characters, skipped, restored, kept };
}

async function restoreTree(ctx: ArchiveContext, stage: string, manifest: TreeManifest, scratch: string): Promise<ArchiveImported> {
  if (!await exists(join(stage, DATABASE_ENTRY))) throw invalidRequest(`Backup is missing ${DATABASE_ENTRY}`);
  const restored: string[] = [];
  const kept: string[] = [];
  await restoreMissing(join(stage, "config"), ctx.dirs.config, "config", restored, kept, new Set(["characters", SIGN_INS_FILE]));
  for (const name of BACKUP_DATA) {
    const source = join(stage, "data", name);
    if (!await exists(source)) continue;
    await mkdir(join(ctx.dirs.data, name), { recursive: true });
    await restoreMissing(source, join(ctx.dirs.data, name), `data/${name}`, restored, kept);
  }
  const secrets = join(stage, "data", SECRET_STORE_FILE);
  if (await exists(secrets)) {
    const target = secretStorePath(ctx.dirs.data);
    if (await exists(target)) kept.push(`data/${SECRET_STORE_FILE}`);
    else {
      await place(secrets, target);
      await chmod(target, 0o600);
      restored.push(`data/${SECRET_STORE_FILE}`);
    }
  }
  const tree: ShoreDirs = { config: join(stage, "config"), data: join(stage, "data"), cache: join(stage, "cache"), runtime: join(stage, "runtime"), workspace: join(stage, "workspace") };
  const database = new Database(databasePath(tree.data));
  try { database.run("PRAGMA journal_mode = DELETE"); } finally { database.close(); }
  const imported = await restoreCharacters(ctx, manifest.characters, scratch, restored, kept, async (name, inner) => {
    await stageCharacter(tree, name, inner, ctx.limits, undefined, manifest.source);
  });
  return manifest.secrets_left_out === true ? { ...imported, secrets_left_out: true } : imported;
}

async function backedUpArchive(stage: string, name: string): Promise<string> {
  const archive = join(stage, "characters", `${name}${CHARACTER_ARCHIVE}`);
  const gzipped = `${archive}.gz`;
  return !await exists(archive) && await exists(gzipped) ? gzipped : archive;
}

async function restoreMissing(source: string, target: string, label: string, restored: string[], kept: string[], skip: ReadonlySet<string> = new Set()): Promise<void> {
  const entries = await readdir(source, { withFileTypes: true }).catch(() => []);
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (skip.has(entry.name)) continue;
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    const path = `${label}/${entry.name}`;
    const present = await lstat(to).catch(() => undefined);
    if (entry.isDirectory() && (present === undefined || present.isDirectory())) {
      await mkdir(to, { recursive: true });
      await restoreMissing(from, to, path, restored, kept);
    } else if (present === undefined || (path === MAIN_CONFIG && await isStarter(to) && !await isStarter(from))) {
      await place(from, to);
      restored.push(path);
    } else {
      kept.push(path);
    }
  }
}

async function isStarter(config: string): Promise<boolean> {
  return await readFile(config, "utf8").catch(() => "") === DEFAULT_CONFIG_TOML;
}

async function place(from: string, to: string): Promise<void> {
  const partial = join(dirname(to), `.${basename(to)}.${crypto.randomUUID()}.tmp`);
  try {
    await cp(from, partial, copyOptions());
    await rename(partial, to);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}

async function readBackupManifest(stage: string): Promise<BackupManifest | TreeManifest | undefined> {
  const value = await readFile(join(stage, "manifest.json"), "utf8").then((text): unknown => JSON.parse(text)).catch(() => undefined);
  if (!isRecord(value) || value["format"] !== BACKUP_FORMAT) return undefined;
  const tree = treeManifest(value);
  if (tree !== undefined) return tree;
  const characters = value["characters"];
  if (
    value["version"] !== BACKUP_VERSION ||
    !Array.isArray(characters) ||
    !characters.every((name) => typeof name === "string" && isUsableCharacterName(name)) ||
    new Set(characters).size !== characters.length
  ) {
    throw invalidRequest("Unsupported or malformed Shore backup");
  }
  return value as unknown as BackupManifest;
}

async function installStaged(ctx: ArchiveContext, stage: string): Promise<string> {
  const { character } = await readManifest(stage);
  await ctx.withSnapshot(async () => {
    await installCharacter(ctx, stage, character);
  });
  return character;
}

export async function importCharacter(ctx: ArchiveContext, args: Args): Promise<ImportCharacterResult> {
  const archive = requiredAbsolutePath(args["archive"], "archive");
  if (!await exists(archive)) throw notFound(`Export not found: ${archive}`);
  const stage = await mkdtemp(join(ctx.limits?.temporaryDirectory ?? tmpdir(), "shore-import-"));
  try {
    await extractArchive(archive, stage, ctx.limits);
    const character = await installStaged(ctx, stage);
    return {
      character,
      archive,
      imported: true,
      external_memory: "queued_for_rebuild_when_retain_is_enabled",
    };
  } finally {
    await rm(stage, { recursive: true });
  }
}

export async function deleteCharacter(ctx: ArchiveContext, args: Args): Promise<DeleteCharacterResult> {
  const character = requiredCharacter(args["character"]);
  if (args["confirm"] !== character) {
    throw invalidRequest(
      `Deleting a character cannot be undone: repeat the name as confirm to delete ${character}`,
    );
  }

  const targets = deletionTargets(ctx.dirs, character);
  const present: string[] = [];
  for (const path of targets) if (await exists(path)) present.push(path);
  if (!ctx.hasCharacter(character) && present.length === 0) {
    throw notFound(`Character not found: ${character}`);
  }

  const backup = args["archive"];
  let archived: string | undefined;
  if (backup !== undefined) {
    const written = await exportCharacter(ctx, { character, output: backup });
    archived = written.archive;
  }

  const historyPath = databasePath(ctx.dirs.data);
  const workspace = isolatedWorkspace(ctx, character);
  await ctx.withSnapshot(async () => {
    await ctx.releaseCharacter(character);
    for (const path of present) {
      if (workspace === undefined || path !== workspace.dir) {
        await rm(path, { recursive: true, force: true });
        continue;
      }
      await workspace.call("clear", { path });
      await rmdir(path).catch(() => {});
    }
    if (workspace !== undefined) {
      const repo = await isolatedTurnsRepo(workspace, character).catch(() => undefined);
      if (repo !== undefined) await workspace.call("remove", { root: dirname(repo), path: basename(repo) });
    }
    if (await exists(historyPath)) removeStoredCharacter(historyPath, character);
    await ctx.refreshDiscovery();
  });

  return {
    character,
    deleted: true,
    removed: present,
    archive: archived ?? null,
  };
}

function deletionTargets(dirs: ShoreDirs, character: string): string[] {
  const paths = [
    characterWorkspaceDir(dirs.config, character, dirs.workspace),
    characterConfigDir(dirs.config, character),
    characterDataDir(dirs.data, character),
    characterCacheDir(dirs.cache, character),
    characterMediaDir(dirs.data, character),
  ];
  return paths.filter(
    (path, index) =>
      paths.indexOf(path) === index &&
      !paths.some((other, otherIndex) => otherIndex !== index && contains(other, path)),
  );
}

function contains(parent: string, child: string): boolean {
  return child.startsWith(`${parent}/`);
}

async function stageCharacter(
  dirs: ShoreDirs,
  character: string,
  stage: string,
  limits?: ArchiveLimits,
  workspace?: CharacterWorkspace,
  origin: { data: string; cache: string } = dirs,
): Promise<void> {
  let bytes = 0;
  let entries = 0;
  const count = (kind: "file" | "directory" | "other", size: number): void => {
    if (limits === undefined) return;
    if (kind === "other") throw invalidRequest("Browser exports only support regular files and directories");
    bytes += kind === "file" ? size : 0;
    entries += 1;
    if (bytes > limits.bytes || entries > limits.entries) throw invalidRequest("Character exceeds the maximum size for browser export");
  };
  const admit = async (path: string): Promise<boolean> => {
    const entry = await lstat(path);
    count(entry.isFile() ? "file" : entry.isDirectory() ? "directory" : "other", entry.size);
    return true;
  };
  const configSource = characterConfigDir(dirs.config, character);
  const workspaceSource = characterWorkspaceDir(dirs.config, character, dirs.workspace);
  const dataSource = characterDataDir(dirs.data, character);
  const workspaceInConfig = dirs.workspace === undefined;

  if (!await exists(configSource)) {
    throw invalidRequest(`Character config directory missing during export: ${configSource}`);
  }
  const excluded = resolve(configSource, "workspace");
  await cp(configSource, join(stage, "config"), {
    recursive: true,
    preserveTimestamps: true,
    verbatimSymlinks: true,
    filter: async (source) => (!workspaceInConfig || resolve(source) !== excluded) && await admit(source),
  });
  if (!await workspaceThere(workspace, workspaceSource)) {
    await mkdir(join(stage, "workspace"));
  } else if (workspace === undefined) {
    await cp(workspaceSource, join(stage, "workspace"), {
      filter: admit,
      recursive: true,
      preserveTimestamps: true,
      verbatimSymlinks: true,
    });
  } else {
    await copyWorkspaceOut(workspace, join(stage, "workspace"), count);
  }
  if (await exists(dataSource)) {
    await cp(dataSource, join(stage, "data"), {
      filter: admit,
      recursive: true,
      preserveTimestamps: true,
      verbatimSymlinks: true,
    });
  } else {
    await mkdir(join(stage, "data"));
  }

  const media = characterMediaDir(dirs.data, character);
  if (await exists(media)) await cp(media, join(stage, "media"), { ...copyOptions(), filter: admit });
  else await mkdir(join(stage, "media"));
  const cachedImages = await stageActiveImages(dirs, character, stage, admit, origin);
  const blobs = imageBlobDir(dirs.cache, character);
  if (await exists(blobs)) await cp(blobs, join(stage, "media", "blobs"), { ...copyOptions(), filter: admit });
  exportUnifiedDatabase(databasePath(dirs.data), character, join(stage, "shore.db"), limits === undefined ? undefined : limits.bytes - bytes);
  const staged = new Database(join(stage, "shore.db"));
  try {
    staged.transaction(() => repointActiveImages(staged, character, cachedImages))();
  } finally {
    staged.close();
  }
  const manifest: Manifest = {
    format: FORMAT,
    version: VERSION,
    source_data: origin.data,
    character,
    created_at: new Date().toISOString(),
    contents: {
      config: await hasEntries(join(stage, "config")),
      workspace: true,
      data: await hasEntries(join(stage, "data")),
      history: true,
      ledger: true,
      call_diagnostics: true,
      external_memory_bank: false,
    },
  };
  await writeFile(join(stage, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

async function stageActiveImages(
  dirs: ShoreDirs,
  character: string,
  stage: string,
  admit: (path: string) => Promise<boolean>,
  origin: { data: string; cache: string },
): Promise<Map<string, string>> {
  const cached = attachmentCacheDir(origin.cache, character);
  const staged = new Map<string, string>();
  const paths = origin === dirs
    ? withStorage(dirs.data, (db) => activeImagePaths(db, character))
    : withDatabase(dirs.data, (db) => activeImagePaths(db, character));
  for (const path of paths) {
    const name = insideDir(cached, path);
    if (name === undefined) continue;
    const file = join(attachmentCacheDir(dirs.cache, character), name);
    if (!await exists(file)) continue;
    for (const copy of [file, ...modelCopies(file)]) await admit(copy);
    if (copyAttachment(file, join(stage, "media", "attachments", name))) staged.set(path, join(legacyAttachmentsDir(origin.data, character), name));
  }
  return staged;
}

function withDatabase<T>(data: string, run: (db: Database) => T): T {
  const db = new Database(databasePath(data), { readonly: true });
  try { return run(db); } finally { db.close(); }
}

async function extractArchive(archive: string, stage: string, limits?: ArchiveLimits, allowed: ReadonlySet<string> = TOP_LEVEL): Promise<void> {
  let total = 0;
  let entries = 0;
  await extract({
    cwd: stage,
    file: archive,
    preservePaths: false,
    strict: true,
    filter: (path, entry) => {
      const reject = (message: string): never => { throw invalidRequest(message); };
      const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "");
      const top = normalized.split("/")[0] ?? "";
      if (!allowed.has(top) || isAbsolute(path) || normalized.split("/").includes("..")) {
        return reject(`Archive contains an invalid path: ${path}`);
      }
      total += entry.size;
      entries += 1;
      if (limits !== undefined && (!["File", "OldFile", "Directory"].includes(entry.type) || entries > limits.entries)) return reject("Archive contains unsupported entry types or exceeds the maximum file count for browser import");
      if (total > (limits?.bytes ?? MAX_EXTRACTED_BYTES)) return reject(limits === undefined ? "Archive exceeds the 4 TiB extraction limit" : "Archive exceeds the maximum size for browser import");
      return true;
    },
  });
}

async function readManifest(stage: string): Promise<Manifest> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(join(stage, "manifest.json"), "utf8"));
  } catch (error) {
    throw invalidRequest(`Failed to read character export manifest: ${String(error)}`);
  }
  if (!isRecord(value) || value["format"] !== FORMAT || value["version"] !== VERSION) {
    throw invalidRequest("Unsupported or malformed Shore character export");
  }
  const character = value["character"];
  if (typeof character !== "string" || !isUsableCharacterName(character)) {
    throw invalidRequest("Archive has an invalid character name");
  }
  for (const file of ["workspace", "shore.db"]) {
    if (!await exists(join(stage, file))) throw invalidRequest(`Archive is missing ${file}`);
  }
  if (typeof value["source_data"] !== "string" || !isAbsolute(value["source_data"])) {
    throw invalidRequest("Archive has an invalid source data directory");
  }
  return value as unknown as Manifest;
}

async function onlyItsWorkspace(dirs: ShoreDirs, character: string): Promise<boolean> {
  const folder = characterConfigDir(dirs.config, character);
  const inside = await readdir(folder).catch(() => []);
  return inside.join("/") === relative(folder, characterWorkspaceDir(dirs.config, character, dirs.workspace));
}

async function installCharacter(ctx: ArchiveContext, stage: string, character: string): Promise<void> {
  const configTarget = characterConfigDir(ctx.dirs.config, character);
  const workspaceTarget = characterWorkspaceDir(ctx.dirs.config, character, ctx.dirs.workspace);
  const dataTarget = characterDataDir(ctx.dirs.data, character);
  const prepared = await onlyItsWorkspace(ctx.dirs, character);
  const occupied = [...(prepared ? [] : [configTarget]), dataTarget, characterMediaDir(ctx.dirs.data, character)];
  if ((ctx.hasCharacter(character) && !prepared) || (await Promise.all(occupied.map(exists))).some(Boolean)) {
    throw new NameTaken(character);
  }

  const historyPath = databasePath(ctx.dirs.data);
  const created: string[] = [];
  const copy = async (from: string, to: string): Promise<void> => {
    if (!await exists(to)) created.push(to);
    await cp(from, to, copyOptions());
  };
  let filled: CharacterWorkspace | undefined;
  let imported = false;
  try {
    await mkdir(dirname(configTarget), { recursive: true });
    if (prepared) {
      for (const name of await readdir(join(stage, "config"))) {
        const target = join(configTarget, name);
        if (await exists(target)) throw new NameTaken(character);
        await copy(join(stage, "config", name), target);
      }
    } else if (await hasEntries(join(stage, "config"))) {
      await copy(join(stage, "config"), configTarget);
    } else {
      created.push(configTarget);
      await mkdir(configTarget);
    }
    const workspace = isolatedWorkspace(ctx, character);
    if (!await hasEntries(join(stage, "workspace"))) {
      if (await workspaceTaken(workspace, workspaceTarget)) throw new NameTaken(character);
    } else if (workspace === undefined) {
      if (await exists(workspaceTarget)) throw new NameTaken(character);
      await copy(join(stage, "workspace"), workspaceTarget);
    } else {
      const present = await workspace.call("entries", { path: workspaceTarget });
      if (present === null) {
        throw invalidRequest(`${workspaceTarget} does not exist, and ${character}'s tools run as ${workspace.tools.user ?? "another user"}: create that directory owned by that user and retry the import`);
      }
      if (present.length > 0) throw new NameTaken(character);
      filled = workspace;
      await copyWorkspaceIn(workspace, join(stage, "workspace"));
    }
    if (prepared) await ctx.releaseCharacter(character);
    await copy(join(stage, "data"), dataTarget);

    const manifest = await readManifest(stage);
    importUnifiedDatabase(historyPath, join(stage, "shore.db"), character, manifest.source_data, ctx.dirs.data);
    imported = true;
    const media = characterMediaDir(ctx.dirs.data, character);
    if (await exists(join(stage, "media"))) await copy(join(stage, "media"), media);
    const cache = characterCacheDir(ctx.dirs.cache, character);
    if (!await exists(cache)) created.push(cache);
    moveCharacterImagesToCache(ctx.dirs.data, ctx.dirs.cache, character);
    withStorage(ctx.dirs.data, (db) => db.transaction(() => repointArchivedImageRows(db, ctx.dirs.data, character))());
    await ctx.refreshDiscovery();
  } catch (error) {
    if (imported) {
      try {
        removeStoredCharacter(historyPath, character);
      } catch {}
    }
    for (const path of [...created].reverse()) await rm(path, { recursive: true, force: true });
    if (filled !== undefined) await filled.call("clear", { path: filled.dir }).catch(() => {});
    throw error;
  }
}

function copyOptions() {
  return {
    recursive: true,
    preserveTimestamps: true,
    verbatimSymlinks: true,
    force: false,
    errorOnExist: true,
  } as const;
}

function requiredCharacter(value: unknown): string {
  if (typeof value !== "string" || !isUsableCharacterName(value)) {
    throw invalidRequest("Missing or invalid character name");
  }
  return value;
}

function requiredTransfer(value: unknown): string {
  if (typeof value !== "string" || value === "") throw invalidRequest("Missing transfer id");
  return value;
}

function requiredAbsolutePath(value: unknown, label: string): string {
  if (typeof value !== "string" || value === "" || !isAbsolute(value)) {
    throw invalidRequest(`${label} must be an absolute path`);
  }
  return value;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function copyWorkspaceOut(
  workspace: CharacterWorkspace,
  target: string,
  count: (kind: "file" | "directory" | "other", size: number) => void,
): Promise<void> {
  await mkdir(target);
  const child = await workspace.spawn("tar", ["--create", "--file=-", `--directory=${workspace.dir}`, "."]);
  child.stdin.end();
  const unpack = extract({
    cwd: target,
    input: child.stdout,
    strict: true,
    preservePaths: false,
    filter: (_path, entry) => {
      count(["File", "OldFile"].includes(entry.type) ? "file" : entry.type === "Directory" ? "directory" : "other", entry.size);
      return true;
    },
  });
  await finished(child, unpack, `could not read ${workspace.dir} as ${workspace.tools.user ?? "the character"}`);
}

async function copyWorkspaceIn(workspace: CharacterWorkspace, source: string): Promise<void> {
  const child = await workspace.spawn("tar", ["--extract", "--file=-", `--directory=${workspace.dir}`, "--no-same-owner"]);
  child.stdout.resume();
  await finished(child, pipeline(Readable.fromWeb(create({ cwd: source, portable: true }, ["."])), child.stdin), `could not write ${workspace.dir} as ${workspace.tools.user ?? "the character"}`);
}

async function workspaceThere(workspace: CharacterWorkspace | undefined, dir: string): Promise<boolean> {
  if (workspace === undefined) return await exists(dir);
  const [there] = await workspace.call("exists", { paths: [dir] });
  return there === true;
}

async function workspaceTaken(workspace: CharacterWorkspace | undefined, dir: string): Promise<boolean> {
  if (workspace === undefined) return await exists(dir);
  return ((await workspace.call("entries", { path: dir })) ?? []).length > 0;
}

async function hasEntries(path: string): Promise<boolean> {
  const glob = new Bun.Glob("**/*");
  for await (const _entry of glob.scan({ cwd: path, dot: true, onlyFiles: false })) return true;
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
