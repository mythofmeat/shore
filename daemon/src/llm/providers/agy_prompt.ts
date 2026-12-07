import type { ContentBlock } from "../../engine/types.ts";
import type { AcpContent } from "../acp/types.ts";
import type { WireMessage } from "../types.ts";

export const EARLIER_MESSAGES_OPEN = "This conversation began before this session. Its messages so far, oldest first:\n\n";
export const ADDED_MESSAGES_OPEN = "These messages were added to this conversation since your last reply, oldest first:\n\n";
export const EARLIER_MESSAGES_CLOSE = "\nThe conversation goes on from here.\n\n";

class Parts {
  readonly blocks: AcpContent[] = [];
  #text = "";

  text(text: string): void {
    this.#text += text;
  }

  image(mimeType: string, data: string): void {
    this.flush();
    this.blocks.push({ type: "image", mimeType, data });
  }

  flush(): void {
    const text = this.#text.trimEnd();
    this.#text = "";
    if (text !== "") this.blocks.push({ type: "text", text });
  }
}

function render(parts: Parts, blocks: readonly ContentBlock[]): void {
  for (const block of blocks) {
    if (block.type === "text") parts.text(`${block.text}\n`);
    else if (block.type === "image") parts.image(block.source.media_type, block.source.data);
    else if (block.type === "tool_use") parts.text(`<tool_call name=${JSON.stringify(block.name)}>${JSON.stringify(block.input)}</tool_call>\n`);
    else if (block.type === "tool_result") {
      parts.text(block.is_error === true ? "<tool_result failed>\n" : "<tool_result>\n");
      render(parts, typeof block.content === "string" ? [{ type: "text", text: block.content }] : block.content);
      parts.text("</tool_result>\n");
    }
  }
}

export function agyPrompt(messages: readonly WireMessage[], continuing = false): AcpContent[] {
  const parts = new Parts();
  const earlier = messages.at(-1)?.role === "user" ? messages.length - 1 : messages.length;
  if (earlier > 0) {
    parts.text(continuing ? ADDED_MESSAGES_OPEN : EARLIER_MESSAGES_OPEN);
    for (const message of messages.slice(0, earlier)) {
      parts.text(`<message from="${message.role}">\n`);
      render(parts, message.content);
      parts.text("</message>\n");
    }
    parts.text(EARLIER_MESSAGES_CLOSE);
  }
  for (const message of messages.slice(earlier)) render(parts, message.content);
  parts.flush();
  return parts.blocks;
}
