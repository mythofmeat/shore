import { readFileSync } from "node:fs";

import type { ImageRef } from "../protocol/types.ts";
import { mediaKind } from "../util/media_kind.ts";
import type { Env } from "./terminal.ts";

export type Protocol = "kitty" | "iterm2";

const KITTY_CHUNK = 4096;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export interface Surroundings {
  readonly shoreImages: string | undefined;
  readonly termProgram: string | undefined;
  readonly term: string | undefined;
  readonly ghostty: boolean;
  readonly kitty: boolean;
}

export function surroundings(env: Env): Surroundings {
  return {
    shoreImages: env["SHORE_IMAGES"], termProgram: env["TERM_PROGRAM"], term: env["TERM"],
    ghostty: Object.keys(env).some((name) => name.startsWith("GHOSTTY_")), kitty: env["KITTY_WINDOW_ID"] !== undefined,
  };
}

const speaksKitty = (name: string): boolean => /kitty|ghostty/i.test(name);

export function protocolOf(around: Surroundings): Protocol | undefined {
  if (around.shoreImages !== undefined) {
    const asked = around.shoreImages.toLowerCase();
    return asked === "kitty" ? "kitty" : asked === "iterm2" || asked === "iterm" ? "iterm2" : undefined;
  }
  const program = around.termProgram ?? "";
  if (/iterm/i.test(program)) return "iterm2";
  if (speaksKitty(program) || around.ghostty || around.kitty || speaksKitty(around.term ?? "")) return "kitty";
  return undefined;
}

function bytesOf(path: string, data: string | null | undefined): Uint8Array | undefined {
  if (typeof data === "string" && BASE64.test(data)) return Buffer.from(data, "base64");
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
}

function kitty(bytes: Uint8Array): string {
  const encoded = Buffer.from(bytes).toString("base64");
  const chunks = encoded.match(new RegExp(`.{1,${String(KITTY_CHUNK)}}`, "g")) ?? [];
  return `${chunks.map((chunk, index) => `\u001B_G${index === 0 ? "a=T,f=100," : ""}m=${index < chunks.length - 1 ? 1 : 0};${chunk}\u001B\\`).join("")}\n`;
}

function iterm2(bytes: Uint8Array, name: string): string {
  return `\u001B]1337;File=name=${Buffer.from(name).toString("base64")};size=${String(bytes.length)};inline=1:${Buffer.from(bytes).toString("base64")}\u0007\n`;
}

export function picture(env: Env, path: string, caption: string | null | undefined, data: string | null | undefined): string {
  const label = caption ?? path;
  const bytes = bytesOf(path, data);
  const protocol = protocolOf(surroundings(env));
  if (bytes === undefined || protocol === undefined) return `[img: ${label}]\n`;
  return protocol === "kitty" ? kitty(bytes) : iterm2(bytes, label);
}

export function pictures(env: Env, images: readonly ImageRef[]): string {
  return images.filter((image) => (image.problem ?? undefined) === undefined && image.path !== "").map((image) => {
    const label = image.caption ?? image.name ?? undefined;
    if (image.file === true) return `[file: ${label ?? image.path}]\n`;
    const kind = typeof image.embed === "string" ? mediaKind(image.path) : "picture";
    return kind === "picture" ? picture(env, image.path, label, image.data) : `[${kind}: ${label ?? image.path}]\n`;
  }).join("");
}
