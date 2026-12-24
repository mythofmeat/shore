import { charCount, ellipsize, GUTTER, painted, RULE, type Screen } from "./drawing.ts";
import type { Tone } from "./terminal.ts";

export type Tint = Tone | number | "plain";
export type Mark = "none" | "active" | "on" | "off" | "warn";
export type Align = "left" | "right";

const MARKS: Readonly<Record<Mark, { readonly glyph: string; readonly tone: Tint }>> = {
  none: { glyph: " ", tone: "plain" },
  active: { glyph: "*", tone: "active" },
  on: { glyph: "✓", tone: "good" },
  off: { glyph: "·", tone: "muted" },
  warn: { glyph: "!", tone: "warn" },
};

const MARK_COLUMN = 2;
const COLUMN_GAP = 2;
const MIN_RULE = 8;
const BAR_CELLS = 20;
const OVER_CELLS = 4;
const MAX_CELL = 36;
const ROW_LABEL_WIDTH = 13;
const ZERO = "—";

export function tinted(screen: Screen, tone: Tint, text: string): string {
  return tone === "plain" ? text : painted(screen, tone, text);
}

function spaces(width: number): string {
  return " ".repeat(Math.max(width, 0));
}

export function padEnd(text: string, width: number): string {
  return text + spaces(width - charCount(text));
}

export function padStart(text: string, width: number): string {
  return spaces(width - charCount(text)) + text;
}

export function fixed(value: number, digits: number): string {
  const bits = new BigUint64Array(new Float64Array([value]).buffer)[0] ?? 0n;
  const biased = Number((bits >> 52n) & 0x7ffn);
  const exponent = Math.max(biased, 1) - 1075;
  const mantissa = (bits & 0xf_ffff_ffff_ffffn) | (biased === 0 ? 0n : 1n << 52n);
  const numerator = (mantissa * 10n ** BigInt(digits)) << BigInt(Math.max(exponent, 0));
  const denominator = 1n << BigInt(Math.max(-exponent, 0));
  const remainder = (numerator % denominator) * 2n;
  let units = numerator / denominator;
  if (remainder > denominator || (remainder === denominator && units % 2n === 1n)) units += 1n;
  const shown = units.toString().padStart(digits + 1, "0");
  const whole = shown.slice(0, shown.length - digits);
  return `${bits >> 63n === 1n ? "-" : ""}${digits === 0 ? whole : `${whole}.${shown.slice(-digits)}`}`;
}

export function section(screen: Screen, title: string, qualifier?: string): string {
  const label = qualifier === undefined || qualifier === "" ? `${RULE}${RULE} ${title} ` : `${RULE}${RULE} ${title} · ${qualifier} `;
  return `${tinted(screen, "heading", label + RULE.repeat(Math.max(screen.width - charCount(label), MIN_RULE)))}\n`;
}

export function empty(screen: Screen, what: string): string {
  return `${GUTTER}${tinted(screen, "muted", `(${what})`)}\n`;
}

export function note(screen: Screen, text: string): string {
  return `${GUTTER}${tinted(screen, "muted", text)}\n`;
}

export function warning(screen: Screen, text: string): string {
  return `${GUTTER}${tinted(screen, MARKS.warn.tone, MARKS.warn.glyph)} ${text}\n`;
}

export function hidden(screen: Screen, many: number, flag: string): string {
  return many === 0 ? "" : note(screen, `${String(many)} hidden · ${flag} to include`);
}

export function indentTo(depth: number): string {
  return GUTTER.repeat(depth + 1);
}

export function keyLine(screen: Screen, depth: number, key: string): string {
  return `${indentTo(depth)}${tinted(screen, "heading", key)}:\n`;
}

export function row(screen: Screen, label: string, value: string, tone: Tint = "plain"): string {
  const gap = charCount(label) >= ROW_LABEL_WIDTH ? " " : "";
  return `${tinted(screen, "muted", `${GUTTER}${padEnd(label, ROW_LABEL_WIDTH)}${gap}`)}${tinted(screen, tone, value)}\n`;
}

export function index(screen: Screen, title: string, blurb: string, entries: readonly (readonly [string, string])[]): string {
  const rows = new Rows();
  for (const [command, what] of entries) rows.add(command, what);
  return `${section(screen, title)}${note(screen, blurb)}\n${rows.drawn(screen)}`;
}

export interface RowExtra {
  readonly mark?: Mark;
  readonly note?: string;
  readonly tone?: Tint;
}

interface Entry {
  readonly mark: Mark;
  readonly label: string;
  readonly value: string;
  readonly note: string;
  readonly tone: Tint;
}

export class Rows {
  readonly #entries: Entry[] = [];
  readonly #depth: number;

  constructor(depth = 0) {
    this.#depth = depth;
  }

  get empty(): boolean {
    return this.#entries.length === 0;
  }

  add(label: string, value: string, extra: RowExtra = {}): void {
    this.#entries.push({ label, value, mark: extra.mark ?? "none", note: extra.note ?? "", tone: extra.tone ?? "plain" });
  }

