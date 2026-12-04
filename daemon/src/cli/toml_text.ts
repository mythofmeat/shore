export type Toml = string | number | boolean | readonly Toml[] | TomlTable;
export interface TomlTable {
  readonly [key: string]: Toml;
}

const BARE_KEY = /^[A-Za-z0-9_-]+$/;
const PLAIN_TEXT = /^[A-Za-z0-9_\-./ :]*$/;
const MULTILINE_ARRAY = 2;
const I64_LIMIT = 2 ** 63;
const ESCAPES: Readonly<Record<string, string>> = { "\b": "\\b", "\t": "\\t", "\n": "\\n", "\f": "\\f", "\r": "\\r", "\\": "\\\\" };

function isTable(value: Toml): value is TomlTable {
  return typeof value === "object" && !Array.isArray(value);
}

function tablesIn(value: Toml): (readonly [TomlTable, boolean])[] | undefined {
  if (isTable(value)) return [[value, false]];
  const items: readonly Toml[] = Array.isArray(value) ? value : [];
  return items.length > 0 && items.every(isTable) ? items.map((item) => [item, true] as const) : undefined;
}

export function tomlFrom(value: unknown): Toml | undefined {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map(tomlFrom).filter((item) => item !== undefined);
  if (typeof value !== "object" || value === null) return undefined;
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
    const converted = tomlFrom(item);
    return converted === undefined ? [] : [[key, converted]];
  }));
}

function isControl(character: string): boolean {
  const code = character.charCodeAt(0);
  return character !== "\t" && (code <= 0x1f || code === 0x7f);
}

function longestRun(text: string, quote: string): number {
  let longest = 0;
  let run = 0;
  for (const character of text) {
    run = character === quote ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  return longest;
}

function escaped(text: string, multiline: boolean): string {
  let written = "";
  let quotes = 0;
  for (const character of text) {
    quotes = character === "\"" ? quotes + 1 : 0;
    if (quotes > (multiline ? 2 : 0)) {
      written += "\\\"";
      quotes = 0;
    } else if (multiline && character === "\n") written += character;
    else written += ESCAPES[character] ?? (isControl(character) ? `\\u${character.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}` : character);
  }
  return written;
}

export function tomlString(text: string): string {
  if (PLAIN_TEXT.test(text)) return `"${text}"`;
  const codes = Array.from(text).some((character) => character !== "\n" && isControl(character));
  const backslash = text.includes("\\");
  const newline = text.includes("\n");
  const singles = longestRun(text, "'");
  const doubles = longestRun(text, "\"");
  const lead = newline ? "\n" : "";
  const basic = newline ? `"""${lead}${escaped(text, true)}"""` : `"${escaped(text, false)}"`;
  if (codes) return basic;
  if (!backslash && doubles === 0 && !newline) return basic;
  if (singles === 0 && !newline) return `'${text}'`;
  if (!backslash && doubles <= 2) return `"""${lead}${escaped(text, true)}"""`;
  if (singles <= 2) return `'''${lead}${text}'''`;
  return basic;
}

export function tomlKey(key: string): string {
  if (BARE_KEY.test(key)) return key;
  const literal = !Array.from(key).some(isControl) && /["\\]/.test(key) && !key.includes("'");
  return literal ? `'${key}'` : `"${escaped(key, false)}"`;
}

function plainDecimal(value: number): string {
  const [mantissa = "", exponent] = String(value).split("e");
  if (exponent === undefined) return mantissa;
  const unsigned = mantissa.replace("-", "");
  const [whole = "", fraction = ""] = unsigned.split(".");
  const digits = whole + fraction;
  const point = whole.length + Number(exponent);
  const sign = mantissa.slice(0, mantissa.length - unsigned.length);
  return `${sign}${exponent.startsWith("-") ? `0.${"0".repeat(-point)}${digits}` : digits.padEnd(point, "0")}`;
}

export function tomlNumber(value: number): string {
  const decimal = plainDecimal(value);
  if (Number.isInteger(value) && Math.abs(value) < I64_LIMIT) return decimal;
  return decimal.includes(".") ? decimal : `${decimal}.0`;
}

export function tomlValue(value: Toml): string {
  if (typeof value === "string") return tomlString(value);
  if (typeof value === "number") return tomlNumber(value);
  if (typeof value === "boolean") return String(value);
  if (isTable(value)) {
    const entries = Object.keys(value).toSorted().map((key) => `${tomlKey(key)} = ${tomlValue(value[key] ?? "")}`);
    return entries.length === 0 ? "{}" : `{ ${entries.join(", ")} }`;
  }
  return value.length >= MULTILINE_ARRAY ? `[\n${value.map((item) => `    ${tomlValue(item)},\n`).join("")}]` : `[${value.map(tomlValue).join("")}]`;
}

interface Split {
  readonly values: readonly string[];
  readonly children: readonly string[];
}

function split(body: TomlTable): Split {
  const keys = Object.keys(body).toSorted();
  return { values: keys.filter((key) => tablesIn(body[key] ?? "") === undefined), children: keys.filter((key) => tablesIn(body[key] ?? "") !== undefined) };
}

export function tomlDocument(root: TomlTable): string {
  let written = "";
  const table = (body: TomlTable, path: readonly string[], { values, children }: Split): void => {
    for (const key of values) written += `${tomlKey(key)} = ${tomlValue(body[key] ?? "")}\n`;
    for (const key of children) {
      for (const [child, element] of tablesIn(body[key] ?? "") ?? []) {
        const name = [...path, tomlKey(key)];
        const inner = split(child);
        if (element || inner.values.length > 0 || inner.children.length === 0) written += `${written === "" ? "" : "\n"}${element ? `[[${name.join(".")}]]` : `[${name.join(".")}]`}\n`;
        table(child, name, inner);
      }
    }
  };
  table(root, [], split(root));
  return written;
}
