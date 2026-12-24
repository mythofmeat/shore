const MESSAGES = "article.message[data-msg-id]";
const ROWS = "[data-row]";
const PLACES = ["#message-composer:not(:disabled)", ".transcript", ".settings-nav .on", ".pg-scroll"];

export function focusLost(): boolean {
  return document.activeElement === null || document.activeElement === document.body;
}

export function focusHome(): void {
  if (document.querySelector(".shell[data-layout=mobile]") !== null) return;
  PLACES.map((place) => document.querySelector<HTMLElement>(place)).find((place) => place !== null)?.focus();
}

export function selectedMessage(): HTMLElement | undefined {
  const at = document.activeElement;
  return at instanceof HTMLElement && at.matches(MESSAGES) ? at : undefined;
}

export function selectMessage(message: HTMLElement): void {
  const left = () => {
    if (document.activeElement === message) return;
    message.removeEventListener("blur", left);
    message.removeAttribute("tabindex");
  };
  message.tabIndex = -1;
  message.addEventListener("blur", left);
  message.focus({ preventScroll: true });
  const tall = message.offsetHeight > (message.closest(".transcript")?.clientHeight ?? Infinity);
  message.scrollIntoView({ block: tall ? "start" : "nearest" });
}

function inView(message: HTMLElement, box: DOMRect): boolean {
  const { top, bottom } = message.getBoundingClientRect();
  return bottom > box.top && top < box.bottom;
}

function messagesIn(thread: HTMLElement): { every: HTMLElement[]; seen: HTMLElement[] } {
  const box = thread.getBoundingClientRect();
  const every = [...thread.querySelectorAll<HTMLElement>(MESSAGES)];
  return { every, seen: every.filter((message) => inView(message, box)) };
}

export function enterThread(): void {
  const thread = document.querySelector<HTMLElement>(".transcript");
  if (thread === null) return;
  const { every, seen } = messagesIn(thread);
  const last = seen.at(-1) ?? every.at(-1);
  if (last === undefined) thread.focus();
  else selectMessage(last);
}

export function stepMessage(step: -1 | 1): void {
  const thread = document.querySelector<HTMLElement>(".transcript");
  const from = selectedMessage();
  if (thread === null || from === undefined) { enterThread(); return; }
  const { every, seen } = messagesIn(thread);
  const scrolledAway = seen.length > 0 && !seen.includes(from);
  const next = scrolledAway ? seen.at(step === 1 ? 0 : -1) : every[every.indexOf(from) + step];
  if (next !== undefined) selectMessage(next);
  else if (step === 1) focusHome();
}

export function rowOf(node: Element): HTMLElement | undefined {
  return node.closest<HTMLElement>(ROWS) ?? node.closest(".menu-row, .pg-row, .pj-row")?.querySelector<HTMLElement>(ROWS) ?? undefined;
}

export function usableRows(list: ParentNode): HTMLElement[] {
  return [...list.querySelectorAll<HTMLElement>(ROWS)].filter((row) => !row.matches(":disabled, [aria-disabled=true]"));
}

function nearest(from: HTMLElement): HTMLElement[] {
  const message = from.matches(MESSAGES) ? from : null;
  const row = message ?? rowOf(from);
  const list = message === null ? from.closest("[data-rows]") : from.closest(".transcript");
  if (row === undefined || list === null) return [];
  const every = message === null ? usableRows(list) : [...list.querySelectorAll<HTMLElement>(MESSAGES)];
  const at = every.indexOf(row);
  return [row, ...every.slice(at + 1), ...every.slice(0, at).toReversed()];
}

export function rememberFocus(fallback?: HTMLElement | null): () => void {
  const from = focusLost() ? fallback : document.activeElement;
  const back = from instanceof HTMLElement ? [from, ...nearest(from)] : [];
  return () => {
    if (!focusLost()) return;
    const to = back.find((each) => each.isConnected);
    if (to === undefined) focusHome();
    else if (to.matches(MESSAGES)) selectMessage(to);
    else to.focus({ preventScroll: to === from });
  };
}
