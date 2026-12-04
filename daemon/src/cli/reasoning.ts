const SPACE = /\s/u;
const SHORT_FRAGMENT = 24;

function continuesTheLine(first: string, second: string | undefined): boolean {
  if (first === " ") return second !== undefined && !SPACE.test(second) && !"-*+".includes(second);
  return ",.;:!?".includes(first) && (second === undefined || SPACE.test(second));
}

function looksLikeFragmentStream(text: string): boolean {
  const longBreaks = text.match(/\n{3,}/g)?.length ?? 0;
  const fragments = text.split("\n").filter((line) => line !== "");
  const short = fragments.filter((line) => Array.from(line.trim()).length <= SHORT_FRAGMENT).length;
  return fragments.length >= 8 && longBreaks >= 6 && short * 4 >= fragments.length * 3 && longBreaks * 4 >= fragments.length;
}

function lastWordIsUppercase(text: string): boolean {
  const word = /[\p{Alphabetic}\p{N}_]*$/u.exec(text.replace(/\.+$/, ""))?.[0] ?? "";
  const letters = Array.from(word).filter((char) => /\p{Alphabetic}/u.test(char));
  return letters.length > 0 && letters.every((char) => /\p{Uppercase}/u.test(char));
}

function rejoinFragments(text: string): string {
  let out = "";
  for (const fragment of text.split("\n").filter((line) => line !== "")) {
    const extension = out.endsWith(".") && lastWordIsUppercase(out);
    if (/^[\p{Alphabetic}\p{N}]/u.test(fragment) && /[.!?;:]$/.test(out) && !extension) out += " ";
    out += fragment;
  }
  return out;
}

export function reflowReasoning(text: string): string {
  const normalized = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  if (looksLikeFragmentStream(normalized)) return rejoinFragments(normalized);
  let out = "";
  let breaks = "";
  const chars = Array.from(normalized);
  for (const [index, char] of chars.entries()) {
    if (char === "\n") {
      breaks += char;
      continue;
    }
    if (breaks !== "" && !continuesTheLine(char, chars[index + 1])) out += breaks;
    breaks = "";
    out += char;
  }
  return out + breaks;
}

export function settledReasoning(text: string): string {
  return reflowReasoning(text).replace(/\n+$/, "");
}
