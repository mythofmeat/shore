import { useState, type ReactNode } from "react";
import type { AskedWakeShown, LinePart, PastWakeShown, RunningWakeShown, ScheduleShown, ScheduleState, WakeSetOffShown, WakesView } from "../../protocol/operations.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { ConnectionBanner, HaltBanner } from "../app/banner.tsx";
import { navigate } from "../app/route.ts";
import { perform, workspace } from "../app/state.ts";
import { Form, useSubmit } from "../chat/dialogs.tsx";
import { useAction } from "../settings/shared.tsx";
import { useNow } from "../sidebar/row_time.ts";
import { Avatar } from "../ui/avatar.tsx";
import { IconButton, Menu, Spinner, type MenuItem } from "../ui/controls.tsx";
import { Icon, type IconName } from "../ui/icons.tsx";
import { useWakes, WAKES_EVERY_MS, WAKES_RUNNING_EVERY_MS } from "./store.ts";
import { dayHeading, daysFrom, fromNow, fullTime, lengthOf, timeInLine, timeOfDay } from "./time.ts";

const HOUR = 3_600_000;

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function counted(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

export function Ticks({ text }: { text: string }) {
  const parts = text.split("`");
  if (parts.length % 2 === 0) return <>{text}</>;
  return <>{parts.map((part, index) => index % 2 === 1 ? <code key={index}>{part}</code> : part)}</>;
}

export function At({ at, now }: { at: string; now: number }) {
  const instant = Date.parse(at);
  return <time dateTime={at} title={fullTime(instant)}>{timeInLine(instant, now)}</time>;
}

export function Line({ parts, now }: { parts: readonly LinePart[]; now: number }) {
  return <>{parts.map((part, index) => part.at === undefined
    ? <span key={index}><Ticks text={index === 0 ? capital(part.text ?? "") : part.text ?? ""} /></span>
    : <At key={index} at={part.at} now={now} />)}</>;
}

const MARK: Record<ScheduleState, { icon: IconName; tone: string; says: string }> = {
  next: { icon: "clock", tone: "ok", says: "running on time" },
  running: { icon: "play", tone: "ok", says: "in a wake now" },
  paused: { icon: "pause", tone: "", says: "paused" },
  waiting: { icon: "clock", tone: "", says: "waiting" },
  failing: { icon: "alert", tone: "bad", says: "failing" },
  off: { icon: "ban", tone: "", says: "switched off" },
};

const STATUS_TONE: Record<ScheduleState, string> = { next: "", running: "wait", paused: "", waiting: "wait", failing: "bad", off: "" };

type Act = (work: () => Promise<unknown>) => Promise<boolean>;

function ThreadPill({ thread, home, open, label = thread, feed = false }: { thread: string; home: string; open: (thread: string) => void; label?: string; feed?: boolean }) {
  const mark = thread === home ? <Icon name="home" size={12} /> : feed ? <Icon name="calendar" size={12} /> : null;
  return <button type="button" className="wk-thread" title={`Open ${label}`} onClick={() => open(thread)}>{mark}{label}</button>;
}

export interface ThreadNames { label: (thread: string) => string; feed: (thread: string) => boolean }

function PauseUntil({ schedule, character, close, act }: { schedule: ScheduleShown; character: string; close: () => void; act: Act }) {
  const [value, setValue] = useState("");
  const { busy, error, run } = useSubmit(close);
  const until = value === "" ? Number.NaN : new Date(value).getTime();
  return <Form title={`Pause ${schedule.name}`} close={close} action="Pause" busy={busy} error={error} disabled={Number.isNaN(until)} submit={() => run(async () => {
    await workspace.actions.run("schedule_pause", { name: schedule.name, until: new Date(until).toISOString() });
    await act(async () => {});
    return undefined;
  })}>
    <label className="field"><span>Until</span><input className="input" type="datetime-local" data-autofocus value={value} onChange={(event) => setValue(event.target.value)} /></label>
    <p className="form-hint">Its checks and wakes stop until then, and {character} is told once.</p>
  </Form>;
}

function PauseControl({ schedule, character, ready, act, now }: { schedule: ScheduleShown; character: string; ready: boolean; act: Act; now: number }) {
  const [asking, setAsking] = useState(false);
  if (schedule.paused) {
    return <button type="button" className="wk-btn on" disabled={!ready} onClick={() => void act(async () => { await workspace.actions.run("schedule_resume", { name: schedule.name }); })}>
      <Icon name="play" size={13} />Resume</button>;
  }
  const pause = (until?: number) => void act(async () => { await workspace.actions.run("schedule_pause", { name: schedule.name, ...(until === undefined ? {} : { until: new Date(until).toISOString() }) }); });
  const items: MenuItem[] = [
    { label: "Until you resume it", onSelect: () => pause(), disabled: !ready },
    { label: "For 1 hour", onSelect: () => pause(now + HOUR), disabled: !ready },
    { label: "For 1 day", onSelect: () => pause(now + 24 * HOUR), disabled: !ready },
    { label: "Until a time…", onSelect: () => setAsking(true), disabled: !ready },
  ];
  return <>
    <Menu label={`Pause ${schedule.name}`} items={items} triggerClassName="wk-btn" triggerLabel={`Pause ${schedule.name}`} trigger={<><Icon name="pause" size={13} />Pause</>} />
    {asking ? <PauseUntil schedule={schedule} character={character} close={() => setAsking(false)} act={act} /> : null}
  </>;
}

export function alsoShown(schedule: ScheduleShown, her: string): string[] {
  if (!schedule.wakes) return [];
  const files = schedule.prompt_files.slice(1);
  return [
    "The schedule that set it off, and when",
    ...(schedule.does.includes(" prints") ? ["What its check printed"] : []),
    ...(files.length === 0 ? [] : [`Its files, read again for each wake: ${files.join(", ")}`]),
    `What you answered from its conversation since its last wake, and what ${her} replied`,
    "How its last wake ended, if it was stopped or failed",
    `When and where you last wrote to ${her}, and your statuses`,
  ];
}

function ScheduleDetail({ schedule, her, recent, ready, act, now }: { schedule: ScheduleShown; her: string; recent: readonly PastWakeShown[]; ready: boolean; act: Act; now: number }) {
  if (!schedule.wakes) {
    return <div className="wk-detail">
      <p className="plain">{schedule.cant_run ?? "It only runs its check."}</p>
      {schedule.last_printed === undefined ? null : <><h3>Its last check printed</h3>{schedule.last_printed === "" ? <p className="plain muted">Nothing, so it stayed quiet.</p> : <pre>{schedule.last_printed}</pre>}</>}
    </div>;
  }
  const last = recent.filter((wake) => wake.set_off?.schedules.includes(schedule.name) === true).slice(0, 3);
  const runOnce = async () => {
    const made = await workspace.actions.run("schedule_run", { name: schedule.name });
    return made.started === "handed" ? "Handed to the wake that is running in its scheduled conversation" : "Started";
  };
  return <div className="wk-detail">
    <h3>What each wake is told</h3>
    {schedule.text === "" ? <p className="plain muted">Nothing but its name: the file has no text under its settings.</p> : <div className="prose">{schedule.text}</div>}
    <h3>It is also shown</h3>
    <ul>{alsoShown(schedule, her).map((each) => <li key={each}>{each}</li>)}</ul>
    <h3>Last wakes</h3>
    {last.length === 0 ? <p className="plain muted">None among the wakes listed below.</p>
      : <ul>{last.map((wake) => <li key={wake.at}><At at={wake.started_at} now={now} /> · {outcome(wake).text} · {lengthOf(Date.parse(wake.ended_at) - Date.parse(wake.started_at))}</li>)}</ul>}
    <div className="foot">
      <button type="button" className="wk-btn" disabled={!ready || schedule.cant_run !== undefined} onClick={() => void act(runOnce)}>Run once now</button>
      {schedule.cant_run === undefined ? null : <span className="wk-why"><Ticks text={schedule.cant_run} /></span>}
    </div>
  </div>;
}

function ScheduleRow({ schedule, view, ready, act, now, openThread, names }: { schedule: ScheduleShown; view: WakesView; ready: boolean; act: Act; now: number; openThread: (thread: string) => void; names: ThreadNames }) {
  const [open, setOpen] = useState(false);
  const mark = MARK[schedule.state];
  return <div className={`wk-row ${open ? "open" : ""}`} data-state={schedule.state}>
    <span className={`wk-mark ${mark.tone}`} title={capital(mark.says)}><Icon name={mark.icon} size={15} /><span className="sr-only">({mark.says})</span></span>
    <div className="wk-who">
      <button type="button" className="wk-name" aria-expanded={open} onClick={() => setOpen(!open)}>{schedule.name}</button>
      <div className="wk-file" title={schedule.file}>{schedule.file}</div>
    </div>
    <div className="wk-what-cell"><div className="wk-what"><Ticks text={capital(schedule.does)} /></div><div className={`wk-status ${STATUS_TONE[schedule.state]}`}><Line parts={schedule.status} now={now} /></div></div>
    <div className="wk-side">{schedule.thread === undefined ? null : <ThreadPill thread={schedule.thread} label={names.label(schedule.thread)} feed={names.feed(schedule.thread)} home={view.home} open={openThread} />}<PauseControl schedule={schedule} character={view.character} ready={ready} act={act} now={now} /></div>
    {open ? <ScheduleDetail schedule={schedule} her={view.character} recent={view.recent} ready={ready} act={act} now={now} /> : null}
  </div>;
}

function AskedRow({ wake, view, ready, act, now, openThread, names }: { wake: AskedWakeShown; view: WakesView; ready: boolean; act: Act; now: number; openThread: (thread: string) => void; names: ThreadNames }) {
  const due = wake.at === undefined ? undefined : Date.parse(wake.at);
  const what = wake.sealed ? "For a sealed thread. What it is for stays there until the thread opens." : wake.schedule !== undefined ? `One wake of ${wake.schedule}, whether or not its check prints` : wake.text ?? "";
  return <div className="wk-row" data-wake={wake.number}>
    <span className="wk-mark"><Icon name="clock" size={15} /></span>
    <div className="wk-who">
      <div className="wk-name">{due === undefined ? "Next" : capital(timeInLine(due, now))}</div>
      <div className="wk-file">{due === undefined ? "once the turn that asked is over" : fromNow(due, now)}</div>
    </div>
    <div className="wk-what-cell"><div className="wk-what">{what}</div>
      <div className="wk-status">Wake {String(wake.number)} · {view.character} asked <At at={wake.asked_at} now={now} />{wake.from === undefined ? "" : `, in ${wake.from}`}</div></div>
    <div className="wk-side">{wake.thread === undefined ? null : <ThreadPill thread={wake.thread} label={names.label(wake.thread)} feed={names.feed(wake.thread)} home={view.home} open={openThread} />}
      <button type="button" className="wk-btn" disabled={!ready} onClick={() => void act(async () => { await workspace.actions.run("wake_call_off", { number: wake.number }); })}>Call off</button></div>
  </div>;
}

export function setOffWords(wake: { sealed: boolean; set_off?: WakeSetOffShown | undefined; woken?: string | undefined }): { by: string; small: string } {
  if (wake.sealed) return { by: "In a sealed thread", small: "" };
  const setOff = wake.set_off;
  if (setOff === undefined) return { by: capital((wake.woken ?? "").replace(/^Woken in ".*?" by /u, "")), small: "" };
  const hand = setOff.by_hand ? "run by hand" : "";
  if (setOff.asked !== undefined) return { by: setOff.schedules[0] ?? "Asked for", small: `wake ${String(setOff.asked)}${setOff.asked_from === undefined ? "" : `, asked in ${setOff.asked_from}`}` };
  if (setOff.schedules.length > 0) return { by: setOff.schedules.join(", "), small: hand };
  return { by: setOff.by_hand ? "Started by hand" : "A wake", small: "" };
}

export function outcome(wake: PastWakeShown): { text: string; tone: string } {
  const sent = wake.sent.length === 0 ? "" : `Sent ${counted(wake.sent.length, "message", "messages")}`;
  const and = sent === "" ? "" : `. ${sent}`;
  switch (wake.ended) {
    case "finished": return sent === "" ? { text: "Nothing sent", tone: "none" } : { text: sent, tone: "" };
    case "limit": return { text: `Stopped at its limit${and}`, tone: "" };
    case "stopped": return { text: `Stopped by you${and}`, tone: "" };
    case "interrupted": return { text: "Stopped for your message, to be picked up again", tone: "" };
    case "failed": return { text: `Failed: ${wake.why ?? ""}`, tone: "bad" };
    case "budget": return { text: `Held back: ${wake.why ?? ""}`, tone: "wait" };
  }
}

export function toolsUsed(wake: Pick<PastWakeShown, "tool_calls" | "tools">): string {
  const calls = counted(wake.tool_calls, "tool call", "tool calls");
  return wake.tool_calls > wake.tools.length ? `${calls}, beginning with ${wake.tools.join(", ")}` : `${calls}: ${wake.tools.join(", ")}`;
}

function WakeRow({ wake, working, openThread, names }: { wake: PastWakeShown; working: string | undefined; openThread: (thread: string) => void; names: ThreadNames }) {
  const ranIn = wake.thread === undefined ? undefined : names.label(wake.thread);
  const workingThere = wake.thread !== undefined && names.feed(wake.thread);
  const [open, setOpen] = useState(false);
  const { by, small } = setOffWords(wake);
  const result = outcome(wake);
  const started = Date.parse(wake.started_at);
  const told = wake.sent.filter((text) => text !== "");
  return <>
    <div className={`wk-wake ${open ? "open" : ""}`} role="button" tabIndex={0} aria-expanded={open} onClick={() => setOpen(!open)}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setOpen(!open); } }}>
      <time dateTime={wake.started_at} title={fullTime(started)}>{timeOfDay(started)}</time>
      <span className="by">{by}{small === "" ? null : <> <small>{small}</small></>}</span>
      <span className={`out ${result.tone}`}>{result.text}</span>
      <span className="cost">{lengthOf(Date.parse(wake.ended_at) - started)}{wake.sealed ? "" : ` · ${counted(wake.tool_calls, "tool call", "tool calls")}`}</span>
      <span className="more"><Icon name="chevronRight" size={14} /></span>
    </div>
    {open ? <div className="wk-opened"><div className="wk-detail">
      {wake.sealed ? <p className="plain">It ran in a sealed thread. What it did stays there until the thread opens.</p> : <>
        <h3>Ran in</h3><p className="plain">{ranIn}</p>
        {wake.ended === "limit" && wake.why !== undefined ? <><h3>How it ended</h3><p className="plain">{wake.why}</p></> : null}
        {told.length === 0 ? null : <><h3>It sent</h3>{told.map((text, index) => <p key={index} className="quote">{text}</p>)}</>}
        {wake.tool_calls === 0 ? null : <><h3>Working</h3><p className="plain">{toolsUsed(wake)}</p></>}
        <div className="foot">
          {wake.thread === undefined ? null : <button type="button" className="wk-btn" onClick={() => openThread(wake.thread ?? "")}>Open {ranIn}</button>}
          {working === undefined || workingThere ? null : <button type="button" className="wk-btn" onClick={() => openThread(working)}>See its working in the wakes thread</button>}
        </div>
      </>}
    </div></div> : null}
  </>;
}

