import { useCallback, useEffect, useRef, useState } from "react";
import type { FeedRunShown, PastWakeShown, RunningWakeShown, ScheduledFeed, ThreadView } from "../../protocol/operations.ts";
import type { Message } from "../../protocol/types.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { errorText, perform, useDisplay, workspace } from "../app/state.ts";
import { markRead } from "../chat/actions.ts";
import { openMessage } from "../chat/focus.ts";
import { MessageBody, openingText, type OpenImage } from "../chat/Message.tsx";
import { RespondDialog } from "../chat/respond.tsx";
import { timeLabel, workingSummary } from "../chat/transcript.ts";
import { Lightbox } from "../chat/Transcript.tsx";
import { Markdown } from "../markdown.tsx";
import { threadLabel } from "../sidebar/Sidebar.tsx";
import { Spinner } from "../ui/controls.tsx";
import { useWindowFocused } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";
import { useWakes } from "./store.ts";
import { dayHeading, daysFrom } from "./time.ts";
import { outcome } from "./wakes.tsx";

export const FEED_RUNS = 20;

function only(thread: string | undefined): { thread?: string } {
  return thread === undefined ? {} : { thread };
}

export function feedsOf(threads: readonly ThreadView[]): ThreadView[] {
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

export function pastOf(run: Pick<FeedRunShown, "thread" | "at">, recent: readonly PastWakeShown[] | undefined): PastWakeShown | undefined {
  return recent?.find((wake) => wake.thread === run.thread && wake.at === run.at);
}

function Run({ run, feed, past, running, character, ready, named, openImage, stopped }: {
  run: FeedRunShown; feed: ThreadView | undefined; past: PastWakeShown | undefined; running: RunningWakeShown | undefined; character: string; ready: boolean; named: boolean; openImage: OpenImage; stopped: () => Promise<void>;
}) {
  const display = useDisplay();
  const name = feed === undefined ? run.thread : threadLabel(feed);
  const stop = () => { perform(async () => { await workspace.actions.run("wake_stop", {}); await stopped(); }); };
  const open = () => { openMessage({ thread: run.thread, wakeAt: run.at }); };
  const when = <time dateTime={run.at}>{timeLabel(run.at)}</time>;
  const ended = past === undefined || past.ended === "finished" ? undefined : outcome(past);
  return <article className={`feed-run ${run.unread ? "unread" : ""}`} aria-label={`${name}, ${timeLabel(run.at)}`} data-thread={run.thread}>
    <header className="feed-run-head">
      {named ? <><button type="button" className="feed-run-name" title={`Open this run in “${name}”`} onClick={open}>{name}</button>{when}</>
        : <button type="button" className="feed-run-name" title="Open this run in its conversation" onClick={open}>{when}</button>}
      {past?.set_off?.by_hand === true ? <span className="feed-run-note">run by hand</span> : null}
      {ended === undefined ? null : <span className={`feed-run-ended ${ended.tone}`}>{ended.text}</span>}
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

export function runDays(runs: readonly FeedRunShown[], now: number): { day: string; runs: FeedRunShown[] }[] {
  const days = new Map<number, { day: string; runs: FeedRunShown[] }>();
  for (const run of runs) {
    const started = Date.parse(run.at);
    const at = daysFrom(now, started);
    const day = days.get(at);
    if (day === undefined) days.set(at, { day: dayHeading(started, now), runs: [run] });
    else day.runs.push(run);
  }
  return [...days.values()];
}

export function RunList({ state, thread, named, empty }: { state: ChromeSnapshot; thread?: string; named: boolean; empty: string }) {
  const [image, setImage] = useState<{ source: string; caption: string }>();
  const openImage = useCallback<OpenImage>((source, caption) => setImage({ source, caption }), []);
  const [page, setPage] = useState<ScheduledFeed>();
  const runs = page?.runs;
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const shown = useRef(FEED_RUNS);
  const marked = useRef(new Set<string>());
  const focused = useWindowFocused();
  const { view, refresh } = useWakes(state);
  const feeds = feedsOf(state.threads);
  const changed = feeds.filter((each) => thread === undefined || each.id === thread).map((each) => `${each.id} ${each.last_active ?? ""}`).join("\n");
  const ready = state.status === "ready";
  const character = state.character;
  const load = useCallback(async () => {
    setPage(await workspace.actions.run("scheduled_feed", { count: shown.current, ...only(thread) }));
    setError("");
  }, [thread]);
  useEffect(() => {
    if (!ready || character === null) return;
    load().catch((failure: unknown) => { setError(errorText(failure)); });
  }, [ready, character, changed, load]);
  useEffect(() => {
    if (!focused || runs === undefined) return;
    for (const unread of new Set(runs.filter((run) => run.unread).map((run) => run.thread))) {
      const key = `${unread} ${newestRunOf(runs, unread)?.opener.msg_id ?? ""}`;
      if (marked.current.has(key)) continue;
      marked.current.add(key);
      void markRead({ id: unread });
    }
  }, [focused, runs]);
  const earlier = () => {
    setLoading(true);
    workspace.actions.run("scheduled_feed", { before: runs?.at(-1)?.opener.msg_id ?? null, count: FEED_RUNS, ...only(thread) })
      .then((next) => { setPage((now) => ({ runs: [...now?.runs ?? [], ...next.runs], more: next.more })); shown.current += next.runs.length; })
      .catch((failure: unknown) => { setError(errorText(failure)); })
      .finally(() => { setLoading(false); });
  };
  const running = view?.running ?? null;
  const runningOf = (run: FeedRunShown): RunningWakeShown | undefined => running !== null && running.thread === run.thread && runs !== undefined && newestRunOf(runs, run.thread) === run ? running : undefined;
  if (character === null) return null;
  if (error !== "") return <p className="form-error" role="alert">{error}</p>;
  if (page === undefined) return <div className="wk-none"><Spinner label="Loading the runs" /></div>;
  if (page.runs.length === 0) return <p className="wk-none">{empty}</p>;
  return <>
    {runDays(page.runs, Date.now()).map((day) => <section key={day.day} className="run-day" aria-label={day.day}>
      <h3 className="wk-day">{day.day}</h3>
      {day.runs.map((run) => <Run key={run.opener.msg_id} run={run} feed={feeds.find((each) => each.id === run.thread)} past={pastOf(run, view?.recent)} running={runningOf(run)} character={character} ready={ready} named={named} openImage={openImage} stopped={refresh} />)}
    </section>)}
    {page.more ? <div className="load-earlier">{loading ? <Spinner label="Loading earlier runs" /> : <button type="button" className="button ghost" onClick={earlier}>Earlier runs</button>}</div> : null}
    {image === undefined ? null : <Lightbox image={image} close={() => setImage(undefined)} />}
  </>;
}
