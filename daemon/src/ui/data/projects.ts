import { shortModel } from "./models"
import { liveProjects, threadsInProject } from "./threads"
import type { ProjectChangeView, ProjectView, ReminderView, ThreadView } from "./types"
import { listed } from "./words"

export interface ProjectLine {
  project: ProjectView
  threads: ThreadView[]
  reminders: ReminderView[]
  last: string | undefined
}

const latest = ({ last, project }: ProjectLine) => last ?? project.created_at

export function projectLines({
  projects,
  threads,
  reminders,
}: {
  projects: ProjectView[]
  threads: ThreadView[]
  reminders: ReminderView[]
}): ProjectLine[] {
  return liveProjects(projects)
    .map((project) => {
      const { heard, quiet } = threadsInProject(threads, project)
      const times = [...heard, ...quiet].flatMap(({ last_active: at }) => at ?? [])
      return {
        project,
        threads: heard,
        reminders: reminders.filter((reminder) => reminder.project === project.id),
        last: times.toSorted().at(-1),
      }
    })
    .toSorted((a, b) => latest(b).localeCompare(latest(a)))
}

const instructionWords = {
  set: "added instructions",
  changed: "changed the instructions",
  cleared: "removed the instructions",
}

function changed(change: ProjectChangeView) {
  if (change.made === true) return "made the project"
  if (change.renamed !== undefined) return `renamed it to “${change.renamed}”`
  if (change.instructions !== undefined) return instructionWords[change.instructions]
  if (change.archived !== undefined) return change.archived ? "archived it" : "brought it back"
  if (change.folder !== undefined)
    return change.folder === "" ? "took it out of its folder" : `moved it to ${change.folder}`
  if (change.model !== undefined) {
    return change.model === "" ? "went back to the usual model" : `set the model to ${shortModel(change.model)}`
  }
  if (change.effort !== undefined) {
    return change.effort === "" ? "went back to the usual effort" : `set the effort to ${change.effort}`
  }
  const added = change.added ?? []
  const removed = change.removed ?? []
  if (added.length + removed.length === 0) return "reordered the files"
  return listed([
    ...(added.length === 0 ? [] : [`added ${listed(added)}`]),
    ...(removed.length === 0 ? [] : [`removed ${listed(removed)}`]),
  ])
}

export const changeWords = (change: ProjectChangeView, character: string) =>
  `${change.by === "user" ? "You" : character} ${changed(change)}`
