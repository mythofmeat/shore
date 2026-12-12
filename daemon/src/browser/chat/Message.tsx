import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AlternativeListing, MessageCopy } from "../../protocol/operations.ts";
import type { CharacterAvatar, Message, MessageNote, NotePlace, StreamMetadata } from "../../protocol/types.ts";
import type { ViewValues } from "../preferences.ts";
import { copyText } from "../clipboard.ts";
import { mediaSource } from "../media.ts";
import { metadataLabel } from "../metadata.ts";
import { Markdown } from "../markdown.tsx";
import { AttachedFile, Pictures, SentPicture, unplacedPictures } from "../pictures.tsx";
import { Avatar, UserAvatar } from "../ui/avatar.tsx";
import { Dialog, IconButton, Menu, Spinner, type MenuItem } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { toasts } from "../ui/toast.tsx";
import { conversation, errorText, perform, replyMarks, streamReplies, useWorkspaceValue, workspace } from "../app/state.ts";
import { openConversationDialog } from "../app/intents.ts";
import { openMessage } from "./focus.ts";
import { markScope, MarkChips, MarkEditor, MarkToggles, RowMarkEditor, usePhraseHighlights, useReplyMarks } from "./marks.tsx";
import { shownAttempt } from "./reply_marks.ts";
import { INTERRUPTED_REPLY_NOTE } from "../../engine/interrupted_note.ts";
import { activityHeadline, blockViews, bodyItems, chatLogMessageId, formatToolInput, isChatLogTool, messageCopyLabel, swipeState, timeLabel, toolSummary, type BlockView, type StepView } from "./transcript.ts";
import { showWorkspaceNote, swipe as swipeTo } from "./actions.ts";
import { askPurge } from "./purge.tsx";
import { excerptOf, RespondDialog } from "./respond.tsx";

const OPENER = /^\[(?:wake|heartbeat)(?: in "([^"\n]+)")?\]/;

export function openingText(content: string): string {
  const opener = OPENER.exec(content);
  return opener === null ? content : content.slice(opener[0].length).trim();
}

function truncatedLine(text: string): string {
  const line = Array.from(text.trim().split("\n")[0] ?? "");
  return line.length <= 80 ? line.join("") : `${line.slice(0, 79).join("")}…`;
}

export type OpenImage = (source: string, caption: string) => void;

function ReasoningChip({ text, redacted, live }: { text: string; redacted: boolean; live: boolean }) {
  const [open, setOpen] = useState(false);
  if (redacted) return <div className="chip static"><span>Reasoning hidden by the provider</span></div>;
  return <div className="reasoning">
    <button type="button" className="chip" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span>{live ? "Thinking…" : "Reasoning"}</span><Icon name={open ? "chevronUp" : "chevronRight"} size={14} />
    </button>
    {open ? <div className="reasoning-text"><Markdown text={text} live={live} /></div> : null}
  </div>;
}

function ToolChip({ view, openImage }: { view: Extract<BlockView, { kind: "tool" }>; openImage: OpenImage }) {
  const [open, setOpen] = useState(false);
  const summary = toolSummary(view.input);
  const running = view.output === null;
  const input = formatToolInput(view.input);
  return <div className={`tool ${open ? "open" : ""}`}>
    <button type="button" className="tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Icon name="terminal" size={14} />
      <span className="tool-name">{view.name}</span>
      {summary === "" ? null : <span className="tool-summary mono">{summary}</span>}
      {running ? <span className="spinner" aria-label="Running" /> : view.error ? <span className="tool-status error"><Icon name="alert" size={14} /><span className="sr-only">Failed</span></span> : <span className="tool-status ok"><Icon name="check" size={14} /><span className="sr-only">Done</span></span>}
      <Icon name={open ? "chevronUp" : "chevronDown"} size={14} />
    </button>
    {open ? <div className="tool-body">
      {input === "" ? null : <><div className="tool-label">Input</div><pre className="mono">{input}</pre></>}
      {view.output === null ? <div className="tool-label">Running…</div> : <><div className="tool-label">{view.error ? "Error" : "Output"}</div>{!view.error && view.output !== "" && isChatLogTool(view.name) ? <ChatLogOutput output={view.output} /> : <pre className="mono">{view.output === "" ? "(no output)" : view.output}</pre>}</>}
      {view.images.length === 0 ? null : <div className="images">{view.images.map((source, index) => <ImageThumb key={index} source={source} caption={`${view.name} image ${String(index + 1)}`} open={openImage} />)}</div>}
    </div> : null}
  </div>;
}

