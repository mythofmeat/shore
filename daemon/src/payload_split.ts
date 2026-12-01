import { required } from "./util/required.ts";

const SPLIT_KEYS = new Set(["messages", "tools", "contents", "system", "input", "turns"]);

const WHITESPACE = new Set([" ", "\t", "\n", "\r"]);
const LITERAL_END = new Set([",", "}", "]", " ", "\t", "\n", "\r"]);

class ScanError extends Error {}

export function splitJsonPayload(text: string): string[] | null {
  let cuts: number[];
  try {
    cuts = elementCuts(text);
  } catch {
    return null;
  }
  const points = [0, ...cuts, text.length];
  const parts = points.slice(1).map((end, i) => text.slice(points[i], end));
  return parts.length === 1 ? null : parts;
}

function elementCuts(text: string): number[] {
  const cuts: number[] = [];
  let i = skipWhitespace(text, 0);
  if (text[i] !== "{") throw new ScanError("not an object");

  for (const member of objectMembers(text, i)) {
    if (!SPLIT_KEYS.has(member.key)) continue;
    if (text[member.valueStart] !== "[") continue;
    for (const [start, end] of arrayElements(text, member.valueStart)) cuts.push(start, end);
  }
  return cuts;
}

interface Member {
  key: string;
  valueStart: number;
  valueEnd: number;
}

function objectMembers(text: string, open: number): Member[] {
  const members: Member[] = [];
  let i = skipWhitespace(text, open + 1);

  for (;;) {
    const keyEnd = scanString(text, i);
    const key = JSON.parse(text.slice(i, keyEnd)) as string;

    i = skipWhitespace(text, keyEnd);
    if (text[i] !== ":") throw new ScanError("expected a colon");

    const valueStart = skipWhitespace(text, i + 1);
    const valueEnd = scanValue(text, valueStart);
    members.push({ key, valueStart, valueEnd });

    i = skipWhitespace(text, valueEnd);
    if (text[i] === ",") {
      i = skipWhitespace(text, i + 1);
      continue;
    }
    if (text[i] === "}") return members;
    throw new ScanError("expected a comma or a closing brace");
  }
}

function arrayElements(text: string, open: number): [number, number][] {
  const spans: [number, number][] = [];
  let i = skipWhitespace(text, open + 1);
  if (text[i] === "]") return spans;

  for (;;) {
    const end = scanValue(text, i);
    spans.push([i, end]);

    i = skipWhitespace(text, end);
    if (text[i] === ",") {
      i = skipWhitespace(text, i + 1);
      continue;
    }
    if (text[i] === "]") return spans;
    throw new ScanError("expected a comma or a closing bracket");
  }
}

function scanValue(text: string, start: number): number {
  const c = text[start];
  if (c === '"') return scanString(text, start);
  if (c === "{") return scanNested(text, start, "{", "}");
  if (c === "[") return scanNested(text, start, "[", "]");

  for (let i = start; ; i++) {
    if (!LITERAL_END.has(required(text[i]))) continue;
    if (i === start) throw new ScanError("empty value");
    return i;
  }
}

function scanNested(text: string, start: number, open: string, close: string): number {
  let depth = 0;
  for (let i = start; ; i++) {
    const c = required(text[i]);
    if (c === '"') i = scanString(text, i) - 1;
    else if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
}

function scanString(text: string, start: number): number {
  for (let i = start + 1; ; i++) {
    const c = required(text[i]);
    if (c === "\\") i++;
    else if (c === '"') return i + 1;
  }
}

function skipWhitespace(text: string, start: number): number {
  for (let i = start; ; i++) if (!WHITESPACE.has(required(text[i]))) return i;
}
