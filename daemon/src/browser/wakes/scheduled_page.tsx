import type { ReactNode } from "react";
import type { AskedWakeShown, PastWakeShown, RunningWakeShown, ScheduleShown, ThreadView, WakesView } from "../../protocol/operations.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { ConnectionBanner, HaltBanner } from "../app/banner.tsx";
import { navigate, type ScheduledTab } from "../app/route.ts";
import { perform, workspace } from "../app/state.ts";
import { Markdown } from "../markdown.tsx";
import { useAction } from "../settings/shared.tsx";
import { useNow } from "../sidebar/row_time.ts";
import { shownUnread, wakesOf } from "../sidebar/order.ts";
import { UnreadBadge } from "../sidebar/ThreadRow.tsx";
import { Avatar } from "../ui/avatar.tsx";
import { IconButton, Spinner, Switch } from "../ui/controls.tsx";
import { useWindowFocused } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";
import { feedsOf, RunList } from "./runs.tsx";
import { useWakes, WAKES_EVERY_MS, WAKES_RUNNING_EVERY_MS } from "./store.ts";
import { fromNow, lengthOf, timeInLine } from "./time.ts";
import { alsoShown, At, capital, Line, MARK, outcome, pauseSchedule, PauseControl, resumeSchedule, standingWords, STATUS_TONE, Ticks, wakeWho, type Act } from "./wakes.tsx";

interface Frame { state: ChromeSnapshot; sidebarOpen: boolean; toggleSidebar: () => void; mobile: boolean }

function openThread(thread: string): void {
  navigate({ view: "chat" });
  perform(() => workspace.openThread(thread));
}

export function feedOf(threads: readonly ThreadView[], schedule: Pick<ScheduleShown, "thread">): ThreadView | undefined {
  return schedule.thread === undefined ? undefined : feedsOf(threads).find((thread) => thread.id === schedule.thread);
}

export function otherWakes(recent: readonly PastWakeShown[], threads: readonly ThreadView[]): PastWakeShown[] {
  const feeds = new Set(feedsOf(threads).map((thread) => thread.id));
  return recent.filter((wake) => wake.sealed || wake.ended === "budget" || wake.thread === undefined || !feeds.has(wake.thread));
}

function labelIn(threads: readonly ThreadView[]): (thread: string) => string {
  return (thread) => { const found = threads.find((each) => each.id === thread); return found?.label !== undefined && found.label !== "" ? found.label : thread; };
}

export function leftoverFeeds(threads: readonly ThreadView[], schedules: readonly Pick<ScheduleShown, "thread">[]): ThreadView[] {
  const kept = new Set(schedules.map((schedule) => schedule.thread));
  return feedsOf(threads).filter((thread) => !kept.has(thread.id));
}

function Page({ frame, label, crumb, children }: { frame: Frame; label: string; crumb: string | undefined; children: ReactNode }) {
  const { state, sidebarOpen, toggleSidebar, mobile } = frame;
  const character = state.characters.find((each) => each.name === state.character);
  return <div className="wakes">
    <header className="topbar">
      {sidebarOpen ? null : <IconButton icon={mobile ? "menu" : "panel"} label={mobile ? "Open sidebar" : "Expand sidebar"} onClick={toggleSidebar} />}
      {state.character === null ? <div className="topbar-title"><span className="topbar-name">Shore</span></div> : <>
        <Avatar name={state.character} avatar={character?.avatar} size={30} />
        <div className="topbar-title">
          <span className="topbar-name">{state.character}</span><span className="topbar-separator">/</span>
          {crumb === undefined ? <span className="topbar-thread">Scheduled</span> : <>
            <button type="button" className="topbar-crumb" onClick={() => navigate({ view: "scheduled", tab: "schedules" })}>Scheduled</button>
            <span className="topbar-separator">/</span><span className="topbar-thread">{crumb}</span>
          </>}
        </div>
      </>}
    </header>
    <ConnectionBanner state={state} />
    <HaltBanner state={state} />
    <main className="wk-scroll" aria-label={label}>
      <div className="wk-page">
        {state.character === null ? <p className="wk-none">Choose a character in the sidebar first: schedules belong to a character.</p> : children}
      </div>
    </main>
  </div>;
}