function ChatLogOutput({ output }: { output: string }) {
  const lines = useMemo(() => output.split("\n"), [output]);
  const ids = useMemo(() => [...new Set(lines.flatMap((line) => chatLogMessageId(line) ?? []))], [lines]);
  const [copies, setCopies] = useState<ReadonlyMap<string, readonly MessageCopy[]>>(() => new Map());
  const [changing, setChanging] = useState(false);
  const lookup = useCallback(async () => {
    if (ids.length === 0) return;
    const result = await workspace.actions.run("segments", { action: "find", msg_ids: ids });
    if ("found" in result) setCopies(new Map(result.found.map((message) => [message.msg_id, message.copies])));
  }, [ids]);
  useEffect(() => { perform(lookup); }, [lookup]);
  const toggle = (copy: MessageCopy, index: number) => {
    setChanging(true);
    perform(async () => {
      try {
        await workspace.actions.run("segments", { action: copy.excluded ? "include" : "exclude", index, thread: copy.thread });
        await lookup();
      } finally {
        setChanging(false);
      }
    });
  };
  return <pre className="mono chat-log">{lines.map((line, row) => {
    const id = chatLogMessageId(line);
    const found = id === undefined ? undefined : copies.get(id);
    return <Fragment key={row}>
      {line}
      {found?.map((copy) => {
        const index = copy.segment;
        return <span key={`${copy.thread}:${String(index)}`} className={`message-copy${copy.excluded ? " excluded" : ""}`}>
          {messageCopyLabel(copy)}
          {index === null ? null : <button type="button" className="message-copy-action" disabled={changing} aria-label={`${copy.excluded ? "Include" : "Exclude"} ${copy.thread} segment ${String(index)} ${copy.excluded ? "in" : "from"} search`} onClick={() => toggle(copy, index)}>{copy.excluded ? "Include" : "Exclude"}</button>}
        </span>;
      })}
      {row < lines.length - 1 ? "\n" : null}
    </Fragment>;
  })}</pre>;
}

export function ImageThumb({ source, caption, open }: { source: string; caption: string; open: OpenImage }) {
  return <button type="button" className="image-thumb" onClick={() => open(source, caption)} aria-label={`Open ${caption}`}><img src={source} alt={caption} loading="lazy" /></button>;
}

function Step({ step, live, openImage }: { step: StepView; live: boolean; openImage: OpenImage }) {
  return step.kind === "thinking" ? <ReasoningChip text={step.text} redacted={step.redacted} live={live} /> : <ToolChip view={step} openImage={openImage} />;
}

function Activity({ steps, live, openImage, expanded }: { steps: StepView[]; live: boolean; openImage: OpenImage; expanded: boolean }) {
  const [open, setOpen] = useState(expanded);
  const [only] = steps;
  if (only !== undefined && steps.length === 1) return <Step step={only} live={live} openImage={openImage} />;
  const { label, detail } = activityHeadline(steps, live);
  const failed = steps.filter((step) => step.kind === "tool" && step.error).length;
  return <div className={`activity ${open ? "open" : ""}`}>
    <button type="button" className="activity-head" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
      <span className="activity-label">{label}</span>
      {detail === "" ? null : <span className="activity-detail mono">{detail}</span>}
      {failed === 0 ? null : <span className="tool-status error"><Icon name="alert" size={14} />{failed} failed</span>}
      {live ? <span className="spinner" aria-label="Working" /> : null}
    </button>
    {open ? <div className="activity-steps">{steps.map((step, index) => <Step key={step.key} step={step} live={live && index === steps.length - 1} openImage={openImage} />)}</div> : null}
  </div>;
}

