import type { ContentBlock } from "../../engine/types.ts";
import type { AcpContent } from "../acp/types.ts";
import type { WireMessage } from "../types.ts";

export const EARLIER_MESSAGES_OPEN = "# The conversation so far\n\nYou are partway through this conversation. Its messages so far, oldest first, with your own as the assistant's:\n\n";
export const EARLIER_MESSAGES_CLOSE = "\nThe next message carries it on.";
export const ADDED_MESSAGES_OPEN = "These messages were added to this conversation since your last reply, oldest first:\n\n";
export const ADDED_MESSAGES_CLOSE = "\nThe conversation goes on from here.\n\n";
export const EARLIER_PICTURES = "The pictures in the conversation so far, by the number it gives each:";
export const GOES_ON = "The conversation goes on from here.";

export function pictureMark(number: number): string {
  return `[picture ${String(number)}]`;
}

interface Sink {
  text(text: string): void;
  image(mimeType: string, data: string): void;
}

class Parts implements Sink {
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

class Transcript implements Sink {
  readonly pictures: { mimeType: string; data: string }[] = [];
  written = "";

  text(text: string): void {
    this.written += text;
  }

  image(mimeType: string, data: string): void {
    this.pictures.push({ mimeType, data });
    this.written += `${pictureMark(this.pictures.length)}\n`;
  }
}

function render(sink: Sink, blocks: readonly ContentBlock[]): void {
  for (const block of blocks) {
    if (block.type === "text") sink.text(`${block.text}\n`);
    else if (block.type === "image") sink.image(block.source.media_type, block.source.data);
    else if (block.type === "tool_use") sink.text(`<tool_call name=${JSON.stringify(block.name)}>${JSON.stringify(block.input)}</tool_call>\n`);
    else if (block.type === "tool_result") {
      sink.text(block.is_error === true ? "<tool_result failed>\n" : "<tool_result>\n");
      render(sink, typeof block.content === "string" ? [{ type: "text", text: block.content }] : block.content);
      sink.text("</tool_result>\n");
    }
  }
}

function written(sink: Sink, messages: readonly WireMessage[]): void {
  for (const message of messages) {
    sink.text(`<message from="${message.role}">\n`);
    render(sink, message.content);
    sink.text("</message>\n");
  }
}

function newestTurn(messages: readonly WireMessage[]): number {
  let start = messages.length;
  while (messages[start - 1]?.role === "system") start -= 1;
  return messages[start - 1]?.role === "user" ? start - 1 : start;
}

function said(parts: Parts, messages: readonly WireMessage[]): void {
  for (const [index, message] of messages.entries()) {
    if (index > 0) parts.text("\n");
    render(parts, message.content);
  }
}

export function agyPrompt(messages: readonly WireMessage[]): AcpContent[] {
  const parts = new Parts();
  const newest = newestTurn(messages);
  if (newest > 0) {
    parts.text(ADDED_MESSAGES_OPEN);
    written(parts, messages.slice(0, newest));
    parts.text(ADDED_MESSAGES_CLOSE);
  }
  said(parts, messages.slice(newest));
  parts.flush();
  return parts.blocks;
}

export interface AgyOpening {
  earlier: number;
  history: string;
  prompt: AcpContent[];
}

export function agyOpening(messages: readonly WireMessage[]): AgyOpening {
  const newest = newestTurn(messages);
  const transcript = new Transcript();
  if (newest > 0) {
    transcript.text(EARLIER_MESSAGES_OPEN);
    written(transcript, messages.slice(0, newest));
    transcript.text(EARLIER_MESSAGES_CLOSE);
  }
  const parts = new Parts();
  if (newest === messages.length && newest > 0) parts.text(`${GOES_ON}\n`);
  said(parts, messages.slice(newest));
  if (transcript.pictures.length > 0) {
    parts.text(`\n${EARLIER_PICTURES}\n`);
    for (const [index, picture] of transcript.pictures.entries()) {
      parts.text(`${pictureMark(index + 1)}\n`);
      parts.image(picture.mimeType, picture.data);
    }
  }
  parts.flush();
  return { earlier: newest, history: transcript.written, prompt: parts.blocks };
}
