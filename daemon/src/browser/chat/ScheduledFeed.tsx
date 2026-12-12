import { useCallback, useEffect, useRef, useState } from "react";
import type { FeedRunShown, RunningWakeShown, ThreadView } from "../../protocol/operations.ts";
import type { Message } from "../../protocol/types.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { ConnectionBanner, HaltBanner } from "../app/banner.tsx";
import { errorText, perform, useDisplay, workspace } from "../app/state.ts";
import { Markdown } from "../markdown.tsx";
import { threadLabel } from "../sidebar/Sidebar.tsx";
import { Avatar } from "../ui/avatar.tsx";
import { IconButton, Spinner } from "../ui/controls.tsx";
import { useWindowFocused } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";
import { useWakes } from "../wakes/store.ts";
import { markRead } from "./actions.ts";
import { openMessage } from "./focus.ts";
import { MessageBody, openingText, type OpenImage } from "./Message.tsx";
import { RespondDialog } from "./respond.tsx";
import { timeLabel, workingSummary } from "./transcript.ts";
import { Lightbox } from "./Transcript.tsx";

export const FEED_RUNS = 20;
const MOST_RUNS = 100;

function feedsOf(threads: readonly ThreadView[]): ThreadView[] {
  return threads.filter((thread) => thread.feed === true && thread.archived === undefined);
}

function Sent({ message, feed, character, openImage }: { message: Message; feed: ThreadView | undefined; character: string; openImage: OpenImage }) {
  const display = useDisplay();
  const [responding, setResponding] = useState(false);
  return <div className="feed-sent" data-msg-id={message.msg_id}>
    <div className="message-body"><MessageBody message={message} display={display} openImage={openImage} embeds /></div>
    {feed === undefined || message.content.trim() === "" ? null : <div className="feed-sent-actions">
      <button type="button" className="button" onClick={() => setResponding(true)}><Icon name="reply" size={12} />Respond in…</button>
    </div>}
    {responding && feed !== undefined ? <RespondDialog message={message} feed={feed} character={character} close={() => setResponding(false)} /> : null}
  </div>;
}

function Run({ run, feed, running, character, ready, openImage, stopped }: {
  run: FeedRunShown; feed: ThreadView | undefined; running: RunningWakeShown | undefined; character: string; ready: boolean; openImage: OpenImage; stopped: () => Promise<void>;
}) {
  const display = useDisplay();
  const name = feed === undefined ? run.thread : threadLabel(feed);
  const stop = () => { perform(async () => { await workspace.actions.run("wake_stop", {}); await stopped(); }); };
  return <article className={`feed-run ${run.unread ? "unread" : ""}`} aria-label={`${name}, ${timeLabel(run.at)}`} data-thread={run.thread}>
    <header className="feed-run-head">
      <button type="button" className="feed-run-name" title={`Open this run in “${name}”`} onClick={() => openMessage({ thread: run.thread, wakeAt: run.at })}>{name}</button>
      <time dateTime={run.at}>{timeLabel(run.at)}</time>
      {run.unread ? <span className="tag feed-new">new</span> : null}
      {running === undefined ? null : <>
        <span className="spinner" aria-hidden="true" /><span className="feed-running">running</span>
        <button type="button" className="button danger-outline" disabled={!ready || running.stopping} onClick={stop}><Icon name="stop" size={12} />{running.stopping ? "Stopping…" : "Stop this wake"}</button>
      </>}
    </header>
    <details className="feed-fold">
      <summary>What set it off</summary>
      <Markdown text={openingText(run.opener.content)} />
    </details>
    {run.working.length === 0 ? null : <details className="feed-fold">
      <summary>{workingSummary(run.working)}</summary>
      {run.working.map((message) => <div key={message.msg_id} className="feed-working message-body"><MessageBody message={message} display={display} openImage={openImage} /></div>)}
    </details>}
    {run.sent.length === 0 ? running === undefined ? <p className="feed-quiet">It sent nothing.</p> : null
      : run.sent.map((message) => <Sent key={message.msg_id} message={message} feed={feed} character={character} openImage={openImage} />)}
  </article>;
}

function newestRunOf(runs: readonly FeedRunShown[], thread: string): FeedRunShown | undefined {
  return runs.find((run) => run.thread === thread);
}

