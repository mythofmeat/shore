import type { ThreadView } from "../protocol/operations.ts";

const MAX_ID = 64;

function slug(name: string): string {
  const plain = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  return plain.replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, MAX_ID).replace(/[-.]+$/, "");
}

export function threadIdFor(name: string, taken: readonly string[]): string {
  const base = slug(name) || "thread";
  let id = base;
  for (let n = 2; taken.includes(id); n += 1) {
    const suffix = `-${String(n)}`;
    id = `${base.slice(0, MAX_ID - suffix.length)}${suffix}`;
  }
  return id;
}

const ID_WORDS = 5;

export function threadIdFromText(text: string, taken: readonly string[]): string {
  return threadIdFor(text.trim().split(/\s+/u).slice(0, ID_WORDS).join(" "), taken);
}

export interface NamedThread { id: string; label?: string }

export function namedThread(name: string, taken: readonly string[]): NamedThread {
  const label = name.trim();
  const id = threadIdFor(label, taken);
  return id === label ? { id } : { id, label };
}

export function firstLine(text: string, most: number): string {
  const line = Array.from(text.trim().split("\n")[0] ?? "");
  return line.length <= most ? line.join("") : `${line.slice(0, most - 1).join("")}…`;
}

export const NOTE_LABEL = 60;

export function threadLabel(thread: Pick<ThreadView, "id" | "label" | "auto_label" | "wake">): string {
  if (thread.label !== undefined && thread.label !== "") return thread.label;
  const note = firstLine(thread.wake?.note ?? "", NOTE_LABEL);
  if (note !== "") return note;
  return thread.auto_label === true ? "New thread" : thread.id;
}