function useAct(refresh: () => Promise<void>): { act: Act; busy: boolean } {
  const { busy, run } = useAction();
  const act: Act = async (work) => await run(async () => {
    const said = await work();
    await refresh();
    return typeof said === "string" ? said : undefined;
  });
  return { act, busy };
}

function Loading({ error }: { error: string }) {
  return error === "" ? <div className="wk-none"><Spinner /></div> : <p className="form-error" role="alert">{error}</p>;
}

function RunningNow({ running, character, ready, act, now }: { running: RunningWakeShown; character: string; ready: boolean; act: Act; now: number }) {
  const thread = running.thread;
  return <div className="wk-now" role="status">
    <span className="spinner" aria-hidden="true" />
    <span className="grow">{wakeWho(running, character)} has been running for {lengthOf(Math.max(0, now - Date.parse(running.since)))}.</span>
    {thread === undefined ? null : <button type="button" className="wk-btn" onClick={() => openThread(thread)}>Open</button>}
    <button type="button" className="wk-btn danger" disabled={!ready || running.stopping} onClick={() => void act(async () => { await workspace.actions.run("wake_stop", {}); })}>
      <Icon name="stop" size={12} />{running.stopping ? "Stopping…" : "Stop"}</button>
  </div>;
}

function ScheduleItem({ schedule, character, unread, ready, act, now }: { schedule: ScheduleShown; character: string; unread: number; ready: boolean; act: Act; now: number }) {
  const mark = MARK[schedule.state];
  const flip = (on: boolean) => { if (on) resumeSchedule(act, schedule.name); else pauseSchedule(act, schedule.name); };
  return <li className="sc-item" data-state={schedule.state}>
    <button type="button" className="sc-open" onClick={() => navigate({ view: "schedule", name: schedule.name })}>
      <span className={`sc-mark ${mark.tone}`} title={capital(mark.says)}><Icon name={mark.icon} size={16} /><span className="sr-only">({mark.says})</span></span>
      <span className="sc-main">
        <span className="sc-name">{schedule.name}{unread === 0 ? null : <UnreadBadge count={unread} />}</span>
        <span className="sc-when"><Ticks text={capital(schedule.when)} />{schedule.wakes ? null : <> · never wakes {character}</>}</span>
        <span className={`sc-status ${STATUS_TONE[schedule.state]}`}><Line parts={schedule.status} now={now} /></span>
      </span>
      <span className="sc-chevron" aria-hidden="true"><Icon name="chevronRight" size={16} /></span>
    </button>
    <span className="sc-switch" title={schedule.paused ? "Paused: turn on to resume" : "On: turn off to pause until you resume it"}>
      <Switch checked={!schedule.paused} change={flip} label={`${schedule.name} on`} disabled={!ready} />
    </span>
  </li>;
}

function OneTime({ wake, character, ready, act, now, label }: { wake: AskedWakeShown; character: string; ready: boolean; act: Act; now: number; label: (thread: string) => string }) {
  const due = wake.at === undefined ? undefined : Date.parse(wake.at);
  const what = wake.sealed ? "For a sealed thread. What it is for stays there until the thread opens." : wake.schedule !== undefined ? `One run of ${wake.schedule}, whether or not its check prints` : wake.text ?? "";
  return <li className="sc-once" data-wake={wake.number}>
    <span className="sc-mark" aria-hidden="true"><Icon name="clock" size={16} /></span>
    <div className="sc-main">
      <span className="sc-name">{due === undefined ? "Once the turn that asked is over" : capital(timeInLine(due, now))}{due === undefined ? null : <small>{fromNow(due, now)}</small>}</span>
      <span className="sc-what">{what}</span>
      <span className="sc-status">Wake {String(wake.number)} · {character} asked <At at={wake.asked_at} now={now} />{wake.from === undefined ? "" : `, in ${label(wake.from)}`}</span>
    </div>
    <button type="button" className="wk-btn" disabled={!ready} onClick={() => void act(async () => { await workspace.actions.run("wake_call_off", { number: wake.number }); })}>Call off</button>
  </li>;
}