  drawn(screen: Screen): string {
    const width = Math.max(0, ...this.#entries.map((entry) => charCount(entry.label)));
    const notes = Math.max(0, ...this.#entries.filter((entry) => entry.note !== "").map((entry) => charCount(entry.value)));
    const marked = this.#entries.some((entry) => entry.mark !== "none");
    return this.#entries.map((entry) => {
      const mark = MARKS[entry.mark];
      let line = indentTo(this.#depth);
      if (marked) line += `${tinted(screen, mark.tone, mark.glyph)}${spaces(MARK_COLUMN - 1)}`;
      line += tinted(screen, entry.mark === "none" ? "muted" : entry.tone, entry.label);
      if (entry.value === "" && entry.note === "") return `${line}\n`;
      line += `${spaces(width - charCount(entry.label) + COLUMN_GAP)}${tinted(screen, entry.tone, entry.value)}`;
      if (entry.note !== "") line += `${spaces(notes - charCount(entry.value) + COLUMN_GAP)}${tinted(screen, "muted", entry.note)}`;
      return `${line}\n`;
    }).join("");
  }
}

export class Table {
  readonly #headers: readonly string[];
  readonly #aligns: readonly Align[];
  readonly #rows: { readonly cells: readonly string[]; readonly tone: Tint }[] = [];
  #total: readonly string[] | undefined;

  constructor(headers: readonly string[], aligns: readonly Align[]) {
    this.#headers = headers;
    this.#aligns = aligns;
  }

  get empty(): boolean {
    return this.#rows.length === 0;
  }

  row(cells: readonly string[], tone: Tint = "plain"): void {
    this.#rows.push({ cells: cells.map((cell) => ellipsize(cell, MAX_CELL)), tone });
  }

  total(cells: readonly string[]): void {
    this.#total = cells;
  }

  #cells(screen: Screen, cells: readonly string[], widths: readonly number[], tone: Tint): string {
    const line = widths.map((width, at) => {
      const cell = cells[at] ?? "";
      return `${this.#aligns[at] === "right" ? padStart(cell, width) : padEnd(cell, width)}${spaces(COLUMN_GAP)}`;
    }).join("");
    return `${GUTTER}${tinted(screen, tone, line.trimEnd())}\n`;
  }

  drawn(screen: Screen): string {
    const all = [...this.#rows.map((entry) => entry.cells), ...(this.#total === undefined ? [] : [this.#total])];
    const widths = this.#headers.map((header, at) => Math.max(charCount(header), ...all.map((cells) => charCount(cells[at] ?? ""))));
    return [
      this.#cells(screen, this.#headers.map((header) => header.toUpperCase()), widths, "muted"),
      ...this.#rows.map((entry) => this.#cells(screen, entry.cells, widths, entry.tone)),
      ...(this.#total === undefined ? [] : [this.#cells(screen, this.#total, widths, "muted")]),
    ].join("");
  }
}

function scaled(value: number, most: number): number {
  return Number.isFinite(value) ? Math.min(Math.max(Math.round(value), 0), most) : 0;
}

export class Meter {
  readonly filled: number;
  readonly over: number;
  readonly percent: number;

  constructor(current: number, limit: number) {
    const fraction = Number.isNaN(limit) || limit <= 0 || !Number.isFinite(current) ? 0 : Math.max(current / limit, 0);
    this.filled = Math.round(Math.min(fraction, 1) * BAR_CELLS);
    this.over = scaled(Math.max(fraction - 1, 0) * BAR_CELLS, OVER_CELLS);
    this.percent = scaled(fraction * 100, 9_999_999);
  }

  get isOver(): boolean {
    return this.over > 0 || this.percent >= 100;
  }

  get tone(): Tone {
    if (this.isOver) return "bad";
    return this.percent >= 85 ? "warn" : "good";
  }

  bar(screen: Screen): string {
    const { filled } = this;
    const cells = tinted(screen, this.tone, "█".repeat(filled) + "░".repeat(BAR_CELLS - filled));
    return this.over > 0 ? `${cells}${tinted(screen, "bad", "▸".repeat(this.over))}${spaces(OVER_CELLS - this.over)}` : `${cells}${spaces(OVER_CELLS)}`;
  }

  row(screen: Screen, label: string, labelWidth: number, detail: string): string {
    return `${GUTTER}${tinted(screen, "muted", label)}${spaces(labelWidth - charCount(label) + COLUMN_GAP)}${this.bar(screen)}  ${padStart(detail, 18)}${tinted(screen, this.tone, `  ${padStart(String(this.percent), 4)}%`)}\n`;
  }
}

export function count(value: number): string {
  if (value === 0) return ZERO;
  if (value < 1_000) return String(value);
  if (value < 1_000_000) return `${fixed(value / 1_000, 1)}K`;
  return `${fixed(value / 1_000_000, 1)}M`;
}

export function bytes(value: number): string {
  if (value < 1_024) return `${String(value)} B`;
  if (value < 1_048_576) return `${fixed(value / 1_024, 1)} KB`;
  return `${fixed(value / 1_048_576, 1)} MB`;
}

export function money(value: number): string {
  if (!Number.isFinite(value)) return "$0.00";
  if (value > 0 && value < 0.01) return "<$0.01";
  return `$${fixed(value, 2)}`;
}
