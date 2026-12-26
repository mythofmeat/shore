import { required } from "./required.ts";

export interface ThreadPlace { character: string; thread: string }

export function threadPath(character: string, thread: string | null): string {
  return `/workspace/${encodeURIComponent(character)}/${encodeURIComponent(thread ?? "main")}`;
}

export function threadInPath(path: string): ThreadPlace | undefined {
  const match = /^\/workspace\/([^/]+)\/([^/]+)$/.exec(path);
  if (match === null) return undefined;
  return { character: decodeURIComponent(required(match[1])), thread: decodeURIComponent(required(match[2])) };
}
