import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { openRegularFile } from "./file_access.ts";
import { IMAGE_EXTENSIONS } from "./read_image.ts";
import type { Texts } from "../texts/texts.ts";
import { mediaKind } from "../util/media_kind.ts";
import { required } from "../util/required.ts";

interface NamedFile {
  path: string;
  folders: string[];
  file: string;
  text?: Promise<boolean>;
}

export interface WorkspaceNames {
  root: string;
  files: NamedFile[];
  folders: NamedFile[];
  byName: Map<string, NamedFile[]>;
  byStem: Map<string, NamedFile[]>;
  byFolder: Map<string, NamedFile[]>;
}

interface Link {
  anchored: boolean;
  folder: boolean;
  folders: string[];
  name: string;
}

export interface Found {
  path: string;
  link: string;
}

const MAX_SUGGESTIONS = 5;

const TEXT_PROBE_BYTES = 8192;

const isPicture = (file: string) => IMAGE_EXTENSIONS.has(extname(file).toLowerCase());

const isVideo = (file: string) => mediaKind(file) === "video";

export interface Embeddable {
  shows: (file: string) => boolean;
  kind: "names_picture" | "names_picture_or_video";
}

const PICTURES: Embeddable = { shows: isPicture, kind: "names_picture" };

export const SENT_FILES: Embeddable = { shows: (file) => isPicture(file) || isVideo(file) || mediaKind(file) === "audio", kind: "names_picture_or_video" };

const isNote = (file: string) => file.endsWith(".md");

const stem = (file: string) => file.slice(0, file.length - extname(file).length);

const LINKED_WORKTREE = /^gitdir: .*\/worktrees\/[^/]+$/;

async function isLinkedWorktree(folder: string, entries: readonly Dirent[]): Promise<boolean> {
  return entries.some((entry) => entry.name === ".git")
    && LINKED_WORKTREE.test((await readFile(join(folder, ".git"), "utf8").catch(() => "")).trim());
}

export async function workspaceNames(root: string, signal?: AbortSignal): Promise<WorkspaceNames> {
  const files: NamedFile[] = [];
  const subfolders: NamedFile[] = [];
  const pending: (NamedFile | undefined)[] = [undefined];
  while (pending.length > 0) {
    signal?.throwIfAborted();
    const folder = pending.pop();
    const folders = folder === undefined ? [] : [...folder.folders, folder.file];
    const path = join(root, ...folders);
    const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
    if (folder !== undefined) {
      if (await isLinkedWorktree(path, entries)) continue;
      subfolders.push(folder);
    }
    for (const entry of entries) {
      const named = { path: [...folders, entry.name].join("/"), folders, file: entry.name };
      if (entry.isDirectory()) {
        if (entry.name !== ".git") pending.push(named);
      } else if (entry.isFile() && !(isNote(entry.name) && named.path.split("/").some((part) => part.startsWith(".")))) {
        files.push(named);
      }
    }
  }
  for (const named of [files, subfolders]) named.sort((a, b) => a.path < b.path ? -1 : 1);
  return {
    root,
    files,
    folders: subfolders,
    byName: Map.groupBy(files, (file) => file.file),
    byStem: Map.groupBy(files, (file) => stem(file.file)),
    byFolder: Map.groupBy(subfolders, (folder) => folder.file),
  };
}

const MAX_LISTED_FILES = 2000;

export async function listedWorkspaceFiles(root: string, signal?: AbortSignal): Promise<string[]> {
  const { files } = await workspaceNames(root, signal);
  return files
    .filter(({ file, path }) => !isPicture(file) && !isVideo(file) && !path.split("/").some((part) => part.startsWith(".")))
    .slice(0, MAX_LISTED_FILES)
    .map(({ path }) => path);
}

async function probedText(path: string): Promise<boolean> {
  const file = await openRegularFile(path).catch(() => undefined);
  if (file === undefined) return false;
  try {
    const head = Buffer.alloc(TEXT_PROBE_BYTES);
    const read = await file.read(head, 0, head.length, 0).catch(() => undefined);
    return read !== undefined && !head.subarray(0, read.bytesRead).includes(0);
  } finally {
    await file.close();
  }
}

function isText(names: WorkspaceNames, file: NamedFile): Promise<boolean> {
  return file.text ??= isPicture(file.file) || isVideo(file.file) ? Promise.resolve(false) : probedText(join(names.root, file.path));
}

