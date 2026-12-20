import { toast } from "@/components/ui/toast"
import type { ChosenModel } from "@/data/models"
import { toggleNamed } from "@/data/preferences"
import { perform, run, workspace } from "@/data/shore"
import type { ProjectView } from "@/data/types"

export interface ProjectFields {
  name: string
  instructions: string
  files: string[]
  model: ChosenModel
}

const keep = ({ projects }: { projects: ProjectView[] }) => {
  workspace.noteProjects(projects)
  return projects
}

export async function createProject({ name, instructions, files, model }: ProjectFields, folder: string | undefined) {
  const known = new Set(workspace.getSnapshot().projects.map(({ id }) => id))
  const projects = keep(
    await run("create_project", {
      name: name.trim(),
      instructions: instructions.trim(),
      files,
      ...(folder === undefined ? {} : { folder }),
      ...model,
    }),
  )
  return projects.find(({ id }) => !known.has(id))
}

export async function editProject({ id }: ProjectView, { name, instructions, files, model }: ProjectFields) {
  const said = instructions.trim()
  keep(
    await run("edit_project", {
      id,
      name: name.trim(),
      instructions: said === "" ? null : said,
      files,
      model: model.model ?? null,
      effort: model.effort ?? null,
    }),
  )
}

export async function fileProject({ id }: ProjectView, folder: string | null) {
  keep(await run("edit_project", { id, folder }))
}

export async function renameFolder(from: string, to: string | null) {
  keep(await run("rename_project_folder", { from, to }))
}

export function removeFolder(folder: string, projects: ProjectView[]) {
  perform(async () => {
    await renameFolder(folder, null)
    const notice = toast.add({
      title: `The folder “${folder}” is gone. Its projects are still here.`,
      actionProps: {
        children: "Undo",
        onClick: () => {
          toast.close(notice)
          perform(async () => {
            for (const project of projects) await fileProject(project, folder)
          })
        },
      },
    })
  })
}

async function putAway({ id }: ProjectView, archived: boolean) {
  keep(await run("edit_project", { id, archived }))
  await workspace.refreshThreads()
}

export const archiveProject = (project: ProjectView) => putAway(project, true)

export const bringBackProject = (project: ProjectView) => perform(() => putAway(project, false))

export function pinProject({ id }: ProjectView) {
  toggleNamed("pinnedProjects", workspace.getSnapshot().character ?? "", id)
}
