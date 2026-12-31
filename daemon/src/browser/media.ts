import type { SendImage } from "../protocol/server.ts";
import type { ContentBlock, Message } from "../protocol/types.ts";
import { mediaKind } from "../util/media_kind.ts";
import type { LiveTurn } from "./workspace.ts";
import { replySaved } from "./chat/transcript.ts";
import { MAX_LIVE_MEDIA_CHARS, recentItems } from "./live_limits.ts";

export const MAX_LIVE_IMAGES = 128;
export interface LiveImage extends SendImage { manual?: boolean; toolId?: string; previewData?: string | null | undefined; previewDigest?: string | undefined; messageId?: string }
export interface GalleryImage { id: string; caption: string; data: string | null | undefined; url?: string | undefined; mime: string | undefined; full?: string; video?: boolean }

export function retainLiveImages(images: readonly LiveImage[]): { items: LiveImage[]; limited: boolean } {
  return recentItems(images, MAX_LIVE_IMAGES, MAX_LIVE_MEDIA_CHARS, (image) => Object.values(image).reduce<number>((size, value) => size + (typeof value === "string" ? value.length : 0), 256));
}

export function pictureUrl(path: string): string {
  return `/api/pictures/${encodeURIComponent(path.split(/[\\/]/).at(-1) ?? "")}`;
}

export function mediaSource(data: string | null | undefined, mime?: string): string | undefined {
  if (data === undefined || data === null || !/^[A-Za-z0-9+/=\r\n]+$/.test(data)) return undefined;
  const type = mime ?? (data.startsWith("iVBOR") ? "image/png" : data.startsWith("/9j/") ? "image/jpeg" : data.startsWith("R0lGOD") ? "image/gif" : data.startsWith("UklGR") ? "image/webp" : undefined);
  return type !== undefined && ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(type) ? `data:${type};base64,${data}` : undefined;
}

type PictureBytes = { data?: string | null | undefined; digest?: string | undefined; url?: string | undefined };

export function pictureSource(image: Pick<PictureBytes, "data" | "url">, mime?: string): string | undefined {
  return mediaSource(image.data, mime) ?? image.url;
}

function pictureKey({ data, digest, url }: PictureBytes): string | undefined {
  return digest ?? /([0-9a-f]{64})\.[a-z]+$/.exec(url ?? "")?.[1] ?? data ?? undefined;
}

function blockImages(blocks: readonly ContentBlock[], prefix: string): GalleryImage[] {
  return blocks.flatMap((block, index) => {
    const id = `${prefix}:${String(index)}`;
    switch (block.type) {
      case "image": return [{ id, caption: "Inline image", data: block.source.data, url: block.source.url, mime: block.source.media_type }];
      case "tool_result": return typeof block.content === "string" ? [] : blockImages(block.content, id);
      case "text": case "thinking": case "redacted_thinking": case "tool_use": case "media": return [];
      default: { const unsupported: never = block; throw new Error(`Unsupported image block: ${JSON.stringify(unsupported)}`); }
    }
  });
}

function ownsToolImage(blocks: readonly ContentBlock[], image: LiveImage): boolean {
  return toolImageBlock(blocks, image) !== undefined;
}

function toolImageBlock(blocks: readonly ContentBlock[], image: LiveImage): ContentBlock | undefined {
  for (const block of blocks) {
    if (block.type !== "tool_result") continue;
    if (block.tool_use_id === image.toolId && (block.is_error === true || (typeof block.content !== "string" && blockImages(block.content, "").some((entry) => image.previewData === undefined || image.previewData === null || pictureKey(entry) === pictureKey({ data: image.previewData, digest: image.previewDigest }))))) return block;
    if (typeof block.content !== "string") {
      const nested = toolImageBlock(block.content, image);
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
}

export function reconcileImages(images: readonly LiveImage[], messages: readonly Message[], previous: readonly Message[]): LiveImage[] {
  const storedPaths = new Set(messages.flatMap((message) => message.images.map((image) => image.path)));
  return images.flatMap((image) => {
    if (storedPaths.has(image.path)) return [];
    if (image.messageId !== undefined) {
      if (messages.some((message) => message.msg_id === image.messageId && ownsToolImage(message.content_blocks, image))) return [image];
      const old = previous.find((message) => message.msg_id === image.messageId);
      const block = old === undefined ? undefined : toolImageBlock(old.content_blocks, image);
      const merged = block === undefined || messages.some((message) => message.msg_id === image.messageId) ? undefined : messages.find((message) => !previous.some((prior) => prior.msg_id === message.msg_id) && JSON.stringify(toolImageBlock(message.content_blocks, image)) === JSON.stringify(block));
      return merged === undefined ? [] : [{ ...image, messageId: merged.msg_id }];
    }
    if (image.manual === true || image.toolId === undefined) return [image];
    const owner = messages.find((message) => ownsToolImage(message.content_blocks, image) && !previous.some((old) => old.msg_id === message.msg_id && ownsToolImage(old.content_blocks, image)));
    return [owner === undefined ? image : { ...image, messageId: owner.msg_id }];
  });
}

export function conversationImages(messages: readonly Message[], streams: readonly LiveTurn[], liveImages: readonly SendImage[]): GalleryImage[] {
  const storedPaths = new Set(messages.flatMap((message) => message.images.map((image) => image.path)));
  const named = new Set([...messages.flatMap((message) => message.images), ...liveImages].map(pictureKey));
  const inline = (blocks: readonly ContentBlock[], prefix: string) => blockImages(blocks, prefix).filter((image) => !named.has(pictureKey(image) ?? ""));
  return [
    ...messages.flatMap((message) => [
      ...message.images.flatMap((image, index) => image.path === "" || image.file === true || mediaKind(image.path) === "audio" ? [] : [{ id: `message:${message.msg_id}:image:${String(index)}`, caption: image.caption ?? image.name ?? (image.path.split(/[\\/]/).at(-1) || "Attached image"), data: image.data, url: image.url, mime: undefined, ...(typeof image.embed === "string" ? { full: pictureUrl(image.path), ...(mediaKind(image.path) === "video" ? { video: true } : {}) } : {}) }]),
      ...inline(message.content_blocks, `message:${message.msg_id}:block`),
    ]),
    ...streams.filter((stream) => !replySaved(stream, messages)).flatMap((stream) => inline(stream.blocks, `stream:${stream.key}`)),
    ...liveImages.filter((image) => !storedPaths.has(image.path)).map((image) => ({ id: `live:${image.path}`, caption: image.caption ?? (image.path.split(/[\\/]/).at(-1) || "Live image"), data: image.data, mime: undefined })),
  ];
}

export function imageFilename(caption: string, source: string): string {
  const printable = Array.from(caption, (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? "_" : character).join("");
  const name = printable.replace(/[\\/<>:"|?*]/g, "_").trim().slice(0, 180) || "shore-image";
  const suffix = /\.(mp4|webm|jpg|gif|webp)$/.exec(source)?.[1] ?? (source.startsWith("data:image/jpeg;") ? "jpg" : source.startsWith("data:image/gif;") ? "gif" : source.startsWith("data:image/webp;") ? "webp" : "png");
  const named = /\.(png|jpe?g|gif|webp|mp4|webm)$/i.exec(name)?.[1];
  if (named?.toLowerCase().replace("jpeg", "jpg") === suffix) return name;
  return `${named === undefined ? name : name.slice(0, -named.length - 1)}.${suffix}`;
}
