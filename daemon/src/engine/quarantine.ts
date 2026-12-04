import { writeDurable, durablePath, atPath, type DurableFile } from "../storage/files.ts";
import { shoreLog } from "../log.ts";

import { basename, dirname, join } from "node:path";

const QUARANTINE_DIR = "backups";

export const quarantineDirFor = (path: string): string => join(dirname(path), QUARANTINE_DIR);

export function quarantineLines(file: DurableFile, lines: readonly string[], now: () => number = Date.now): string | undefined {
  const path = durablePath(file);
  if (lines.length === 0) return undefined;
  const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
  const target = join(quarantineDirFor(path), `${basename(path)}.quarantine.${stamp}`);
  try {
    writeDurable(atPath(file, target), `${lines.join("\n")}\n`);
    return target;
  } catch (e) {
    shoreLog.error(`shore: could not quarantine unreadable lines from ${path}: ${String(e)}`);
    return undefined;
  }
}
