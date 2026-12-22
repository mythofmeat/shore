import { conversationIn, conversationMark } from "../storage/conversations.ts";
import { characterScope, pack, unpack, withStorage } from "../storage/store.ts";
import { join } from "node:path";

import {
  MAIN_THREAD,
  threadDirIn,
} from "../config/dirs.ts";
import { pinnedCommand } from "../engine/projects.ts";
import { isOverview, overviewOf, type Overview } from "../engine/overview.ts";

import { asCharacterWorkspace, type CharacterWorkspace } from "../tools/character_workspace.ts";
import { cutToBytes, MAX_THREAD_PINS_BYTES, byteSize, threadFilePromptText } from "../tools/thread_file_text.ts";
import { pinnedCommandText } from "../tools/pinned_command.ts";
import type { Texts } from "../texts/texts.ts";
import type { PinShown } from "../protocol/operations.ts";
import { required } from "../util/required.ts";

const THREAD_PINS_DIR = "thread_pins";
export const SNAPSHOT_MARK = ".snapshot";
const OVERVIEW = ".overview";
export const KEPT_PROMPTS = ".kept/";

function snapshotNames(characterDir: string, thread: string): Set<string> {
  const { data, character } = characterScope(characterDir);
  const rows = withStorage(data, (db) => db.query("SELECT name FROM prompt_snapshots WHERE character = ?1 AND thread = ?2").all(character, thread) as { name: string }[]);
  return new Set(rows.map((row) => row.name));
}

export function readPromptSnapshot(characterDir: string, thread = MAIN_THREAD): Map<string, string> {
  const { data, character } = characterScope(characterDir);
  const rows = withStorage(data, (db) => db.query("SELECT name, content FROM prompt_snapshots WHERE character = ?1 AND thread = ?2").all(character, thread) as { name: string; content: Uint8Array }[]);
  return new Map(rows.map((row) => [row.name, unpack(row.content)]));
}

function applySnapshotChanges(
  characterDir: string,
  thread: string,
  keep: readonly (readonly [string, string])[],
  drop: readonly string[],
): void {
  if (keep.length === 0 && drop.length === 0) return;
  const { data, character } = characterScope(characterDir);
  withStorage(data, (db) => db.transaction(() => {
    if (keep.length > 0) {
      const upsert = db.query(`INSERT INTO prompt_snapshots(character, thread, name, content) VALUES (?1, ?2, ?3, ?4)
        ON CONFLICT(character, thread, name) DO UPDATE SET content = excluded.content`);
      for (const [name, content] of keep) upsert.run(character, thread, name, pack(content));
    }
    if (drop.length > 0) {
      const remove = db.query("DELETE FROM prompt_snapshots WHERE character = ?1 AND thread = ?2 AND name = ?3");
      for (const name of drop) remove.run(character, thread, name);
    }
  })());
}

function snapshotFile(characterDir: string, thread: string, name: string): string | undefined {
  const { data, character } = characterScope(characterDir);
  const row = withStorage(data, (db) => db.query("SELECT content FROM prompt_snapshots WHERE character = ?1 AND thread = ?2 AND name = ?3").get(character, thread, name) as { content: Uint8Array } | null);
  return row === null ? undefined : unpack(row.content);
}

export function keepSnapshotFile(characterDir: string, thread: string, name: string, content: string): void {
  const { data, character } = characterScope(characterDir);
  withStorage(data, (db) => db.query(`INSERT INTO prompt_snapshots(character, thread, name, content) VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT(character, thread, name) DO UPDATE SET content = excluded.content`).run(character, thread, name, pack(content)));
}

function clearDeferredEdits(characterDir: string, thread: string): void {
  const { data, character } = characterScope(characterDir);
  withStorage(data, (db) => db.query("DELETE FROM deferred_edits WHERE character = ?1 AND thread = ?2").run(character, thread));
}

async function workspaceBytes(workspace: CharacterWorkspace, name: string): Promise<Buffer | undefined> {
  const read = required((await workspace.call("readFiles", { paths: [join(workspace.dir, name)] }))[0]);
  if ("data" in read) return Buffer.from(read.data, "base64");
  if (["ENOENT", "ENOTDIR", "EACCES", "ELOOP"].includes(read.error.code ?? "")) return undefined;
  throw Object.assign(new Error(read.error.message), read.error.code === undefined ? {} : { code: read.error.code });
}

async function workspaceFile(workspace: CharacterWorkspace, name: string): Promise<string | undefined> {
  return (await workspaceBytes(workspace, name))?.toString("utf8");
}

