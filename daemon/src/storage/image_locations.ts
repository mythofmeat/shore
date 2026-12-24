import { readdirSync, readFileSync, realpathSync, statSync, type Stats } from "node:fs";
import { basename, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

import { sha256Hex } from "../engine/picture_files.ts";
import type { ImageRef } from "../engine/types.ts";
import { imageCacheFor } from "./image_blobs.ts";
import { imageCacheDir } from "./image_cache.ts";
import { characterMediaDir } from "./media.ts";

type ImageRoot = "cache" | "data" | "workspace";

export type StoredImageRef = ImageRef & { root?: ImageRoot };

export interface ImageDirs {
  data: string;
  cache: string | undefined;
  workspace?: string | undefined;
}

export type Location = "kept" | "repointed" | "missing";

const DERIVED_COPY_DIRS = new Set(["model", "display"]);

const workspaces = new Map<string, (character: string) => string>();

export function useWorkspacesFor(data: string, workspaceOf: (character: string) => string): void {
  workspaces.set(resolve(data), workspaceOf);
}

export function imageDirsFor(data: string, archive: string): ImageDirs {
  const character = archive.split("/")[0] ?? archive;
  return { data, cache: imageCacheFor(data), workspace: workspaces.get(resolve(data))?.(character) };
}

function rootDirs(dirs: ImageDirs): [ImageRoot, string][] {
  const roots: [ImageRoot, string][] = [["data", resolve(dirs.data)]];
  if (dirs.cache !== undefined) roots.push(["cache", resolve(dirs.cache)]);
  if (dirs.workspace !== undefined) roots.push(["workspace", resolve(dirs.workspace)]);
  return roots.sort(([, a], [, b]) => b.length - a.length);
}

function inside(dir: string, path: string): string | undefined {
  const rest = relative(dir, path);
  return rest === "" || isAbsolute(rest) || rest.split(sep)[0] === ".." ? undefined : rest;
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export function insideWorkspace(path: string, workspace: string): boolean {
  return inside(real(workspace), real(resolve(workspace, path))) !== undefined;
}

export function storedImage(image: ImageRef, dirs: ImageDirs): StoredImageRef {
  if (!isAbsolute(image.path)) return image;
  for (const [root, dir] of rootDirs(dirs)) {
    const rest = inside(dir, resolve(image.path));
    if (rest !== undefined) return { ...image, path: rest.split(sep).join("/"), root };
  }
  return image;
}

export function loadedImage(image: StoredImageRef, dirs: ImageDirs | undefined): ImageRef {
  const dir = image.root === undefined ? undefined : dirs?.[image.root];
  if (dir === undefined) return image;
  const { root: _root, ...rest } = image;
  const path = resolve(dir, rest.path);
  return { ...rest, path: inside(resolve(dir), path) === undefined ? "" : path };
}

function statOf(path: string): Stats | undefined {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}

function isFile(path: string): boolean {
  return path !== "" && statOf(path)?.isFile() === true;
}

function entriesOf(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

function filesUnder(dir: string): string[] {
  return entriesOf(dir).flatMap((name) => {
    const path = join(dir, name);
    const stat = statOf(path);
    if (stat?.isDirectory() === true) return DERIVED_COPY_DIRS.has(name) ? [] : filesUnder(path);
    return stat?.isFile() === true ? [path] : [];
  });
}

export class ImageLocator {
  readonly #dirs: ImageDirs;
  #byName: Map<string, string[]> | undefined;
  readonly #hashes = new Map<string, string | undefined>();

  constructor(dirs: ImageDirs) {
    this.#dirs = dirs;
  }

  locate(image: ImageRef): { image: ImageRef; location: Location } {
    if (isFile(image.path)) return { image: this.#withHash(image, image.path), location: "kept" };
    const found = this.#find(image);
    if (found === undefined) return { image, location: "missing" };
    return { image: this.#withHash({ ...image, path: found }, found), location: "repointed" };
  }

  #withHash(image: ImageRef, path: string): ImageRef {
    if (image.sha256 !== undefined || image.embed !== undefined) return image;
    const sha256 = this.#hash(path);
    return sha256 === undefined ? image : { ...image, sha256 };
  }

  #find(image: ImageRef): string | undefined {
    const index = this.#index();
    const named = index.get(basename(image.path)) ?? [];
    const wanted = image.sha256;
    if (wanted !== undefined) {
      return named.find((path) => this.#hash(path) === wanted) ??
        [...index.values()].flat().find((path) => this.#hash(path) === wanted);
    }
    const hashes = new Set(named.map((path) => this.#hash(path)));
    return hashes.size === 1 && !hashes.has(undefined) ? named[0] : undefined;
  }

  #index(): Map<string, string[]> {
    if (this.#byName !== undefined) return this.#byName;
    const { data, cache } = this.#dirs;
    const dirs = [
      ...(cache === undefined ? [] : entriesOf(join(cache, "characters")).map((character) => imageCacheDir(cache, character))),
      ...entriesOf(join(data, "media")).map((character) => characterMediaDir(data, character)),
    ];
    const byName = new Map<string, string[]>();
    for (const path of dirs.flatMap(filesUnder)) byName.set(basename(path), [...(byName.get(basename(path)) ?? []), path]);
    this.#byName = byName;
    return byName;
  }

  #hash(path: string): string | undefined {
    if (this.#hashes.has(path)) return this.#hashes.get(path);
    let sha256 = /^[0-9a-f]{64}$/.exec(parse(path).name)?.[0];
    try {
      sha256 ??= sha256Hex(readFileSync(path));
    } catch {}
    this.#hashes.set(path, sha256);
    return sha256;
  }
}
