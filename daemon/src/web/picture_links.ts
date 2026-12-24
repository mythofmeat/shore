import { inlinePictureFile, pictureDigest, shownPictureFile } from "../engine/linked_pictures.ts";
import type { AlternativeListing, CharacterListing, ConversationPage } from "../protocol/operations.ts";
import type { ServerMessage } from "../protocol/server.ts";
import type { CharacterInfo, ContentBlock, ImageRef, Message, MessageAlternative } from "../protocol/types.ts";

export interface PictureScope {
  readonly character?: string | null | undefined;
  readonly thread?: string | null | undefined;
}

type Link = (file: string) => string;

function linkFor({ character, thread }: PictureScope): Link | undefined {
  if (character === null || character === undefined) return undefined;
  const folder = `/api/threads/${encodeURIComponent(character)}/${encodeURIComponent(thread ?? "main")}/pictures/`;
  return (file) => folder + file;
}

function linkedBlock(block: ContentBlock, link: Link): ContentBlock {
  switch (block.type) {
    case "thinking": return { type: "thinking", thinking: block.thinking };
    case "redacted_thinking": return { type: "redacted_thinking", data: "" };
    case "tool_use": {
      const { thought_signature: _signature, ...rest } = block;
      return rest;
    }
    case "tool_result": return typeof block.content === "string" ? block : { ...block, content: block.content.map((inner) => linkedBlock(inner, link)) };
    case "image": {
      const file = inlinePictureFile(block.source);
      return file === undefined ? block : { ...block, source: { ...block.source, data: "", url: link(file) } };
    }
    case "text": case "media": return block;
  }
}

function linkedImage(image: ImageRef, link: Link): ImageRef {
  if (typeof image.data !== "string") return image;
  const file = shownPictureFile(image.data);
  if (file === undefined) return image;
  const { data: _data, ...rest } = image;
  return { ...rest, url: link(file) };
}

function linkedBody<T extends Pick<MessageAlternative, "content_blocks" | "images"> & { alternatives?: MessageAlternative[] }>(body: T, link: Link): T {
  return {
    ...body,
    content_blocks: body.content_blocks.map((block) => linkedBlock(block, link)),
    images: body.images.map((image) => linkedImage(image, link)),
    ...(body.alternatives === undefined ? {} : { alternatives: body.alternatives.map((alternative) => linkedBody(alternative, link)) }),
  };
}

const digested = <T extends { data?: string | null }>(image: T): T => typeof image.data === "string" ? { ...image, digest: pictureDigest(image.data) } : image;

export function linkedAvatars(characters: readonly CharacterInfo[]): CharacterInfo[] {
  return characters.map((character) => {
    const { avatar } = character;
    if (avatar === undefined || avatar === null) return character;
    return { ...character, avatar: { mime_type: avatar.mime_type, data: "", url: `/api/avatars/${encodeURIComponent(character.name)}/${pictureDigest(avatar.data)}` } };
  });
}

function linkedOutput(name: string, data: unknown, link: Link | undefined): unknown {
  switch (name) {
    case "list_characters": {
      const listing = data as CharacterListing;
      return { ...listing, characters: linkedAvatars(listing.characters) };
    }
    case "history_page": {
      const page = data as ConversationPage;
      return link === undefined ? page : { ...page, messages: page.messages.map((message) => linkedBody(message, link)) };
    }
    case "get": return link === undefined ? data : linkedBody(data as Message, link);
    case "list_alternatives": {
      const listing = data as AlternativeListing;
      return link === undefined ? listing : { ...listing, alternatives: listing.alternatives.map((item) => ({ ...item, images: item.images.map((image) => linkedImage(image, link)) })) };
    }
    default: return data;
  }
}

const linkedBroadcasts = new WeakMap<ServerMessage, ServerMessage>();

function linkedBroadcast(message: Extract<ServerMessage, { type: "history" | "new_message" }>): ServerMessage {
  if (message.type === "history") {
    const link = linkFor({ character: message.selected_character, thread: message.selected_thread });
    return link === undefined ? message : { ...message, messages: message.messages.map((entry) => linkedBody(entry, link)) };
  }
  const link = linkFor(message);
  if (link === undefined) return message;
  return { ...message, ...linkedBody({ content_blocks: message.content_blocks, images: [], ...(message.alternatives === undefined ? {} : { alternatives: message.alternatives }) }, link), images: message.images.map(digested) };
}

export function withPictureLinks(message: ServerMessage, viewing: () => PictureScope): ServerMessage {
  switch (message.type) {
    case "history": case "new_message": {
      const known = linkedBroadcasts.get(message);
      if (known !== undefined) return known;
      const linked = linkedBroadcast(message);
      linkedBroadcasts.set(message, linked);
      return linked;
    }
    case "hello": return { ...message, characters: linkedAvatars(message.characters) };
    case "tool_result": return message.images === undefined ? message : { ...message, images: message.images.map(digested) };
    case "send_image": return digested(message);
    case "command_output": return { ...message, data: linkedOutput(message.name, message.data, linkFor(viewing())) };
    default: return message;
  }
}
