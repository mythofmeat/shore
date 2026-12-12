import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import type { ImageUpload } from "../../protocol/client.ts";
import type { RequestFinished } from "../../protocol/server.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { InterruptedRequestError } from "../connection.ts";
import { browserDraft, forgetSending, handOverSending, type DraftContent } from "../drafts.ts";
import { randomUUID } from "../platform.ts";
import { checkAttachments, imageUpload } from "../request_forms.ts";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, MAX_PICTURE_BYTES } from "../../swp/limits.ts";
import { IconButton, whenNoDialogOpen } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { toasts } from "../ui/toast.tsx";
import { conversation, enterSends, errorText, streamReplies, useConversationActive, useWorkspaceValue, VIM_MODE_KEY, workspace } from "../app/state.ts";
import { useStoredFlag } from "../ui/hooks.ts";
import { boxAction, chordOf, currentBindings, type KeyInput } from "../app/shortcuts.ts";
import { swipe } from "./actions.ts";
import { EffortChip } from "./effort.tsx";
import { ModelChip } from "./models.tsx";
import { QUOTE_EVENT, QUOTE_READY_EVENT, withQuote } from "./quote.ts";
import { droppedNotice } from "./sending.ts";
import { responding, useResponding } from "./respond.tsx";
import { newThreadDraft, startThread, takeFirstMessage } from "./new_thread.ts";
import { NewThreadChips } from "./new_thread_chips.tsx";
import type { default as VimEditorView, VimInput } from "./VimEditor.tsx";

const IMAGE_TYPES: readonly (string | null | undefined)[] = ["image/png", "image/jpeg", "image/webp", "image/gif"];

function isPictureUpload(upload: Pick<ImageUpload, "mime_type">): boolean {
  return IMAGE_TYPES.includes(upload.mime_type);
}

function attachmentProblem(file: Pick<File, "type" | "size">): string | undefined {
  const picture = IMAGE_TYPES.includes(file.type);
  const limit = picture ? MAX_PICTURE_BYTES : MAX_ATTACHMENT_BYTES;
  return file.size > limit ? `Choose ${picture ? "pictures" : "files"} no larger than ${String(limit / 1024 / 1024)} MiB` : undefined;
}

async function readAttachment(file: File): Promise<ImageUpload> {
  const problem = attachmentProblem(file);
  if (problem !== undefined) throw new Error(problem);
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result.split(",")[1] ?? "") : reject(new Error(`Couldn’t read ${file.name}`));
    reader.onerror = () => reject(new Error(`Couldn’t read ${file.name}`));
    reader.readAsDataURL(file);
  });
  return imageUpload(file, data);
}

export const vimEditorModule: { loaded: typeof VimEditorView | undefined; load: () => Promise<{ default: typeof VimEditorView }> } = { loaded: undefined, load: () => import("./VimEditor.tsx") };

