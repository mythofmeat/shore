import { posix } from "node:path";

import { isCommandFile } from "./schedule_file.ts";

function quotedFolder(folder: string): string {
  return `'${folder.replaceAll("'", `'\\''`)}'`;
}

export function schedulePromptFiles(schedule: { file: string; files: readonly string[] }): string[] {
  const folder = posix.dirname(schedule.file);
  const named = schedule.files.map((entry) => {
    if (!isCommandFile(entry)) return posix.normalize(posix.join(folder, entry));
    const command = entry.slice(1).trim();
    return folder === "." ? `!${command}` : `!cd ${quotedFolder(folder)} && ${command}`;
  });
  return [schedule.file, ...named.filter((entry) => entry.startsWith("!") || !entry.split("/").includes(".."))];
}
