import type { ListItem, Nodes, Paragraph, Parents, RootContent } from "mdast";
import { memo, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { imageEmbed, parseMessage, splitText } from "../engine/embeds.ts";
import { copyText } from "./clipboard.ts";
import { EmbeddedPicture } from "./pictures.tsx";
import { Icon } from "./ui/icons.tsx";
import { toasts } from "./ui/toast.tsx";

const SAFE_LINK = /^(https?:|mailto:)/i;
const INLINE_BR = /^<br\s*\/?>$/i;
const INLINE_RICH = /~~(?=\S)(.+?)(?<=\S)~~|https?:\/\/[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*/g;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;
const TABLE_DELIMITER = /^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/;
const TASK_PREFIX = /^\[([ xX])\]\s+/;

type TableAlign = "left" | "center" | "right" | undefined;

export function safeHref(url: string): string | undefined {
  const trimmed = url.trim();
  return SAFE_LINK.test(trimmed) ? trimmed : undefined;
}

function written(node: Nodes, source: string): string {
  return source.slice(node.position?.start.offset, node.position?.end.offset);
}

function children(node: Parents, prefix: string, source: string): ReactNode[] {
  return node.children.map((child, index) => render(child, `${prefix}.${String(index)}`, source));
}

function splitTableRow(line: string): string[] {
  const inside = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return inside.split(/(?<!\\)\|/).map((cell) => cell.replaceAll("\\|", "|").trim());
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
  const [headerLine = "", delimiterLine = "", ...rowLines] = raw.split("\n").map((line) => line.trim());
  if (!TABLE_DELIMITER.test(delimiterLine)) return undefined;
  const headers = splitTableRow(headerLine);
  const delimiterCells = splitTableRow(delimiterLine);
  if (headers.length !== delimiterCells.length) return undefined;
  const aligns = delimiterCells.map(parseAlign);
  const rows = rowLines.map((line) => {
    const cells = splitTableRow(line);
    return headers.map((_, index) => cells[index] ?? "");
  });
  return { headers, aligns, rows };
}

function renderInlineMarkdown(text: string, key: string): ReactNode {
  const tree = parseMessage(text);
  const [first] = tree.children;
  if (first?.type === "paragraph") return children(first, key, text);
  return tree.children.map((child, index) => render(child, `${key}.${String(index)}`, text));
}

function renderPlainSegment(value: string, key: string): ReactNode {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of value.matchAll(INLINE_RICH)) {
    const [whole, struck] = match;
    const partKey = `${key}.${String(parts.length)}`;
    const url = whole.replace(TRAILING_PUNCTUATION, "");
    parts.push(value.slice(cursor, match.index), struck === undefined
      ? <a key={partKey} href={url} target="_blank" rel="noopener noreferrer">{url}</a>
      : <del key={partKey}>{renderPlainSegment(struck, partKey)}</del>);
    cursor = match.index + (struck === undefined ? url : whole).length;
  }
  return parts.length === 0 ? value : <span key={key}>{parts}{value.slice(cursor)}</span>;
}

function textWithPictures(value: string, key: string, raw: string): ReactNode {
  const parts = splitText(value, raw);
  return parts.length === 1 && typeof parts[0] === "string"
    ? renderPlainSegment(value, key)
    : <span key={key}>{parts.map((part, index) => typeof part === "string" ? renderPlainSegment(part, `${key}.p${String(index)}`) : <EmbeddedPicture key={index} embed={part} />)}</span>;
}

export function CopyCode({ code }: { code: string }) {
  const [copy, setCopy] = useState<object>();
  const copied = copy !== undefined;
  useEffect(() => {
    const timer = setTimeout(() => setCopy(undefined), 1500);
    return () => clearTimeout(timer);
  }, [copy]);
  const write = () => { void copyText(code).then(() => setCopy({}), (error: unknown) => toasts.show(error instanceof Error ? error.message : String(error), "error")); };
  return <button type="button" className="code-copy" aria-label={copied ? "Copied code" : "Copy code"} onClick={write}>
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
  const table = parseTable(written(node, source));
  if (table !== undefined) {
    return <div key={key} className="table-wrap">
      <table>
        <thead><tr>{table.headers.map((header, index) => <th key={index} style={table.aligns[index] === undefined ? undefined : { textAlign: table.aligns[index] }}>{renderInlineMarkdown(header, `${key}.th.${String(index)}`)}</th>)}</tr></thead>
        <tbody>{table.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex} style={table.aligns[cellIndex] === undefined ? undefined : { textAlign: table.aligns[cellIndex] }}>{renderInlineMarkdown(cell, `${key}.td.${String(rowIndex)}.${String(cellIndex)}`)}</td>)}</tr>)}</tbody>
      </table>
    </div>;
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
      const inlineContent = [
        stripped === "" ? null : textWithPictures(stripped, `${key}.t`, written(lead, source)),
        ...tail.map((child, index) => render(child, `${key}.t.${String(index)}`, source)),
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
    case "text": return textWithPictures(node.value, key, written(node, source));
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
    case "delete": case "linkReference": case "imageReference": case "definition": case "footnoteReference": case "footnoteDefinition":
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
