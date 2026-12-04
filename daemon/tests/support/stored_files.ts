import * as fs from "node:fs";
import * as promises from "node:fs/promises";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { conversationIn, readConversation } from "../../src/storage/conversations.ts";
import { databasePath } from "../../src/storage/store.ts";

function stored(path: fs.PathLike): Buffer | undefined {
  const name = path instanceof URL ? fileURLToPath(path) : path.toString();
  if (basename(name) !== "active.jsonl") return undefined;
  const conversation = conversationIn(dirname(name));
  if (!fs.existsSync(databasePath(conversation.data))) return undefined;
  const content = readConversation(conversation);
  return content === undefined ? undefined : Buffer.from(content);
}

function encoded(bytes: Buffer, options?: unknown): Buffer | string {
  const encoding = typeof options === "string" ? options : (options as { encoding?: string } | null)?.encoding;
  return encoding === undefined || encoding === null ? bytes : bytes.toString(encoding as BufferEncoding);
}

export const readFile = (async (path: fs.PathLike, options?: unknown) => {
  try { return await promises.readFile(path, options as BufferEncoding); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    const bytes = stored(path);
    if (bytes === undefined) throw e;
    return encoded(bytes, options);
  }
}) as typeof promises.readFile;

export const readFileSync = ((path: fs.PathLike, options?: unknown) => {
  try { return fs.readFileSync(path, options as BufferEncoding); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    const bytes = stored(path);
    if (bytes === undefined) throw e;
    return encoded(bytes, options);
  }
}) as typeof fs.readFileSync;

export const readdir = promises.readdir;
export const access = promises.access;
