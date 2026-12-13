import { conversationIn, readConversation } from "../storage/conversations.ts";
import { characterScope, pack, unpack, withStorage } from "../storage/store.ts";
import { join } from "node:path";

import {
  MAIN_THREAD,
  threadDirIn,
} from "../config/dirs.ts";
import { homeThreadIn } from "../engine/threads.ts";
import { pinnedCommand } from "../engine/projects.ts";
import { isOverview, overviewOf, type Overview } from "../engine/overview.ts";

import { asCharacterWorkspace, type CharacterWorkspace } from "../tools/character_workspace.ts";
import { cutToBytes, MAX_THREAD_PINS_BYTES, byteSize, threadFilePromptText } from "../tools/thread_file_text.ts";
import { pinnedCommandText } from "../tools/pinned_command.ts";
import type { Texts } from "../texts/texts.ts";
import type { PinShown } from "../protocol/operations.ts";
import { required } from "../util/required.ts";

const THREAD_PINS_DIR = "thread_pins";
const SNAPSHOT_MARK = ".snapshot";
const OVERVIEW = ".overview";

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

function dropSnapshotFile(characterDir: string, thread: string, name: string): void {
  const { data, character } = characterScope(characterDir);
  withStorage(data, (db) => db.query("DELETE FROM prompt_snapshots WHERE character = ?1 AND thread = ?2 AND name = ?3").run(character, thread, name));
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

async function copyPromptVisibleFile(
  characterDataDir: string,
  workspace: CharacterWorkspace,
  path: string,
  seedOnly: boolean,
  thread: string,
): Promise<void> {
  if (seedOnly && snapshotFile(characterDataDir, thread, path) !== undefined) return;
  const content = await workspaceFile(workspace, path);
  if (content !== undefined) keepSnapshotFile(characterDataDir, thread, path, content);
  else dropSnapshotFile(characterDataDir, thread, path);
}

async function liveOverview(characterDataDir: string, thread: string): Promise<Overview> {
  const { data, character } = characterScope(characterDataDir);
  return await overviewOf(data, character, thread, Date.now());
}

function keptOverview(characterDataDir: string, thread: string): Overview | undefined {
  try {
    const parsed: unknown = JSON.parse(snapshotFile(characterDataDir, thread, OVERVIEW) ?? "");
    return isOverview(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function writeOverview(characterDataDir: string, thread: string, seedOnly: boolean): Promise<Overview> {
  const kept = seedOnly ? keptOverview(characterDataDir, thread) : undefined;
  if (kept !== undefined) return kept;
  const overview = await liveOverview(characterDataDir, thread);
  keepSnapshotFile(characterDataDir, thread, OVERVIEW, JSON.stringify(overview));
  return overview;
}

export async function loadOverview(characterDataDir: string, thread: string, refreshing: boolean): Promise<Overview> {
  if (!refreshing && await activePromptSnapshotExists(characterDataDir, thread)) {
    const kept = keptOverview(characterDataDir, thread);
    if (kept !== undefined) return kept;
  }
  return await liveOverview(characterDataDir, thread);
}

async function copyProjectFile(
  characterDataDir: string,
  workspace: CharacterWorkspace,
  pin: string,
  seedOnly: boolean,
  thread: string,
): Promise<void> {
  const path = `${THREAD_PINS_DIR}/${pin}`;
  if (seedOnly && snapshotFile(characterDataDir, thread, path) !== undefined) return;
  const content = await pinContent(characterDataDir, workspace, pin);
  if (content !== undefined) keepSnapshotFile(characterDataDir, thread, path, content);
  else dropSnapshotFile(characterDataDir, thread, path);
}

async function copySnapshot(characterDataDir: string, workspace: CharacterWorkspace, thread: string, seedOnly: boolean): Promise<void> {
  const overview = await writeOverview(characterDataDir, thread, seedOnly);
  await Promise.all([
    ...workspace.promptFiles.map(async (path) => { await copyPromptVisibleFile(characterDataDir, workspace, path, seedOnly, thread); }),
    ...(overview.here.project?.files ?? []).map(async (pin) => { await copyProjectFile(characterDataDir, workspace, pin, seedOnly, thread); }),
  ]);
}

export async function ensureActivePromptSnapshot(
  characterDataDir: string,
  workspace: CharacterWorkspace,
  thread = MAIN_THREAD,
): Promise<void> {
  await copySnapshot(characterDataDir, workspace, thread, true);
  keepSnapshotFile(characterDataDir, thread, SNAPSHOT_MARK, "1");
}

export async function refreshActivePromptSnapshot(
  characterDataDir: string,
  workspace: CharacterWorkspace,
  thread = MAIN_THREAD,
): Promise<void> {
  keepSnapshotFile(characterDataDir, thread, SNAPSHOT_MARK, "1");
  await copySnapshot(characterDataDir, workspace, thread, false);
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
): Promise<FittedPin[]> {
  const snapshot = await activePromptSnapshotExists(characterDataDir, thread);
  const contents = await Promise.all(pins.map(async (pin) => snapshot
    ? pinCopy(characterDataDir, thread, pin)
    : await pinContent(characterDataDir, workspace, pin)));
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

async function conversationHasMessages(conversationDir: string): Promise<boolean> {
  try {
    return (readConversation(conversationIn(conversationDir)) ?? "").trim() !== "";
  } catch {
    return true;
  }
}

export async function resetActivePromptSnapshotIfEmpty(
  characterDataDir: string,
  conversationDir: string,
  thread = MAIN_THREAD,
): Promise<boolean> {
  if (await conversationHasMessages(conversationDir)) return false;
  await resetActivePromptSnapshot(characterDataDir, thread);
  return true;
}

export async function applyDeferredEdits(
  characterDataDir: string,
  workspace: CharacterWorkspace,
  thread?: string,
): Promise<void> {
  const selected = thread ?? await homeThreadIn(characterDataDir);
  if (await resetActivePromptSnapshotIfEmpty(characterDataDir, threadDirIn(characterDataDir, selected), selected)) return;
  await refreshActivePromptSnapshot(characterDataDir, workspace, selected);
  clearDeferredEdits(characterDataDir, selected);
}
