import type { ClientMessage } from "../protocol/client.ts";
import { validClientMessage } from "./validators.generated.js";
import { MAX_ATTACHMENTS, MAX_FILENAME_BYTES, MAX_MIME_TYPE_BYTES } from "../swp/limits.ts";

export interface Attachment { filename: string; mime_type: string; file: Blob }

export function conversationRequest<N extends "message" | "regen">(name: N, values: Record<string, unknown>): Extract<ClientMessage, { type: N }> {
  const request = { ...values, type: name };
  if (!validClientMessage(request) || request.type !== name) throw new Error("Invalid conversation request fields.");
  return request as Extract<ClientMessage, { type: N }>;
}

export function remainingMessageOptions(current: Record<string, unknown>, submitted: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(current).filter(([key, value]) => key === "stream" || value !== submitted[key]));
}

export function restoredDraft<T extends { text: string; images: Attachment[] }>(sent: { text: string; images: readonly Attachment[] }, current: T): { content: T; dropped: number } {
  const images = [...sent.images, ...current.images];
  const kept = images.slice(0, MAX_ATTACHMENTS);
  return { content: { ...current, text: [sent.text, current.text].filter((part) => part !== "").join("\n\n"), images: kept }, dropped: images.length - kept.length };
}

export function checkAttachments(images: readonly Attachment[]): void {
  if (images.length > MAX_ATTACHMENTS) throw new Error(`Maximum ${MAX_ATTACHMENTS} attachments allowed`);
  const encoder = new TextEncoder();
  for (const image of images) {
    if (encoder.encode(image.filename).length > MAX_FILENAME_BYTES || encoder.encode(image.mime_type).length > MAX_MIME_TYPE_BYTES) throw new Error("Attachment filename or media type is too long");
  }
}
