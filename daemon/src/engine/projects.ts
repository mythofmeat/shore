import { join } from "node:path";

import { characterDataDir } from "../config/dirs.ts";
import { canonicalModelName } from "../config/models.ts";
import { readDocument, writeDocument } from "../storage/documents.ts";
import { Texts, type TextValues } from "../texts/texts.ts";
import { normalizeWorkspacePath, pathComponents, WORKSPACE_LINK } from "../tools/workspace_path.ts";
import { KeyedMutex } from "../util/keyed_mutex.ts";
import { required } from "../util/required.ts";

export const PROJECTS_FILE = "projects.json";

export const MAX_PROJECT_FILES = 20;

export const MAX_PROJECT_NAME_LENGTH = 80;

export const MAX_FOLDER_NAME_LENGTH = 40;

const MAX_PROJECT_ID_LENGTH = 48;

export type ProjectAuthor = "user" | "character";

export type ProjectChange =
  | { at: string; by: ProjectAuthor; made: true }
  | { at: string; by: ProjectAuthor; renamed: string }
  | { at: string; by: ProjectAuthor; instructions: "set" | "changed" | "cleared" }
  | { at: string; by: ProjectAuthor; added: string[]; removed: string[] }
  | { at: string; by: ProjectAuthor; archived: boolean }
  | { at: string; by: ProjectAuthor; folder: string }
  | { at: string; by: ProjectAuthor; model: string }
  | { at: string; by: ProjectAuthor; effort: string };

export interface ProjectRecord {
  id: string;
  name: string;
  folder?: string;
  instructions?: string;
  files?: string[];
  chat_model?: string;
  reasoning_effort?: string;
  created_at: string;
  created_by: ProjectAuthor;
  archived?: string;
  history: ProjectChange[];
}

export interface ProjectsIndex {
  version: 1;
  projects: ProjectRecord[];
}

export type ProjectErrorKind = "invalid_name" | "invalid_folder" | "invalid_files" | "exists" | "not_found" | "archived";

export class ProjectError extends Error {
  constructor(
    readonly kind: ProjectErrorKind,
    message: string,
    readonly text?: { name: string; values: TextValues },
  ) {
    super(message);
    this.name = "ProjectError";
  }
}

function refusal(kind: ProjectErrorKind, name: string, values: TextValues = {}): ProjectError {
  return new ProjectError(kind, new Texts().always(name, values), { name, values });
}

export function projectErrorText(texts: Texts, error: ProjectError, more: TextValues = {}): string {
  return error.text === undefined ? error.message : texts.always(error.text.name, { ...more, ...error.text.values });
}

export function projectsFile(data: string, character: string): string {
  return join(characterDataDir(data, character), PROJECTS_FILE);
}

function isProject(raw: unknown): raw is ProjectRecord {
  if (typeof raw !== "object" || raw === null) return false;
  const record = raw as Record<string, unknown>;
  return typeof record["id"] === "string" && typeof record["name"] === "string" && Array.isArray(record["history"]);
}

export function readProjects(data: string, character: string): ProjectsIndex {
  let raw: unknown;
  try {
    raw = JSON.parse(readDocument(projectsFile(data, character)) ?? "");
  } catch {}
  const projects = (raw as { projects?: unknown } | null)?.projects;
  return { version: 1, projects: Array.isArray(projects) ? projects.filter(isProject).map(withCanonicalModel) : [] };
}

function withCanonicalModel(project: ProjectRecord): ProjectRecord {
  return project.chat_model === undefined ? project : { ...project, chat_model: canonicalModelName(project.chat_model) };
}

export function writeProjects(data: string, character: string, index: ProjectsIndex): void {
  writeDocument(projectsFile(data, character), `${JSON.stringify(index, null, 2)}\n`);
}

const projectsFiles = new KeyedMutex();

export async function changeProjects<T>(data: string, character: string, change: (index: ProjectsIndex) => { index: ProjectsIndex; value: T }): Promise<T> {
  return await projectsFiles.withKey(`${data}\u0000${character}`, async () => {
    const { index, value } = change(readProjects(data, character));
    writeProjects(data, character, index);
    return value;
  });
}