export function MessageBody({ message, display, openImage, live = false, expanded = false, embeds = false }: { message: Pick<Message, "content" | "content_blocks" | "images">; display: ViewValues; openImage: OpenImage; live?: boolean; expanded?: boolean; embeds?: boolean }) {
  const views = message.content_blocks.length === 0 ? [{ kind: "text" as const, key: "content", text: message.content }] : blockViews(message.content_blocks);
  const shown = views.filter((view) => view.kind === "thinking" ? display.thinking !== "off" : view.kind === "tool" ? display.tools !== "off" : view.kind !== "image" || display.images !== "off");
  const items = bodyItems(shown);
  const sent = useMemo(() => embeds ? message.images.filter((image) => typeof image.embed === "string") : [], [embeds, message.images]);
  const images = display.images === "off" ? [] : message.images.flatMap((image) => {
    const source = image.file === true || (typeof image.embed === "string" && embeds) ? undefined : mediaSource(image.data);
    return source === undefined ? [] : [{ source, caption: image.caption ?? image.path.split(/[\\/]/).at(-1) ?? "Image" }];
  });
  const files = message.images.filter((image) => image.file === true);
  const unplaced = display.images === "off" ? [] : unplacedPictures(sent, views.flatMap((view) => view.kind === "text" ? [view.text] : []));
  const pictures = useMemo(() => ({ images: sent, open: openImage, live, shown: display.images !== "off" }), [sent, openImage, live, display.images]);
  const body = <>
    {items.map((item, index): ReactNode => {
      const latest = live && index === items.length - 1;
      switch (item.kind) {
        case "text": return <Markdown key={item.key} text={item.text} live={latest} className={latest ? "prose streaming-text" : "prose"} />;
        case "image": return <div key={item.key} className="images"><ImageThumb source={item.source} caption="Image" open={openImage} /></div>;
        case "activity": return <Activity key={item.key} steps={item.steps} live={latest} openImage={openImage} expanded={expanded} />;
      }
    })}
    {images.length === 0 ? null : <div className="images">{images.map((image, index) => <ImageThumb key={index} source={image.source} caption={image.caption} open={openImage} />)}</div>}
    {files.length === 0 ? null : <div className="attached-files">{files.map((image, index) => <AttachedFile key={index} image={image} />)}</div>}
    {unplaced.map((image) => <SentPicture key={image.embed ?? image.path} image={image} open={openImage} />)}
  </>;
  return embeds ? <Pictures.Provider value={pictures}>{body}</Pictures.Provider> : body;
}

function EditBox({ message, done }: { message: Message; done: () => void }) {
  const [text, setText] = useState(message.content);
  const [original, setOriginal] = useState(message.content);
  const [busy, setBusy] = useState(false);
  const typed = useRef(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const node = area.current; if (node !== null) { node.focus(); node.setSelectionRange(node.value.length, node.value.length); } }, []);
  useEffect(() => {
    let alive = true;
    workspace.actions.run("get", { ref: message.msg_id }).then((latest) => {
      if (!alive) return;
      setOriginal(latest.content);
      if (!typed.current) setText(latest.content);
    }).catch(() => {});
    return () => { alive = false; };
  }, [message.msg_id]);
  useEffect(() => { const node = area.current; if (node !== null) { node.style.height = "auto"; node.style.height = `${String(Math.min(node.scrollHeight + 2, 480))}px`; } }, [text]);
  const save = async () => {
    if (text === original) { done(); return; }
    setBusy(true);
    try { await workspace.actions.run("edit", { ref: message.msg_id, content: text }); done(); }
    catch (error) { toasts.show(errorText(error), "error"); }
    finally { setBusy(false); }
  };
  return <div className="edit-box">
    <textarea ref={area} aria-label="Edit message" value={text} disabled={busy} onChange={(event) => { typed.current = true; setText(event.target.value); }} onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); done(); }
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void save(); }
    }} />
    <div className="edit-actions">
      <span className="edit-hint">Esc to cancel · Ctrl+Enter to save</span>
      <button type="button" className="button" onClick={done}>Cancel</button>
      <button type="button" className="button primary" disabled={busy || text.trim() === ""} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</button>
    </div>
  </div>;
}

