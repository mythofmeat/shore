import { constants } from "node:fs";
import { access, mkdir, readdir, readFile, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { ImagesConfig } from "../config/app.ts";
import type { MediaSupport } from "../llm/media_support.ts";
import { Texts, type TextOverrides } from "../texts/texts.ts";
import { InvalidArgs, NotImplemented, ToolIoError } from "./errors.ts";
import { carryToolMedia, toolMediaOf, type ToolResultPayload } from "./media.ts";
import { handleRead, locateWorkspaceFiles } from "./read.ts";
import type { ResultMeasure } from "./result_measure.ts";
import { listedWorkspaceFiles } from "./workspace_names.ts";
import { mediaBytes } from "./media_size.ts";
import { lookUpPictures, type PictureLookup, type PictureTarget } from "./message_pictures.ts";
import { playableSound } from "./sound.ts";
import { firstVideoFrame } from "./video.ts";
import { indexTree, type IndexedEntry } from "./tree_index.ts";

export type FileRead = { data: string } | { error: { code?: string; message: string } };

export type EncodedToolValue = { value: unknown } | { media: ToolResultPayload };

export interface WorkspaceOpTable {
  read: (args: { input: Record<string, unknown>; workspaceDir: string; texts: TextOverrides; maxChars?: number; measure?: ResultMeasure | undefined; maxImageBytes?: number; images?: ImagesConfig; media?: MediaSupport | undefined }, signal?: AbortSignal) => Promise<EncodedToolValue>;
  pictures: (args: { workspaceDir: string; targets: PictureTarget[]; texts: TextOverrides }, signal?: AbortSignal) => Promise<PictureLookup[]>;
  firstFrame: (args: { path: string }, signal?: AbortSignal) => Promise<string | null>;
  playableSound: (args: { path: string; texts: TextOverrides }, signal?: AbortSignal) => Promise<{ mime: string; data: string }>;
  locateFiles: (args: { workspaceDir: string; files: string[]; texts: TextOverrides }, signal?: AbortSignal) => Promise<{ paths: string[]; problems: string[] }>;
  listFiles: (args: { workspaceDir: string }, signal?: AbortSignal) => Promise<string[]>;
  readFiles: (args: { paths: string[] }) => Promise<FileRead[]>;
  exists: (args: { paths: string[] }) => Promise<boolean[]>;
  readable: (args: { paths: string[] }) => Promise<boolean[]>;
  mediaBytes: (args: { path: string }) => Promise<number | null>;
  mkdir: (args: { path: string }) => Promise<void>;
  createFile: (args: { path: string; data: string }) => Promise<boolean>;
  realpath: (args: { path: string }) => Promise<string>;
  entries: (args: { path: string }) => Promise<string[] | null>;
  clear: (args: { path: string }) => Promise<void>;
  remove: (args: { root: string; path: string }) => Promise<void>;
  index: (args: { root: string }) => Promise<IndexedEntry[] | null>;
}

export type WorkspaceOp = keyof WorkspaceOpTable;

export type OpArgs<K extends WorkspaceOp> = Parameters<WorkspaceOpTable[K]>[0];

export type OpResult<K extends WorkspaceOp> = Awaited<ReturnType<WorkspaceOpTable[K]>>;

export function encodeToolValue(value: unknown): EncodedToolValue {
  const media = toolMediaOf(value);
  return media === undefined ? { value } : { media };
}

export function decodeToolValue(encoded: EncodedToolValue): unknown {
  return "media" in encoded ? carryToolMedia(encoded.media) : encoded.value;
}

async function pruneEmptyParents(root: string, path: string): Promise<void> {
  for (let parent = dirname(path); parent !== "." && parent !== "/" && parent !== ""; parent = dirname(parent)) {
    try {
      await rmdir(join(root, parent));
    } catch {
      return;
    }
  }
}

export const WORKSPACE_OPS: WorkspaceOpTable = {
  read: async ({ input, workspaceDir, texts, maxChars, measure, maxImageBytes, images, media }, signal) =>
    encodeToolValue(await handleRead(input, workspaceDir, Texts.from(texts), signal, maxChars, maxImageBytes, images, measure, media)),
  pictures: async (args, signal) => await lookUpPictures(args, signal),
  firstFrame: async ({ path }, signal) => (await firstVideoFrame(path, signal))?.toString("base64") ?? null,
  playableSound: async ({ path, texts }, signal) => {
    const { mime, data } = await playableSound(Texts.from(texts), path, signal);
    return { mime, data: data.toString("base64") };
  },
  locateFiles: async ({ workspaceDir, files, texts }, signal) => await locateWorkspaceFiles(Texts.from(texts), files, workspaceDir, signal),
  listFiles: async ({ workspaceDir }, signal) => await listedWorkspaceFiles(workspaceDir, signal),
  readFiles: async ({ paths }) => await Promise.all(paths.map(async (path): Promise<FileRead> => {
    try {
      return { data: (await readFile(path)).toString("base64") };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return { error: { ...(code === undefined ? {} : { code }), message: error instanceof Error ? error.message : String(error) } };
    }
  })),
  exists: async ({ paths }) => await Promise.all(paths.map(async (path) => {
    try {
      await access(path, constants.F_OK);
      return true;
    } catch {
      return false;
    }
  })),
  readable: async ({ paths }) => await Promise.all(paths.map(async (path) => {
    try {
      await access(path, constants.R_OK);
      return true;
    } catch {
      return false;
    }
  })),
  mediaBytes: async ({ path }) => await mediaBytes(path),
  mkdir: async ({ path }) => {
    await mkdir(path, { recursive: true });
  },
  createFile: async ({ path, data }) => {
    try {
      await writeFile(path, Buffer.from(data, "base64"), { flag: "wx" });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
  },
  realpath: async ({ path }) => await realpath(path),
  entries: async ({ path }) => {
    try {
      return (await readdir(path)).sort();
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
      throw error;
    }
  },
  clear: async ({ path }) => {
    let names: string[];
    try {
      names = await readdir(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const name of names) await rm(join(path, name), { recursive: true, force: true });
  },
  remove: async ({ root, path }) => {
    await rm(join(root, path), { recursive: true, force: true });
    await pruneEmptyParents(root, path);
  },
  index: async ({ root }) => await indexTree(root),
};

export function isWorkspaceOp(name: string): name is WorkspaceOp {
  return Object.hasOwn(WORKSPACE_OPS, name);
}

export interface EncodedError {
  name: string;
  message: string;
  code?: string;
  reason?: string;
  tool?: string;
}

export function encodeError(error: unknown): EncodedError {
  if (!(error instanceof Error)) return { name: "Error", message: String(error) };
  const code = (error as NodeJS.ErrnoException).code;
  return {
    name: error.name,
    message: error.message,
    ...(typeof code === "string" ? { code } : {}),
    ...(error instanceof InvalidArgs || error instanceof ToolIoError ? { reason: error.reason } : {}),
    ...(error instanceof NotImplemented ? { tool: error.tool } : {}),
  };
}

function rebuiltError(encoded: EncodedError): Error {
  if (encoded.name === "InvalidArgs" && encoded.reason !== undefined) return new InvalidArgs(encoded.reason);
  if (encoded.name === "ToolIoError" && encoded.reason !== undefined) return new ToolIoError(encoded.reason);
  if (encoded.name === "NotImplemented" && encoded.tool !== undefined) return new NotImplemented(encoded.tool);
  const error = new Error(encoded.message);
  error.name = encoded.name;
  return error;
}

export function decodeError(encoded: EncodedError): Error {
  const error = rebuiltError(encoded);
  if (encoded.code !== undefined) (error as NodeJS.ErrnoException).code = encoded.code;
  return error;
}