async function threadFileContent(workspace: CharacterWorkspace, name: string): Promise<string | undefined> {
  const bytes = await workspaceBytes(workspace, name).catch(() => undefined);
  return bytes === undefined ? undefined : threadFilePromptText(workspace.texts, name, bytes);
}

async function pinContent(characterDataDir: string, workspace: CharacterWorkspace, pin: string): Promise<string | undefined> {
  const command = pinnedCommand(pin);
  return command === undefined
    ? await threadFileContent(workspace, pin)
    : await pinnedCommandText(workspace, characterScope(characterDataDir).character, command);
}

async function effectiveContent(workspace: CharacterWorkspace, name: string): Promise<string | undefined> {
  const [read] = await workspace.call("readFiles", { paths: [join(workspace.dir, name)] });
  if (read === undefined || !("data" in read)) return undefined;
  const content = Buffer.from(read.data, "base64").toString("utf8");
  return content.trim() === "" ? undefined : content;
}

export const loadActivePromptFile = async (characterDataDir: string, name: string, thread = MAIN_THREAD) =>
  activeContent(characterDataDir, name, thread);

export async function loadPromptFile(
  characterDataDir: string,
  workspace: CharacterWorkspace,
  name: string,
  thread = MAIN_THREAD,
): Promise<string | undefined> {
  return await loadPromptFileFromWorkspace(characterDataDir, workspace, name, thread);
}

export async function loadPromptFileFromWorkspace(
  characterDataDir: string,
  target: string | CharacterWorkspace,
  name: string,
  thread = MAIN_THREAD,
): Promise<string | undefined> {
  if (await activePromptSnapshotExists(characterDataDir, thread)) {
    return activeContent(characterDataDir, name, thread);
  }
  return effectiveContent(asCharacterWorkspace(target), name);
}

function activeContent(characterDir: string, name: string, thread: string): string | undefined {
  const content = snapshotFile(characterDir, thread, name);
  return content?.trim() === "" ? undefined : content;
}

async function activePromptSnapshotExists(characterDir: string, thread: string): Promise<boolean> {
  return snapshotFile(characterDir, thread, SNAPSHOT_MARK) !== undefined;
}

export async function pendingDeferredEditPaths(
  characterDataDir: string,
  thread = MAIN_THREAD,
): Promise<string[]> {
  const { data, character } = characterScope(characterDataDir);
  return withStorage(data, (db) => (db.query("SELECT path FROM deferred_edits WHERE character = ?1 AND thread = ?2 ORDER BY path").all(character, thread) as { path: string }[]).map((row) => row.path));
}

export async function queueDeferredEdit(
  characterDataDir: string,
  path: string,
  thread = MAIN_THREAD,
): Promise<void> {
  const { data, character } = characterScope(characterDataDir);
  withStorage(data, (db) => db.query("INSERT OR IGNORE INTO deferred_edits(character, thread, path) VALUES (?1, ?2, ?3)").run(character, thread, path));
}

export async function changedPromptFiles(
  characterDataDir: string,
  workspace: CharacterWorkspace,
  thread = MAIN_THREAD,
): Promise<string[]> {
  if (!(await activePromptSnapshotExists(characterDataDir, thread))) return [];
  const changed: string[] = [];
  for (const path of workspace.promptFiles) {
    const canonical = await effectiveContent(workspace, path);
    const active = activeContent(characterDataDir, path, thread);
    if (canonical !== active) changed.push(path);
  }
  return changed;
}

async function liveOverview(characterDataDir: string, thread: string): Promise<Overview> {
  const { data, character } = characterScope(characterDataDir);
  return await overviewOf(data, character, thread, Date.now());
}

