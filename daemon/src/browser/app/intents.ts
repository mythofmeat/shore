let configQuery = "";
let pendingConversationDialog: string | null = null;
let pendingEffort = false;

export function requestConfigSearch(query: string): void { configQuery = query; }

export function takeConfigSearch(): string {
  const query = configQuery;
  configQuery = "";
  return query;
}

export const CONVERSATION_DIALOG_EVENT = "shore:conversation-dialog";

export function openConversationDialog(name: string, queue = false): void {
  const event = new CustomEvent(CONVERSATION_DIALOG_EVENT, { detail: name, cancelable: true });
  dispatchEvent(event);
  if (queue && !event.defaultPrevented) pendingConversationDialog = name;
}

export function takeConversationDialog(allowed: readonly string[]): string | undefined {
  if (pendingConversationDialog === null || !allowed.includes(pendingConversationDialog)) return undefined;
  const name = pendingConversationDialog;
  pendingConversationDialog = null;
  return name;
}

export const EFFORT_MENU_EVENT = "shore:effort-menu";

export function openEffortMenu(queue = false): void {
  const event = new CustomEvent(EFFORT_MENU_EVENT, { cancelable: true });
  dispatchEvent(event);
  if (queue && !event.defaultPrevented) pendingEffort = true;
}

export function takeEffortMenu(): boolean {
  if (!pendingEffort) return false;
  pendingEffort = false;
  return true;
}

export const THREAD_DIALOG_EVENT = "shore:thread-dialog";

export type ThreadDialogKind = "edit" | "fork" | "archive" | "move";

export interface ThreadDialogRequest { kind: ThreadDialogKind; threads: readonly string[] }

export function openThreadDialog(kind: ThreadDialogKind, ...threads: string[]): void {
  dispatchEvent(new CustomEvent<ThreadDialogRequest>(THREAD_DIALOG_EVENT, { detail: { kind, threads } }));
}