function parseLink(text: string): Link | undefined {
  const target = text.split(/[|#]/)[0]?.trim() ?? "";
  const anchored = target.startsWith("/");
  const folder = target.endsWith("/");
  const folders = target.split("/").filter((part) => part !== "");
  const name = folders.pop() ?? "";
  return name === "" ? undefined : { anchored, folder, folders, name };
}

function placed(file: NamedFile, link: Link): boolean {
  const above = file.folders.length - link.folders.length;
  return above >= 0 && (!link.anchored || above === 0) && link.folders.every((folder, index) => file.folders[above + index] === folder);
}

async function fitting(names: WorkspaceNames, link: Link): Promise<NamedFile[]> {
  const named = (by: Map<string, NamedFile[]>) => (by.get(link.name) ?? []).filter((file) => placed(file, link));
  if (link.folder) return named(names.byFolder);
  const whole = named(names.byName);
  const fits = whole.length > 0 ? whole : named(names.byStem);
  if (fits.length < 2) return fits;
  const texts: NamedFile[] = [];
  for (const file of fits) if (await isText(names, file)) texts.push(file);
  return texts.length > 0 ? texts : fits;
}

function render(link: Link, embed: boolean): string {
  return `${embed ? "!" : ""}[[${link.anchored ? "/" : ""}${[...link.folders, link.name].join("/")}${link.folder ? "/" : ""}]]`;
}

function shorterSpellings(file: NamedFile, folder: boolean): Link[] {
  const spelled = !folder && isNote(file.file) ? [stem(file.file), file.file] : [file.file];
  return spelled.flatMap((name) => [
    ...file.folders.map((_, depth) => ({ anchored: false, folder, folders: file.folders.slice(file.folders.length - depth), name })),
    { anchored: false, folder, folders: file.folders, name },
    ...(name === file.file ? [] : [{ anchored: true, folder, folders: file.folders, name }]),
  ]);
}

async function linkTo(names: WorkspaceNames, file: NamedFile, folder: boolean, embed: boolean): Promise<string> {
  for (const link of shorterSpellings(file, folder)) {
    const found = await fitting(names, link);
    if (found.length === 1 && found[0] === file) return render(link, embed);
  }
  return render({ anchored: true, folder, folders: file.folders, name: file.file }, embed);
}

function editDistance(a: string, b: string): number {
  const right = Array.from(b);
  let previous = [0, ...right.map((_, index) => index + 1)];
  for (const [row, char] of Array.from(a).entries()) {
    const current = [row + 1];
    for (const [column, other] of right.entries()) {
      current.push(Math.min(required(previous[column + 1]) + 1, required(current[column]) + 1, required(previous[column]) + (char === other ? 0 : 1)));
    }
    previous = current;
  }
  return required(previous[right.length]);
}

async function suggestions(names: WorkspaceNames, links: readonly Link[], embed: Embeddable | undefined): Promise<string[]> {
  const sought = (links[0]?.name ?? "").toLowerCase();
  const reach = Math.max(1, Math.floor(sought.length / 3));
  const files = embed !== undefined ? names.files.filter((file) => embed.shows(file.file)) : links.some((link) => !link.folder) ? names.files : [];
  const close = [
    ...files.map((file) => ({ file, folder: false, distance: Math.min(editDistance(sought, file.file.toLowerCase()), editDistance(sought, stem(file.file).toLowerCase())) })),
    ...(embed !== undefined ? [] : names.folders).map((file) => ({ file, folder: true, distance: editDistance(sought, file.file.toLowerCase()) })),
  ]
    .filter(({ distance }) => distance <= reach)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, MAX_SUGGESTIONS);
  return await Promise.all(close.map(({ file, folder }) => linkTo(names, file, folder, embed !== undefined)));
}

async function lookUp(texts: Texts, names: WorkspaceNames, links: readonly Link[], embed: Embeddable | undefined, maxListed: number): Promise<{ file: NamedFile; link: Link }> {
  for (const link of links) {
    const found = await fitting(names, link);
    const [only, ...others] = found;
    if (only === undefined) continue;
    if (others.length === 0) return { file: only, link };
    const shown = await Promise.all(found.slice(0, maxListed).map((file) => linkTo(names, file, link.folder, embed !== undefined)));
    const more = found.length > shown.length ? String(found.length - shown.length) : undefined;
    throw new Error(texts.always("names_many", { count: String(found.length), folders: link.folder ? "yes" : undefined, shown: shown.join(", "), more }));
  }
  const close = await suggestions(names, links, embed);
  throw new Error(texts.always("names_none", {
    file: links.some((link) => !link.folder) ? "yes" : undefined,
    folder: links.some((link) => link.folder) ? "yes" : undefined,
    close: close.join(", "),
  }));
}

async function notShown(texts: Texts, names: WorkspaceNames, file: NamedFile, link: Link, embed: Embeddable): Promise<Error> {
  const pictures = (names.byStem.get(link.folder ? file.file : stem(file.file)) ?? []).filter((other) => embed.shows(other.file) && placed(other, link));
  const [only] = pictures;
  return new Error(texts.always("names_not_shown", {
    folder: link.folder ? "yes" : undefined,
    path: file.path,
    kind: texts.always(embed.kind),
    suggestion: only !== undefined && pictures.length === 1 ? await linkTo(names, only, false, true) : undefined,
  }));
}

export async function embeddedPicture(texts: Texts, names: WorkspaceNames, text: string, maxListed: number, embed: Embeddable = PICTURES): Promise<string | undefined> {
  const link = parseLink(text);
  if (link === undefined) return undefined;
  const { file } = await lookUp(texts, names, [link], embed, maxListed);
  if (link.folder || !embed.shows(file.file)) throw await notShown(texts, names, file, link, embed);
  return join(names.root, file.path);
}

export async function linkedFile(texts: Texts, names: WorkspaceNames, embed: boolean, text: string): Promise<string> {
  const link = parseLink(text);
  if (link === undefined) throw new Error(texts.always("names_no_file"));
  return join(names.root, (await lookUp(texts, names, [link], embed ? PICTURES : undefined, Number.POSITIVE_INFINITY)).file.path);
}

export async function namedFile(texts: Texts, names: WorkspaceNames, parts: readonly string[], findFolders: boolean): Promise<Found> {
  const link: Link = { anchored: false, folder: false, folders: parts.slice(0, -1), name: parts.at(-1) ?? "" };
  try {
    const found = await lookUp(texts, names, findFolders ? [link, { ...link, folder: true }] : [link], undefined, Number.POSITIVE_INFINITY);
    return { path: join(names.root, found.file.path), link: await linkTo(names, found.file, found.link.folder, false) };
  } catch (error) {
    throw new Error(texts.always("names_tried_as", { link: render(link, false), error: error instanceof Error ? error.message : String(error) }));
  }
}
