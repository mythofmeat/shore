import { useState } from "react";
import type { ReminderView, ProjectView } from "../../protocol/operations.ts";
import { ACTIVITY_LISTS, replaceRoute, type ActivityList } from "../app/route.ts";
import { workspace } from "../app/state.ts";
import { Form, useSubmit } from "../chat/dialogs.tsx";
import { useAction } from "../settings/shared.tsx";
import { NO_PROJECT, threadLabel } from "../sidebar/order.ts";
import { Working } from "../sidebar/ThreadRow.tsx";
import { useNow } from "../sidebar/row_time.ts";
import { Icon } from "../ui/icons.tsx";
import { dayAndTime, openThreadNamed, Page, PageTitle, shortDay, type Frame } from "./Page.tsx";
import { lastWoken, onTrigger, wakesOf, type Wake } from "./wakes.ts";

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

function localInput(iso: string): string {
  const at = new Date(iso);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${String(at.getFullYear())}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`;
}

function changedText(value: string, was: string | undefined): { value: string | null } | undefined {
  const trimmed = value.trim();
  if (trimmed === (was ?? "")) return undefined;
  return { value: trimmed === "" ? null : trimmed };
}

export function reminderChanges(reminder: ReminderView, form: { when: string; note: string; every: string; check: string; cwd: string }): Record<string, string | null> {
  const every = changedText(form.every, reminder.every);
  const check = changedText(form.check, reminder.check);
  const cwd = form.check.trim() === "" ? undefined : changedText(form.cwd, reminder.cwd);
  return {
    ...(form.when === localInput(reminder.at) ? {} : { when: new Date(form.when).toISOString() }),
    ...(form.note.trim() === reminder.note ? {} : { note: form.note.trim() }),
    ...(every === undefined ? {} : { every: every.value }),
    ...(check === undefined ? {} : { check: check.value }),
    ...(cwd === undefined ? {} : { cwd: cwd.value }),
  };
}

export function NewReminderDialog({ character, projects, project: startIn, close }: { character: string; projects: readonly ProjectView[]; project?: string | undefined; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [when, setWhen] = useState(() => localInput(new Date(Date.now() + 60 * 60 * 1000).toISOString()));
  const [note, setNote] = useState("");
  const activeProjects = projects.filter((each) => each.archived === undefined);
  const [project, setProject] = useState(activeProjects.find((each) => each.id === startIn)?.id ?? "");
  const [every, setEvery] = useState("");
  const [check, setCheck] = useState("");
  const [cwd, setCwd] = useState("");
  return <Form title="New reminder" close={close} busy={busy} error={error} action="Schedule" disabled={note.trim() === "" || when === ""} submit={() => run(async () => {
    const trimmedCheck = check.trim();
    await workspace.actions.run("add_reminder", {
      when: new Date(when).toISOString(),
      note: note.trim(),
      ...(every.trim() === "" ? {} : { every: every.trim() }),
      ...(project === "" ? {} : { project }),
      ...(trimmedCheck === "" ? {} : { check: trimmedCheck }),
      ...(trimmedCheck === "" || cwd.trim() === "" ? {} : { cwd: cwd.trim() }),
    });
    await workspace.refreshReminders();
    return "Reminder scheduled";
  })}>
    <label className="field"><span>Note</span><textarea className="input textarea" data-autofocus rows={4} placeholder={`What should ${character} check or follow up on?`} value={note} onChange={(event) => setNote(event.target.value)} /></label>
    <p className="form-hint">What {character} is told when the reminder comes due.</p>
    <label className="field"><span>When</span><input className="input" type="datetime-local" value={when} onChange={(event) => setWhen(event.target.value)} /></label>
    {activeProjects.length === 0 ? null : <label className="field"><span>Project <span className="muted">(optional)</span></span>
      <select className="input" value={project} onChange={(event) => setProject(event.target.value)}>
        <option value="">No project</option>
        {activeProjects.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}
      </select>
    </label>}
    <label className="field"><span>Repeats every <span className="muted">(optional)</span></span><input className="input mono" value={every} placeholder="30m, 2h, 1d, 1w" onChange={(event) => setEvery(event.target.value)} /></label>
    <p className="form-hint">Leave empty for a reminder that comes due once. Day and week intervals keep the time of day.</p>
    <label className="field"><span>Check <span className="muted">(optional)</span></span><input className="input mono" value={check} onChange={(event) => setCheck(event.target.value)} /></label>
    <p className="form-hint">A command run first, without calling the model. {character} wakes only if it prints something.</p>
    {check.trim() === "" ? null : <label className="field"><span>Check folder <span className="muted">(optional)</span></span><input className="input mono" value={cwd} placeholder="workspace root" onChange={(event) => setCwd(event.target.value)} /></label>}
  </Form>;
}

export function ReminderDialog({ reminder, character, close }: { reminder: ReminderView; character: string; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [when, setWhen] = useState(localInput(reminder.at));
  const [note, setNote] = useState(reminder.note);
  const [every, setEvery] = useState(reminder.every ?? "");
  const [check, setCheck] = useState(reminder.check ?? "");
  const [cwd, setCwd] = useState(reminder.cwd ?? "");
  return <Form title={`Edit reminder #${String(reminder.id)}`} close={close} busy={busy} error={error} action="Save" disabled={note.trim() === "" || when === ""} submit={() => run(async () => {
    const changes = reminderChanges(reminder, { when, note, every, check, cwd });
    if (Object.keys(changes).length === 0) return undefined;
    await workspace.actions.run("edit_reminder", { id: reminder.id, ...changes });
    await workspace.refreshReminders();
    return "Reminder saved";
  })}>
    <label className="field"><span>Note</span><textarea className="input textarea" data-autofocus rows={6} value={note} onChange={(event) => setNote(event.target.value)} /></label>
    <p className="form-hint">What {character} is told when the reminder comes due. When it wakes, {character} also sees that you changed it.</p>
    <label className="field"><span>When</span><input className="input" type="datetime-local" value={when} onChange={(event) => setWhen(event.target.value)} /></label>
    <label className="field"><span>Repeats every <span className="muted">(optional)</span></span><input className="input mono" value={every} placeholder="30m, 2h, 1d, 1w" onChange={(event) => setEvery(event.target.value)} /></label>
    <p className="form-hint">Leave empty for a reminder that comes due once. Day and week intervals keep the time of day.</p>
    <label className="field"><span>Check <span className="muted">(optional)</span></span><input className="input mono" value={check} onChange={(event) => setCheck(event.target.value)} /></label>
    <p className="form-hint">A command run first, without calling the model. {character} wakes only if it prints something.</p>
    {check.trim() === "" ? null : <label className="field"><span>Check folder <span className="muted">(optional)</span></span><input className="input mono" value={cwd} placeholder="workspace root" onChange={(event) => setCwd(event.target.value)} /></label>}
  </Form>;
}

