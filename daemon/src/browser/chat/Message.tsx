import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { AlternativeListing, MessageCopy, ThreadWakeView } from "../../protocol/operations.ts";
import type { CharacterAvatar, Message, MessageNote, NotePlace, StreamMetadata, UnfinishedCall } from "../../protocol/types.ts";
import type { ViewValues } from "../preferences.ts";
import { copyText } from "../clipboard.ts";
import { pictureSource } from "../media.ts";
import { metadataLabel } from "../metadata.ts";
import { CopyCode, Markdown } from "../markdown.tsx";
import { AttachedFile, pictureCaption, PictureNames, Pictures, SentPicture, unplacedPictures } from "../pictures.tsx";
import { Avatar, UserAvatar } from "../ui/avatar.tsx";
import { Dialog, IconButton, Menu, Spinner, type MenuItem } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { toasts } from "../ui/toast.tsx";
import { firstLine } from "../ui/words.ts";
import { conversation, errorText, perform, replyMarks, streamReplies, useWorkspaceValue, workspace } from "../app/state.ts";
import { openConversationDialog } from "../app/intents.ts";
import { currentBindings, keyLabel, messageKey, type MessageAction } from "../app/shortcuts.ts";
import { useReturnedFocus } from "../ui/hooks.ts";
import { openMessage } from "./focus.ts";
import { markScope, MarkChips, MarkEditor, MarkToggles, RowMarkEditor, toggleMark, usePhraseHighlights, useReplyMarks } from "./marks.tsx";
import { requestQuote } from "./QuoteButton.tsx";
import { shownAttempt } from "./reply_marks.ts";
import { editsIn, messageText } from "./text_editor.ts";
import { INTERRUPTED_REPLY_NOTE } from "../../engine/interrupted_note.ts";
import { isVideoFile } from "../../engine/embeds.ts";
import { EndFollower } from "./end_follower.ts";
import { activityHeadline, blockViews, bodyItems, chatLogMessageId, cutOffText, formatToolInput, isChatLogTool, messageCopyLabel, swipeState, timeLabel, toolSummary, type BlockView, type StepView } from "./transcript.ts";
import { showWorkspaceNote, swipe as swipeTo } from "./actions.ts";
import { askPurge } from "./purge.tsx";
import { everyWords } from "../pages/ActivityPage.tsx";
import { onTrigger } from "../pages/wakes.ts";
import { threadLabel } from "../sidebar/order.ts";

const OPENER = /^\[(?:wake|heartbeat)(?: in "([^"\n]+)")?\]/;

export function openingText(content: string): string {
  const opener = OPENER.exec(content);
  return opener === null ? content : content.slice(opener[0].length).trim();
}

export type OpenImage = (source: string, caption: string) => void;

function ReasoningChip({ text, redacted, live }: { text: string; redacted: boolean; live: boolean }) {
  const [chosen, setOpen] = useState<boolean>();
  const open = chosen ?? live;
  if (redacted) return <div className="chip static"><span>Reasoning hidden by provider</span></div>;
  return <div className="reasoning">
    <button type="button" className="chip" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Icon name={open ? "chevronDown" : "chevronRight"} size={14} /><span>{live ? "Thinking…" : "Reasoning"}</span>
    </button>
    {open ? <div className="reasoning-text"><Markdown text={text} live={live} /></div> : null}
  </div>;
}

function WrittenInput({ text }: { text: string }) {
  const box = useRef<HTMLPreElement>(null);
  const end = useRef(new EndFollower());
  useLayoutEffect(() => { if (box.current !== null) end.current.keep(box.current); }, [text]);
  return <pre ref={box} className="mono" onScroll={(event) => end.current.scrolled(event.currentTarget)}>{text}</pre>;
}

function CutOffCall({ call }: { call: UnfinishedCall }) {
  const [open, setOpen] = useState(true);
  const summary = toolSummary(call.input);
  const input = formatToolInput(call.input);
  return <div className={`tool cut-off ${open ? "open" : ""}`}>
    <button type="button" className="tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Icon name="terminal" size={14} />
      <span className="tool-name">{call.name}</span>
      {summary === "" ? null : <span className="tool-summary mono">{summary}</span>}
      <span className="tool-status error"><Icon name="alert" size={14} />Cut off before it ran</span>
      <Icon name={open ? "chevronUp" : "chevronDown"} size={14} />
    </button>
    {open && input !== "" ? <div className="tool-body">
      <div className="tool-label with-copy"><span>Input</span><CopyCode code={cutOffText(call.input)} /></div>
      <WrittenInput text={input} />
    </div> : null}
  </div>;
}

