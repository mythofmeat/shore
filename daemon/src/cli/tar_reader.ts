import { readSync } from "node:fs";
import { Header, Pax } from "tar";

const BLOCK = 512;

export interface TarEntry {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  readonly offset: number;
}

export function readAt(fd: number, offset: number, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let read = 0;
  while (read < length) {
    const got = readSync(fd, bytes, read, length - read, offset + read);
    if (got === 0) throw new Error("the archive ends before its last entry does");
    read += got;
  }
  return bytes;
}

export function* tarEntries(fd: number): Generator<TarEntry> {
  let position = 0;
  let extended: Pax | undefined;
  for (;;) {
    const block = Buffer.alloc(BLOCK);
    const got = readSync(fd, block, 0, BLOCK, position);
    const header = new Header(block, 0, extended);
    if (header.nullBlock) return;
    if (got !== BLOCK || !header.cksumValid || header.size === undefined) throw new Error("the archive has a damaged header");
    const { size } = header;
    const offset = position + BLOCK;
    position = offset + Math.ceil(size / BLOCK) * BLOCK;
    if (header.typeKey === "x") {
      extended = Pax.parse(Buffer.from(readAt(fd, offset, size)).toString("utf8"), extended);
      continue;
    }
    extended = undefined;
    yield { name: header.path ?? "", type: header.typeKey, size, offset };
  }
}
