import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type UIEvent } from "react";
import { required } from "../../util/required.ts";
import type { SegmentSummary } from "../../protocol/operations.ts";
import type { Message } from "../../protocol/types.ts";
import { liveKey, liveTurn, type LiveTurn, type SegmentView, type WorkspaceSnapshot } from "../workspace.ts";
import { imageFilename, mediaSource } from "../media.ts";
import { Markdown } from "../markdown.tsx";
import { Avatar, UserAvatar } from "../ui/avatar.tsx";
import { Dialog, Spinner } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { AttachedFile, FullPicture, PictureNames } from "../pictures.tsx";
import { conversation, perform, replyMarks, useActiveRequests, useDisplay, useWorkspace, workspace } from "../app/state.ts";
import { isPicture, LocalPicture } from "./attachments.tsx";
import { markScope } from "./marks.tsx";
import type { Outgoing } from "./requests.ts";
import { navigate } from "../app/route.ts";
import { MessageRow, type OpenImage } from "./Message.tsx";
import { EndFollower } from "./end_follower.ts";
import { beingWritten, landed, regenReplaces, replyBlocks, replyKeys, savedPart, segmentDetail, segmentName, timeLabel, transcriptItems, visibleStreams } from "./transcript.ts";
import { AddHandover, HandoverCard } from "./handover.tsx";
import { NoReply } from "./no_reply.tsx";
import { runningIn } from "../sidebar/order.ts";
import { focusDone, focusedId, lookFurther, looks, pendingFocus, subscribeLooks } from "./focus.ts";

const OUTGOING = "outgoing";
const FIRST_ROWS = 24;
const FOCUS_MS = 2400;
const MORE_ROWS = 32;

export function Lightbox({ image, close }: { image: { source: string; caption: string }; close: () => void }) {
  return <Dialog title={image.caption} close={close} wide>
    <FullPicture source={image.source} caption={image.caption} />
    <div className="dialog-footer"><a className="button" href={image.source} download={imageFilename(image.caption, image.source)}>Download</a></div>
  </Dialog>;
}

function streamedImages(stream: LiveTurn, state: WorkspaceSnapshot): { source: string; caption: string }[] {
  return state.media.filter((image) => image.rid === stream.rid).flatMap((image) => {
    const source = mediaSource(image.previewData ?? image.data);
    return source === undefined ? [] : [{ source, caption: image.caption ?? image.path.split(/[\\/]/).at(-1) ?? "Image" }];
  });
}

function streamedMessage(stream: LiveTurn, saved: Message | undefined): Message {
  return { msg_id: stream.key, role: "assistant", content: "", images: [], content_blocks: replyBlocks(stream, saved), timestamp: "" };
}

function OutgoingMessage({ message, mobile }: { message: Outgoing; mobile: boolean }) {
  const percent = useSyncExternalStore(conversation.subscribe, () => message.percent);
  const display = useDisplay();
  const pictures = message.files.filter(isPicture);
  const files = message.files.filter((file) => !isPicture(file));
  const time = timeLabel(message.at);
  const uploading = message.files.length > 0;
  return <article className="message user" aria-label={`You, ${uploading ? "uploading" : time}`} aria-busy="true" data-role="user">
    <UserAvatar size={mobile ? 32 : 36} />
    <div className="message-main">
      <div className="message-meta"><span className="message-name">You</span>{uploading ? <span className="responding">{`uploading… ${String(percent)}%`}</span> : display.timestamps === "off" ? null : <time dateTime={message.at}>{time}</time>}</div>
      <div className="message-body">
        <Markdown text={message.text} className="prose" />
        {display.images === "off" ? <PictureNames pictures={pictures.map(({ filename }) => ({ caption: filename }))} /> : pictures.length === 0 ? null : <div className="images">{pictures.map((picture, index) => <span key={index} className="image-thumb"><LocalPicture picture={picture} /></span>)}</div>}
        {files.length === 0 ? null : <div className="attached-files">{files.map(({ filename }, index) => <AttachedFile key={index} image={{ name: filename, path: filename }} />)}</div>}
      </div>
    </div>
  </article>;
}

function EmptyConversation({ character, state }: { character: string; state: WorkspaceSnapshot }) {
  const info = state.characters.find((item) => item.name === character);
  return <div className="empty">
    <Avatar name={character} avatar={info?.avatar} size={56} />
    <p className="empty-title">{character}</p>
    <p className="empty-text">{state.previousSegment === null ? "No messages in this thread yet." : "No messages in the current context yet."}</p>
  </div>;
}

