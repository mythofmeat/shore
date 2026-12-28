import { sharedEnds } from "../util/line_changes.ts";
import { required } from "../util/required.ts";
import type { ContentBlock, Message } from "./types.ts";

const blank = (words: string): boolean => words.trim() === "";

function difference(before: string, after: string): number {
  if (before === after) return 0;
  const [start, end] = sharedEnds(before, after);
  const shared = start + end;
  return shared === 0 ? 2 : 2 - shared / before.length - shared / after.length;
}

function replacedLines(before: readonly string[], after: readonly string[]): number[] {
  const width = after.length + 1;
  const costs = new Float64Array((before.length + 1) * width);
  const cost = (old: number, line: number): number => required(costs[old * width + line]);
  const replacing = (old: number, line: number): number => cost(old + 1, line + 1) + difference(required(before[old]), required(after[line]));
  for (let old = before.length; old >= 0; old -= 1) {
    for (let line = after.length; line >= 0; line -= 1) {
      const left = [before.length - old, after.length - line] as const;
      costs[old * width + line] = Math.min(...left) === 0 ? Math.max(...left) : Math.min(replacing(old, line), cost(old + 1, line) + 1, cost(old, line + 1) + 1);
    }
  }
  const replaced: number[] = [];
  let old = 0;
  for (let line = 0; line < after.length;) {
    if (old < before.length && cost(old, line) === replacing(old, line)) {
      replaced.push(old);
      old += 1;
      line += 1;
    } else if (old < before.length && cost(old, line) === cost(old + 1, line) + 1) old += 1;
    else {
      replaced.push(old - 1);
      line += 1;
    }
  }
  return replaced;
}

function sharedOut(parts: readonly string[], words: string): string[] {
  const before = parts.flatMap((part, index) => part.split("\n").map((line) => ({ line, index })));
  const old = before.map(({ line }) => line);
  const after = words.split("\n");
  const [start, end] = sharedEnds(old, after);
  const changed = replacedLines(old.slice(start, old.length - end), after.slice(start, after.length - end));
  const place = (line: number): number => {
    if (line < start) return line;
    return line < after.length - end ? Math.max(start + required(changed[line - start]), 0) : old.length - after.length + line;
  };
  return parts.map((_, index) => after.filter((_line, line) => required(before[place(line)]).index === index).join("\n"));
}

export function replyWithWords(messages: readonly Message[], words: string): Message[] {
  const said = messages.flatMap((message) => message.role === "assistant" ? message.content_blocks : [])
    .filter((block) => block.type === "tool_use" || (block.type === "text" && !blank(block.text)));
  const parts = said.filter((block) => block.type === "text");
  if (parts.length === 0) {
    const holder = messages.findLast((message) => message.role === "assistant");
    return messages.map((message) => message !== holder ? message : { ...message, content_blocks: [...message.content_blocks.filter((block) => block.type !== "text"), { type: "text", text: words }] });
  }
  const shares = sharedOut(parts.map((part) => part.text.trim()), words);
  if (said.at(-1)?.type === "text" && blank(required(shares.at(-1)))) shares.push(...shares.splice(shares.findLastIndex((share) => !blank(share)), 1));
  const now = new Map<ContentBlock, string>(parts.map((part, index) => [part, required(shares[index])]));
  const rewritten = (block: ContentBlock): ContentBlock[] => {
    const share = now.get(block);
    if (share === undefined || (block.type === "text" && share.trim() === block.text.trim())) return [block];
    return blank(share) ? [] : [{ type: "text", text: share }];
  };
  return messages.map((message) => {
    const content_blocks = message.content_blocks.flatMap(rewritten);
    return content_blocks.length === message.content_blocks.length && content_blocks.every((block, index) => block === message.content_blocks[index]) ? message : { ...message, content_blocks };
  });
}
