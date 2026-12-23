import type { ListItem, Nodes, Paragraph, Parents, RootContent } from "mdast";
import { memo, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { imageEmbed, parseMessage, splitText } from "../engine/embeds.ts";
import { EmbeddedPicture } from "./pictures.tsx";
import { Icon } from "./ui/icons.tsx";

const SAFE_LINK = /^(https?:|mailto:)/i;
const INLINE_BR = /^<br\s*\/?>$/i;
const INLINE_RICH = /~~(?=\S)(.+?)(?<=\S)~~|(https?:\/\/[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*)/g;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;
const TABLE_DELIMITER = /^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/;
const TASK_PREFIX = /^\[([ xX])\]\s+/;

type TableAlign = "left" | "center" | "right" | undefined;

export function safeHref(url: string): string | undefined {
  const trimmed = url.trim();
  return SAFE_LINK.test(trimmed) ? trimmed : undefined;
}

function children(node: Parents, prefix: string, source: string): ReactNode[] {
  return node.children.map((child, index) => render(child, `${prefix}.${String(index)}`, source));
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  for (let index = 0; index < trimmed.length; index += 1) {
    const ch = trimmed[index];
    if (ch === "\\" && trimmed[index + 1] === "|") {
      cell += "|";
      index += 1;
      continue;
    }
    if (ch === "|") {
      cells.push(cell.trim());
      cell = "";
      continue;
    }
    cell += ch ?? "";
  }
  cells.push(cell.trim());
  return cells;
}

function parseAlign(cell: string): TableAlign {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return undefined;
}

function parseTable(raw: string): { headers: string[]; aligns: TableAlign[]; rows: string[][] } | undefined {
  const lines = raw.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  if (lines.length < 2) return undefined;
  const headerLine = lines[0];
  const delimiterLine = lines[1];
  if (headerLine === undefined || delimiterLine === undefined || !headerLine.includes("|") || !TABLE_DELIMITER.test(delimiterLine)) return undefined;
  const headers = splitTableRow(headerLine);
  const delimiterCells = splitTableRow(delimiterLine);
  if (headers.length < 2 || headers.length !== delimiterCells.length) return undefined;
  if (!delimiterCells.every((cell) => /^:?-{3,}:?$/.test(cell))) return undefined;
  const aligns = delimiterCells.map(parseAlign);
  const rows = lines.slice(2).map((line) => {
    const cells = splitTableRow(line);
    return headers.map((_, index) => cells[index] ?? "");
  });
  return { headers, aligns, rows };
}

function renderInlineMarkdown(text: string, key: string): ReactNode {
  if (text === "") return null;
  const tree = parseMessage(text);
  const [first] = tree.children;
  if (tree.children.length === 1 && first?.type === "paragraph") return children(first, key, text);
  return tree.children.map((child, index) => render(child, `${key}.${String(index)}`, text));
}

function renderPlainSegment(value: string, key: string): ReactNode {
  if (!value.includes("~~") && !value.includes("http://") && !value.includes("https://")) return value;
  const parts: ReactNode[] = [];
  let cursor = 0;
  let partIndex = 0;
  for (const match of value.matchAll(INLINE_RICH)) {
    const at = match.index;
    if (at > cursor) parts.push(value.slice(cursor, at));
    const struck = match[1];
    const url = match[2];
    if (struck !== undefined) {
      parts.push(<del key={`${key}.d${String(partIndex)}`}>{renderPlainSegment(struck, `${key}.di${String(partIndex)}`)}</del>);
      cursor = at + match[0].length;
    } else if (url !== undefined) {
      const clean = url.replace(TRAILING_PUNCTUATION, "");
      const href = safeHref(clean);
      if (href === undefined) {
        parts.push(match[0]);
      } else {
        parts.push(<a key={`${key}.a${String(partIndex)}`} href={href} target="_blank" rel="noopener noreferrer">{clean}</a>);
        if (clean.length < url.length) parts.push(url.slice(clean.length));
      }
      cursor = at + match[0].length;
    }
    partIndex += 1;
  }
  if (parts.length === 0) return value;
  if (cursor < value.length) parts.push(value.slice(cursor));
  return <span key={key}>{parts}</span>;
}

function textWithPictures(value: string, key: string, raw: string | undefined): ReactNode {
  if (raw === undefined || !value.includes("![[")) return renderPlainSegment(value, key);
  const parts = splitText(value, raw);
  return parts.length === 1 && typeof parts[0] === "string"
    ? renderPlainSegment(value, key)
    : <span key={key}>{parts.map((part, index) => typeof part === "string" ? renderPlainSegment(part, `${key}.p${String(index)}`) : <EmbeddedPicture key={index} embed={part} />)}</span>;
}

export function CopyCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { if (timer.current !== undefined) clearTimeout(timer.current); }, []);
  const copy = () => {
    const clipboard = (globalThis as { navigator?: { clipboard?: { writeText?: (value: string) => Promise<void> } } }).navigator?.clipboard;
    if (clipboard?.writeText === undefined) return;
    void clipboard.writeText(code).then(() => {
      setCopied(true);
      if (timer.current !== undefined) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    }, () => {});
  };
  return <button type="button" className="code-copy" aria-label={copied ? "Copied code" : "Copy code"} onClick={copy}>
    <Icon name={copied ? "check" : "copy"} size={13} />
    <span>{copied ? "Copied" : "Copy"}</span>
  </button>;
}