function DeleteConfirm({ message, done }: { message: Message; done: () => void }) {
  const [busy, setBusy] = useState(false);
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => { confirm.current?.focus(); }, []);
  const remove = async () => {
    setBusy(true);
    try { showWorkspaceNote((await workspace.actions.run("delete", { refs: message.msg_id })).workspace); }
    catch (error) { toasts.show(errorText(error), "error"); done(); }
  };
  return <div className="confirm-bar" role="group" aria-label="Confirm deletion">
    <span>Delete this message?</span>
    <button type="button" className="button" onClick={done}>Cancel</button>
    <button type="button" className="button" title="Delete it with everything it left behind" disabled={busy} onClick={() => { done(); askPurge({ kind: message.role === "assistant" ? "reply" : "message", ref: message.msg_id }); }}>Purge…</button>
    <button type="button" ref={confirm} className="button danger" disabled={busy} onClick={() => void remove()}>{busy ? "Deleting…" : "Delete"}</button>
  </div>;
}

function WakeDeleteConfirm({ message, done }: { message: Message; done: () => void }) {
  const [busy, setBusy] = useState(false);
  const here = useWorkspaceValue((live) => live.thread);
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => { confirm.current?.focus(); }, []);
  const remove = async () => {
    setBusy(true);
    try {
      const { threads, archived } = await workspace.actions.run("delete_wake", { ref: message.msg_id });
      const elsewhere = threads.filter((each) => each.thread !== here && each.deleted.length > 0).map((each) => `“${each.thread}”`);
      const deleted = elsewhere.length === 0 ? "Wake deleted" : `Wake deleted here and in ${elsewhere.join(" and ")}`;
      toasts.show(archived === undefined ? deleted : `${deleted}. It ran in “${archived}”, which is archived, so its part there stays in that thread's archive`);
      for (const each of threads) showWorkspaceNote(each.workspace);
    } catch (error) { toasts.show(errorText(error), "error"); done(); }
  };
  return <div className="confirm-bar" role="group" aria-label="Confirm deleting the wake">
    <span>Delete this wake? It goes from the thread it ran in and from the wakes thread: its opening, its working, its notes and what it sent there. Its lines in the wake log go too.</span>
    <button type="button" className="button" onClick={done}>Cancel</button>
    <button type="button" className="button" title="Delete it with everything it left behind" disabled={busy} onClick={() => { done(); askPurge({ kind: "wake", ref: message.msg_id }); }}>Purge…</button>
    <button type="button" ref={confirm} className="button danger" disabled={busy} onClick={() => void remove()}>{busy ? "Deleting…" : "Delete wake"}</button>
  </div>;
}

function AlternativesDialog({ message, scope, close }: { message: Message; scope: string; close: () => void }) {
  const attempts = replyMarks.attempts(message);
  const editing = replyMarks.editing();
  const [listing, setListing] = useState<AlternativeListing>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    workspace.actions.run("list_alternatives", { ref: message.msg_id }).then((result) => { if (alive) setListing(result); }).catch((failure: unknown) => { if (alive) setError(errorText(failure)); });
    return () => { alive = false; };
  }, [message.msg_id]);
  const choose = async (position: number) => {
    setBusy(true);
    try { showWorkspaceNote((await workspace.actions.run("alt", { ref: message.msg_id, position })).workspace); close(); }
    catch (failure) { setError(errorText(failure)); } finally { setBusy(false); }
  };
  return <Dialog title="Responses" close={close} wide>
    {error === "" ? null : <p className="form-error" role="alert">{error}</p>}
    {listing === undefined && error === "" ? <Spinner label="Loading responses" /> : null}
    <div className="alternatives" role="list" aria-label="Responses">
      {listing?.alternatives.map((item) => {
        const attempt = attempts?.find((candidate) => candidate.position === item.position);
        const open = editing !== null && editing.place === "dialog" && editing.ref === message.msg_id && editing.position === item.position ? editing : null;
        return <div key={item.index} role="listitem" className={`alternative ${item.active ? "on" : ""}`}>
          <button type="button" className="alternative-pick" aria-current={item.active} aria-label={`Response ${String(item.position)}${item.active ? ", shown" : ". Show it"}`} disabled={busy} onClick={() => void choose(item.position)}>
            <span className="alternative-head"><span>Response {item.position}</span>{item.active ? <span className="tag">shown</span> : null}{typeof item.failed === "string" ? <span className="tag">failed</span> : null}<time dateTime={item.timestamp}>{timeLabel(item.timestamp)}</time></span>
            <span className="alternative-text">{item.content}</span>
          </button>
          <div className="alternative-marks">
            <MarkToggles message={message} scope={scope} attempt={attempt} position={item.position} place="dialog" />
            <MarkChips message={message} attempt={attempt} position={item.position} place="dialog" />
          </div>
          {open === null ? null : <MarkEditor key={open.phrase ?? ""} message={message} scope={scope} editing={open} attempt={attempt} />}
        </div>;
      })}
    </div>
  </Dialog>;
}

