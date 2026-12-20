import { offerUndo } from "@/components/undo"
import { perform, run, workspace } from "@/data/shore"
import { liveProjects } from "@/data/threads"
import type { ReminderView } from "@/data/types"

export interface ReminderFields {
  note: string
  when: string
  every: string | undefined
  project: string | undefined
  check: string
  folder: string
}

const orNone = (text: string) => (text === "" ? null : text)

function trimmed(fields: ReminderFields) {
  const check = fields.check.trim()
  return { note: fields.note.trim(), check, folder: check === "" ? "" : fields.folder.trim() }
}

export async function addReminder(fields: ReminderFields) {
  const { note, check, folder } = trimmed(fields)
  await run("add_reminder", {
    note,
    when: fields.when,
    every: fields.every ?? null,
    project: fields.project ?? null,
    check: orNone(check),
    cwd: orNone(folder),
  })
  await workspace.refreshReminders()
}

export async function changeReminder(reminder: ReminderView, fields: ReminderFields) {
  const { note, check, folder } = trimmed(fields)
  const changes = {
    ...(note === reminder.note ? {} : { note }),
    ...(fields.when === reminder.at ? {} : { when: fields.when }),
    ...(fields.every === reminder.every ? {} : { every: fields.every ?? null }),
    ...(check === (reminder.check ?? "") ? {} : { check: orNone(check) }),
    ...(check === "" || folder === (reminder.cwd ?? "") ? {} : { cwd: orNone(folder) }),
  }
  if (Object.keys(changes).length === 0) return
  await run("edit_reminder", { id: reminder.id, ...changes })
  await workspace.refreshReminders()
}

export const liveProject = (id: string | undefined) =>
  liveProjects(workspace.getSnapshot().projects).find((project) => project.id === id)?.id

export function cancelReminder({ id, note, at: when, every, project, check = "", cwd: folder = "" }: ReminderView) {
  perform(async () => {
    await run("cancel_reminder", { id })
    await workspace.refreshReminders()
    offerUndo("Reminder cancelled", () =>
      perform(() => addReminder({ note, when, every, project: liveProject(project), check, folder })),
    )
  })
}
