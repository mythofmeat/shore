export function nonBlankLines(text: string): string[] {
  return text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l)).filter((l) => rustTrim(l) !== "");
}

const WHITESPACE_START = /^\p{White_Space}+/u;
const WHITESPACE_END = /\p{White_Space}+$/u;

function rustTrimStart(text: string): string {
  return text.replace(WHITESPACE_START, "");
}

function rustTrimEnd(text: string): string {
  return text.replace(WHITESPACE_END, "");
}

export function rustTrim(text: string): string {
  return rustTrimEnd(rustTrimStart(text));
}
