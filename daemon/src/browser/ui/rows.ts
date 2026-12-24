import { useLayoutEffect, type KeyboardEvent } from "react";
import { focusLost, rowOf, usableRows } from "./focus.ts";

function held(event: KeyboardEvent): boolean {
  return event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;
}

function relativeRow(rows: readonly HTMLElement[], at: Element, key: string): HTMLElement | undefined {
  const lies = (row: HTMLElement, where: number) => (at.compareDocumentPosition(row) & where) !== 0;
  switch (key) {
    case "ArrowDown": return rows.find((row) => lies(row, Node.DOCUMENT_POSITION_FOLLOWING));
    case "ArrowUp": return rows.findLast((row) => lies(row, Node.DOCUMENT_POSITION_PRECEDING));
    case "Home": return rows[0];
    case "End": return rows.at(-1);
    default: return undefined;
  }
}

function fold(at: Element, open: boolean): boolean {
  const row = rowOf(at);
  const toggle = row?.hasAttribute("aria-expanded") === true ? row : at.closest(".project-row")?.querySelector<HTMLElement>(".project-toggle") ?? undefined;
  if (toggle?.getAttribute("aria-expanded") === String(!open)) { toggle.click(); return true; }
  const project = open || toggle !== undefined ? undefined : at.closest(".project-threads")?.parentElement?.querySelector<HTMLElement>(".project-item");
  project?.focus();
  return project !== null && project !== undefined;
}

export function rowKeys(event: KeyboardEvent<HTMLElement>): void {
  if (event.defaultPrevented || held(event) || !(event.target instanceof HTMLElement) || !event.currentTarget.contains(event.target)) return;
  const at = event.target;
  if (at.matches("textarea, select, [role=separator]") || (at.matches("input") && event.key !== "ArrowDown")) return;
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    if (fold(at, event.key === "ArrowRight")) event.preventDefault();
  }
  const row = relativeRow(usableRows(event.currentTarget), at, event.key);
  if (row === undefined) return;
  event.preventDefault();
  row.focus();
}

export function radioKeys(event: KeyboardEvent<HTMLElement>): void {
  const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
  if (step === 0 || held(event)) return;
  const radios = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]:not(:disabled)")];
  const at = radios.findIndex((radio) => radio === event.target);
  event.preventDefault();
  const next = radios.at((at + step) % radios.length);
  next?.focus();
  next?.click();
}

export function pickStep(key: string, current: number, count: number): number | undefined {
  const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[key];
  return step === undefined ? undefined : Math.max(0, Math.min(current + step, count - 1));
}

function threadOf(row: Element): string | undefined {
  return row.closest<HTMLElement>("[data-thread]")?.dataset["thread"];
}

export function focusedThread(): string | undefined {
  return document.activeElement === null ? undefined : threadOf(document.activeElement);
}

function placeOf(list: string): { thread: string | undefined; index: number } | undefined {
  const row = rowOf(document.activeElement ?? document.body);
  const inside = row?.closest(list) ?? undefined;
  return row === undefined || inside === undefined ? undefined : { thread: threadOf(row), index: usableRows(inside).indexOf(row) };
}

export function useKeptRow(list: string): void {
  const place = placeOf(list);
  useLayoutEffect(() => {
    if (place === undefined || !focusLost()) return;
    const rows = usableRows(document.querySelector(list) ?? document);
    (rows.find((each) => place.thread !== undefined && threadOf(each) === place.thread) ?? rows[Math.min(place.index, rows.length - 1)])?.focus();
  });
}
