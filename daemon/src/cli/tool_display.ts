import { textLines } from "./drawing.ts";

export const MAX_TOOL_INPUT = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function inline(value: unknown): string | undefined {
  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (typeof value === "string") return value.includes("\n") ? undefined : value === "" ? "\"\"" : value;
  if (Array.isArray(value)) {
    const items = value.map(inline);
    return items.every((item) => item !== undefined) ? `[${items.join(", ")}]` : undefined;
  }
  return isRecord(value) && Object.keys(value).length === 0 ? "{}" : undefined;
}

function pushValue(lines: string[], value: unknown, indent: number): void {
  const prefix = " ".repeat(indent);
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) pushKeyValue(lines, key, child, indent);
    if (Object.keys(value).length === 0) lines.push(`${prefix}{}`);
  } else if (Array.isArray(value)) pushArray(lines, value, indent);
  else if (typeof value === "string") lines.push(...textLines(value).map((line) => `${prefix}${line}`));
  else lines.push(`${prefix}${inline(value) ?? ""}`);
}

function pushKeyValue(lines: string[], key: string, value: unknown, indent: number): void {
  const prefix = " ".repeat(indent);
  const shown = inline(value);
  if (shown !== undefined) {
    lines.push(`${prefix}${key}: ${shown}`);
    return;
  }
  lines.push(`${prefix}${key}:`);
  pushValue(lines, value, indent + 2);
}

function pushArray(lines: string[], values: readonly unknown[], indent: number): void {
  const prefix = " ".repeat(indent);
  const whole = inline(values);
  if (whole !== undefined) {
    lines.push(`${prefix}${whole}`);
    return;
  }
  for (const value of values) {
    const shown = inline(value);
    if (shown !== undefined) lines.push(`${prefix}- ${shown}`);
    else {
      lines.push(`${prefix}-`);
      pushValue(lines, value, indent + 2);
    }
  }
}

function formatted(value: unknown): string {
  const lines: string[] = [];
  pushValue(lines, value, 0);
  return lines.join("\n");
}

function truncated(text: string, limit: number | undefined): string {
  const bytes = new TextEncoder().encode(text);
  if (limit === undefined || bytes.length <= limit) return text;
  let kept = "";
  let used = 0;
  for (const char of text) {
    used += new TextEncoder().encode(char).length;
    if (used > limit) break;
    kept += char;
  }
  return `${kept}\n... truncated, ${String(bytes.length)} bytes total`;
}

export function formatToolInput(input: unknown, limit?: number): string | undefined {
  if (isRecord(input) && Object.keys(input).length === 0) return undefined;
  return truncated(formatted(input), limit);
}

function parsed(text: string): { readonly value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

export function formatToolOutput(output: string, limit?: number): string {
  const trimmed = output.trimEnd();
  const json = parsed(trimmed);
  return truncated(json === undefined ? trimmed : formatted(json.value), limit);
}
