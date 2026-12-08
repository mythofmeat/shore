import { rustTrim } from "../memory/lines";

export const WORKSPACE_LINK = /^(!?)\[\[([^[\]\n]*)\]\]$/;

export function pathComponents(p: string): string[] {
  const out: string[] = [];
  for (const part of p.split(/[/\\]/)) {
    if (part === "" || part === ".") continue;
    out.push(part);
  }
  return out;
}

export function normalizeWorkspacePath(path: string): string {
  let normalized = rustTrim(path).replaceAll("\\", "/");
  for (;;) {
    const before = normalized.length;
    while (normalized.startsWith("/")) normalized = normalized.slice(1);
    while (normalized.startsWith("./")) normalized = normalized.slice(2);
    if (normalized.startsWith("workspace/")) normalized = normalized.slice("workspace/".length);
    if (normalized.length === before) break;
  }
  return normalized;
}
