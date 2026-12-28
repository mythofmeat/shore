import { basename } from "node:path";

import { embedsIn, type Embed } from "../engine/embeds.ts";
import type { ContentBlock, ImageRef } from "../engine/types.ts";
import { isSentMedia, keepSentAudio, keepSentPicture, keepSentVideo, shownPicturePath } from "../storage/sent_pictures.ts";
import type { CharacterWorkspace } from "../tools/character_workspace.ts";
import type { FoundPicture, PictureLookup } from "../tools/message_pictures.ts";
import { imageMime } from "../tools/read_image.ts";
import { videoMime } from "../tools/video.ts";

export interface PictureSender {
  workspace: CharacterWorkspace;
  dir: string;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function textsOf(blocks: readonly ContentBlock[]): string[] {
  return blocks.flatMap((block) => block.type === "text" ? [block.text] : []);
}

function messageEmbeds(texts: readonly string[]): Embed[] {
  const seen = new Set<string>();
  return texts.flatMap((text) => embedsIn(text)).filter((embed) => {
    if (seen.has(embed.source)) return false;
    seen.add(embed.source);
    return true;
  });
}

async function lookUp(embeds: readonly Embed[], workspace: CharacterWorkspace, signal?: AbortSignal): Promise<PictureLookup[]> {
  if (embeds.length === 0) return [];
  return await workspace.call("pictures", { workspaceDir: workspace.dir, targets: embeds.map(({ target, wikilink }) => ({ target, wikilink })), texts: workspace.texts.overrides() }, signal);
}

function unsent(embed: Embed, problem: string): ImageRef {
  return { path: "", embed: embed.source, problem };
}

async function firstFrame(path: string, sender: PictureSender, signal?: AbortSignal): Promise<Buffer | undefined> {
  try {
    const frame = await sender.workspace.call("firstFrame", { path }, signal);
    return frame === null ? undefined : Buffer.from(frame, "base64");
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}

async function keepSound(path: string, sender: PictureSender, signal?: AbortSignal): Promise<string> {
  const { mime, data } = await sender.workspace.call("playableSound", { path, texts: sender.workspace.texts.overrides() }, signal);
  return await keepSentAudio(sender.dir, Buffer.from(data, "base64"), mime);
}

async function keepPicture(path: string, sender: PictureSender, signal?: AbortSignal): Promise<string> {
  const [read] = await sender.workspace.call("readFiles", { paths: [path] }, signal);
  if (read === undefined || "error" in read) throw new Error(read?.error.message ?? sender.workspace.texts.always("picture_send_unreadable"));
  const bytes = Buffer.from(read.data, "base64");
  const video = videoMime(bytes);
  if (video !== undefined) return await keepSentVideo(sender.dir, bytes, video, async () => await firstFrame(path, sender, signal));
  const mime = imageMime(bytes);
  if (mime === undefined) throw new Error(sender.workspace.texts.always("picture_send_type"));
  return await keepSentPicture(sender.dir, bytes, mime);
}

async function keep(embed: Embed, { path, sound }: FoundPicture, sender: PictureSender, signal?: AbortSignal): Promise<ImageRef> {
  return {
    path: await (sound === true ? keepSound : keepPicture)(path, sender, signal),
    embed: embed.source,
    name: basename(path),
    ...(embed.label === undefined ? {} : { caption: embed.label }),
  };
}

export async function sendPictures(texts: readonly string[], sender: PictureSender, signal?: AbortSignal): Promise<ImageRef[]> {
  const embeds = messageEmbeds(texts);
  let lookups: PictureLookup[];
  try {
    lookups = await lookUp(embeds, sender.workspace, signal);
  } catch (error) {
    signal?.throwIfAborted();
    lookups = embeds.map(() => ({ problem: sender.workspace.texts.always("picture_send_unsearched", { error: message(error) }) }));
  }
  const images: ImageRef[] = [];
  for (const [index, embed] of embeds.entries()) {
    const found = lookups[index];
    if (found === null || found === undefined) continue;
    if ("problem" in found) {
      images.push(unsent(embed, found.problem));
      continue;
    }
    try {
      images.push(await keep(embed, found, sender, signal));
    } catch (error) {
      signal?.throwIfAborted();
      images.push(unsent(embed, sender.workspace.texts.always("picture_send_failed", { error: message(error) })));
    }
  }
  return images;
}

export async function pictureProblems(texts: readonly string[], workspace: CharacterWorkspace, signal?: AbortSignal): Promise<string[]> {
  const embeds = messageEmbeds(texts);
  const lookups = await lookUp(embeds, workspace, signal);
  return embeds.flatMap((embed, index) => {
    const found = lookups[index];
    return found !== null && found !== undefined && "problem" in found ? [workspace.texts.always("picture_send_problem", { picture: embed.source, problem: found.problem })] : [];
  });
}

export function isSent(image: ImageRef): boolean {
  return image.embed !== undefined && image.problem === undefined && image.path !== "";
}

export function firstSentPicture(images: readonly ImageRef[]): string | undefined {
  return images.filter(isSent).map((image) => shownPicturePath(image.path)).find((path) => !isSentMedia(path));
}
