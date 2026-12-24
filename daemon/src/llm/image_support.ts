import { shoreLog } from "../log.ts";

import fs from "node:fs";
import path from "node:path";

import type { ContentBlock } from "../engine/types.ts";
import { makeProviderCacheFolderSync, providerCacheDir } from "../storage/provider_cache.ts";
import { claudeIsAtLeast, claudeVersion } from "./claude_version.ts";
import { describeError } from "./errors.ts";
import { unnamedOmission, type ImagePlace, type Omission } from "./images.ts";
import type { Texts } from "../texts/texts.ts";
import { toolResultImages, type SidecarRequest, type WireMessage } from "./types.ts";

const LEARNED_VERSION = 1;

interface LearnedFile {
  version: number;
  models: Record<string, boolean>;
}

export function learnedImageSupportPath(cacheDir: string, providerKey: string): string {
  return path.join(providerCacheDir(cacheDir, providerKey), "image_support.json");
}

export function readLearnedImageSupport(
  cacheDir: string,
  providerKey: string,
): Record<string, boolean> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(learnedImageSupportPath(cacheDir, providerKey), "utf8"));
  } catch {
  }

  const models = (parsed as { models?: unknown } | null | undefined)?.models;
  if (typeof models !== "object" || models === null) return {};

  const out: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(models as Record<string, unknown>)) {
    if (typeof value === "boolean") out[key] = value;
  }
  return out;
}

export function recordImageRejection(
  cacheDir: string,
  providerKey: string,
  modelId: string,
): void {
  const existing = readLearnedImageSupport(cacheDir, providerKey);
  if (existing[modelId] === false) return;

  const next: LearnedFile = {
    version: LEARNED_VERSION,
    models: { ...existing, [modelId]: false },
  };
  const target = learnedImageSupportPath(cacheDir, providerKey);
  try {
    makeProviderCacheFolderSync(target);
    fs.writeFileSync(target, `${JSON.stringify(next, null, 2)}\n`);
  } catch (e) {
    shoreLog.warn(
      `shore: could not record that ${providerKey}/${modelId} refuses images: ${String(e)}`,
    );
    return;
  }
  shoreLog.warn(
    `shore: ${providerKey}/${modelId} refused an image payload; ` +
      `recording it as text-only so later turns drop images instead of failing`,
  );
}

export interface ImageSupportInputs {
  declared?: boolean;
  discovered?: boolean;
  providerKey: string;
  modelId: string;
}

export function imageSupportFor(
  inputs: ImageSupportInputs,
  cacheDir: string,
): boolean | undefined {
  if (inputs.declared !== undefined) return inputs.declared;
  if (inputs.discovered !== undefined) return inputs.discovered;
  return readLearnedImageSupport(cacheDir, inputs.providerKey)[inputs.modelId];
}

const REJECTION_PATTERNS: readonly RegExp[] = [
  /messages\.content\.type is invalid/i,
  /does not support (image|vision)/i,
  /images? (?:are|is) not supported/i,
  /vision is not supported/i,
  /image input is not supported/i,
];

export function isImageRejection(error: unknown): boolean {
  const text = describeError(error);
  if (!REJECTION_PATTERNS.some((p) => p.test(text))) return false;
  const status = statusOf(error);
  return status === undefined || (status >= 400 && status < 500);
}

function statusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null | undefined)?.status;
  return typeof status === "number" ? status : undefined;
}

type ImageBlock = Extract<ContentBlock, { type: "image" }>;

function imagesOf(block: ContentBlock): ImageBlock[] {
  if (block.type === "image") return [block];
  return block.type === "tool_result" ? toolResultImages(block.content) : [];
}

export function countImageBlocks(messages: readonly WireMessage[]): number {
  return messages.reduce((total, message) => total + message.content.reduce((n, block) => n + imagesOf(block).length, 0), 0);
}

export interface StripOutcome {
  messages: WireMessage[];
  stripped: number;
}

export function stripImageBlocks(
  texts: Texts,
  messages: readonly WireMessage[],
  omission: Omission,
  dropOldest = Number.POSITIVE_INFINITY,
): StripOutcome {
  const images = messages.flatMap((message) => message.content.flatMap(imagesOf));
  const kept = images.map((_, i) => i >= dropOldest);
  let stripped = 0;
  let position = 0;
  const notice = (place: ImagePlace): ContentBlock[] => {
    stripped += 1;
    return unnamedOmission(texts, place, omission);
  };

  const out = messages.map((message) => {
    const start = position;
    position += message.content.reduce((n, block) => n + imagesOf(block).length, 0);
    if (kept.slice(start, position).every(Boolean)) return message;
    let next = start;
    const drops = (b: ContentBlock): boolean => b.type === "image" && !kept[next++];
    const content: ContentBlock[] = message.content.flatMap((block) => {
      if (block.type === "image") return drops(block) ? notice("image_in_message") : [block];
      if (block.type !== "tool_result" || !Array.isArray(block.content)) return [block];
      const dropped = block.content.map(drops);
      return [{
        ...block,
        is_error: dropped.some(Boolean) || block.is_error === true,
        content: block.content.flatMap((b, i) => (dropped[i] === true ? notice("image_in_tool_result") : [b])),
      }];
    });
    return { ...message, content };
  });
  return { messages: out, stripped };
}

export const MAX_REQUEST_IMAGES = 100;
export const MAX_REQUEST_IMAGE_BASE64_CHARS = 20_000_000;
export const REQUEST_IMAGE_DROP_STEP = 50;
const REQUEST_IMAGE_DROP_STEP_CHARS = 10_000_000;

export interface RequestImageCap {
  images: number;
  chars: number;
}

const COMMON_CAP: Readonly<RequestImageCap> = Object.freeze({ images: MAX_REQUEST_IMAGES, chars: MAX_REQUEST_IMAGE_BASE64_CHARS });
const CLAUDE_API_CAP: Readonly<RequestImageCap> = Object.freeze({ images: 600, chars: 100_000_000 });
const CLAUDE_API_HOST = "api.anthropic.com";

export function requestImageCapFor(request: Pick<SidecarRequest, "sdk" | "model" | "base_url">): Readonly<RequestImageCap> {
  const direct = request.sdk === "anthropic" && (request.base_url === undefined || URL.parse(request.base_url)?.host === CLAUDE_API_HOST);
  const version = claudeVersion(request.model);
  return direct && version !== undefined && claudeIsAtLeast(version, [4, 6]) ? CLAUDE_API_CAP : COMMON_CAP;
}

export function capRequestImages(texts: Texts, messages: readonly WireMessage[], cap: Readonly<RequestImageCap> = COMMON_CAP): StripOutcome {
  const sizes = messages.flatMap((message) => message.content.flatMap(imagesOf)).map((image) => image.source.data.length);
  const target = Math.ceil((sizes.reduce((total, size) => total + size, 0) - cap.chars) / REQUEST_IMAGE_DROP_STEP_CHARS) * REQUEST_IMAGE_DROP_STEP_CHARS;
  let dropped = 0;
  let count = 0;
  for (const size of sizes) {
    if (dropped >= target) break;
    dropped += size;
    count += 1;
  }
  return stripImageBlocks(
    texts,
    messages,
    { reason: "image_request_cap", values: { images: String(cap.images), chars: String(cap.chars) } },
    Math.max(Math.ceil((sizes.length - cap.images) / REQUEST_IMAGE_DROP_STEP) * REQUEST_IMAGE_DROP_STEP, count),
  );
}

export function textOnlyReason(providerKey: string, modelId: string): Omission {
  return { reason: "image_text_only", values: { model: `${providerKey}/${modelId}` } };
}
