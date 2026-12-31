import { useState } from "react";
import type { ReminderView, ProjectView } from "../../protocol/operations.ts";
import { ACTIVITY_LISTS, navigate, replaceRoute, type ActivityList } from "../app/route.ts";
import { NO_PROJECT, threadLabel } from "../sidebar/order.ts";
import { Working } from "../sidebar/ThreadRow.tsx";
import { useNow } from "../sidebar/row_time.ts";
import { Icon } from "../ui/icons.tsx";
import { dayAndTime, openThreadNamed, Page, PageTitle, shortDay, type Frame } from "./Page.tsx";
import { DeleteReminderDialog, ReminderDialog, type AddedReminder } from "./ReminderDialog.tsx";
import { sentenceCase } from "../ui/words.ts";
import { lastWoken, onTrigger, wakeRate, wakesOf, type Wake } from "./wakes.ts";

export function everyWords(every: string | undefined): string | undefined {
  if (every === undefined) return undefined;
  const match = /^(\d+)([mhdw])$/.exec(every);
  if (match === null) return `every ${every}`;
  const count = Number(match[1]);
  const unit = { m: "minute", h: "hour", d: "day", w: "week" }[match[2] as "m" | "h" | "d" | "w"];
  if (count === 1) return unit === "day" ? "daily" : unit === "week" ? "weekly" : unit === "hour" ? "hourly" : "every minute";
  return `every ${String(count)} ${unit}s`;
}

function projectName(projects: readonly ProjectView[], id = NO_PROJECT): string {
  return id === NO_PROJECT ? "No project" : projects.find((project) => project.id === id)?.name ?? id;
}

function InProject({ projects, id }: { projects: readonly ProjectView[]; id: string | undefined }) {
  const name = projectName(projects, id);
  return projects.some((project) => project.id === id) ? <button type="button" className="link-button" onClick={() => navigate({ view: "project", id: id ?? NO_PROJECT })}>{name}</button> : name;
}

export function showReminders({ trigger, project }: AddedReminder, inProject: boolean): void {
  replaceRoute({ view: "activity", list: trigger ? "triggers" : "scheduled", project: !inProject ? undefined : project === "" ? NO_PROJECT : project });
}

