import { imageMime } from "./read_image.ts";
import { soundMime } from "./sound.ts";
import { MEDIA_HEADER_BYTES, videoMime } from "./video.ts";

function mediaType(header: Buffer): string | undefined {
  if (header.toString("latin1", 0, 5) === "%PDF-") return "application/pdf";
  return imageMime(header) ?? soundMime(header) ?? videoMime(header);
}

export async function mediaBytes(path: string): Promise<number | null> {
  try {
    const file = Bun.file(path);
    const header = Buffer.from(await file.slice(0, MEDIA_HEADER_BYTES).arrayBuffer());
    return mediaType(header) === undefined ? null : file.size;
  } catch {
    return null;
  }
}