function Swipe({ message, last, busy, scope }: { message: Message; last: boolean; busy: boolean; scope: string }) {
  const swipe = swipeState(message);
  const [listing, setListing] = useState(false);
  const [moving, setMoving] = useState(false);
  const move = (direction: "prev" | "next") => {
    setMoving(true);
    void swipeTo(message, direction, last).catch((error: unknown) => toasts.show(errorText(error), "error")).finally(() => setMoving(false));
  };
  if (!last && swipe.count <= 1) return null;
  return <div className="swipe" role="group" aria-label="Alternative responses">
    <IconButton icon="chevronLeft" label="Previous response" size={16} disabled={busy || moving || !swipe.canPrevious} onClick={() => move("prev")} />
    <button type="button" className="swipe-count" aria-live="polite" aria-label={`Response ${String(swipe.position)} / ${String(swipe.count)}. Show all responses`} title="Show all responses" disabled={swipe.count <= 1} onClick={() => setListing(true)}><span className="swipe-current">{swipe.position}</span> / {swipe.count}</button>
    <IconButton icon="chevronRight" label={swipe.atLast ? "Regenerate" : "Next response"} size={16} disabled={busy || moving || (swipe.atLast && !last)} onClick={() => move("next")} />
    {listing ? <AlternativesDialog message={message} scope={scope} close={() => { replyMarks.edit(null); setListing(false); }} /> : null}
  </div>;
}

const EVERY_PLACE: readonly NotePlace[] = ["before", "start", "instead", "end", "after"];

function Notes({ notes, places }: { notes: readonly MessageNote[]; places: readonly NotePlace[] }) {
  const shown = notes.filter((note) => places.includes(note.place));
  return shown.length === 0 ? null : <div className="message-notes" aria-label="Notes for the model">
    {shown.map((note, index) => <p key={index} className="message-note" data-place={note.place}>
      {note.place === "instead" ? <span className="message-note-label">Read in its place</span> : null}
      {note.text}
    </p>)}
  </div>;
}

function RespondedQuote({ responds }: { responds: NonNullable<Message["responds_to"]> }) {
  const open = () => { openMessage({ thread: responds.thread, msgId: responds.msg_id }); };
  return <button type="button" className="responded-quote" title={`Open “${responds.feed}”`} onClick={open}>
    <span className="responded-head"><Icon name="reply" size={12} />{`Responding to “${responds.feed}”`}{timeLabel(responds.at) === "" ? null : <time dateTime={responds.at}>{timeLabel(responds.at)}</time>}</span>
    <span className="responded-text">{excerptOf(responds.text)}</span>
  </button>;
}

function SystemNote({ text, carryOn, busy, notes }: { text: string; carryOn: boolean; busy: boolean; notes: readonly MessageNote[] }) {
  const resume = () => { void conversation.continueReply(streamReplies()).catch((error: unknown) => toasts.show(errorText(error), "error")); };
  return <div className="system-note">
    <Markdown text={text} />
    <Notes notes={notes} places={EVERY_PLACE} />
    {carryOn ? <button type="button" className="button" disabled={busy} onClick={resume}>Continue the reply</button> : null}
  </div>;
}

