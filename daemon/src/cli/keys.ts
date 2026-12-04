import { required } from "../util/required.ts";

export type Typed =
  | { readonly kind: "typing" | "entered"; readonly secret: string }
  | { readonly kind: "cancelled" };

const ENTER = new Set(["\r", "\n"]);
const CANCEL = new Set(["\u0003", "\u0004"]);
const ERASE = new Set(["\u007F", "\b"]);

const AFTER_ESCAPE = /^(?:O.?|\[[^@-~]*[@-~]?)?/;

export function typed(before: string, chunk: string): Typed {
  let secret = before;
  let next = 0;
  for (const [at, key] of chunk.split("").entries()) {
    if (at < next) continue;
    if (ENTER.has(key)) return { kind: "entered", secret };
    if (CANCEL.has(key)) return { kind: "cancelled" };
    if (key === "\u001B") {
      if (at === chunk.length - 1) return { kind: "cancelled" };
      next = at + 1 + required(AFTER_ESCAPE.exec(chunk.slice(at + 1)))[0].length;
    } else if (key === "\u0015") secret = "";
    else if (ERASE.has(key)) secret = Array.from(secret).slice(0, -1).join("");
    else if (key >= " ") secret += key;
  }
  return { kind: "typing", secret };
}
