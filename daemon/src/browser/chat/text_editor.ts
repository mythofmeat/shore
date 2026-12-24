import { errorText, workspace } from "../app/state.ts";
import { browserDraft, type DraftContent } from "../drafts.ts";
import { textEditor } from "../platform.ts";
import { toasts } from "../ui/toast.tsx";

const EDIT_TEXT_EVENT = "shore:edit-text";
const TEXT_EDITED_EVENT = "shore:text-edited";
const DRAFT = "draft:";

export function draftText(conversation: string): string { return `${DRAFT}${conversation}`; }
export function messageText(msgId: string): string { return `message:${msgId}`; }

export function editFocusedText(): void {
  (document.activeElement?.closest(".edit-box") ?? globalThis).dispatchEvent(new Event(EDIT_TEXT_EVENT));
}

export async function openTextEditor(id: string, text: string): Promise<void> {
  const failure = await textEditor()?.(id, text).catch(errorText);
  if (typeof failure === "string") toasts.show(`Failed to open your editor: ${failure}`, "error");
}

function onTextEdited(edited: (id: string, text: string) => void, options: AddEventListenerOptions): void {
  addEventListener(TEXT_EDITED_EVENT, (event) => {
    const { id, text } = (event as CustomEvent<{ id: string; text: string }>).detail;
    edited(id, text);
  }, options);
}

export function editsIn(target: EventTarget, id: string, text: () => string, edited: (text: string) => void): () => void {
  const listening = new AbortController();
  const { signal } = listening;
  target.addEventListener(EDIT_TEXT_EVENT, () => { void openTextEditor(id, text()); }, { signal });
  onTextEdited((saved, words) => { if (saved === id) edited(words); }, { signal });
  return () => { listening.abort(); };
}

export function keepEditedDrafts(options: AddEventListenerOptions = {}): void {
  onTextEdited((id, text) => {
    if (!id.startsWith(DRAFT)) return;
    const store = browserDraft(id.slice(DRAFT.length));
    void store.load().catch((): DraftContent => ({ text: "", images: [] }))
      .then((loaded) => store.save({ ...(store.current ?? loaded), text }))
      .catch((error: unknown) => { workspace.report(error); });
  }, options);
}