function SegmentLink({ lead, segment, ready }: { lead: string; segment: SegmentSummary | null; ready: boolean }) {
  const [opening, setOpening] = useState(false);
  return <div className="segment-link">
    <div className="segment-link-text">
      <span className="segment-link-name">{lead} {segment === null ? "current context" : segmentName(segment)}</span>
      {segment === null ? null : <span className="segment-link-detail">{segmentDetail(segment)}</span>}
    </div>
    {segment === null
      ? <button type="button" className="button" onClick={() => workspace.closeSegment()}>Back to current</button>
      : <button type="button" className="button ghost" disabled={!ready || opening} onClick={() => { setOpening(true); perform(async () => { try { await workspace.openSegment(segment.index); } finally { setOpening(false); } }); }}>{opening ? "Opening…" : "View"}</button>}
  </div>;
}

function ContextStart({ previous, handover, character, ready, readOnly }: { previous: SegmentSummary | null; handover: string | null; character: string; ready: boolean; readOnly: boolean }) {
  if (previous === null && handover === null) return null;
  return <div className="segment-edge">
    {previous === null ? null : <SegmentLink lead="Previous:" segment={previous} ready={ready} />}
    <div className="divider context" role="separator">Context starts here</div>
    {handover === null ? readOnly ? null : <AddHandover ready={ready} />
      : <HandoverCard title="Handover" detail={`Summary provided to ${character} in place of earlier compacted turns`} text={handover} {...(readOnly ? {} : { edit: { ready } })} />}
  </div>;
}

function SegmentBanner({ view, state }: { view: SegmentView; state: WorkspaceSnapshot }) {
  const fresh = (state.messages.at(-1)?.msg_id ?? null) !== view.seenLive || state.streams.some((stream) => !stream.final);
  return <div className="segment-banner" role="status">
    <Icon name="archive" size={16} />
    <div className="segment-banner-text">
      <span className="segment-banner-name">Viewing {segmentName(view.segment)}</span>
      <span className="segment-banner-detail">{segmentDetail(view.segment)}</span>
    </div>
    {fresh ? <span className="tag">new messages</span> : null}
    <button type="button" className="button" onClick={() => workspace.closeSegment()}>Back to current</button>
  </div>;
}

