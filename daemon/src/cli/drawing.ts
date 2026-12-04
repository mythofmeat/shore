import { required } from "../util/required.ts";
import { colourFor, decorates, paint, type Terminal, type Tone } from "./terminal.ts";

export interface Screen {
  readonly coloured: boolean;
  readonly decorated: boolean;
  readonly width: number;
}

export function screenOf(terminal: Terminal): Screen {
  return { coloured: colourFor(terminal.env, terminal.outIsTerminal), decorated: decorates(terminal.env, terminal.outIsTerminal), width: terminal.columns ?? 80 };
}

export const SIGIL = { thinking: "◌", tool: "→", ok: "✓", error: "✗", subagent: "»" } as const;
export const RULE = "─";
export const GUTTER = "  ";
const BAR = "│";
const PROCESS_INDENT_WIDTH = 5;
const MIN_PROCESS_WIDTH = 24;
const MIN_BODY_WRAP = 16;
const TOOL_ARG_CHARS = 60;

const SPEAKER_PALETTE = [13, 10, 3, 12, 6, 9, 5, 2] as const;

export function speakerTone(name: string): number {
  let hash = 0;
  for (const byte of new TextEncoder().encode(name)) hash = (Math.imul(hash, 31) + byte) >>> 0;
  return required(SPEAKER_PALETTE[hash % SPEAKER_PALETTE.length]);
}

export function painted(screen: Screen, tone: Tone | number, text: string): string {
  return paint(screen.coloured, tone, text);
}

export function charCount(text: string): number {
  return Array.from(text).length;
}

export function ellipsize(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

export function textLines(text: string): string[] {
  const parts = text.split("\n");
  if (parts.at(-1) === "") parts.pop();
  return parts.map((part) => part.replace(/\r$/, ""));
}

export function ruled(prefix: string, width: number): string {
  return `${prefix}${RULE.repeat(Math.max(width - charCount(prefix), 0))}`;
}

export function processWrapWidth(screen: Screen): number {
  return Math.max(screen.width - PROCESS_INDENT_WIDTH, MIN_PROCESS_WIDTH);
}

export function channelRule(screen: Screen): string {
  return `${painted(screen, "muted", ` ${BAR}`)}\n`;
}

export function sigilHeader(screen: Screen, sigil: string, text: string, tone: Tone | number): string {
  return `${painted(screen, "muted", ` ${BAR} `)}${painted(screen, tone, `${sigil} ${text}`)}\n`;
}

export function wrapLine(text: string, width: number): string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of text.split(/\s+/).filter((part) => part !== "")) {
    if (current === "") current = word;
    else if (charCount(current) + 1 + charCount(word) <= width) current = `${current} ${word}`;
    else {
      lines.push(current);
      current = word;
    }
  }
  lines.push(current);
  return lines;
}

function channelled(screen: Screen, content: string, indent: string, width: number): string {
  return wrapLine(content, width).map((wrapped) => `${painted(screen, "muted", ` ${BAR}   ${indent}${wrapped}`)}\n`).join("");
}

export function processBody(screen: Screen, body: string): string {
  const base = processWrapWidth(screen);
  return textLines(body).map((line) => {
    if (line.trim() === "") return channelRule(screen);
    const depth = line.search(/[^ ]/);
    return channelled(screen, line.slice(depth), " ".repeat(depth), Math.max(base - depth, MIN_BODY_WRAP));
  }).join("");
}

export function thinkingLine(screen: Screen, line: string): string {
  return line.trim() === "" ? channelRule(screen) : channelled(screen, line, "", processWrapWidth(screen));
}

const TOOL_ARG_KEYS = ["path", "file_path", "command", "cmd", "query", "pattern", "url", "name", "key"] as const;

export function primaryToolArg(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const fields = input as Record<string, unknown>;
  const found = TOOL_ARG_KEYS.map((key) => fields[key]).find((value): value is string => typeof value === "string" && value.trim() !== "");
  return found === undefined ? undefined : ellipsize(found.trim(), TOOL_ARG_CHARS);
}

export function sectionHeader(screen: Screen, title: string, suffix: string): string {
  const prefix = suffix === "" ? `${RULE}${RULE} ${title} ` : `${RULE}${RULE} ${title} (${suffix}) `;
  return `${painted(screen, "heading", ruled(prefix, screen.width))}\n`;
}

export function abbreviateModel(model: string): string {
  return model.replace(/-\d{8}$/, "");
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

function fraction(ms: number, unit: number, digits: number): string {
  const whole = Math.floor(ms / unit);
  const part = Math.floor(((ms % unit) * 10 ** digits) / unit);
  return `${String(whole)}.${String(part).padStart(digits, "0")}`;
}

export function formatDurationMs(ms: number): string {
  if (ms < SECOND) return `${String(ms)}ms`;
  if (ms < MINUTE) return `${fraction(ms, SECOND, 1)}s`;
  if (ms < HOUR) return `${fraction(ms, MINUTE, 2)}m`;
  return `${fraction(ms, HOUR, 2)}h`;
}
