const MARKS = /\\u[^]{4}|\\[^u]|(\\[^]*)|["[\]{},]/g;

function parsed(text: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

export function isWholeJson(text: string): boolean {
  return parsed(text) !== undefined;
}

export function partialJson(text: string): unknown {
  let closers = "";
  let inString = false;
  let whole = "";
  let end = text.length;
  for (const { 0: mark, 1: cutEscape, index: at } of text.matchAll(MARKS)) {
    if (cutEscape !== undefined) end = at;
    else if (mark === '"') inString = !inString;
    else if (!inString) {
      if (mark === ",") whole = text.slice(0, at) + closers;
      else if (mark === "}" || mark === "]") closers = closers.slice(1);
      else {
        closers = `${mark === "{" ? "}" : "]"}${closers}`;
        whole = text.slice(0, at + 1) + closers;
      }
    }
  }
  const closed = inString ? `${text.slice(0, end)}"${closers}` : text + closers;
  return (parsed(closed) ?? parsed(whole))?.value ?? text;
}