export function byDay(wakes: readonly PastWakeShown[], now: number): { day: string; wakes: PastWakeShown[] }[] {
  const days = new Map<number, { day: string; wakes: PastWakeShown[] }>();
  for (const wake of wakes) {
    const started = Date.parse(wake.started_at);
    const at = daysFrom(now, started);
    const day = days.get(at);
    if (day === undefined) days.set(at, { day: dayHeading(started, now), wakes: [wake] });
    else day.wakes.push(wake);
  }
  return [...days.values()];
}

function Recent({ view, now, working, openThread, names }: { view: WakesView; now: number; working: string | undefined; openThread: (thread: string) => void; names: ThreadNames }) {
  if (view.recent.length === 0) return <p className="wk-none">No wake has run yet.</p>;
  return <>{byDay(view.recent, now).map(({ day, wakes }) => <div key={day}>
    <div className="wk-day">{day}</div>
    <div className="wk-log">{wakes.map((wake) => <WakeRow key={`${wake.thread ?? ""} ${wake.at}`} wake={wake} working={working} openThread={openThread} names={names} />)}</div>
  </div>)}</>;
}

export function runningWords(running: RunningWakeShown, character: string, label: (thread: string) => string = (thread) => thread): { who: ReactNode; rest: string } {
  if (running.sealed) return { who: "A wake in a sealed thread", rest: "" };
  const setOff = running.set_off;
  const where = running.thread === undefined ? "" : ` It runs in “${label(running.thread)}”.`;
  if (setOff.asked !== undefined) return { who: <>Wake {String(setOff.asked)}, which {character} asked for,</>, rest: where };
  if (setOff.schedules.length > 0) return { who: <b>{setOff.schedules.join(", ")}</b>, rest: where };
  return { who: setOff.by_hand ? "A wake started by hand" : "A wake", rest: where };
}