export function cleanProjectName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, " ");
  if (name === "") throw refusal("invalid_name", "projects_name_empty");
  if (name.length > MAX_PROJECT_NAME_LENGTH) throw refusal("invalid_name", "projects_name_long", { max: String(MAX_PROJECT_NAME_LENGTH) });
  if (/\p{Cc}/u.test(name)) throw refusal("invalid_name", "projects_name_control");
  return name;
}

export function cleanFolderName(raw: string | null | undefined): string | undefined {
  const name = (raw ?? "").trim().replace(/\s+/g, " ");
  if (name === "") return undefined;
  if (name.length > MAX_FOLDER_NAME_LENGTH) throw refusal("invalid_folder", "projects_folder_long", { max: String(MAX_FOLDER_NAME_LENGTH) });
  if (/\p{Cc}/u.test(name)) throw refusal("invalid_folder", "projects_folder_control");
  return name;
}

function sameFolder(folder: string | undefined, name: string): boolean {
  return folder !== undefined && folder.toLowerCase() === name.toLowerCase();
}

function filedAs(projects: readonly ProjectRecord[], raw: string | null | undefined): string | undefined {
  const name = cleanFolderName(raw);
  if (name === undefined) return undefined;
  return projects.find((project) => sameFolder(project.folder, name))?.folder ?? name;
}

