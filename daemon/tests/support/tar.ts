import { Header, type HeaderData } from "tar";

export interface Member {
  readonly name: string;
  readonly content?: string | Uint8Array;
  readonly type?: HeaderData["type"];
  readonly linkpath?: string;
}

export function bytes(content: string | Uint8Array = ""): Uint8Array {
  return typeof content === "string" ? new TextEncoder().encode(content) : content;
}

export function tar(members: readonly Member[], end = true): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const { name, content, type = "File", linkpath } of members) {
    const body = bytes(content);
    const block = Buffer.alloc(512);
    new Header({ path: name, mode: 0o644, size: body.length, mtime: new Date(0), type, ...(linkpath === undefined ? {} : { linkpath }) }).encode(block);
    parts.push(block, body, new Uint8Array((512 - (body.length % 512)) % 512));
  }
  if (end) parts.push(new Uint8Array(1024));
  return new Uint8Array(Buffer.concat(parts));
}
