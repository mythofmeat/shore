import { mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TextFile { path: string; close(): void }

const SETTLED_MS = 50;

export function textFile(text: string, saved: (text: string) => void, parent = tmpdir()): TextFile {
  const folder = mkdtempSync(join(parent, "shore-"));
  const path = join(folder, "message.md");
  writeFileSync(path, text === "" ? "" : `${text}\n`, { mode: 0o600 });
  let last = text;
  let settled: ReturnType<typeof setTimeout> | undefined;
  const read = () => {
    let next: string;
    try { next = readFileSync(path, "utf8").replace(/\r?\n$/, ""); } catch { return; }
    if (next === last) return;
    last = next;
    saved(next);
  };
  const watcher = watch(folder, () => {
    clearTimeout(settled);
    settled = setTimeout(read, SETTLED_MS);
  });
  watcher.on("error", (error) => { console.error("shore-desktop: failed to follow the text editor", error); });
  return {
    path,
    close: () => {
      clearTimeout(settled);
      watcher.close();
      rmSync(folder, { recursive: true, force: true });
    },
  };
}