export function ReminderRow({ reminder, state, ready, now, inProject = false }: { reminder: ReminderView; state: Frame["state"]; ready: boolean; now: number; inProject?: boolean }) {
  const { busy, run } = useAction();
  const [editing, setEditing] = useState(false);
  const character = state.character ?? "The character";
  const when = dayAndTime(reminder.at, now);
  const every = everyWords(reminder.every);
  const trigger = onTrigger(reminder);
  const woken = reminder.every === undefined ? undefined : lastWoken(state.threads, reminder);
  const wokenAt = woken?.wake === undefined ? undefined : dayAndTime(woken.wake.at, now);
  const from = reminder.created_in === undefined ? undefined : state.threads.find((thread) => thread.id === reminder.created_in);
  const wakeFailed = reminder.wake_failed;
  const tried = wakeFailed === undefined ? undefined : state.threads.find((thread) => thread.id === wakeFailed.thread);
  return <li className="act-row" data-reminder={reminder.id}>
    <div className="act-when">{trigger ? "On trigger" : when.day}<span>{trigger ? `checked ${every ?? ""}` : [when.time, every].filter((part) => part !== undefined).join(" · ")}</span></div>
    <div className="act-main">
      {inProject ? null : <div className="act-head"><Icon name={trigger ? "trigger" : "reminder"} size={15} /><span className="act-where">{projectName(state.projects, reminder.project)}</span></div>}
      <p className="act-note">“{reminder.note}”</p>
      <div className="act-out">
        {woken === undefined || wokenAt === undefined ? null : <span><Icon name="clock" size={13} />Last woke {character} <button type="button" className="link-button" onClick={() => openThreadNamed(woken.id)}>{wokenAt.day}, {wokenAt.time}</button></span>}
        <span><Icon name="chat" size={13} />Set {shortDay(reminder.created_at, now)}{reminder.created_in === undefined ? "" : " in "}{from === undefined ? reminder.created_in ?? "" : <button type="button" className="link-button" onClick={() => openThreadNamed(from.id)}>{threadLabel(from)}</button>}</span>
        {reminder.changed_at === undefined ? null : <span><Icon name="person" size={13} />Changed {shortDay(reminder.changed_at, now)} by {reminder.changed_by === "user" ? "you" : character}</span>}
        {reminder.check === undefined ? null : <span><Icon name="terminal" size={13} />Checks <code>{reminder.check.split(/(\s+)/).map((part, index) => part.trim() === "" ? part : <span key={index}>{part}</span>)}</code></span>}
        {reminder.failed === undefined ? null : <span className="act-failed"><Icon name="alert" size={13} />Check failed {shortDay(reminder.failed.at, now)}: {reminder.failed.text.split("\n")[0]}</span>}
        {wakeFailed === undefined ? null : <>
          <span className="act-failed"><Icon name="alert" size={13} />Waking failed {shortDay(wakeFailed.at, now)}, trying again: {wakeFailed.text.split("\n")[0]}</span>
          <span><Icon name="chat" size={13} />In <button type="button" className="link-button" onClick={() => openThreadNamed(wakeFailed.thread)}>{tried === undefined ? wakeFailed.thread : threadLabel(tried)}</button></span>
        </>}
      </div>
    </div>
    <div className="act-actions">
      <button type="button" className="button small" disabled={!ready || busy} onClick={() => setEditing(true)}>Edit</button>
      <button type="button" className="button small ghost" disabled={!ready || busy} onClick={() => void run(async () => {
        await workspace.actions.run("cancel_reminder", { id: reminder.id });
        await workspace.refreshReminders();
        return "Reminder cancelled";
      })}>Cancel</button>
    </div>
    {editing ? <ReminderDialog reminder={reminder} character={character} close={() => setEditing(false)} /> : null}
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
  const where = [...(inProject ? [] : [projectName(projects, thread.project)]), ...(thread.archived === undefined ? [] : ["Archived"])].join(" · ");
  return <li className="act-row act-wake" data-thread={thread.id}>
    <div className="act-when">{when.day}<span>{when.time}</span></div>
    <div className="act-main">
      {!mixed && label === "" && where === "" ? null : <div className="act-head">
        {mixed ? ENDED[ended] : null}{label === "" ? null : <span className="act-thread">{label}</span>}{where === "" ? null : <span className="act-where">{where}</span>}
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
    {adding ? <NewReminderDialog character={character} projects={state.projects} project={project} close={() => setAdding(false)} /> : null}
  </Page>;
}