function parseOverview(raw: string | undefined): Overview | undefined {
  try {
    const parsed: unknown = JSON.parse(raw ?? "");
    return isOverview(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function keptOverview(characterDataDir: string, thread: string): Overview | undefined {
  return parseOverview(snapshotFile(characterDataDir, thread, OVERVIEW));
}

export async function loadOverview(
  characterDataDir: string,
  thread: string,
  refreshing: boolean,
  snapshot?: ReadonlyMap<string, string>,
): Promise<Overview> {
  if (!refreshing) {
    if (snapshot !== undefined) {
      if (snapshot.has(SNAPSHOT_MARK)) {
        const kept = parseOverview(snapshot.get(OVERVIEW));
        if (kept !== undefined) return kept;
      }
    } else if (await activePromptSnapshotExists(characterDataDir, thread)) {
      const kept = keptOverview(characterDataDir, thread);
      if (kept !== undefined) return kept;
    }
  }
  return await liveOverview(characterDataDir, thread);
}

async function copySnapshot(
  characterDataDir: string,
  workspace: CharacterWorkspace,
  thread: string,
  seedOnly: boolean,
  keepsPrompts: boolean,
): Promise<void> {
  const existing = snapshotNames(characterDataDir, thread);
  const keep: [string, string][] = [];
  const drop = keepsPrompts ? [] : [...existing].filter((name) => name.startsWith(KEPT_PROMPTS));

  let overview = seedOnly && existing.has(OVERVIEW) ? keptOverview(characterDataDir, thread) : undefined;
  if (overview === undefined) {
    overview = await liveOverview(characterDataDir, thread);
    keep.push([OVERVIEW, JSON.stringify(overview)]);
  }

  const promptFiles = seedOnly ? workspace.promptFiles.filter((path) => !existing.has(path)) : workspace.promptFiles;
  const projectPins = overview.here.project?.files ?? [];
  const pins = seedOnly ? projectPins.filter((pin) => !existing.has(`${THREAD_PINS_DIR}/${pin}`)) : projectPins;

  const [fileContents, pinContents] = await Promise.all([
    Promise.all(promptFiles.map(async (path) => [path, await workspaceFile(workspace, path)] as const)),
    Promise.all(pins.map(async (pin) => [`${THREAD_PINS_DIR}/${pin}`, await pinContent(characterDataDir, workspace, pin)] as const)),
  ]);

  for (const [name, content] of [...fileContents, ...pinContents]) {
    if (content !== undefined) keep.push([name, content]);
    else if (!seedOnly && existing.has(name)) drop.push(name);
  }
  if (!existing.has(SNAPSHOT_MARK)) keep.push([SNAPSHOT_MARK, "1"]);

  applySnapshotChanges(characterDataDir, thread, keep, drop);
}

export async function ensureActivePromptSnapshot(
  characterDataDir: string,
  workspace: CharacterWorkspace,
  thread = MAIN_THREAD,
): Promise<void> {
  await copySnapshot(characterDataDir, workspace, thread, true, true);
}

export async function refreshActivePromptSnapshot(
  characterDataDir: string,
  workspace: CharacterWorkspace,
  thread = MAIN_THREAD,
  keepsPrompts = false,
): Promise<void> {
  await copySnapshot(characterDataDir, workspace, thread, false, keepsPrompts);
}

export interface ThreadPin {
  pin: string;
  content: string | undefined;
}

export interface FittedPin extends ThreadPin {
  bytes: number;
  shown: PinShown;
}

export interface PinPreview extends FittedPin {
  changed: boolean;
}

export interface PreviewedFile {
  content: string | undefined;
  changed: boolean;
}

const pinCopy = (characterDataDir: string, thread: string, pin: string): string | undefined =>
  snapshotFile(characterDataDir, thread, `${THREAD_PINS_DIR}/${pin}`);

export async function loadThreadPins(
  texts: Texts,
  characterDataDir: string,
  workspace: CharacterWorkspace,
  thread: string,
  pins: readonly string[],
  snapshot?: ReadonlyMap<string, string>,
  runCommands = true,
): Promise<FittedPin[]> {
  const hasSnapshot = snapshot !== undefined ? snapshot.has(SNAPSHOT_MARK) : await activePromptSnapshotExists(characterDataDir, thread);
  const contents = await Promise.all(pins.map(async (pin) => {
    if (hasSnapshot) return snapshot !== undefined ? snapshot.get(`${THREAD_PINS_DIR}/${pin}`) : pinCopy(characterDataDir, thread, pin);
    if (!runCommands && pinnedCommand(pin) !== undefined) return undefined;
    return await pinContent(characterDataDir, workspace, pin);
  }));
  return fitThreadPins(texts, pins, contents);
}

export async function previewThreadPins(
  texts: Texts,
  characterDataDir: string,
  workspace: CharacterWorkspace,
  thread: string,
  pins: readonly string[],
  refreshing: boolean,
): Promise<PinPreview[]> {
  const snapshot = !refreshing && await activePromptSnapshotExists(characterDataDir, thread);
  const found = await Promise.all(pins.map(async (pin): Promise<PreviewedFile> => {
    const copy = snapshot ? pinCopy(characterDataDir, thread, pin) : undefined;
    if (pinnedCommand(pin) !== undefined) return { content: copy, changed: false };
    return previewed(copy, await threadFileContent(workspace, pin), copy !== undefined);
  }));
  return fitThreadPins(texts, pins, found.map(({ content }) => content)).map((fitted, at) => ({ ...fitted, changed: required(found[at]).changed }));
}

export async function previewPromptFile(
  characterDataDir: string,
  workspace: CharacterWorkspace,
  name: string,
  thread: string,
  refreshing: boolean,
): Promise<PreviewedFile> {
  const snapshot = !refreshing && await activePromptSnapshotExists(characterDataDir, thread);
  const copy = snapshot ? snapshotFile(characterDataDir, thread, name) : undefined;
  return previewed(copy?.trim() === "" ? undefined : copy, await effectiveContent(workspace, name), copy !== undefined);
}

function previewed(copy: string | undefined, live: string | undefined, kept: boolean): PreviewedFile {
  return kept ? { content: copy, changed: copy !== live } : { content: live, changed: false };
}

function fitThreadPins(texts: Texts, pins: readonly string[], contents: readonly (string | undefined)[]): FittedPin[] {
  let room = MAX_THREAD_PINS_BYTES;
  return pins.map((pin, at) => {
    const content = contents[at];
    if (content === undefined) return { pin, content, bytes: 0, shown: "nothing" };
    const bytes = Buffer.byteLength(content, "utf8");
    const fitted = fitThreadPin(texts, pin, content, bytes, room);
    room = fitted.shown === "whole" ? room - bytes : 0;
    return { pin, bytes, ...fitted };
  });
}

function fitThreadPin(texts: Texts, pin: string, content: string, bytes: number, room: number): { content: string; shown: PinShown } {
  if (bytes <= room) return { content, shown: "whole" };
  const values = { limit: byteSize(MAX_THREAD_PINS_BYTES), path: pinnedCommand(pin) === undefined ? pin : undefined };
  const head = cutToBytes(content, room).trimEnd();
  if (head === "") return { content: texts.render("pin_left_out", values) ?? "", shown: "left_out" };
  const cut = texts.render("pin_cut", values);
  return { content: cut === undefined ? head : `${head}\n\n${cut}`, shown: "cut" };
}

export async function forkPromptState(
  characterDir: string,
  source: string,
  child: string,
): Promise<void> {
  const hasSnapshot = await activePromptSnapshotExists(characterDir, source);
  const { data, character } = characterScope(characterDir);
  withStorage(data, db => db.transaction(() => {
    db.query("DELETE FROM prompt_snapshots WHERE character = ?1 AND thread = ?2").run(character, child);
    db.query("DELETE FROM deferred_edits WHERE character = ?1 AND thread = ?2").run(character, child);
    if (hasSnapshot) {
      db.query("INSERT INTO prompt_snapshots(character, thread, name, content) SELECT character, ?3, name, content FROM prompt_snapshots WHERE character = ?1 AND thread = ?2").run(character, source, child);
    }
    db.query("INSERT INTO deferred_edits(character, thread, path) SELECT character, ?3, path FROM deferred_edits WHERE character = ?1 AND thread = ?2").run(character, source, child);
  })());
}

export async function resetActivePromptSnapshot(characterDataDir: string, thread = MAIN_THREAD): Promise<void> {
  const { data, character } = characterScope(characterDataDir);
  withStorage(data, (db) => db.query("DELETE FROM prompt_snapshots WHERE character = ?1 AND thread = ?2").run(character, thread));
  clearDeferredEdits(characterDataDir, thread);
}

function conversationHasMessages(conversationDir: string): boolean {
  try {
    const mark = conversationMark(conversationIn(conversationDir));
    return mark !== undefined && mark.last >= 0;
  } catch {
    return true;
  }
}

export async function resetActivePromptSnapshotIfEmpty(
  characterDataDir: string,
  conversationDir: string,
  thread = MAIN_THREAD,
): Promise<boolean> {
  if (conversationHasMessages(conversationDir)) return false;
  await resetActivePromptSnapshot(characterDataDir, thread);
  return true;
}

export async function applyDeferredEdits(
  characterDataDir: string,
  workspace: CharacterWorkspace,
  thread = MAIN_THREAD,
  keepsPrompts = false,
): Promise<void> {
  if (await resetActivePromptSnapshotIfEmpty(characterDataDir, threadDirIn(characterDataDir, thread), thread)) return;
  await refreshActivePromptSnapshot(characterDataDir, workspace, thread, keepsPrompts);
  clearDeferredEdits(characterDataDir, thread);
}