export function ReminderRow({ reminder, state, ready, now, inProject }: { reminder: ReminderView; state: Frame["state"]; ready: boolean; now: number; inProject: boolean }) {
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null);
  const close = () => setDialog(null);
  const character = state.character ?? "The character";
  const when = dayAndTime(reminder.at, now);
  const every = everyWords(reminder.every);
  const trigger = onTrigger(reminder);
  const last = reminder.every === undefined ? undefined : lastWoken(state.threads, reminder);
  const woken = last?.wake === undefined ? undefined : { thread: last.id, ...dayAndTime(last.wake.at, now) };
  const from = reminder.created_in === undefined ? undefined : state.threads.find((thread) => thread.id === reminder.created_in);
  const wakeFailed = reminder.wake_failed;
  const tried = wakeFailed === undefined ? undefined : state.threads.find((thread) => thread.id === wakeFailed.thread);
  return <li className="act-row" data-reminder={reminder.id}>
    <div className="act-when">{trigger ? sentenceCase(wakeRate([reminder], wakesOf(state), now)) : when.day}<span>{trigger ? `checked ${every ?? ""}${/[dw]$/.test(reminder.every ?? "") ? ` at ${when.time}` : ""}` : [when.time, every].filter((part) => part !== undefined).join(" · ")}</span></div>
    <div className="act-main">
      {inProject ? null : <div className="act-head"><Icon name={trigger ? "trigger" : "reminder"} size={15} /><span className="act-where"><InProject projects={state.projects} id={reminder.project} /></span></div>}
      <p className="act-note">“{reminder.note}”</p>
      <div className="act-out">
        {woken === undefined ? null : <span><Icon name="clock" size={13} />Last woke {character} <button type="button" className="link-button" onClick={() => openThreadNamed(woken.thread)}>{woken.day}, {woken.time}</button></span>}
        <span><Icon name="chat" size={13} />Set {shortDay(reminder.created_at, now)}{reminder.created_in === undefined ? "" : " in "}{from === undefined ? reminder.created_in ?? "" : <button type="button" className="link-button" onClick={() => openThreadNamed(from.id)}>{threadLabel(from)}</button>}</span>
        {reminder.changed_at === undefined ? null : <span><Icon name="person" size={13} />Changed {shortDay(reminder.changed_at, now)} by {reminder.changed_by === "user" ? "you" : character}</span>}
        {reminder.check === undefined ? null : <span><Icon name="terminal" size={13} />Checks <code>{reminder.check.split(/(\s+)/).map((part, index) => part.trim() === "" ? part : <span key={index}>{part}</span>)}</code></span>}
        {reminder.failed === undefined ? null : <span className="act-failed"><Icon name="alert" size={13} />Check failed {shortDay(reminder.failed.at, now)}: {reminder.failed.text.split("\n")[0]}</span>}
        {reminder.wake_paused === undefined ? null : <span><Icon name="pause" size={13} /><button type="button" className="link-button" onClick={() => navigate({ view: "settings", page: "usage" })}>Paused</button>: {reminder.wake_paused}</span>}
        {wakeFailed === undefined ? null : <>
          <span className="act-failed"><Icon name="alert" size={13} />Waking failed {shortDay(wakeFailed.at, now)}, trying again: {wakeFailed.text.split("\n")[0]}</span>
          <span><Icon name="chat" size={13} />In <button type="button" className="link-button" onClick={() => openThreadNamed(wakeFailed.thread)}>{tried === undefined ? wakeFailed.thread : threadLabel(tried)}</button></span>
        </>}
      </div>
    </div>
    <div className="act-actions">
      <button type="button" className="button small" disabled={!ready} onClick={() => setDialog("edit")}>Edit</button>
      <button type="button" className="button small ghost" disabled={!ready} onClick={() => setDialog("delete")}>Delete</button>
    </div>
    {dialog === "edit" ? <ReminderDialog state={state} reminder={reminder} close={close} /> : dialog === "delete" ? <DeleteReminderDialog reminder={reminder} close={close} /> : null}
  </li>;
}

const ENDED = {
  running: <span className="pill"><span className="spinner" aria-hidden="true" />Running</span>,
  quiet: <span className="pill"><Icon name="quiet" size={13} />Quiet</span>,
  wrote: <span className="pill told"><Icon name="chat" size={13} />Wrote to you</span>,
};

function WakeRow({ wake: { thread, wake, ended }, projects, now, mixed, inProject }: { wake: Wake; projects: readonly ProjectView[]; now: number; mixed: boolean; inProject: boolean }) {
  const when = dayAndTime(wake.at, now);
  const { label = "" } = thread;
  const archived = thread.archived !== undefined;
  const placed = !inProject || archived;
  return <li className="act-row act-wake" data-thread={thread.id}>
    <div className="act-when">{when.day}<span>{when.time}</span></div>
    <div className="act-main">
      {!mixed && label === "" && !placed ? null : <div className="act-head">
        {mixed ? ENDED[ended] : null}{label === "" ? null : <span className="act-thread">{label}</span>}{placed ? <span className="act-where">{inProject ? null : <InProject projects={projects} id={thread.project} />}{archived ? inProject ? "Archived" : " · Archived" : null}</span> : null}
      </div>}
      <p className="act-note">“{wake.note}”</p>
    </div>
    <button type="button" data-row className="button small" aria-label={`Open ${threadLabel(thread)}`} onClick={() => openThreadNamed(thread.id)}>Open</button>
  </li>;
}

const WORDS: Readonly<Record<ActivityList, { name: string; none: string }>> = {
  scheduled: { name: "Scheduled", none: "No reminders scheduled" },
  triggers: { name: "On trigger", none: "No reminders on a trigger" },
  wakes: { name: "All wakes", none: "No wakes yet" },
  quiet: { name: "Quiet wakes", none: "No quiet wakes" },
  wrote: { name: "Wrote to you", none: "No wakes with a message to you" },
};

const EVERYWHERE = "all";
const IN = "in:";
const FIRST_WAKES = 30;

