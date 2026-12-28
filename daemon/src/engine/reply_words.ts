import { required } from "../util/required.ts";
import type { ContentBlock, Message } from "./types.ts";

interface Part {
  message: number;
  block: number;
  words: string;
}

const blank = (words: string): boolean => words.trim() === "";

function sharedEnds(before: ArrayLike<string>, after: ArrayLike<string>): [start: number, end: number] {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start += 1;
  let end = 0;
  while (end < shorter - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end += 1;
  return [start, end];
}

function difference(before: string, after: string): number {
  if (before === after) return 0;
  const [start, end] = sharedEnds(before, after);
  return 1 - (start + end) / Math.max(before.length, after.length);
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
  const parts = messages.flatMap((message, at): Part[] => message.role !== "assistant" ? [] : message.content_blocks.flatMap((block, index) =>
    block.type === "text" && !blank(block.text) ? [{ message: at, block: index, words: block.text.trim() }] : []));
  const last = parts.at(-1);
  if (last === undefined) {
    const holder = messages.findLastIndex((message) => message.role === "assistant");
    return messages.map((message, at) => at !== holder ? message : { ...message, content_blocks: [...message.content_blocks.filter((block) => block.type !== "text"), { type: "text", text: words }] });
  }
  const shares = sharedOut(parts.map((part) => part.words), words);
  const closing = messages.slice(last.message).every((message, at) => !message.content_blocks.slice(at === 0 ? last.block : 0).some((block) => block.type === "tool_use"));
  if (closing && blank(required(shares.at(-1)))) shares.push(...shares.splice(shares.findLastIndex((share) => !blank(share)), 1));
  const rewritten = (at: number, index: number): ContentBlock[] | undefined => {
    const part = parts.findIndex((each) => each.message === at && each.block === index);
    const share = shares[part];
    if (share === undefined || share.trim() === parts[part]?.words) return undefined;
    return blank(share) ? [] : [{ type: "text", text: share }];
  };
  return messages.map((message, at) => {
    const blocks = message.content_blocks.map((_, index) => rewritten(at, index));
    return blocks.every((block) => block === undefined) ? message : { ...message, content_blocks: message.content_blocks.flatMap((block, index) => blocks[index] ?? [block]) };
  });
}