function Problems({ view }: { view: WakesView }) {
  if (view.problems.length === 0) return null;
  return <div className="wk-problems" role="group" aria-label="Not running">
    <h3>Not running</h3>
    <ul>{view.problems.map((each) => <li key={`${each.file} ${each.problem}`}>{each.folder ? null : <><code>{each.file}</code>: </>}<Ticks text={each.problem} /></li>)}</ul>
  </div>;
}

function Leftover({ thread, unread }: { thread: ThreadView; unread: number }) {
  const name = thread.label ?? thread.id;
  return <li className="sc-item" data-state="gone">
    <button type="button" className="sc-open" onClick={() => openThread(thread.id)}>
      <span className="sc-mark" aria-hidden="true"><Icon name="calendar" size={16} /></span>
      <span className="sc-main">
        <span className="sc-name">{thread.schedule === undefined ? "One-time wakes" : name}{unread === 0 ? null : <UnreadBadge count={unread} />}</span>
        <span className="sc-status">{thread.schedule === undefined ? "Every wake asked for once ran here." : "No schedule file has this name any more. Its runs are kept here."}</span>
      </span>
      <span className="sc-chevron" aria-hidden="true"><Icon name="chevronRight" size={16} /></span>
    </button>
  </li>;
}

function Schedules({ state, view, ready, act, now }: { state: ChromeSnapshot; view: WakesView; ready: boolean; act: Act; now: number }) {
  const focused = useWindowFocused();
  const unreadOf = (thread: ThreadView | undefined) => thread === undefined ? 0 : shownUnread(thread, state.thread, focused);
  const leftovers = leftoverFeeds(state.threads, view.schedules);
  const label = labelIn(state.threads);
  return <>
    {view.schedules.length === 0 ? <div className="sc-empty">
      <p>No schedules yet.</p>
      <p>A schedule is a markdown file with a <code>scheduled</code> section at the top, in {view.folders}. {view.character} writes them, and each one shows up here.</p>
      <pre>{"---\nscheduled:\n  every: 6h\n---\nWhat each run is told."}</pre>
    </div> : <ul className="sc-list" aria-label="Schedules">
      {view.schedules.map((schedule) => <ScheduleItem key={schedule.name} schedule={schedule} character={view.character} unread={unreadOf(feedOf(state.threads, schedule))} ready={ready} act={act} now={now} />)}
    </ul>}
    <Problems view={view} />
    {view.asked.length === 0 ? null : <section className="sc-section" aria-label="One-time">
      <h2>One-time</h2>
      <p className="sc-section-lede">Wakes {view.character} asked for once, with <code>shore self wake</code>.</p>
      <ul className="sc-list">{view.asked.map((wake) => <OneTime key={wake.number} wake={wake} character={view.character} ready={ready} act={act} now={now} label={label} />)}</ul>
    </section>}
    {leftovers.length === 0 ? null : <section className="sc-section" aria-label="Earlier">
      <h2>Earlier</h2>
      <ul className="sc-list">{leftovers.map((thread) => <Leftover key={thread.id} thread={thread} unread={unreadOf(thread)} />)}</ul>
    </section>}
  </>;
}