export function projectFolders(index: ProjectsIndex): string[] {
  const names = new Map<string, string>();
  for (const project of index.projects) if (project.folder !== undefined && !names.has(project.folder.toLowerCase())) names.set(project.folder.toLowerCase(), project.folder);
  return [...names.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

function slug(name: string): string {
  const base = name.toLowerCase().normalize("NFKD").replace(/\p{M}+/gu, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, MAX_PROJECT_ID_LENGTH).replace(/-+$/, "");
  return base === "" ? "project" : base;
}

export function newProjectId(index: ProjectsIndex, name: string): string {
  const base = slug(name);
  let id = base;
  for (let n = 2; index.projects.some((project) => project.id === id); n += 1) id = `${base}-${String(n)}`;
  return id;
}

export function findProject(index: ProjectsIndex, ref: string): ProjectRecord | undefined {
  const wanted = ref.trim();
  return index.projects.find((project) => project.id === wanted) ?? index.projects.find((project) => project.name.toLowerCase() === wanted.toLowerCase());
}

export function requireProject(index: ProjectsIndex, ref: string): ProjectRecord {
  const found = findProject(index, ref);
  if (found === undefined) throw refusal("not_found", "projects_not_found", { project: JSON.stringify(ref.trim()) });
  return found;
}

export function requireLiveProject(index: ProjectsIndex, ref: string): ProjectRecord {
  const found = requireProject(index, ref);
  if (found.archived !== undefined) throw refusal("archived", "projects_archived", { project: JSON.stringify(found.name) });
  return found;
}

function requireNameFree(index: ProjectsIndex, name: string, except?: string): void {
  const taken = index.projects.find((project) => project.id !== except && project.name.toLowerCase() === name.toLowerCase());
  if (taken !== undefined) throw refusal("exists", "projects_exists", { project: JSON.stringify(taken.name) });
}

const COMMAND_PIN = "!";

export function pinnedCommand(pin: string): string | undefined {
  return pin.startsWith(COMMAND_PIN) ? pin.slice(COMMAND_PIN.length) : undefined;
}

function commandFile(raw: string): string {
  const command = raw.slice(COMMAND_PIN.length).trim();
  if (command === "") throw refusal("invalid_files", "projects_file_command_empty");
  if (/[\r\n\0]/.test(command)) throw refusal("invalid_files", "projects_file_command_lines", { pin: JSON.stringify(raw) });
  return `${COMMAND_PIN}${command}`;
}

function pathFile(raw: string): string {
  const parts = pathComponents(normalizeWorkspacePath(raw));
  if (parts.length === 0) throw refusal("invalid_files", "projects_file_path_empty");
  if (parts.includes("..")) throw refusal("invalid_files", "projects_file_leaves", { pin: JSON.stringify(raw) });
  const path = parts.join("/");
  if (path.startsWith(COMMAND_PIN)) throw refusal("invalid_files", "projects_file_bang", { path });
  return path;
}

function projectFile(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith(COMMAND_PIN) ? commandFile(trimmed) : pathFile(raw);
}

export function projectFiles(files: readonly string[]): string[] {
  const valid = [...new Set(files.map(projectFile))];
  if (valid.length > MAX_PROJECT_FILES) throw refusal("invalid_files", "projects_files_too_many", { count: String(MAX_PROJECT_FILES) });
  return valid;
}

export function refuseCommandFiles(files: readonly string[], kept: readonly string[]): void {
  const added = files.filter((file) => pinnedCommand(file) !== undefined && !kept.includes(file));
  if (added.length === 0) return;
  throw refusal("invalid_files", "projects_files_no_bash", { pins: added.join(", ") });
}

export type LocateFiles = (files: string[]) => Promise<{ paths: string[]; problems: string[] }>;

export async function resolveProjectFiles(
  texts: Texts,
  files: readonly string[],
  locate: LocateFiles,
  promptFiles: readonly string[],
): Promise<string[]> {
  const requested: string[] = [];
  const problems: string[] = [];
  for (const file of files) {
    const trimmed = file.trim();
    if (trimmed.startsWith(COMMAND_PIN) || WORKSPACE_LINK.test(trimmed)) {
      requested.push(trimmed);
      continue;
    }
    try {
      requested.push(pathFile(file));
    } catch (e) {
      problems.push(projectErrorText(texts, e as ProjectError));
    }
  }
  const located = await locate(requested.filter((file) => !file.startsWith(COMMAND_PIN)));
  problems.push(...located.problems);
  for (const path of located.paths) {
    if (promptFiles.includes(pathFile(path))) problems.push(texts.always("projects_file_in_prompt", { path }));
  }
  if (problems.length > 0) {
    const values = { one: problems.length === 1 ? "yes" : undefined, problems: problems.map((problem) => `- ${problem}`).join("\n") };
    throw new ProjectError("invalid_files", texts.always("projects_files_unloadable", values), { name: "projects_files_unloadable", values });
  }
  let next = 0;
  return projectFiles(requested.map((file) => file.startsWith(COMMAND_PIN) ? file : pathFile(required(located.paths[next++]))));
}

export interface NewProject {
  name: string;
  folder?: string | undefined;
  instructions?: string | undefined;
  files?: readonly string[] | undefined;
  chat_model?: string | undefined;
  reasoning_effort?: string | undefined;
  by: ProjectAuthor;
  archived?: string | undefined;
}

export function withNewProject(index: ProjectsIndex, project: NewProject, now: string): { index: ProjectsIndex; project: ProjectRecord } {
  const name = cleanProjectName(project.name);
  requireNameFree(index, name);
  const folder = filedAs(index.projects, project.folder);
  const files = projectFiles(project.files ?? []);
  const instructions = project.instructions?.trim() ?? "";
  const record: ProjectRecord = {
    id: newProjectId(index, name),
    name,
    ...(folder === undefined ? {} : { folder }),
    ...(instructions === "" ? {} : { instructions }),
    ...(files.length === 0 ? {} : { files }),
    ...(project.chat_model === undefined ? {} : { chat_model: project.chat_model }),
    ...(project.reasoning_effort === undefined ? {} : { reasoning_effort: project.reasoning_effort }),
    created_at: now,
    created_by: project.by,
    ...(project.archived === undefined ? {} : { archived: project.archived }),
    history: [{ at: now, by: project.by, made: true }],
  };
  return { index: { ...index, projects: [...index.projects, record] }, project: record };
}

export interface ProjectEdit {
  name?: string | undefined;
  folder?: string | null | undefined;
  instructions?: string | null | undefined;
  files?: readonly string[] | undefined;
  chat_model?: string | null | undefined;
  reasoning_effort?: string | null | undefined;
  archived?: boolean | undefined;
}

function editedName(record: ProjectRecord, index: ProjectsIndex, raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const name = cleanProjectName(raw);
  if (name === record.name) return undefined;
  requireNameFree(index, name, record.id);
  return name;
}

function editedInstructions(record: ProjectRecord, raw: string | null | undefined): { text: string | undefined; change: "set" | "changed" | "cleared" } | undefined {
  if (raw === undefined) return undefined;
  const text = raw?.trim() ?? "";
  const before = record.instructions ?? "";
  if (text === before) return undefined;
  if (text === "") return { text: undefined, change: "cleared" };
  return { text, change: before === "" ? "set" : "changed" };
}

export function withProjectEdit(index: ProjectsIndex, ref: string, edit: ProjectEdit, by: ProjectAuthor, now: string): { index: ProjectsIndex; project: ProjectRecord; changes: ProjectChange[] } {
  const record = requireProject(index, ref);
  const { folder: _folder, ...others } = edit;
  const changesMore = Object.values(others).some((value) => value !== undefined);
  if (record.archived !== undefined && changesMore && edit.archived !== false) throw refusal("archived", "projects_archived", { project: JSON.stringify(record.name) });
  const changes: ProjectChange[] = [];
  let next: ProjectRecord = record;
  const name = editedName(record, index, edit.name);
  if (name !== undefined) {
    next = { ...next, name };
    changes.push({ at: now, by, renamed: name });
  }
  if (edit.folder !== undefined) {
    const folder = filedAs(index.projects, edit.folder);
    if (folder !== record.folder) {
      const { folder: _was, ...rest } = next;
      next = folder === undefined ? rest : { ...rest, folder };
      changes.push({ at: now, by, folder: folder ?? "" });
    }
  }
  const instructions = editedInstructions(record, edit.instructions);
  if (instructions !== undefined) {
    const { instructions: _was, ...rest } = next;
    next = instructions.text === undefined ? rest : { ...rest, instructions: instructions.text };
    changes.push({ at: now, by, instructions: instructions.change });
  }
  if (edit.files !== undefined) {
    const files = projectFiles(edit.files);
    const before = record.files ?? [];
    const added = files.filter((file) => !before.includes(file));
    const removed = before.filter((file) => !files.includes(file));
    if (files.join("\n") !== before.join("\n")) {
      const { files: _was, ...rest } = next;
      next = files.length === 0 ? rest : { ...rest, files };
      changes.push({ at: now, by, added, removed });
    }
  }
  if (edit.chat_model !== undefined && (edit.chat_model ?? undefined) !== record.chat_model) {
    const { chat_model: _was, ...rest } = next;
    next = edit.chat_model === null ? rest : { ...rest, chat_model: edit.chat_model };
    changes.push({ at: now, by, model: edit.chat_model ?? "" });
  }
  if (edit.reasoning_effort !== undefined && (edit.reasoning_effort ?? undefined) !== record.reasoning_effort) {
    const { reasoning_effort: _was, ...rest } = next;
    next = edit.reasoning_effort === null ? rest : { ...rest, reasoning_effort: edit.reasoning_effort };
    changes.push({ at: now, by, effort: edit.reasoning_effort ?? "" });
  }
  if (edit.archived !== undefined && edit.archived !== (record.archived !== undefined)) {
    const { archived: _was, ...rest } = next;
    next = edit.archived ? { ...rest, archived: now } : rest;
    changes.push({ at: now, by, archived: edit.archived });
  }
  const project = { ...next, history: [...record.history, ...changes] };
  return { index: { ...index, projects: index.projects.map((each) => each.id === record.id ? project : each) }, project, changes };
}

export function withFolderRenamed(index: ProjectsIndex, from: string, to: string | null | undefined, by: ProjectAuthor, now: string): { index: ProjectsIndex; moved: number } {
  const wanted = from.trim().replace(/\s+/g, " ");
  const inside = (project: ProjectRecord) => sameFolder(project.folder, wanted);
  if (!index.projects.some(inside)) throw refusal("not_found", "projects_folder_not_found", { folder: JSON.stringify(wanted) });
  const folder = filedAs(index.projects.filter((project) => !inside(project)), to);
  let moved = 0;
  const projects = index.projects.map((project): ProjectRecord => {
    if (!inside(project) || project.folder === folder) return project;
    moved += 1;
    const { folder: _was, ...rest } = project;
    return { ...rest, ...(folder === undefined ? {} : { folder }), history: [...project.history, { at: now, by, folder: folder ?? "" }] };
  });
  return { index: { ...index, projects }, moved };
}
