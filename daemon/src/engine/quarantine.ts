import { basename, dirname, join } from "node:path";

import { shoreLog } from "../log.ts";
import { conversationPath, type Conversation } from "../storage/conversations.ts";
import { writeDocument } from "../storage/documents.ts";

const QUARANTINE_DIR = "backups";

export const quarantineDirFor = (path: string): string => join(dirname(path), QUARANTINE_DIR);

export function quarantineLines(conversation: Conversation, lines: readonly string[], now: () => number = Date.now): string | undefined {
  const path = conversationPath(conversation);
  if (lines.length === 0) return undefined;
  const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
  const target = join(quarantineDirFor(path), `${basename(path)}.quarantine.${stamp}`);
  try {
    writeDocument(target, `${lines.join("\n")}\n`);
    return target;
  } catch (e) {
    shoreLog.error(`shore: could not quarantine unreadable lines from ${path}: ${String(e)}`);
    return undefined;
  }
}