function ToolChip({ view, openImage, showImages }: { view: Extract<BlockView, { kind: "tool" }>; openImage: OpenImage; showImages: boolean }) {
  const [chosen, setOpen] = useState<boolean>();
  const writing = view.writing === true;
  const open = chosen ?? writing;
  const summary = toolSummary(view.input);
  const running = view.output === null;
  const input = formatToolInput(view.input);
  return <div className={`tool ${open ? "open" : ""}`}>
    <button type="button" className="tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Icon name="terminal" size={14} />
      <span className="tool-name">{view.name}</span>
      {summary === "" ? null : <span className="tool-summary mono">{summary}</span>}
      {running ? <span className="spinner" aria-label={writing ? "Writing" : "Running"} /> : view.error ? <span className="tool-status error"><Icon name="alert" size={14} /><span className="sr-only">Failed</span></span> : <span className="tool-status ok"><Icon name="check" size={14} /><span className="sr-only">Done</span></span>}
      <Icon name={open ? "chevronUp" : "chevronDown"} size={14} />
    </button>
    {open ? <div className="tool-body">
      {input === "" ? null : <><div className="tool-label">Input</div>{writing ? <WrittenInput text={input} /> : <pre className="mono">{input}</pre>}</>}
      {view.output === null ? <div className="tool-label">{writing ? "Writing…" : "Running…"}</div> : <><div className="tool-label">{view.error ? "Error" : "Output"}</div>{!view.error && view.output !== "" && isChatLogTool(view.name) ? <ChatLogOutput output={view.output} /> : <pre className="mono">{view.output === "" ? "(no output)" : view.output}</pre>}</>}
      <Images images={view.images.map((source, index) => ({ source, caption: `${view.name} image ${String(index + 1)}` }))} open={openImage} shown={showImages} />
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

function Images({ images, open, shown }: { images: readonly { source: string; caption: string }[]; open: OpenImage; shown: boolean }) {
  if (!shown) return <PictureNames pictures={images} />;
  return images.length === 0 ? null : <div className="images">{images.map(({ source, caption }, index) => <button key={index} type="button" className="image-thumb" onClick={() => open(source, caption)} aria-label={`Open ${caption}`}><img src={source} alt={caption} loading="lazy" /></button>)}</div>;
}

function Step({ step, live, openImage, showImages }: { step: StepView; live: boolean; openImage: OpenImage; showImages: boolean }) {
  return step.kind === "thinking" ? <ReasoningChip text={step.text} redacted={step.redacted} live={live} /> : <ToolChip view={step} openImage={openImage} showImages={showImages} />;
}

function Activity({ steps, live, openImage, showImages, expanded }: { steps: StepView[]; live: boolean; openImage: OpenImage; showImages: boolean; expanded: boolean }) {
  const [chosen, setOpen] = useState<boolean>();
  const open = chosen ?? (expanded || live);
  const { label, detail } = activityHeadline(steps, live);
  const failed = steps.filter((step) => step.kind === "tool" && step.error).length;
  return <div className={`activity${steps.length === 1 ? " single" : ""} ${open ? "open" : ""}`}>
    {steps.length > 1 ? <button type="button" className="activity-head" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
      <span className="activity-label">{label}</span>
      {detail === "" ? null : <span className="activity-detail mono">{detail}</span>}
      {failed === 0 ? null : <span className="tool-status error"><Icon name="alert" size={14} />{failed} failed</span>}
      {live ? <span className="spinner" aria-label="Working" /> : null}
    </button> : null}
    {steps.length === 1 || open ? <div className={steps.length === 1 ? undefined : "activity-steps"}>{steps.map((step, index) => <Step key={step.key} step={step} live={live && index === steps.length - 1} openImage={openImage} showImages={showImages} />)}</div> : null}
  </div>;
}

export function MessageBody({ message, display, openImage, live = false, writing, expanded = false, embeds = false }: { message: Pick<Message, "content" | "content_blocks" | "images">; display: ViewValues; openImage: OpenImage; live?: boolean; writing?: string | undefined; expanded?: boolean; embeds?: boolean }) {
  const views = message.content_blocks.length === 0 ? [{ kind: "text" as const, key: "content", text: message.content }] : blockViews(message.content_blocks, writing);
  const shown = views.filter((view) => view.kind === "thinking" ? display.thinking !== "off" : view.kind !== "tool" || display.tools !== "off");
  const showImages = display.images !== "off";
  const items = bodyItems(shown);
  const sent = useMemo(() => embeds ? message.images.filter((image) => typeof image.embed === "string") : [], [embeds, message.images]);
  const images = message.images.flatMap((image) => {
    const source = image.file === true || (typeof image.embed === "string" && embeds) ? undefined : pictureSource(image);
    return source === undefined ? [] : [{ source, caption: pictureCaption(image) }];
  });
  const files = message.images.filter((image) => image.file === true);
  const unplaced = unplacedPictures(sent, views.flatMap((view) => view.kind === "text" ? [view.text] : []));
  const pictures = useMemo(() => ({ images: sent, open: openImage, live, shown: showImages }), [sent, openImage, live, showImages]);
  const body = <>
    {items.map((item, index): ReactNode => {
      const latest = live && index === items.length - 1;
      switch (item.kind) {
        case "text": return <Markdown key={item.key} text={item.text} live={latest} className={latest ? "prose streaming-text" : "prose"} />;
        case "image": return <Images key={item.key} images={[{ source: item.source, caption: "Image" }]} open={openImage} shown={showImages} />;
        case "activity": return <Activity key={item.key} steps={item.steps} live={latest} openImage={openImage} showImages={showImages} expanded={expanded} />;
      }
    })}
    <Images images={images} open={openImage} shown={showImages} />
    {files.length === 0 ? null : <div className="attached-files">{files.map((image, index) => <AttachedFile key={index} image={image} />)}</div>}
    {showImages ? unplaced.map((image) => <SentPicture key={image.embed ?? image.path} image={image} open={openImage} />) : <PictureNames pictures={unplaced.map((image) => ({ caption: image.name ?? pictureCaption(image), video: isVideoFile(image.path) }))} />}
  </>;
  return embeds ? <Pictures.Provider value={pictures}>{body}</Pictures.Provider> : body;
}

function EditBox({ message, answered, busy: replying, done }: { message: Message; answered: boolean; busy: boolean; done: () => void }) {
  const [text, setText] = useState(message.content);
  const [original, setOriginal] = useState(message.content);
  const [busy, setBusy] = useState(false);
  const typed = useRef(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useReturnedFocus();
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
  useEffect(() => box.current === null ? undefined : editsIn(box.current, messageText(message.msg_id), () => area.current?.value ?? "", (words) => { typed.current = true; setText(words); }), [message.msg_id]);
  useEffect(() => { const node = area.current; if (node !== null) { node.style.height = "auto"; node.style.height = `${String(Math.min(node.scrollHeight + 2, 480))}px`; node.parentElement?.scrollIntoView({ block: "nearest" }); } }, [text]);
  const save = async (regenerate = false) => {
    setBusy(true);
    try {
      if (text !== original) await workspace.actions.run("edit", { ref: message.msg_id, content: text });
      done();
      if (regenerate) await conversation.regenerate({}, streamReplies());
    }
    catch (error) { toasts.show(errorText(error), "error"); }
    finally { setBusy(false); }
  };
  return <div ref={box} className="edit-box">
    <textarea ref={area} aria-label="Edit message" value={text} disabled={busy} onChange={(event) => { typed.current = true; setText(event.target.value); }} onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); done(); }
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void save(); }
    }} />
    <div className="edit-actions">
      <span className="edit-hint">Esc to cancel · {keyLabel("Mod")}+Enter to save</span>
      <button type="button" className="button" onClick={done}>Cancel</button>
      {answered ? <button type="button" className="button" disabled={busy || replying || text.trim() === ""} onClick={() => void save(true)}>Save and regenerate</button> : null}
      <button type="button" className="button primary" disabled={busy || text.trim() === ""} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</button>
    </div>
  </div>;
}