export function Transcript({ character, mobile, readOnly }: { character: string; mobile: boolean; readOnly: boolean }) {
  const state = useWorkspace();
  const display = useDisplay();
  const active = useActiveRequests();
  useSyncExternalStore(subscribeLooks, looks);
  const view = state.segmentView;
  const ready = state.status === "ready";
  const busy = conversation.activeIn({ character: state.character, thread: state.thread }) || state.streams.some((stream) => !stream.final);
  const scroller = useRef<HTMLDivElement>(null);
  const [end] = useState(() => new EndFollower());
  const [away, setAway] = useState(false);
  const [image, setImage] = useState<{ source: string; caption: string }>();
  const anchor = useRef<{ height: number; top: number; count: number; messages: readonly Message[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const live = view === null;
  const streams = live ? visibleStreams(state.streams, state.messages, active) : [];
  const scope = { character: state.character, thread: state.thread };
  const replaced = live ? regenReplaces(state.messages, streams, conversation.pendingRegens(scope).length > 0).join("\n") : "";
  const visibleMessages = view?.messages ?? state.messages;
  const shown = useMemo(() => {
    const hidden = new Set(replaced.split("\n"));
    return visibleMessages.filter((message) => !hidden.has(message.msg_id));
  }, [replaced, visibleMessages]);
  const savedParts = streams.map((stream) => savedPart(shown, stream));
  const streaming = savedParts.flatMap((message) => message === undefined ? [] : [message.msg_id]).join("\n");
  const sent = live ? conversation.outgoing(scope) : undefined;
  const outgoing = sent === undefined || landed(sent, state.messages) ? undefined : sent;
  const items = useMemo(() => {
    const merged = new Set(streaming.split("\n"));
    const saved = shown.filter((message) => !merged.has(message.msg_id));
    return transcriptItems(outgoing === undefined ? saved : [...saved, { msg_id: OUTGOING, role: "user", content: outgoing.text, images: [], content_blocks: [], timestamp: outgoing.at }], new Date());
  }, [shown, streaming, outgoing]);
  const [rowLimit, setRowLimit] = useState(FIRST_ROWS);
  useEffect(() => {
    if (items.length <= rowLimit) { setRowLimit(Infinity); return; }
    const timer = setTimeout(() => {
      const node = scroller.current;
      if (node !== null && !end.following && anchor.current === null) {
        anchor.current = { height: node.scrollHeight, top: node.scrollTop, count: Math.min(items.length, rowLimit), messages: visibleMessages };
      }
      startTransition(() => { setRowLimit((limit) => limit + MORE_ROWS); });
    }, 0);
    return () => clearTimeout(timer);
  }, [rowLimit, items.length, visibleMessages]);
  const rows = items.slice(-rowLimit);
  const markable = rows.flatMap((item) => item.kind === "message" && item.message.role === "assistant" ? [item.message] : []);
  useEffect(() => { if (state.opening === null) replyMarks.want(markScope(state.character, state.thread), markable); });
  const lastUser = live ? state.messages.findLast((message) => message.role === "user")?.msg_id : undefined;
  const waiting = live && streams.length === 0 ? conversation.awaitingStream(scope) : undefined;
  const asking = live && (sent !== undefined || conversation.activeIn(scope));
  const kept = useRef<ReadonlyMap<string, string>>(new Map());
  const watched = useRef<readonly LiveTurn[]>([]);
  if (live) {
    const ended = watched.current.filter((stream) => !state.streams.some((each) => each.key === stream.key));
    kept.current = replyKeys(kept.current, [...ended, ...state.streams], state.messages);
    watched.current = state.streams;
  }
  const replies = [...streams.map((stream, index) => ({ stream, saved: savedParts[index] })), ...(waiting === undefined ? [] : [{ stream: liveTurn(liveKey(waiting), waiting), saved: undefined }])];
  const quiet = live && !readOnly && !busy && replies.length === 0 && outgoing === undefined && state.opening === null && !runningIn(state.running, state.character).has(state.thread ?? "main");
  const newest = shown.at(-1);
  const failure = quiet ? conversation.failure(scope) : undefined;
  const unanswered = quiet && newest?.role === "user" && newest.origin !== "autonomous";
  const info = state.characters.find((item) => item.name === character);
  const openImage = useCallback<OpenImage>((source, caption) => setImage({ source, caption }), []);
  const loadEarlier = (segment: SegmentView) => {
    const node = scroller.current;
    if (node === null || loading || !ready) return;
    anchor.current = { height: node.scrollHeight, top: node.scrollTop, count: rows.length, messages: segment.messages };
    setLoading(true);
    perform(async () => { try { await workspace.loadEarlierInSegment(); } finally { setLoading(false); setTimeout(() => { anchor.current = null; }); } });
  };
  const keepAtEnd = () => {
    const node = scroller.current;
    if (node === null) return;
    end.keep(node);
    setAway(end.away(node));
  };
  useLayoutEffect(() => {
    const node = scroller.current;
    const saved = anchor.current;
    if (node !== null && saved !== null && (saved.messages !== visibleMessages || saved.count !== rows.length)) {
      node.scrollTop = saved.top + (node.scrollHeight - saved.height);
      end.noted(node);
      anchor.current = null;
    } else keepAtEnd();
  }, [visibleMessages, state.streams, state.media, rows.length, outgoing, failure, unanswered]);
  useLayoutEffect(() => {
    if (!asking) return;
    end.follow();
    keepAtEnd();
  }, [asking]);
  useEffect(() => {
    const watcher = new ResizeObserver(keepAtEnd);
    watcher.observe(required(scroller.current));
    return () => { watcher.disconnect(); };
  }, []);
  useEffect(() => {
    const target = state.opening === null ? pendingFocus(state.thread) : undefined;
    if (target === undefined) return;
    const id = focusedId(target, shown);
    if (id === undefined) lookFurther(target, view);
    const node = id === undefined ? null : scroller.current?.querySelector<HTMLElement>(`[data-msg-id=${JSON.stringify(id)}]`) ?? null;
    if (node === null) return;
    focusDone();
    end.release();
    setAway(true);
    node.scrollIntoView({ block: "center" });
    node.classList.add("focused");
    setTimeout(() => { node.classList.remove("focused"); }, FOCUS_MS);
  });
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const node = event.currentTarget;
    end.scrolled(node);
    setAway(end.away(node));
    if (node.scrollTop < 120 && view !== null && view.hasEarlier && rowLimit === Infinity) loadEarlier(view);
  };
  const clicked = ({ currentTarget: node }: MouseEvent<HTMLDivElement>) => {
    requestAnimationFrame(() => {
      end.opened(node);
      setAway(end.away(node));
    });
  };
  const jump = () => {
    const node = scroller.current;
    end.follow();
    setAway(false);
    if (node !== null) node.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
  };
  return <div className="transcript-wrap" data-opening={state.opening !== null} aria-busy={state.opening !== null}>
    {view === null ? null : <SegmentBanner view={view} state={state} />}
    <div className="transcript" ref={scroller} onScroll={onScroll} onClickCapture={clicked} tabIndex={-1} role="log" aria-label={view === null ? `Thread with ${character}` : `${segmentName(view.segment)} with ${character}`} aria-live="off">
      <div className="transcript-column" onLoadCapture={keepAtEnd}>
        {view === null ? <ContextStart previous={state.previousSegment} handover={state.handover} character={character} ready={ready} readOnly={readOnly} />
          : view.hasEarlier ? <div className="load-earlier">{loading ? <Spinner label="Loading earlier messages" /> : <button type="button" className="button ghost" onClick={() => loadEarlier(view)}>Load earlier messages</button>}</div>
            : view.previous === null ? <div className="divider" role="separator">Start of thread</div> : <SegmentLink lead="Previous:" segment={view.previous} ready={ready} />}
        {view === null || view.hasEarlier || view.handover === null ? null : <HandoverCard title="Handover" detail="Handover at the start of this segment" text={view.handover} />}
        {view === null && state.messages.length === 0 && streams.length === 0 && waiting === undefined && outgoing === undefined ? ready ? <EmptyConversation character={character} state={state} /> : <div className="empty"><Spinner label="Loading conversation" /></div> : null}
        {[
          ...rows.map((item) => {
            switch (item.kind) {
              case "day": return <div key={item.key} className="divider" role="separator">{item.label}</div>;
              case "message": return outgoing !== undefined && item.key === OUTGOING ? <OutgoingMessage key={item.key} message={outgoing} mobile={mobile} /> : <MessageRow key={kept.current.get(item.key) ?? item.key} message={item.message} character={character} avatar={info?.avatar} last={live && item.last && replies.length === 0} lastUser={item.message.msg_id === lastUser}
                metadata={state.metadata[item.message.msg_id]} display={display} busy={busy} mobile={mobile} openImage={openImage} readOnly={!live || readOnly} />;
            }
          }),
          ...replies.map(({ stream, saved }) => <MessageRow key={stream.key} message={streamedMessage(stream, saved)} character={character} avatar={info?.avatar} last={false} metadata={undefined} display={display} busy={busy} mobile={mobile} openImage={openImage} readOnly={readOnly}
            live={{ writing: beingWritten(stream), finishing: stream.final, partial: stream.previewLimited === true, images: streamedImages(stream, state) }} />),
        ]}
        {failure === undefined && !unanswered ? null : <NoReply key={failure} state={state} failure={failure} />}
        {view === null || view.segment.handover === null ? null : <HandoverCard title="Handover" detail="Handover generated when this segment was compacted" text={view.segment.handover} />}
        {view === null ? null : <SegmentLink lead="Next:" segment={view.next} ready={ready} />}
        {state.uncertain.filter((item) => item.phase !== "checking").map((item) => <div key={item.rid} className="notice-card" role="alert">
          <Icon name="alert" size={16} /><span>{item.phase === "lost" ? "Connection dropped while a request was in flight, and Shore could not confirm whether it finished." : "Connection dropped while a request was in flight. Shore is still processing it."}</span>
          <div className="notice-actions">
            <button type="button" className="button" onClick={() => navigate({ view: "settings", page: "diagnostics" })}>Details</button>
            <button type="button" className="button ghost" onClick={() => workspace.acknowledge(item.rid)}>Dismiss</button>
          </div>
        </div>)}
      </div>
    </div>
    {away ? <button type="button" className="jump" onClick={jump}><Icon name="chevronDown" size={16} />Latest</button> : null}
    {image === undefined ? null : <Lightbox image={image} close={() => setImage(undefined)} />}
  </div>;
}
