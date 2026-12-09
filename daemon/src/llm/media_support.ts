import type { ContentBlock } from "../engine/types.ts";
import type { Texts } from "../texts/texts.ts";
import { requestTexts } from "./images.ts";
import type { Sdk, SidecarRequest, WireMessage } from "./types.ts";

export interface MediaSupport {
  sound: readonly string[];
  video: readonly string[];
}

export interface MediaInputs {
  sound?: boolean;
  video?: boolean;
}

export const NO_MEDIA: MediaSupport = { sound: [], video: [] };

export const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
export const MAX_REQUEST_MEDIA_BASE64_CHARS = 40_000_000;
export const MEDIA_BYTES_PER_TOKEN = 500;

const VIDEO = ["video/mp4", "video/webm"];
const MP3_OR_WAV = ["audio/mpeg", "audio/wav"];
const GEMINI_SOUND = [...MP3_OR_WAV, "audio/aiff", "audio/aac", "audio/ogg", "audio/flac"];
const OPENROUTER_SOUND = [...GEMINI_SOUND, "audio/mp4"];

export function mediaSupportFor(sdk: Sdk, model: string, discovered: MediaInputs = {}): MediaSupport {
  switch (sdk) {
    case "gemini":
      return model.includes("gemini") ? { sound: GEMINI_SOUND, video: VIDEO } : NO_MEDIA;
    case "openai":
      return (discovered.sound ?? model.includes("audio")) ? { sound: MP3_OR_WAV, video: [] } : NO_MEDIA;
    case "nanogpt":
      return discovered.sound === true ? { sound: MP3_OR_WAV, video: [] } : NO_MEDIA;
    case "openrouter":
      return { sound: discovered.sound === true ? OPENROUTER_SOUND : [], video: discovered.video === true ? VIDEO : [] };
    default:
      return NO_MEDIA;
  }
}

export function discoveredMediaInputs(raw: unknown): MediaInputs | undefined {
  const inputs = (raw as { architecture?: { input_modalities?: unknown } } | null | undefined)?.architecture?.input_modalities;
  return Array.isArray(inputs) ? { sound: inputs.includes("audio"), video: inputs.includes("video") } : undefined;
}

export const isVideoType = (type: string): boolean => type.startsWith("video/");

export const isMediaType = (type: string): boolean => type.startsWith("audio/") || isVideoType(type);

export function takesMedia(support: MediaSupport, type: string): boolean {
  return (isVideoType(type) ? support.video : support.sound).includes(type);
}

export type MediaBlock = Extract<ContentBlock, { type: "media" }>;

export function toolResultMedia(content: string | ContentBlock[]): MediaBlock[] {
  return typeof content === "string" ? [] : content.filter((block): block is MediaBlock => block.type === "media");
}

export function mediaFromTool(texts: Texts, block: MediaBlock, tool: string, id: string): string | undefined {
  return texts.render("media_from_tool", { tool, id, video: isVideoType(block.source.media_type) ? "yes" : undefined });
}

function mediaOf(block: ContentBlock): MediaBlock[] {
  if (block.type === "media") return [block];
  return block.type === "tool_result" ? toolResultMedia(block.content) : [];
}

function omitted(texts: Texts, block: MediaBlock, reason: string | undefined): ContentBlock[] {
  const type = block.source.media_type;
  const text = texts.render("media_omitted", { type, video: isVideoType(type) ? "yes" : undefined, reason });
  return text === undefined ? [] : [{ type: "text", text }];
}

export function limitRequestMedia(request: SidecarRequest): SidecarRequest {
  const texts = requestTexts(request);
  const support = request.media ?? NO_MEDIA;
  const replaced = new Map<ContentBlock, ContentBlock[]>();
  let chars = 0;
  for (const block of request.messages.flatMap((message) => message.content.flatMap(mediaOf)).reverse()) {
    if (!takesMedia(support, block.source.media_type)) replaced.set(block, omitted(texts, block, texts.render("media_not_taken", { model: `${request.provider_key ?? request.sdk}/${request.model}` })));
    else if (chars + block.source.data.length > MAX_REQUEST_MEDIA_BASE64_CHARS) replaced.set(block, omitted(texts, block, texts.render("media_request_cap", { chars: String(MAX_REQUEST_MEDIA_BASE64_CHARS) })));
    else chars += block.source.data.length;
  }
  if (replaced.size === 0) return request;
  const swap = (block: ContentBlock): ContentBlock[] => replaced.get(block) ?? [block];
  const messages = request.messages.map((message): WireMessage => ({
    ...message,
    content: message.content.flatMap((block) => block.type === "tool_result" ? [{ ...block, content: typeof block.content === "string" ? block.content : block.content.flatMap(swap) }] : swap(block)),
  }));
  return { ...request, messages };
}
