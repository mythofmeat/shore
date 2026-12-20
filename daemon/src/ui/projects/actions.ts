import { offerUndo } from "@/components/undo"
import type { ChosenModel } from "@/data/models"
import { toggleNamed } from "@/data/preferences"
import { perform, run, workspace } from "@/data/shore"
import type { ProjectView } from "@/data/types"
import { stopSelectingIn } from "./selection"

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

export async function editProject(project: ProjectView, { name, instructions, files, model }: ProjectFields) {
  const wanted = name.trim()
  const said = instructions.trim()
  const changes = {
    ...(wanted === project.name ? {} : { name: wanted }),
    ...(said === (project.instructions ?? "") ? {} : { instructions: said === "" ? null : said }),
    ...(files.join("\n") === project.files.join("\n") ? {} : { files }),
    ...(model.model === project.chat_model ? {} : { model: model.model ?? null }),
    ...(model.effort === project.reasoning_effort ? {} : { effort: model.effort ?? null }),
  }
  if (Object.keys(changes).length > 0) keep(await run("edit_project", { id: project.id, ...changes }))
}

export async function fileProject({ id }: ProjectView, folder: string | null) {
  keep(await run("edit_project", { id, folder }))
}

export async function renameFolder(from: string, to: string | null) {
  keep(await run("rename_project_folder", { from, to }))
}

export function removeFolder(folder: string) {
  perform(async () => {
    const inside = ({ folder: each }: ProjectView) => each?.toLowerCase() === folder.toLowerCase()
    const projects = workspace.getSnapshot().projects.filter(inside)
    await renameFolder(folder, null)
    offerUndo(`The folder “${folder}” is gone. Its projects are still here.`, () =>
      perform(async () => {
        for (const project of projects) await fileProject(project, folder)
      }),
    )
  })
}

async function putAway({ id }: ProjectView, archived: boolean) {
  keep(await run("edit_project", { id, archived }))
  stopSelectingIn(id)
  await workspace.refreshThreads()
}

export const archiveProject = (project: ProjectView) => putAway(project, true)

export const bringBackProject = (project: ProjectView) => perform(() => putAway(project, false))

export function pinProject({ id }: ProjectView) {
  toggleNamed("pinnedProjects", workspace.getSnapshot().character ?? "", id)
}
