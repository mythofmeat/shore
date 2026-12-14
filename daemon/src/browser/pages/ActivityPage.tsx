import type { AlarmView, ProjectView, ThreadView, ThreadWakeView } from "../../protocol/operations.ts";
import { workspace } from "../app/state.ts";
import { useAction } from "../settings/shared.tsx";
import { threadLabel } from "../sidebar/order.ts";
import { useNow } from "../sidebar/row_time.ts";
import { Icon } from "../ui/icons.tsx";
import { dayAndTime, openThreadNamed, Page, PageTitle, Section, shortDay, type Frame } from "./Page.tsx";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

type Woken = ThreadView & { wake: ThreadWakeView };

export function recentWakes(threads: readonly ThreadView[], now: number): Woken[] {
  return threads.filter((thread): thread is Woken => thread.wake !== undefined && now - Date.parse(thread.wake.at) <= WEEK_MS)
    .sort((a, b) => b.wake.at.localeCompare(a.wake.at));
}

export function everyWords(every: string | undefined): string | undefined {
  if (every === undefined) return undefined;
  const match = /^(\d+)([mhdw])$/.exec(every);
  if (match === null) return `every ${every}`;
  const count = Number(match[1]);
  const unit = { m: "minute", h: "hour", d: "day", w: "week" }[match[2] as "m" | "h" | "d" | "w"];
  if (count === 1) return unit === "day" ? "daily" : unit === "week" ? "weekly" : unit === "hour" ? "hourly" : "every minute";
  return `every ${String(count)} ${unit}s`;
}

function projectName(projects: readonly ProjectView[], id: string | undefined): string {
  return id === undefined ? "No project" : projects.find((project) => project.id === id)?.name ?? id;
}

export function AlarmRow({ alarm, state, ready, now }: { alarm: AlarmView; state: Frame["state"]; ready: boolean; now: number }) {
  const { busy, run } = useAction();
  const when = dayAndTime(alarm.at);
  const every = everyWords(alarm.every);
  const from = alarm.created_in === undefined ? undefined : state.threads.find((thread) => thread.id === alarm.created_in);
  const wakeFailed = alarm.wake_failed;
  const tried = wakeFailed === undefined ? undefined : state.threads.find((thread) => thread.id === wakeFailed.thread);
  return <li className="act-row" data-alarm={alarm.id}>
    <div className="act-when">{when.day}<span>{[when.time, every].filter((part) => part !== undefined).join(" · ")}</span></div>
    <div className="act-main">
      <div className="act-head"><Icon name="alarm" size={15} /><span className="act-where">{projectName(state.projects, alarm.project)}</span></div>
      <p className="act-note">“{alarm.note}”</p>
      <div className="act-out">
        <span><Icon name="chat" size={13} />Set {shortDay(alarm.created_at, now)}{alarm.created_in === undefined ? "" : " in "}{from === undefined ? alarm.created_in ?? "" : <button type="button" className="link-button" onClick={() => openThreadNamed(from.id)}>{threadLabel(from)}</button>}</span>
        {alarm.check === undefined ? null : <span><Icon name="terminal" size={13} />Checks <code>{alarm.check}</code></span>}
        {alarm.failed === undefined ? null : <span className="act-failed"><Icon name="alert" size={13} />Its check failed {shortDay(alarm.failed.at, now)}: {alarm.failed.text.split("\n")[0]}</span>}
        {wakeFailed === undefined ? null : <>
          <span className="act-failed"><Icon name="alert" size={13} />Waking failed {shortDay(wakeFailed.at, now)}, trying again: {wakeFailed.text.split("\n")[0]}</span>
          <span><Icon name="chat" size={13} />In <button type="button" className="link-button" onClick={() => openThreadNamed(wakeFailed.thread)}>{tried === undefined ? wakeFailed.thread : threadLabel(tried)}</button></span>
        </>}
      </div>
    </div>
    <div><button type="button" className="button small ghost" disabled={!ready || busy} onClick={() => void run(async () => {
      await workspace.actions.run("cancel_alarm", { id: alarm.id });
      await workspace.refreshAlarms();
      return "Alarm cancelled";
    })}>Cancel</button></div>
  </li>;
}

function WakeRow({ thread, projects }: { thread: Woken; projects: readonly ProjectView[] }) {
  const wake = thread.wake;
  const when = dayAndTime(wake.at);
  return <li className="act-row">
    <div className="act-when">{when.day}<span>{when.time}</span></div>
    <div className="act-main">
      <div className="act-head">
        {thread.quiet === true ? <span className="pill quiet"><Icon name="quiet" size={13} />Kept quiet</span> : <span className="pill told"><Icon name="chat" size={13} />Messaged you</span>}
        <span className="act-thread">{threadLabel(thread)}</span>
        <span className="act-where">{projectName(projects, thread.project)}</span>
      </div>
      <p className="act-note">“{wake.note}”</p>
    </div>
    <div><button type="button" className="button small" onClick={() => openThreadNamed(thread.id)}>Open</button></div>
  </li>;
}

export function ActivityPage({ frame }: { frame: Frame }) {
  const { state } = frame;
  const now = useNow();
  const ready = state.status === "ready";
  const character = state.character ?? "The character";
  const alarms = state.alarms;
  const trying = new Set(alarms.map((alarm) => alarm.wake_failed?.thread));
  const wakes = recentWakes(state.threads, now).filter((thread) => !trying.has(thread.id));
  return <Page frame={frame} label="Activity" crumbs={[{ label: "Activity" }]}>
    <PageTitle icon="activity" title="Activity">Everything {character} did on its own, including the wakes it kept to itself.</PageTitle>
    <Section title="Coming up" count={alarms.length === 1 ? "1 alarm" : `${String(alarms.length)} alarms`}>
      {alarms.length === 0 ? <p className="pg-card pg-empty">No alarms. {character} only works while you’re both here.</p>
        : <ul className="pg-card pg-rows" aria-label="Alarms">{alarms.map((alarm) => <AlarmRow key={alarm.id} alarm={alarm} state={state} ready={ready} now={now} />)}</ul>}
    </Section>
    <Section title="Last 7 days" count={wakes.length === 1 ? "1 wake" : `${String(wakes.length)} wakes`}>
      {wakes.length === 0 ? <p className="pg-card pg-empty">No wakes this week.</p>
        : <ul className="pg-card pg-rows" aria-label="Wakes">{wakes.map((thread) => <WakeRow key={thread.id} thread={thread} projects={state.projects} />)}</ul>}
    </Section>
  </Page>;
}