function Running({ running, character, ready, act, now, names }: { running: RunningWakeShown; character: string; ready: boolean; act: Act; now: number; names: ThreadNames }) {
  const { who, rest } = runningWords(running, character, names.label);
  return <div className="wk-now" role="status">
    <span className="spinner" aria-hidden="true" />
    <span className="grow">{who} has been running for {lengthOf(Math.max(0, now - Date.parse(running.since)))}.{rest}</span>
    <button type="button" className="wk-btn danger" disabled={!ready || running.stopping} onClick={() => void act(async () => { await workspace.actions.run("wake_stop", {}); })}>
      <Icon name="stop" size={12} />{running.stopping ? "Stopping…" : "Stop"}</button>
  </div>;
}

export function standingWords(view: WakesView): { text: string; tone: string } {
  if (view.stopped) return { text: "Shore is stopped", tone: "off" };
  if (!view.wakes_on) return { text: "Wakes are switched off", tone: "off" };
  if (view.dormant) return { text: "Dormant until you write", tone: "off" };
  return { text: view.wakes_left === 0 ? "Awake" : `Awake · goes dormant after ${counted(view.wakes_left, "more wake", "more wakes")} without you`, tone: "" };
}

function Page({ state, view, refresh }: { state: ChromeSnapshot; view: WakesView; refresh: () => Promise<void> }) {
  const now = Math.max(useNow(), Date.now());
  const { busy, run } = useAction();
  const ready = state.status === "ready" && !busy;
  const act: Act = async (work) => await run(async () => {
    const said = await work();
    await refresh();
    return typeof said === "string" ? said : undefined;
  });
  const openThread = (thread: string) => { navigate({ view: "chat" }); perform(() => workspace.openThread(thread)); };
  const standing = standingWords(view);
  const names: ThreadNames = {
    label: (thread) => { const found = state.threads.find((each) => each.id === thread); return found?.label !== undefined && found.label !== "" ? found.label : thread; },
    feed: (thread) => state.threads.some((each) => each.id === thread && each.feed === true),
  };
  return <div className="wk-page">
    <div className="wk-head">
      <div><h1>Wakes</h1><p className="wk-lede">What {view.character} does without you: the schedules, the wakes asked for once, and what each wake did.</p></div>
      <span className={`wk-awake ${standing.tone}`}><i />{standing.text}</span>
    </div>
    {view.running === null ? null : <Running running={view.running} character={view.character} ready={ready} act={act} now={now} names={names} />}
    <section className="settings-section">
      <div className="settings-section-head"><div><h2>Schedules</h2>
        <p className="settings-description">Markdown files with a <code>scheduled</code> section, in {view.folders}. {view.character} writes them. You can pause one, or run it once.</p></div></div>
      {view.schedules.length === 0 ? <p className="wk-none">No schedules yet.</p> : <div className="wk-list">
        {view.schedules.map((schedule) => <ScheduleRow key={schedule.name} schedule={schedule} view={view} ready={ready} act={act} now={now} openThread={openThread} names={names} />)}
      </div>}
      {view.problems.length === 0 ? null : <div className="wk-problems" role="group" aria-label="Not running">
        <h3>Not running</h3>
        <ul>{view.problems.map((each) => <li key={`${each.file} ${each.problem}`}>{each.folder ? null : <><code>{each.file}</code>: </>}<Ticks text={each.problem} /></li>)}</ul>
      </div>}
    </section>
    {view.asked.length === 0 ? null : <section className="settings-section">
      <div className="settings-section-head"><div><h2>Asked for</h2><p className="settings-description">Wakes {view.character} asked for once, with <code>shore self wake</code>.</p></div></div>
      <div className="wk-list">{view.asked.map((wake) => <AskedRow key={wake.number} wake={wake} view={view} ready={ready} act={act} now={now} openThread={openThread} names={names} />)}</div>
    </section>}
    <section className="settings-section">
      <div className="settings-section-head"><div><h2>Recent wakes</h2></div></div>
      <Recent view={view} now={now} working={state.threads.find((thread) => thread.wakes === true && thread.archived === undefined)?.id} openThread={openThread} names={names} />
    </section>
  </div>;
}