export function ScheduledFeed({ state, sidebarOpen, toggleSidebar, mobile }: { state: ChromeSnapshot; sidebarOpen: boolean; toggleSidebar: () => void; mobile: boolean }) {
  const [image, setImage] = useState<{ source: string; caption: string }>();
  const openImage = useCallback<OpenImage>((source, caption) => setImage({ source, caption }), []);
  const [runs, setRuns] = useState<FeedRunShown[]>();
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const shown = useRef(FEED_RUNS);
  const marked = useRef(new Set<string>());
  const focused = useWindowFocused();
  const { view, refresh } = useWakes(state);
  const feeds = feedsOf(state.threads);
  const changed = feeds.map((thread) => `${thread.id} ${thread.last_active ?? ""}`).join("\n");
  const ready = state.status === "ready";
  const character = state.character;
  const load = useCallback(async () => {
    const page = await workspace.actions.run("scheduled_feed", { count: Math.min(shown.current, MOST_RUNS) });
    setRuns(page.runs);
    setMore(page.more);
    setError("");
  }, []);
  useEffect(() => {
    if (!ready || character === null) return;
    load().catch((failure: unknown) => { setError(errorText(failure)); });
  }, [ready, character, changed, load]);
  useEffect(() => {
    if (!focused || runs === undefined) return;
    for (const thread of new Set(runs.filter((run) => run.unread).map((run) => run.thread))) {
      const key = `${thread} ${newestRunOf(runs, thread)?.opener.msg_id ?? ""}`;
      if (marked.current.has(key)) continue;
      marked.current.add(key);
      void markRead({ id: thread });
    }
  }, [focused, runs]);
  const earlier = () => {
    const last = runs?.at(-1);
    if (last === undefined || loading) return;
    setLoading(true);
    workspace.actions.run("scheduled_feed", { before: last.opener.msg_id, count: FEED_RUNS })
      .then((page) => { setRuns((now) => [...now ?? [], ...page.runs]); setMore(page.more); shown.current += page.runs.length; })
      .catch((failure: unknown) => { setError(errorText(failure)); })
      .finally(() => { setLoading(false); });
  };
  const running = view?.running ?? null;
  const runningOf = (run: FeedRunShown): RunningWakeShown | undefined => running !== null && running.thread === run.thread && runs !== undefined && newestRunOf(runs, run.thread) === run ? running : undefined;
  const info = state.characters.find((each) => each.name === character);
  return <div className="wakes">
    <header className="topbar">
      {sidebarOpen ? null : <IconButton icon={mobile ? "menu" : "panel"} label={mobile ? "Open sidebar" : "Expand sidebar"} onClick={toggleSidebar} />}
      {character === null ? <div className="topbar-title"><span className="topbar-name">Shore</span></div> : <>
        <Avatar name={character} avatar={info?.avatar} size={30} />
        <div className="topbar-title"><span className="topbar-name">{character}</span><span className="topbar-separator">/</span><span className="topbar-thread">All scheduled</span></div>
      </>}
    </header>
    <ConnectionBanner state={state} />
    <HaltBanner state={state} />
    <main className="wk-scroll" aria-label="All scheduled">
      <div className="wk-page feed-page">
        <h1>All scheduled</h1>
        <p className="wk-lede">Every run of every scheduled conversation, newest first. Open one to see it where it ran.</p>
        {character === null ? <p className="wk-none">Choose a character in the sidebar first: scheduled conversations belong to a character.</p>
          : error !== "" ? <p className="form-error" role="alert">{error}</p>
          : runs === undefined ? <div className="wk-none"><Spinner label="Loading the runs" /></div>
          : runs.length === 0 ? <p className="wk-none">No schedule has run yet.</p>
          : <>
            {runs.map((run) => <Run key={run.opener.msg_id} run={run} feed={feeds.find((thread) => thread.id === run.thread)} running={runningOf(run)} character={character} ready={ready} openImage={openImage} stopped={refresh} />)}
            {more ? <div className="load-earlier">{loading ? <Spinner label="Loading earlier runs" /> : <button type="button" className="button ghost" onClick={earlier}>Earlier runs</button>}</div> : null}
          </>}
      </div>
    </main>
    {image === undefined ? null : <Lightbox image={image} close={() => setImage(undefined)} />}
  </div>;
}