function DeleteConfirm({ message, done }: { message: Message; done: () => void }) {
  const [busy, setBusy] = useState(false);
  const confirm = useRef<HTMLButtonElement>(null);
  useReturnedFocus();
  useEffect(() => { confirm.current?.focus(); }, []);
  const remove = async () => {
    setBusy(true);
    try { showWorkspaceNote((await workspace.actions.run("delete", { refs: message.msg_id })).workspace); }
    catch (error) { toasts.show(errorText(error), "error"); done(); }
  };
  return <div className="confirm-bar" role="group" aria-label="Confirm deletion" onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); done(); } }}>
    <span>Delete this message?</span>
    <button type="button" className="button" onClick={done}>Cancel</button>
    <button type="button" className="button" title="Permanently delete this message and all associated data" disabled={busy} onClick={() => { done(); askPurge({ kind: message.role === "assistant" ? "reply" : "message", ref: message.msg_id }); }}>Purge…</button>
    <button type="button" ref={confirm} className="button danger" disabled={busy} onClick={() => void remove()}>{busy ? "Deleting…" : "Delete"}</button>
  </div>;
}


function AlternativesDialog({ message, scope, busy: replying, close }: { message: Message; scope: string; busy: boolean; close: () => void }) {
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
          <button type="button" className="alternative-pick" aria-current={item.active} aria-label={`Response ${String(item.position)}${item.active ? ", active" : ". Select"}`} disabled={busy || replying} onClick={() => void choose(item.position)}>
            <span className="alternative-head"><span>Response {item.position}</span>{item.active ? <span className="tag">active</span> : null}{typeof item.failed === "string" ? <span className="tag">failed</span> : null}<time dateTime={item.timestamp}>{timeLabel(item.timestamp)}</time></span>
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

function Swipe({ message, busy, scope }: { message: Message; busy: boolean; scope: string }) {
  const swipe = swipeState(message);
  const [listing, setListing] = useState(false);
  const [moving, setMoving] = useState(false);
  const move = (direction: "prev" | "next") => {
    setMoving(true);
    void swipeTo(message, direction).catch((error: unknown) => toasts.show(errorText(error), "error")).finally(() => setMoving(false));
  };
  if (swipe.count <= 1) return null;
  return <div className="swipe" role="group" aria-label="Alternative responses">
    <IconButton icon="chevronLeft" label="Previous response" size={16} disabled={busy || moving || !swipe.canPrevious} onClick={() => move("prev")} />
    <button type="button" className="swipe-count" aria-live="polite" aria-label={`Response ${String(swipe.position)} / ${String(swipe.count)}. Show all responses`} title="Show all responses" onClick={() => setListing(true)}><span className="swipe-current">{swipe.position}</span> / {swipe.count}</button>
    <IconButton icon="chevronRight" label="Next response" size={16} disabled={busy || moving || swipe.atLast} onClick={() => move("next")} />
    {listing ? <AlternativesDialog message={message} scope={scope} busy={busy} close={() => { replyMarks.edit(null); setListing(false); }} /> : null}
  </div>;
}

const EVERY_PLACE: readonly NotePlace[] = ["before", "start", "instead", "end", "after"];

function Notes({ notes, places }: { notes: readonly MessageNote[]; places: readonly NotePlace[] }) {
  const shown = notes.filter((note) => places.includes(note.place));
  return shown.length === 0 ? null : <div className="message-notes" aria-label="Model notes">
    {shown.map((note, index) => <p key={index} className="message-note" data-place={note.place}>
      {note.place === "instead" ? <span className="message-note-label">Sent to model instead</span> : null}
      {note.text}
    </p>)}
  </div>;
}


function SystemNote({ text, carryOn, busy, notes }: { text: string; carryOn: boolean; busy: boolean; notes: readonly MessageNote[] }) {
  const resume = () => { void conversation.continueReply(streamReplies()).catch((error: unknown) => toasts.show(errorText(error), "error")); };
  return <div className="system-note">
    <Markdown text={text} />
    <Notes notes={notes} places={EVERY_PLACE} />
    {carryOn ? <button type="button" className="button" disabled={busy} onClick={resume}>Continue response</button> : null}
  </div>;
}

const wakeDay = new Intl.DateTimeFormat(undefined, { weekday: "long", hour: "numeric", minute: "2-digit" });
const setDay = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long" });

function WakeCard({ wake, character, text }: { wake: ThreadWakeView; character: string; text: string }) {
  const from = useWorkspaceValue((live) => wake.from === undefined ? undefined : live.threads.find((thread) => thread.id === wake.from));
  const trigger = useWorkspaceValue((live) => live.reminders.some((reminder) => reminder.id === wake.reminder && onTrigger(reminder)));
  const every = trigger ? "on trigger" : everyWords(wake.every);
  const set = wake.set;
  return <details className="wake-card">
    <summary>
      <Icon name={trigger ? "trigger" : "reminder"} size={18} />
      <span className="wake-card-text">
        <span className="wake-card-head"><b>{`${character}’s reminder`}</b>{` · ${wakeDay.format(Date.parse(wake.at))}`}{every === undefined ? "" : ` · ${every}`}{set === undefined ? null : <>{` · set ${setDay.format(Date.parse(set))}`}{wake.from === undefined ? null : <>{" in "}{from === undefined ? wake.from : <button type="button" className="link-button" onClick={(event) => { event.preventDefault(); openMessage({ thread: from.id, askedAt: set }); }}>{threadLabel(from)}</button>}</>}</>}</span>
        <span className="wake-card-note">“{wake.note}”</span>
      </span>
    </summary>
    <div className="wake-card-body"><Markdown text={text} /></div>
  </details>;
}

export interface LiveReplyView { writing: string | undefined; finishing: boolean; partial: boolean; images: readonly { source: string; caption: string }[] }

export const MessageRow = memo(function MessageRow({ message, character, avatar, last, lastUser = false, metadata, display, busy, mobile, openImage, readOnly = false, live }: {
  message: Message; character: string; avatar: CharacterAvatar | null | undefined; last: boolean; lastUser?: boolean; metadata: StreamMetadata | undefined;
  display: ViewValues; busy: boolean; mobile: boolean; openImage: OpenImage; readOnly?: boolean; live?: LiveReplyView;
}) {
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const scope = useWorkspaceValue((state) => markScope(state.character, state.thread));
  const woken = useWorkspaceValue((state) => state.threads.find((thread) => thread.id === state.thread)?.wake);
  useReplyMarks();
  const body = useRef<HTMLDivElement>(null);
  const shown = shownAttempt(replyMarks.attempts(message));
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
  const say = (work: Promise<unknown>) => { void work.catch((error: unknown) => toasts.show(errorText(error), "error")); };
  const act = (action: MessageAction) => {
    switch (action) {
      case "copy-message": copy(); break;
      case "quote-message": if (!readOnly) requestQuote(message.content); break;
      case "edit-message": if (!readOnly) setMode("edit"); break;
      case "delete-message": if (!readOnly) setMode("delete"); break;
      case "like-message": case "dislike-message": if (assistant) say(toggleMark(scope, message, shown, position, action === "like-message" ? "like" : "dislike")); break;
      case "message-previous-response": case "message-next-response": if (assistant && !readOnly && !busy) say(swipeTo(message, action === "message-next-response" ? "next" : "prev")); break;
      case "message-steps": body.current?.querySelector<HTMLElement>("button[aria-expanded]")?.click(); break;
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const action = event.target === event.currentTarget && mode === "view" ? messageKey(event, currentBindings()) : undefined;
    if (action === undefined || action === "previous-message" || action === "next-message") return;
    event.preventDefault();
    act(action);
  };
  const take = last && assistant;
  if (message.origin === "autonomous" && message.role === "user" && woken !== undefined) return <WakeCard wake={woken} character={character} text={message.content} />;
  if (message.origin === "autonomous" && !assistant) {
    const opener = message.role === "user" ? OPENER.exec(message.content) ?? undefined : undefined;
    if (opener === undefined && firstLine(message.content, 80) === message.content.trim()) return <div className="system-note"><Markdown text={message.content} /><Notes notes={notes} places={EVERY_PLACE} /></div>;
    const when = timeLabel(message.timestamp);
    const wake = opener?.[1] === undefined ? "Wake" : `Wake in ${opener[1]}`;
    const summary = opener === undefined ? firstLine(message.content, 80) : when === "" ? wake : `${wake} · ${when}`;
    const asked = message.wake?.asked;
    return <details className="system-note wake-note" data-msg-id={message.msg_id}>
      <summary>{summary}</summary>
      {asked === undefined ? null : <p><button type="button" className="tag tag-link" title={`Open source thread “${asked.thread}”`} onClick={() => openMessage({ thread: asked.thread, askedAt: asked.at })}>{`requested in “${asked.thread}”`}</button></p>}
      <Markdown text={opener === undefined ? message.content : message.content.slice(opener[0].length).trim()} />
      <Notes notes={notes} places={EVERY_PLACE} />
    </details>;
  }
  if (message.role === "system") return <SystemNote text={message.content} carryOn={last && !readOnly && message.content === INTERRUPTED_REPLY_NOTE} busy={busy} notes={notes} />;
  const actions: MenuItem[] = readOnly ? [{ label: "Copy", icon: "copy", onSelect: copy }] : [
    { label: "Copy", icon: "copy", onSelect: copy },
    { label: "Edit", icon: "edit", onSelect: () => setMode("edit") },
    ...(take ? [
      { label: "Regenerate", icon: "regenerate" as const, onSelect: reply, disabled: busy },
      { label: "Another take…", icon: "shuffle" as const, onSelect: () => openConversationDialog("take"), disabled: busy },
    ] : []),
    { label: "Delete", icon: "trash", onSelect: () => setMode("delete"), danger: true },
  ];
  const time = display.timestamps === "off" ? "" : timeLabel(message.timestamp);
  const meta = display.metadata === "on" ? [metadata === undefined ? message.model ?? "" : metadataLabel(metadata)].filter(Boolean).join(" · ") : "";
  const saved = live === undefined ? { "data-msg-id": message.msg_id, "data-alt-index": message.alt_index ?? 0, "data-alt-count": message.alt_count ?? 1, onKeyDown } : { "aria-busy": true };
  return <article className={`message ${message.role}${live === undefined ? "" : " streaming"} ${mode !== "view" ? "active" : ""} ${last ? "last" : ""}`} aria-label={`${assistant ? character : "You"}, ${live === undefined ? timeLabel(message.timestamp) : "responding"}`} data-role={message.role} {...saved}>
    {mode === "view" && !mobile && live === undefined ? <div className="message-actions" role="toolbar" aria-label="Message actions">
      <IconButton icon="copy" label="Copy" onClick={copy} />
      {readOnly ? null : <>
        <IconButton icon="edit" label="Edit" onClick={() => setMode("edit")} />
        {take ? <IconButton icon="regenerate" label="Regenerate" keys={currentBindings().regenerate[0]} disabled={busy} onClick={reply} /> : null}
        {take ? <IconButton icon="shuffle" label="Another take…" keys={currentBindings().take[0]} disabled={busy} onClick={() => openConversationDialog("take")} /> : null}
        <IconButton icon="trash" label="Delete" onClick={() => setMode("delete")} />
      </>}
    </div> : null}
    {assistant ? <Avatar name={character} avatar={avatar} size={mobile ? 32 : 36} /> : <UserAvatar size={mobile ? 32 : 36} />}
    <div className="message-main">
      <Notes notes={notes} places={["before"]} />
      <div className="message-meta">
        <span className="message-name">{assistant ? character : "You"}</span>
        {message.origin === "autonomous" ? <span className="tag" title="Generated autonomously during a wake">wake</span> : null}
        {live !== undefined ? <span className="responding">{live.finishing ? "finishing…" : "responding…"}</span> : time === "" ? null : <time dateTime={message.timestamp}>{time}</time>}
        {mobile && mode === "view" && live === undefined ? <span className="message-menu"><Menu label="Message actions" items={actions} /></span> : null}
      </div>
      <Notes notes={notes} places={["start", "instead"]} />
      {mode === "edit" ? <EditBox message={message} answered={lastUser && !last} busy={busy} done={() => setMode("view")} /> : <div className="message-body" ref={body}>
        {live !== undefined && message.content_blocks.length === 0 ? <div className="typing" aria-label="Waiting for the response"><span /><span /><span /></div> : <MessageBody message={message} display={display} openImage={openImage} live={live?.finishing === false} writing={live?.writing} embeds={assistant} />}
        {live === undefined ? null : <Images images={live.images} open={openImage} shown={display.images !== "off"} />}
        {live?.partial === true ? <p className="notice-inline">Showing only the most recent portion of a long response.</p> : null}
      </div>}
      {display.tools === "off" ? null : message.cut_off?.map((call, index) => <CutOffCall key={index} call={call} />)}
      {message.failed !== undefined ? <p className="reply-failed" role="note">Response failed partway through: {message.failed}</p> : null}
      <Notes notes={notes} places={["end", "after"]} />
      {meta === "" ? null : <div className="message-metadata">{meta}</div>}
      {assistant && mode === "view" ? <>
        {live === undefined ? <MarkChips message={message} attempt={shown} position={position} /> : null}
        <div className="reply-footer">
          {live === undefined ? <MarkToggles message={message} scope={scope} attempt={shown} position={position} /> : null}
          {readOnly ? null : <Swipe message={message} busy={busy} scope={scope} />}
        </div>
        {live === undefined ? <RowMarkEditor message={message} scope={scope} attempt={shown} position={position} /> : null}
      </> : null}
      {mode === "delete" ? <DeleteConfirm message={message} done={() => setMode("view")} /> : null}
    </div>
  </article>;
});