export function Wakes({ state, sidebarOpen, toggleSidebar, mobile }: { state: ChromeSnapshot; sidebarOpen: boolean; toggleSidebar: () => void; mobile: boolean }) {
  const { view, error, refresh } = useWakes(state, WAKES_EVERY_MS, WAKES_RUNNING_EVERY_MS);
  const character = state.characters.find((each) => each.name === state.character);
  return <div className="wakes">
    <header className="topbar">
      {sidebarOpen ? null : <IconButton icon={mobile ? "menu" : "panel"} label={mobile ? "Open sidebar" : "Expand sidebar"} onClick={toggleSidebar} />}
      {state.character === null ? <div className="topbar-title"><span className="topbar-name">Shore</span></div> : <>
        <Avatar name={state.character} avatar={character?.avatar} size={30} />
        <div className="topbar-title"><span className="topbar-name">{state.character}</span><span className="topbar-separator">/</span><span className="topbar-thread">Wakes</span></div>
      </>}
    </header>
    <ConnectionBanner state={state} />
    <HaltBanner state={state} />
    <main className="wk-scroll" aria-label="Wakes">
      {state.character === null ? <div className="wk-page"><p className="wk-none">Choose a character in the sidebar first: wakes belong to a character.</p></div>
        : view === undefined ? <div className="wk-page">{error === "" ? <div className="wk-none"><Spinner /></div> : <p className="form-error" role="alert">{error}</p>}</div>
        : <Page state={state} view={view} refresh={refresh} />}
    </main>
  </div>;
}