function OtherWake({ wake, character, now, label, working }: { wake: PastWakeShown; character: string; now: number; label: (thread: string) => string; working: string | undefined }) {
  const result = outcome(wake);
  const thread = wake.sealed ? undefined : wake.thread;
  const kept = wake.sealed || wake.tool_calls === 0 ? undefined : working;
  return <li className="sc-other">
    <span className="sc-other-at"><At at={wake.started_at} now={now} /></span>
    <span className="sc-main">
      <span className="sc-other-who">{wakeWho(wake, character)}</span>
      <span className={`sc-status ${result.tone}`}>{wake.sealed ? "What it did stays in its thread until the thread opens." : result.text}</span>
    </span>
    <span className="sc-actions">
      {thread === undefined ? null : <button type="button" className="wk-btn" onClick={() => openThread(thread)}>Open {label(thread)}</button>}
      {kept === undefined ? null : <button type="button" className="wk-btn" title="In the thread where Shore keeps the working of wakes" onClick={() => openThread(kept)}>See its working</button>}
    </span>
  </li>;
}

function OtherWakes({ state, view, now }: { state: ChromeSnapshot; view: WakesView; now: number }) {
  const others = otherWakes(view.recent, state.threads);
  if (others.length === 0) return null;
  return <section className="sc-section" aria-label="Other wakes">
    <h2>Other wakes</h2>
    <p className="sc-section-lede">Lately, wakes that left no run above: held back by the budget, or run in a sealed or chat thread.</p>
    <ul className="sc-list">{others.map((wake) => <OtherWake key={`${wake.thread ?? ""} ${wake.at}`} wake={wake} character={view.character} now={now} label={labelIn(state.threads)} working={wakesOf(state.threads)[0]?.id} />)}</ul>
  </section>;
}

function Tabs({ tab }: { tab: ScheduledTab }) {
  const item = (id: ScheduledTab, label: string) => <button type="button" role="tab" className="sc-tab" aria-selected={tab === id} onClick={() => navigate({ view: "scheduled", tab: id })}>{label}</button>;
  return <div className="sc-tabs" role="tablist" aria-label="Scheduled">{item("schedules", "Schedules")}{item("runs", "All runs")}</div>;
}

export function ScheduledPage({ tab, ...frame }: Frame & { tab: ScheduledTab }) {
  const { state } = frame;
  const { view, error, refresh } = useWakes(state, WAKES_EVERY_MS, WAKES_RUNNING_EVERY_MS);
  const now = Math.max(useNow(), Date.now());
  const { act, busy } = useAct(refresh);
  const ready = state.status === "ready" && !busy;
  const standing = view === undefined ? undefined : standingWords(view);
  return <Page frame={frame} label="Scheduled" crumb={undefined}>
    <div className="wk-head">
      <div><h1>Scheduled</h1><p className="wk-lede">What {state.character} does without you. Each schedule is a markdown file that {state.character} keeps. You can pause one or run it now.</p></div>
      {standing === undefined ? null : <span className={`wk-awake ${standing.tone}`}><i />{standing.text}</span>}
    </div>
    <Tabs tab={tab} />
    {view?.running === null || view?.running === undefined ? null : <RunningNow running={view.running} character={view.character} ready={ready} act={act} now={now} />}
    <div role="tabpanel" aria-label={tab === "runs" ? "All runs" : "Schedules"}>
      {tab === "runs" ? <><RunList state={state} named empty="No schedule has run yet." />{view === undefined ? null : <OtherWakes state={state} view={view} now={now} />}</>
        : view === undefined ? <Loading error={error} /> : <Schedules state={state} view={view} ready={ready} act={act} now={now} />}
    </div>
  </Page>;
}

function Instructions({ schedule, her }: { schedule: ScheduleShown; her: string }) {
  if (!schedule.wakes) {
    return <section className="sc-card" aria-label="What it does">
      <h2>What it does</h2>
      <p className="sc-plain">It runs its check and never wakes {her}.</p>
      {schedule.last_printed === undefined ? null : <><h3>Its last check printed</h3>{schedule.last_printed === "" ? <p className="sc-plain muted">Nothing, so it stayed quiet.</p> : <pre>{schedule.last_printed}</pre>}</>}
    </section>;
  }
  const also = alsoShown(schedule, her);
  return <section className="sc-card" aria-label="Instructions">
    <h2>Instructions</h2>
    {schedule.text === "" ? <p className="sc-plain muted">Nothing but its name: the file has no text under its settings.</p> : <Markdown text={schedule.text} />}
    <details className="sc-also">
      <summary>What else each run is shown</summary>
      <ul>{also.map((each) => <li key={each}>{each}</li>)}</ul>
    </details>
  </section>;
}