function CodeBlock({ code, lang }: { code: string; lang: string | null | undefined }) {
  const lines = code.split("\n");
  return <div className="code-block">
    <div className="code-block-head">
      <span className="code-lang">{lang ?? ""}</span>
      <CopyCode code={code} />
    </div>
    <pre><code data-language={lang ?? undefined} style={{ "--code-digits": String(lines.length).length } as CSSProperties}>{lines.map((line, index) => <span key={index} className="code-line">{index < lines.length - 1 ? `${line}\n` : line}</span>)}</code></pre>
  </div>;
}

function renderParagraph(node: Paragraph, key: string, source: string): ReactNode {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start !== undefined && end !== undefined) {
    const raw = source.slice(start, end);
    const table = parseTable(raw);
    if (table !== undefined) {
      return <div key={key} className="table-wrap">
        <table>
          <thead><tr>{table.headers.map((header, index) => <th key={index} style={table.aligns[index] === undefined ? undefined : { textAlign: table.aligns[index] }}>{renderInlineMarkdown(header, `${key}.th.${String(index)}`)}</th>)}</tr></thead>
          <tbody>{table.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex} style={table.aligns[cellIndex] === undefined ? undefined : { textAlign: table.aligns[cellIndex] }}>{renderInlineMarkdown(cell, `${key}.td.${String(rowIndex)}.${String(cellIndex)}`)}</td>)}</tr>)}</tbody>
        </table>
      </div>;
    }
  }
  return <p key={key}>{children(node, key, source)}</p>;
}

function renderListItem(node: ListItem, key: string, source: string): ReactNode {
  const [first, ...rest] = node.children;
  if (first?.type === "paragraph") {
    const [lead, ...tail] = first.children;
    const match = lead?.type === "text" ? TASK_PREFIX.exec(lead.value) : null;
    if (lead?.type === "text" && match !== null) {
      const checked = match[1]?.toLowerCase() === "x";
      const stripped = lead.value.slice(match[0].length);
      const leadRaw = lead.position?.start.offset === undefined || lead.position.end.offset === undefined ? undefined : source.slice(lead.position.start.offset + match[0].length, lead.position.end.offset);
      const inlineContent = [
        stripped === "" ? null : textWithPictures(stripped, `${key}.t0`, leadRaw),
        ...tail.map((child, index) => render(child, `${key}.t${String(index + 1)}`, source)),
      ];
      return <li key={key} className="task-item">
        <input type="checkbox" className="task-check" checked={checked} readOnly tabIndex={-1} aria-label={checked ? "Completed task" : "Incomplete task"} />
        <span className="task-body">{inlineContent}{rest.map((child, index) => render(child, `${key}.r${String(index)}`, source))}</span>
      </li>;
    }
  }
  return <li key={key}>{node.spread === true ? children(node, key, source) : node.children.flatMap((child, index) => child.type === "paragraph" ? children(child, `${key}.${String(index)}`, source) : [render(child, `${key}.${String(index)}`, source)])}</li>;
}

