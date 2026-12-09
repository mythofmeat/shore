import type { ServerMessage } from "../protocol/server.ts";
import type { ContentBlock, MessageAlternative } from "../protocol/types.ts";

export const MULTIMODAL_TOOL_RESULTS = "multimodal-tool-results";

function text(blocks: readonly ContentBlock[]): string {
  return blocks.flatMap((block) => {
    if (block.type === "text") return [block.text];
    if (block.type === "image") return [`[Image attached: ${block.source.media_type}; this client does not support structured image results]`];
    if (block.type === "tool_result") return [typeof block.content === "string" ? block.content : text(block.content)];
    return [];
  }).join("\n");
}

function blocksForLegacy(blocks: readonly ContentBlock[]): ContentBlock[] {
  return blocks.map((block) => {
    if (block.type === "image") return { type: "text", text: text([block]) };
    if (block.type === "tool_result" && Array.isArray(block.content)) return { ...block, content: text(block.content) };
    return block;
  });
}

function withoutMedia(blocks: readonly ContentBlock[]): ContentBlock[] {
  return blocks.flatMap((block): ContentBlock[] => {
    if (block.type === "media") return [];
    return block.type === "tool_result" && typeof block.content !== "string" ? [{ ...block, content: withoutMedia(block.content) }] : [block];
  });
}

type Body = Pick<MessageAlternative, "content_blocks"> & { alternatives?: MessageAlternative[] };

const mediaIn = (blocks: readonly ContentBlock[]): boolean => blocks.some((block) => block.type === "media" || (block.type === "tool_result" && typeof block.content !== "string" && mediaIn(block.content)));

const bodyMedia = (body: Body): boolean => mediaIn(body.content_blocks) || (body.alternatives ?? []).some(bodyMedia);

function projectBody<T extends Body>(body: T, project: (blocks: readonly ContentBlock[]) => ContentBlock[]): T {
  return {
    ...body,
    content_blocks: project(body.content_blocks),
    ...(body.alternatives === undefined ? {} : { alternatives: body.alternatives.map((alternative) => projectBody(alternative, project)) }),
  };
}

export function contentForClient(message: ServerMessage, capabilities: readonly string[]): ServerMessage {
  const multimodal = capabilities.includes(MULTIMODAL_TOOL_RESULTS);
  const project = multimodal ? withoutMedia : blocksForLegacy;
  switch (message.type) {
    case "history": return multimodal && !message.messages.some(bodyMedia) ? message : { ...message, messages: message.messages.map((entry) => projectBody(entry, project)) };
    case "new_message": return multimodal && !bodyMedia(message) ? message : projectBody(message, project);
    case "stream_end": return multimodal || message.terminal_content_blocks === null || message.terminal_content_blocks === undefined ? message : {
      ...message, terminal_content_blocks: blocksForLegacy(message.terminal_content_blocks),
    };
    default: return message;
  }
}
