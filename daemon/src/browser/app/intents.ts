let configQuery = "";

export function requestConfigSearch(query: string): void { configQuery = query; }

export function takeConfigSearch(): string {
  const query = configQuery;
  configQuery = "";
  return query;
}

export const CONVERSATION_DIALOG_EVENT = "shore:conversation-dialog";

export function openConversationDialog(name: string): void {
  dispatchEvent(new CustomEvent<string>(CONVERSATION_DIALOG_EVENT, { detail: name }));
}

export const THREAD_DIALOG_EVENT = "shore:thread-dialog";

export type ThreadDialogKind = "edit" | "fork" | "archive" | "move";

export interface ThreadDialogRequest { kind: ThreadDialogKind; threads: readonly string[] }

export function openThreadDialog(kind: ThreadDialogKind, ...threads: string[]): void {
  dispatchEvent(new CustomEvent<ThreadDialogRequest>(THREAD_DIALOG_EVENT, { detail: { kind, threads } }));
}