function ScheduleBody({ state, view, schedule, ready, act, now }: { state: ChromeSnapshot; view: WakesView; schedule: ScheduleShown; ready: boolean; act: Act; now: number }) {
  const mark = MARK[schedule.state];
  const feed = feedOf(state.threads, schedule);
  const runOnce = async () => {
    await workspace.actions.run("schedule_run", { name: schedule.name });
    return view.running === null ? "Started" : "It runs once the wake running now ends";
  };
  return <>
    <div className="sc-title">
      <span className={`sc-mark ${mark.tone}`} title={capital(mark.says)}><Icon name={mark.icon} size={18} /><span className="sr-only">({mark.says})</span></span>
      <h1>{schedule.name}</h1>
      <div className="sc-actions">
        {schedule.wakes ? <button type="button" className="wk-btn" disabled={!ready || schedule.cant_run !== undefined} onClick={() => void act(runOnce)}><Icon name="play" size={13} />Run now</button> : null}
        <PauseControl schedule={schedule} character={view.character} ready={ready} act={act} now={now} />
      </div>
    </div>
    <dl className="sc-facts">
      <div><dt>When</dt><dd><Ticks text={capital(schedule.does)} /></dd></div>
      <div><dt>Status</dt><dd className={STATUS_TONE[schedule.state]}><Line parts={schedule.status} now={now} /></dd></div>
      <div><dt>File</dt><dd><code>{schedule.file}</code></dd></div>
      {schedule.cant_run === undefined || !schedule.wakes ? null : <div><dt>Run now</dt><dd><Ticks text={schedule.cant_run} /></dd></div>}
    </dl>
    <Instructions schedule={schedule} her={view.character} />
    {schedule.wakes ? <section className="sc-history" aria-label="History">
      <div className="sc-history-head">
        <h2>History</h2>
        {feed === undefined ? null : <button type="button" className="wk-btn" onClick={() => openThread(feed.id)}>Open as a conversation</button>}
      </div>
      {feed === undefined ? <p className="wk-none">It hasn't run yet.</p> : <RunList key={feed.id} state={state} thread={feed.id} named={false} empty="It hasn't run yet." />}
    </section> : null}
  </>;
}

export function SchedulePage({ name, ...frame }: Frame & { name: string }) {
  const { state } = frame;
  const { view, error, refresh } = useWakes(state, WAKES_EVERY_MS, WAKES_RUNNING_EVERY_MS);
  const now = Math.max(useNow(), Date.now());
  const { act, busy } = useAct(refresh);
  const ready = state.status === "ready" && !busy;
  const schedule = view?.schedules.find((each) => each.name.toLowerCase() === name.toLowerCase());
  const feed = feedsOf(state.threads).find((thread) => thread.schedule?.toLowerCase() === name.toLowerCase());
  return <Page frame={frame} label={name} crumb={schedule?.name ?? name}>
    <button type="button" className="sc-back" onClick={() => navigate({ view: "scheduled", tab: "schedules" })}><Icon name="back" size={14} />All schedules</button>
    {view === undefined ? <Loading error={error} />
      : schedule !== undefined ? <ScheduleBody state={state} view={view} schedule={schedule} ready={ready} act={act} now={now} />
      : <>
        <div className="sc-title"><h1>{name}</h1></div>
        <p className="sc-plain">{`No schedule file is named “${name}” any more, so nothing new runs.`}</p>
        {feed === undefined ? null : <section className="sc-history" aria-label="History">
          <div className="sc-history-head"><h2>History</h2><button type="button" className="wk-btn" onClick={() => openThread(feed.id)}>Open as a conversation</button></div>
          <RunList key={feed.id} state={state} thread={feed.id} named={false} empty="It never ran." />
        </section>}
      </>}
  </Page>;
}