export function ActivityPage({ frame, list = "scheduled", project }: { frame: Frame; list?: ActivityList | undefined; project?: string | undefined }) {
  const { state } = frame;
  const now = useNow();
  const [adding, setAdding] = useState(false);
  const inProject = project !== undefined;
  const chosen = inProject ? `${IN}${project}` : EVERYWHERE;
  const place = `${list} ${chosen}`;
  const [older, setOlder] = useState({ place, count: FIRST_WAKES });
  const count = older.place === place ? older.count : FIRST_WAKES;
  const ready = state.status === "ready";
  const character = state.character ?? "The character";
  const inside = (id = NO_PROJECT) => !inProject || id === project;
  const everyWake = wakesOf(state);
  const wakes = everyWake.filter(({ thread }) => inside(thread.project));
  const reminders = state.reminders.filter((reminder) => inside(reminder.project));
  const lists = { scheduled: reminders.filter((reminder) => !onTrigger(reminder)), triggers: reminders.filter(onTrigger).sort((a, b) => a.id - b.id), wakes, quiet: wakes.filter(({ ended }) => ended === "quiet"), wrote: wakes.filter(({ ended }) => ended === "wrote") };
  const places = [...new Set([...state.reminders.map((reminder) => reminder.project ?? NO_PROJECT), ...everyWake.map(({ thread }) => thread.project ?? NO_PROJECT), ...(inProject ? [project] : [])])];
  const choices = places.filter((id) => id !== NO_PROJECT).map((id) => ({ id, name: projectName(state.projects, id) })).sort((a, b) => a.name.localeCompare(b.name));
  return <Page frame={frame} label="Activity" crumbs={[{ label: "Activity" }]}>
    <PageTitle icon="activity" title="Activity" action={<button type="button" className="button primary" disabled={!ready} onClick={() => setAdding(true)}>New reminder</button>}>{character} wakes when a reminder comes due or its trigger goes off. A wake where it didn’t write to you is quiet, and stays out of the sidebar.</PageTitle>
    <div className="act-lists">
      <div className="pj-chips" role="group" aria-label="Show">
        {ACTIVITY_LISTS.map((id) => <button key={id} type="button" className="pj-chip" aria-pressed={id === list} onClick={() => replaceRoute({ view: "activity", list: id, project })}>
          {WORDS[id].name} <span className="pj-count">{String(lists[id].length)}</span>{id === "wakes" && wakes.some(({ ended }) => ended === "running") ? <Working says="a wake is running" /> : null}
        </button>)}
      </div>
      {places.length < 2 && !inProject ? null : <select className="select" aria-label="Project" value={chosen} onChange={({ target: { value } }) => replaceRoute({ view: "activity", list, project: value === EVERYWHERE ? undefined : value.slice(IN.length) })}>
        <option value={EVERYWHERE}>All projects</option>
        {choices.map(({ id, name }) => <option key={id} value={`${IN}${id}`}>{name}</option>)}
        {places.includes(NO_PROJECT) ? <option value={IN}>No project</option> : null}
      </select>}
    </div>
    {lists[list].length === 0 ? <p className="pg-card pg-empty">{WORDS[list].none}{!inProject ? "" : project === NO_PROJECT ? " outside a project" : ` in ${projectName(state.projects, project)}`}.</p>
      : list === "scheduled" || list === "triggers" ? <ul className="pg-card pg-rows" aria-label="Reminders">{lists[list].map((reminder) => <ReminderRow key={reminder.id} reminder={reminder} state={state} ready={ready} now={now} inProject={inProject} />)}</ul>
      : <ul className="pg-card pg-rows" aria-label="Wakes">
        {lists[list].slice(0, count).map((wake) => <WakeRow key={wake.thread.id} wake={wake} projects={state.projects} now={now} mixed={list === "wakes"} inProject={inProject} />)}
        {lists[list].length <= count ? null : <li key={`past ${String(count)}`}><button type="button" data-row className="pg-row pg-more" onClick={() => setOlder({ place, count: count + FIRST_WAKES })}>Show older</button></li>}
      </ul>}
    {adding ? <ReminderDialog state={state} project={project} close={() => setAdding(false)}
      added={(made) => showReminders(made, inProject)} /> : null}
  </Page>;
}