export const MessageRow = memo(function MessageRow({ message, character, avatar, last, lastUser = false, metadata, display, busy, mobile, openImage, readOnly = false }: {
  message: Message; character: string; avatar: CharacterAvatar | null | undefined; last: boolean; lastUser?: boolean; metadata: StreamMetadata | undefined;
  display: ViewValues; busy: boolean; mobile: boolean; openImage: OpenImage; readOnly?: boolean;
}) {
  const [mode, setMode] = useState<"view" | "edit" | "delete" | "respond">("view");
  const scope = useWorkspaceValue((live) => markScope(live.character, live.thread));
  const feed = useWorkspaceValue((live) => live.threads.find((thread) => thread.id === live.thread && thread.feed === true));
  const ranIn = useWorkspaceValue((live) => message.wake === undefined || message.wake.thread === live.thread ? undefined : live.threads.find((thread) => thread.id === message.wake?.thread && thread.feed === true));
  useReplyMarks();
  const body = useRef<HTMLDivElement>(null);
  const shown = message.role === "assistant" ? shownAttempt(replyMarks.attempts(message)) : undefined;
  const position = shown?.position ?? (message.alt_index ?? 0) + 1;
  usePhraseHighlights(message.msg_id, body, shown?.marks ?? []);
  useEffect(() => {
    if (!lastUser) return;
    const edit = () => setMode("edit");
    addEventListener("shore:edit-last", edit);
    return () => removeEventListener("shore:edit-last", edit);
  }, [lastUser]);
  const assistant = message.role === "assistant";
  const notes = display.notes === "on" ? message.notes ?? [] : [];
  const copy = () => { void copyText(message.content).then(() => toasts.show("Copied")).catch((error: unknown) => toasts.show(errorText(error), "error")); };
  const reply = () => { void conversation.regenerate({}, streamReplies()).catch((error: unknown) => toasts.show(errorText(error), "error")); };
  const answer = last && !assistant;
  const take = last && assistant;
  if (message.origin === "autonomous" && !assistant) {
    const opener = message.role === "user" ? OPENER.exec(message.content) ?? undefined : undefined;
    if (opener === undefined && truncatedLine(message.content) === message.content.trim()) return <div className="system-note"><Markdown text={message.content} /><Notes notes={notes} places={EVERY_PLACE} /></div>;
    const when = timeLabel(message.timestamp);
    const wake = opener?.[1] === undefined ? "Wake" : `Wake in ${opener[1]}`;
    const summary = opener === undefined ? truncatedLine(message.content) : when === "" ? wake : `${wake} · ${when}`;
    const asked = message.wake?.asked;
    return <details className="system-note wake-note" data-msg-id={message.msg_id}>
      <summary>{summary}</summary>
      {asked === undefined ? null : <p><button type="button" className="tag tag-link" title={`Open “${asked.thread}” where it was asked for`} onClick={() => openMessage({ thread: asked.thread, askedAt: asked.at })}>{`asked for in “${asked.thread}”`}</button></p>}
      <Markdown text={opener === undefined ? message.content : message.content.slice(opener[0].length).trim()} />
      <Notes notes={notes} places={EVERY_PLACE} />
      {opener === undefined || readOnly ? null : mode === "delete"
        ? <WakeDeleteConfirm message={message} done={() => setMode("view")} />
        : <button type="button" className="button" onClick={() => setMode("delete")}>Delete wake…</button>}
    </details>;
  }
  if (message.role === "system") return <SystemNote text={message.content} carryOn={last && !readOnly && message.content === INTERRUPTED_REPLY_NOTE} busy={busy} notes={notes} />;
  const respondable = feed !== undefined && assistant && message.content.trim() !== "";
  const respond: MenuItem[] = respondable ? [{ label: "Respond in…", icon: "reply", onSelect: () => setMode("respond") }] : [];
  const actions: MenuItem[] = readOnly ? [{ label: "Copy", icon: "copy", onSelect: copy }, ...respond] : [
    { label: "Copy", icon: "copy", onSelect: copy },
    { label: "Edit", icon: "edit", onSelect: () => setMode("edit") },
    ...(answer ? [{ label: "Generate reply", icon: "send" as const, onSelect: reply, disabled: busy }] : []),
    ...(take ? [{ label: "Another take…", icon: "shuffle" as const, onSelect: () => openConversationDialog("take"), disabled: busy }] : []),
    { label: "Delete", icon: "trash", onSelect: () => setMode("delete"), danger: true },
  ];
  const time = display.timestamps === "off" ? "" : timeLabel(message.timestamp);
  const meta = display.metadata === "on" ? [metadata === undefined ? message.model ?? "" : metadataLabel(metadata)].filter(Boolean).join(" · ") : "";
  return <article className={`message ${message.role} ${mode !== "view" ? "active" : ""} ${last ? "last" : ""}`} aria-label={`${assistant ? character : "You"}, ${timeLabel(message.timestamp)}`} data-role={message.role}
    data-msg-id={message.msg_id} data-alt-index={message.alt_index ?? 0} data-alt-count={message.alt_count ?? 1}>
    {mode === "view" && !mobile ? <div className="message-actions" role="toolbar" aria-label="Message actions">
      <IconButton icon="copy" label="Copy" onClick={copy} />
      {respondable ? <IconButton icon="reply" label="Respond in…" onClick={() => setMode("respond")} /> : null}
      {readOnly ? null : <>
        <IconButton icon="edit" label="Edit" onClick={() => setMode("edit")} />
        {answer ? <IconButton icon="send" label="Generate reply" disabled={busy} onClick={reply} /> : null}
        {take ? <IconButton icon="shuffle" label="Another take…" disabled={busy} onClick={() => openConversationDialog("take")} /> : null}
        <IconButton icon="trash" label="Delete" onClick={() => setMode("delete")} />
      </>}
    </div> : null}
    {assistant ? <Avatar name={character} avatar={avatar} size={mobile ? 32 : 36} /> : <UserAvatar size={mobile ? 32 : 36} />}
    <div className="message-main">
      <Notes notes={notes} places={["before"]} />
      <div className="message-meta">
        <span className="message-name">{assistant ? character : "You"}</span>
        {message.origin === "autonomous" ? ranIn === undefined ? <span className="tag" title="Written in a wake, without a message from you">wake</span>
          : <button type="button" className="tag tag-link" title={`Open the run in “${ranIn.label ?? ranIn.id}”`} onClick={() => openMessage({ thread: ranIn.id, wakeAt: message.wake?.at ?? "" })}>{`from a run of “${ranIn.label ?? ranIn.id}”`}</button> : null}
        {time === "" ? null : <time dateTime={message.timestamp}>{time}</time>}
        {mobile && mode === "view" ? <span className="message-menu"><Menu label="Message actions" items={actions} /></span> : null}
      </div>
      <Notes notes={notes} places={["start", "instead"]} />
      {message.responds_to === undefined ? null : <RespondedQuote responds={message.responds_to} />}
      {mode === "edit" ? <EditBox message={message} done={() => setMode("view")} /> : <div className="message-body" ref={body}><MessageBody message={message} display={display} openImage={openImage} embeds={assistant} /></div>}
      {message.failed !== undefined ? <p className="reply-failed" role="note">This reply failed partway through: {message.failed}</p> : null}
      <Notes notes={notes} places={["end", "after"]} />
      {meta === "" ? null : <div className="message-metadata">{meta}</div>}
      {assistant && mode === "view" ? <>
        <MarkChips message={message} attempt={shown} position={position} />
        <div className="reply-footer">
          <MarkToggles message={message} scope={scope} attempt={shown} position={position} />
          {readOnly ? null : <Swipe message={message} last={last} busy={busy} scope={scope} />}
        </div>
        <RowMarkEditor message={message} scope={scope} attempt={shown} position={position} />
      </> : null}
      {mode === "delete" ? <DeleteConfirm message={message} done={() => setMode("view")} /> : null}
      {mode === "respond" && feed !== undefined ? <RespondDialog message={message} feed={feed} character={character} close={() => setMode("view")} /> : null}
    </div>
  </article>;
});