function render(node: RootContent, key: string, source: string): ReactNode {
  switch (node.type) {
    case "paragraph": return renderParagraph(node, key, source);
    case "heading": {
      const Tag = (`h${String(Math.min(node.depth + 2, 6))}`) as "h3" | "h4" | "h5" | "h6";
      return <Tag key={key}>{children(node, key, source)}</Tag>;
    }
    case "text": return textWithPictures(node.value, key, node.position?.start.offset === undefined || node.position.end.offset === undefined ? undefined : source.slice(node.position.start.offset, node.position.end.offset));
    case "emphasis": return <em key={key}>{children(node, key, source)}</em>;
    case "strong": return <strong key={key}>{children(node, key, source)}</strong>;
    case "inlineCode": return <code key={key}>{node.value}</code>;
    case "code": return <CodeBlock key={key} code={node.value} lang={node.lang} />;
    case "blockquote": return <blockquote key={key}>{children(node, key, source)}</blockquote>;
    case "list": return node.ordered === true
      ? <ol key={key} start={node.start ?? undefined}>{children(node, key, source)}</ol>
      : <ul key={key}>{children(node, key, source)}</ul>;
    case "listItem": return renderListItem(node, key, source);
    case "thematicBreak": return <hr key={key} />;
    case "break": return <br key={key} />;
    case "link": {
      const href = safeHref(node.url);
      return href === undefined ? <span key={key}>{children(node, key, source)}</span> : <a key={key} href={href} target="_blank" rel="noopener noreferrer">{children(node, key, source)}</a>;
    }
    case "image": {
      const embed = imageEmbed(source, node);
      if (embed !== undefined) return <EmbeddedPicture key={key} embed={embed} />;
      const href = safeHref(node.url);
      const label = (node.alt ?? "") === "" ? node.url : node.alt;
      return href === undefined ? <span key={key}>{label}</span> : <a key={key} href={href} target="_blank" rel="noopener noreferrer">{label}</a>;
    }
    case "html": return INLINE_BR.test(node.value.trim()) ? <br key={key} /> : node.value;
    case "delete": return <del key={key}>{children(node, key, source)}</del>;
    case "linkReference": case "imageReference": case "definition": case "footnoteReference": case "footnoteDefinition":
    case "table": case "tableRow": case "tableCell": case "yaml":
      return "children" in node ? <span key={key}>{children(node, key, source)}</span> : null;
  }
}

export interface SettledMarkdown { text: string; blocks: ReactNode[] }

const UNSETTLED: SettledMarkdown = { text: "", blocks: [] };

function defines(node: Nodes): boolean {
  return node.type === "definition" || ("children" in node && node.children.some(defines));
}

export function markdownBlocks(text: string, previous: SettledMarkdown = UNSETTLED): { blocks: ReactNode[]; settled: SettledMarkdown } {
  const base = text.startsWith(previous.text) ? previous : UNSETTLED;
  const tail = text.slice(base.text.length);
  const tree = parseMessage(tail);
  const defined = defines(tree);
  if (defined && base !== UNSETTLED) return markdownBlocks(text);
  const blocks = [...base.blocks, ...tree.children.map((child, index) => render(child, `m.${String(base.blocks.length + index)}`, tail))];
  const complete = tail.lastIndexOf("\n");
  const open = tree.children.findLastIndex((child) => (child.position?.start.offset ?? Infinity) <= complete);
  const start = defined || open < 1 ? undefined : tree.children[open]?.position?.start.offset;
  if (start === undefined) return { blocks, settled: base };
  const cut = tail.lastIndexOf("\n", start - 1) + 1;
  return { blocks, settled: { text: base.text + tail.slice(0, cut), blocks: blocks.slice(0, base.blocks.length + open) } };
}

const REMEMBERED_MESSAGES = 512;
const remembered = new Map<string, { blocks: ReactNode[]; settled: SettledMarkdown }>();

export function firstRender(text: string): { blocks: ReactNode[]; settled: SettledMarkdown } {
  const known = remembered.get(text);
  if (known !== undefined) {
    remembered.delete(text);
    remembered.set(text, known);
    return known;
  }
  const parsed = markdownBlocks(text);
  remembered.set(text, parsed);
  if (remembered.size > REMEMBERED_MESSAGES) {
    const oldest = remembered.keys().next().value;
    if (oldest !== undefined) remembered.delete(oldest);
  }
  return parsed;
}

export const Markdown = memo(function Markdown({ text, className = "prose", live = false }: { text: string; className?: string; live?: boolean }) {
  const settled = useRef<SettledMarkdown>(UNSETTLED);
  let blocks: ReactNode[];
  try { ({ blocks, settled: settled.current } = !live && settled.current === UNSETTLED ? firstRender(text) : markdownBlocks(text, settled.current)); } catch { return <div className={className}><p>{text}</p></div>; }
  return <div className={className}>{blocks}</div>;
});
