import { useState } from "react";
import type { ReminderView } from "../../protocol/operations.ts";
import { workspace } from "../app/state.ts";
import { Form, useSubmit } from "../chat/dialogs.tsx";
import { liveProjects } from "../sidebar/order.ts";
import type { ChromeSnapshot } from "../workspace.ts";

interface ReminderForm { when: string; note: string; every: string; project: string; check: string; cwd: string }

const HOUR_MS = 60 * 60 * 1000;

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

export function reminderChanges(reminder: ReminderView, form: ReminderForm): Record<string, string | null> {
  const every = changedText(form.every, reminder.every);
  const project = changedText(form.project, reminder.project);
  const check = changedText(form.check, reminder.check);
  const cwd = form.check.trim() === "" ? undefined : changedText(form.cwd, reminder.cwd);
  return {
    ...(form.when === localInput(reminder.at) ? {} : { when: new Date(form.when).toISOString() }),
    ...(form.note.trim() === reminder.note ? {} : { note: form.note.trim() }),
    ...(every === undefined ? {} : { every: every.value }),
    ...(project === undefined ? {} : { project: project.value }),
    ...(check === undefined ? {} : { check: check.value }),
    ...(cwd === undefined ? {} : { cwd: cwd.value }),
  };
}

function newReminder({ when, note, every, project, check, cwd }: ReminderForm) {
  const [repeats, checks, folder] = [every.trim(), check.trim(), cwd.trim()];
  return {
    when: new Date(when).toISOString(),
    note: note.trim(),
    ...(repeats === "" ? {} : { every: repeats }),
    ...(project === "" ? {} : { project }),
    ...(checks === "" ? {} : { check: checks }),
    ...(checks === "" || folder === "" ? {} : { cwd: folder }),
  };
}

export interface AddedReminder { trigger: boolean; project: string }

export function ReminderDialog({ state, reminder, project: startIn, added, close }: { state: ChromeSnapshot; reminder?: ReminderView; project?: string | undefined; added?: (reminder: AddedReminder) => void; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const character = state.character ?? "The character";
  const projects = liveProjects(state.projects);
  const [form, setForm] = useState<ReminderForm>(() => ({
    when: localInput(reminder?.at ?? new Date(Date.now() + HOUR_MS).toISOString()), note: reminder?.note ?? "", every: reminder?.every ?? "",
    project: reminder === undefined ? projects.find((each) => each.id === startIn)?.id ?? "" : reminder.project ?? "", check: reminder?.check ?? "", cwd: reminder?.cwd ?? "",
  }));
  const change = (part: Partial<ReminderForm>) => setForm({ ...form, ...part });
  const { when, note, every, project, check, cwd } = form;
  const trigger = every.trim() !== "" && check.trim() !== "";
  const elsewhere = project === "" || projects.some((each) => each.id === project) ? undefined : state.projects.find((each) => each.id === project)?.name ?? project;
  return <Form title={reminder === undefined ? "New reminder" : `Edit reminder #${String(reminder.id)}`} close={close} busy={busy} error={error} action={reminder === undefined ? "Schedule" : "Save"} disabled={note.trim() === "" || when === ""} submit={() => run(async () => {
    if (reminder === undefined) {
      await workspace.actions.run("add_reminder", newReminder(form));
      await workspace.refreshReminders();
      added?.({ trigger, project });
      return "Reminder scheduled";
    }
    const changes = reminderChanges(reminder, form);
    if (Object.keys(changes).length === 0) return undefined;
    await workspace.actions.run("edit_reminder", { id: reminder.id, ...changes });
    await workspace.refreshReminders();
    return "Reminder saved";
  })}>
    <label className="field"><span>Note</span><textarea className="input textarea" data-autofocus rows={reminder === undefined ? 4 : 6} placeholder={`What should ${character} check or follow up on?`} value={note} onChange={(event) => change({ note: event.target.value })} /></label>
    <p className="form-hint">What {character} is told when the reminder comes due.{reminder === undefined ? "" : ` When it wakes, ${character} also sees that you changed it.`}</p>
    <label className="field"><span>{trigger ? "Next check" : "When"}</span><input className="input" type="datetime-local" value={when} onChange={(event) => change({ when: event.target.value })} /></label>
    {projects.length === 0 && project === "" ? null : <label className="field"><span>Project <span className="muted">(optional)</span></span>
      <select className="select" value={project} onChange={(event) => change({ project: event.target.value })}>
        <option value="">No project</option>
        {elsewhere === undefined ? null : <option value={project}>{elsewhere}</option>}
        {projects.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}
      </select>
    </label>}
    <label className="field"><span>Repeats every <span className="muted">(optional)</span></span><input className="input mono" value={every} placeholder="30m, 2h, 1d, 1w" onChange={(event) => change({ every: event.target.value })} /></label>
    <p className="form-hint">Leave empty for a reminder that comes due once. Day and week intervals keep the time of day.</p>
    <label className="field"><span>Check <span className="muted">(optional)</span></span><input className="input mono" value={check} onChange={(event) => change({ check: event.target.value })} /></label>
    <p className="form-hint">A command run first, without calling the model. {character} wakes only if it prints something.</p>
    {check.trim() === "" ? null : <label className="field"><span>Check folder <span className="muted">(optional)</span></span><input className="input mono" value={cwd} placeholder="workspace root" onChange={(event) => change({ cwd: event.target.value })} /></label>}
  </Form>;
}

export function DeleteReminderDialog({ reminder, close }: { reminder: ReminderView; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  return <Form title="Delete this reminder?" close={close} busy={busy} error={error} action="Delete" danger submit={() => run(async () => {
    await workspace.actions.run("cancel_reminder", { id: reminder.id });
    await workspace.refreshReminders();
    return "Reminder deleted";
  })}>
    <p className="form-text">“{reminder.note}”</p>
  </Form>;
}
