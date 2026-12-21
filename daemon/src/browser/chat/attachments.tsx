import { useLayoutEffect, useState } from "react";
import type { Attachment } from "../request_forms.ts";

const PICTURE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const COPIED_BYTES = 64 * 1024 * 1024;

export async function readAttachment(file: File): Promise<Attachment> {
  const { name: filename, type } = file;
  if (file.size > COPIED_BYTES) return { filename, mime_type: type, file };
  try { return { filename, mime_type: type, file: new Blob([await file.arrayBuffer()], { type }) }; }
  catch { throw new Error(`Failed to read ${filename}`); }
}

export function isPicture(attachment: Attachment): boolean {
  return PICTURE_TYPES.includes(attachment.mime_type);
}

export function LocalPicture({ picture: { filename, file } }: { picture: Attachment }) {
  const [source, setSource] = useState<string>();
  useLayoutEffect(() => {
    const url = URL.createObjectURL(file);
    setSource(url);
    return () => { URL.revokeObjectURL(url); };
  }, [file]);
  return <img src={source} alt={filename} />;
}