export function Composer({ state, character, mobile, fresh = false }: { state: ChromeSnapshot; character: string; mobile: boolean; fresh?: boolean }) {
  const key = fresh ? newThreadDraft(character) : JSON.stringify([state.character, state.thread]);
  const [store] = useState(() => browserDraft(key));
  const [draft, setDraft] = useState<DraftContent>({ text: "", images: [] });
  const current = useRef(draft);
  const submitting = useRef(false);
  const [loaded, setLoaded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const [vimMode] = useStoredFlag(VIM_MODE_KEY, false);
  const vim = vimMode && !mobile;
  const [VimEditor, setVimEditor] = useState(() => vimEditorModule.loaded);
  const [vimFailed, setVimFailed] = useState(false);
  const vimInput = useRef<VimInput>(null);
  const files = useRef<HTMLInputElement>(null);
  const active = useConversationActive({ character: state.character, thread: state.thread });
  const replying = useWorkspaceValue((live) => live.streams.some((stream) => !stream.final));
  const streaming = !fresh && (active || replying);
  const [stopping, setStopping] = useState(false);
  useEffect(() => { if (!streaming) setStopping(false); }, [streaming]);
  const request = state.requests.find((item) => item.name === "message");
  const halted = state.halt?.halted === true;
  const ready = state.status === "ready" && request?.available !== false && !halted;
  const respondingHere = useResponding(state.character, state.thread);
  const answering = fresh ? undefined : respondingHere;

  const change = async (next: DraftContent): Promise<void> => {
    current.current = next; setDraft(next);
    try { await store.save(next); } catch (error) { setUnsaved(true); workspace.report(error); }
  };
  useEffect(() => {
    let alive = true;
    const unsubscribe = store.subscribe((value) => { current.current = value; setDraft(value); setUnsaved(store.unsaved && !store.saving); });
    void store.load().then((value) => { if (alive) { const latest = store.current ?? value; current.current = latest; setDraft(latest); setLoaded(true); } })
      .catch(() => { if (alive) { setLoaded(true); setUnsaved(true); } });
    return () => { alive = false; unsubscribe(); };
  }, [store]);
  useLayoutEffect(() => {
    const node = area.current;
    if (node === null) return;
    node.style.height = "auto";
    node.style.height = `${String(Math.min(node.scrollHeight, mobile ? 160 : 280))}px`;
  }, [draft.text, mobile]);
  useEffect(() => {
    if (!loaded || mobile) return;
    return whenNoDialogOpen(() => (vimInput.current ?? area.current)?.focus());
  }, [loaded, mobile, key]);
  useEffect(() => {
    if (!vim || VimEditor !== undefined || vimFailed) return;
    let alive = true;
    vimEditorModule.load().then((module) => { vimEditorModule.loaded = module.default; if (alive) setVimEditor(() => module.default); }, (error: unknown) => { if (alive) { setVimFailed(true); toasts.show(`Vim mode couldn’t load: ${errorText(error)}`, "error"); } });
    return () => { alive = false; };
  }, [vim, VimEditor, vimFailed]);
  const quoted = useRef(false);
  useEffect(() => {
    if (!loaded) return;
    const onQuote = (event: Event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== "string") return;
      const value = store.current ?? current.current;
      const text = withQuote(value.text, event.detail);
      if (text === value.text) return;
      quoted.current = true;
      void change({ ...value, text });
    };
    addEventListener(QUOTE_EVENT, onQuote);
    return () => removeEventListener(QUOTE_EVENT, onQuote);
  });
  useEffect(() => { if (loaded) dispatchEvent(new Event(QUOTE_READY_EVENT)); }, [loaded]);
  useLayoutEffect(() => {
    const node = area.current;
    if (!quoted.current) return;
    if (vimInput.current !== null) vimInput.current.toEnd();
    else if (node !== null) {
      node.focus();
      node.setSelectionRange(node.value.length, node.value.length);
      node.scrollTop = node.scrollHeight;
    }
    quoted.current = false;
  }, [draft.text]);

  const attach = async (list: readonly File[]) => {
    if (list.length === 0) return;
    try {
      if (list.length + current.current.images.length > MAX_ATTACHMENTS) throw new Error(`Attach at most ${String(MAX_ATTACHMENTS)} files`);
      const added = await Promise.all(list.map(readAttachment));
      const value = store.current ?? current.current;
      const images = [...value.images, ...added];
      checkAttachments(images);
      await change({ ...value, images });
    } catch (error) { toasts.show(errorText(error), "error"); }
  };
  const start = async () => {
    const submitted = current.current;
    if (!loaded || !ready || submitting.current) return;
    if (submitted.text.trim() === "" && submitted.images.length === 0) return;
    try { checkAttachments(submitted.images); } catch (error) { toasts.show(errorText(error), "error"); return; }
    submitting.current = true;
    try { await startThread(character, submitted, state.threads.map((thread) => thread.id)); } catch (error) { toasts.show(errorText(error), "error"); } finally { submitting.current = false; }
  };
  const sendHere = async () => {
    const submitted = current.current;
    if (!loaded || !ready || submitting.current) return;
    if (submitted.text.trim() === "" && submitted.images.length === 0) return;
    if (streaming) { toasts.show("Wait for the reply to finish, or stop it, before sending again.", "error"); return; }
    const connection = workspace.connection;
    const unchanged = () => {
      const selected = workspace.getSnapshot();
      const synced = connection.selection;
      return connection.status === "ready" && selected.opening === null && selected.character === state.character && selected.thread === state.thread && synced.character === state.character && synced.thread === state.thread;
    };
    if (!unchanged()) { toasts.show("The thread changed before sending. Your draft was kept.", "error"); return; }
    try { checkAttachments(submitted.images); } catch (error) { toasts.show(errorText(error), "error"); return; }
    workspace.closeSegment();
    const rid = randomUUID();
    const answered = answering;
    let kept = true;
    let accepted = false;
    const restore = async (notice?: string) => {
      let dropped = 0;
      try { ({ dropped } = await store.restore(rid, kept ? undefined : submitted)); } catch (error) { workspace.report(error); }
      if (notice !== undefined) toasts.show(`${notice}${droppedNotice(dropped)}`, "error");
    };
    let finished: Promise<RequestFinished>;
    submitting.current = true;
    try {
      await store.send(rid, submitted).catch((error: unknown) => { kept = false; setUnsaved(true); workspace.report(error); });
      if (!unchanged()) { await restore("The thread changed before sending. Your draft was kept."); return; }
      const respondsTo = answered === undefined ? {} : { responds_to: { thread: answered.feed, msg_id: answered.msg_id } };
      finished = conversation.submit("message", { stream: streamReplies(), text: submitted.text, image_data: submitted.images, ...respondsTo }, { rid, accepted: () => {
        accepted = true;
        if (answered !== undefined) responding.clear(state.character, state.thread, answered.msg_id);
        void forgetSending(rid).catch(() => {});
      } });
    } finally { submitting.current = false; }
    try {
      const result = await finished;
      if (result.outcome === "completed" || accepted) {
        await forgetSending(rid).catch(() => {});
        if (accepted && result.outcome === "failed") toasts.show(result.error?.message ?? "The reply failed.", "error");
        return;
      }
      await restore(result.outcome === "cancelled" ? undefined : result.error?.message ?? `The message wasn’t sent (${result.outcome}). Your draft was restored.`);
    } catch (error) {
      if (accepted) return;
      if (error instanceof InterruptedRequestError) { handOverSending(rid); return; }
      await restore(errorText(error));
    }
  };
  const send = fresh ? start : sendHere;
  useEffect(() => {
    if (fresh || !loaded || !ready || state.opening !== null) return;
    if (takeFirstMessage(key)) void send();
  }, [loaded, ready, state.opening]);
  const submits = (mod: boolean, shift = false, alt = false) => mod || (!mobile && enterSends() && !shift && !alt);
  const boxKey = (event: KeyInput): boolean => {
    const action = boxAction(event, currentBindings());
    if (fresh) return false;
    if (action === "stop") {
      if (streaming) { setStopping(true); conversation.cancel(); }
      else document.querySelector<HTMLElement>(".transcript")?.focus();
      return true;
    }
    if (action === undefined || current.current.text !== "" || current.current.images.length > 0) return false;
    if (action === "edit-last") { dispatchEvent(new CustomEvent("shore:edit-last")); return true; }
    if (streaming) return false;
    const last = workspace.getSnapshot().messages.findLast((message) => message.role === "assistant");
    if (last === undefined) return false;
    void swipe(last, action === "previous-response" ? "prev" : "next", true).catch((error: unknown) => toasts.show(errorText(error), "error"));
    return true;
  };
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = [...event.clipboardData.files];
    if (pasted.length > 0) { event.preventDefault(); void attach(pasted); }
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault(); setDragging(false);
    void attach([...event.dataTransfer.files]);
  };
  const empty = draft.text.trim() === "" && draft.images.length === 0;
  return <div className="composer-wrap">
    {answering === undefined ? null : <div className="responding" role="note">
      <Icon name="reply" size={14} />
      <span className="responding-text"><span className="responding-label">{`Responding to “${answering.label}”`}</span><span className="responding-excerpt">{answering.excerpt}</span></span>
      <IconButton icon="close" size={14} label="Don’t respond to it" onClick={() => responding.clear(state.character, state.thread)} />
    </div>}
    <div className={`composer ${dragging ? "dragging" : ""}`} onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
      {draft.images.length === 0 ? null : <div className="attachments">
        {draft.images.map((image, index) => <div key={index} className="attachment">
          {isPictureUpload(image) ? <img src={`data:${image.mime_type ?? "image/png"};base64,${image.data}`} alt={image.filename} />
            : <span className="attachment-file" title={image.filename}><Icon name="attach" size={16} /><span>{image.filename}</span></span>}
          <button type="button" className="attachment-remove" aria-label={`Remove ${image.filename}`} onClick={() => void change({ ...current.current, images: current.current.images.filter((_, item) => item !== index) })}><Icon name="close" size={12} /></button>
        </div>)}
      </div>}
      {vim && VimEditor !== undefined ? <VimEditor ref={vimInput} text={draft.text} placeholder={`Message ${character}`} editable={loaded && state.opening === null} autoFocus={loaded}
        change={(text) => void change({ ...current.current, text })} paste={(list) => void attach(list)} pressed={(event) => chordOf(event) !== "Escape" && boxKey(event)}
        submit={(mod) => { if (!submits(mod)) return false; void send(); return true; }} />
      : <textarea ref={area} id="message-composer" aria-label="Message" placeholder={`Message ${character}`} rows={1} value={draft.text} readOnly={state.opening !== null} disabled={!loaded || (vim && !vimFailed)}
        onChange={(event) => void change({ ...current.current, text: event.target.value })} onPaste={onPaste}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (boxKey(event)) { event.preventDefault(); return; }
          if (event.key !== "Enter") return;
          if (submits(event.ctrlKey || event.metaKey, event.shiftKey, event.altKey)) { event.preventDefault(); void send(); }
        }} />}
      <div className="composer-bar">
        <IconButton icon="attach" label="Attach files" disabled={!loaded} onClick={() => files.current?.click()} />
        <input ref={files} type="file" multiple hidden onChange={(event) => { const list = [...(event.target.files ?? [])]; event.target.value = ""; void attach(list); }} />
        {fresh ? <NewThreadChips state={state} character={character} /> : <><ModelChip state={state} /><EffortChip state={state} /></>}
        <span className="composer-status">{unsaved ? "Draft not saved in this browser" : ""}</span>
        {streaming ? <button type="button" className="stop" disabled={stopping} onClick={() => { setStopping(true); conversation.cancel(); }}>{stopping ? <><span className="spinner chip-spinner" aria-hidden="true" />Stopping…</> : <><Icon name="stop" size={14} />Stop</>}</button>
          : <button type="button" className="send" aria-label="Send" title={halted ? "Shore is stopped" : "Send"} disabled={empty || !ready} onClick={() => void send()}><Icon name="send" /></button>}
      </div>
    </div>
  </div>;
}
