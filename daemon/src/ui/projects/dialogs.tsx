import { useId, useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import { DialogForm, PayloadDialog } from "@/components/form-dialog"
import { ModelPicker } from "@/components/model-picker"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { useCharacter, useLive } from "@/data/live"
import { useProjectModel, type ChosenModel } from "@/data/models"
import { threadsInProject } from "@/data/threads"
import type { ProjectView } from "@/data/types"
import { lines, many } from "@/data/words"
import { archiveProject, createProject, editProject, fileProject, renameFolder } from "./actions"
import { asks } from "./asks"
import { FilesField } from "./files-field"

const modelOf = ({ chat_model: model, reasoning_effort: effort }: ProjectView): ChosenModel => ({
  ...(model === undefined ? {} : { model }),
  ...(effort === undefined ? {} : { effort }),
})

function ModelField({ chosen, choose }: { chosen: ChosenModel; choose: (chosen: ChosenModel) => void }) {
  const id = useId()
  const character = useCharacter()
  const [open, setOpen] = useState(false)
  return (
    <Field>
      <FieldLabel htmlFor={id}>Model</FieldLabel>
      <ModelPicker
        id={id}
        choice={useProjectModel(chosen, choose)}
        open={open}
        setOpen={setOpen}
        placeholder={`${character}’s usual model`}
        variant="outline"
        className="justify-start font-normal"
      />
      <FieldDescription>Threads here use it, unless they have their own.</FieldDescription>
    </Field>
  )
}

function ProjectForm({
  project,
  folder,
  close,
}: {
  project?: ProjectView
  folder?: string | undefined
  close: () => void
}) {
  const id = useId()
  const navigate = useNavigate()
  const character = useCharacter()
  const [name, setName] = useState(project?.name ?? "")
  const [instructions, setInstructions] = useState(project?.instructions ?? "")
  const [files, setFiles] = useState((project?.files ?? []).join("\n"))
  const [model, setModel] = useState<ChosenModel>(project === undefined ? {} : modelOf(project))

  const submit = async () => {
    const fields = { name, instructions, files: lines(files), model }
    if (project !== undefined) return editProject(project, fields)
    const made = await createProject(fields, folder)
    if (made !== undefined) {
      await navigate({ to: "/c/$character/projects/$project", params: { character, project: made.id } })
    }
  }

  return (
    <DialogForm
      title={project === undefined ? "New project" : "Edit project"}
      description={
        project === undefined ? "Threads in a project share its instructions, its files and its model." : undefined
      }
      action={project === undefined ? "Create" : "Save"}
      disabled={name.trim() === ""}
      submit={submit}
      close={close}
    >
      <Field>
        <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
        <Input id={`${id}-name`} autoFocus value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-instructions`}>Instructions (optional)</FieldLabel>
        <Textarea
          id={`${id}-instructions`}
          className="max-h-60"
          placeholder={`What ${character} should know or do in every thread here`}
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
        />
      </Field>
      <FilesField files={files} change={setFiles} />
      <ModelField chosen={model} choose={setModel} />
    </DialogForm>
  )
}

function ArchiveForm({ project, close }: { project: ProjectView; close: () => void }) {
  const { threads, reminders } = useLive((live) => ({ threads: live.threads, reminders: live.reminders }))
  const inside = threadsInProject(threads, project).heard.length
  const left = reminders.filter((reminder) => reminder.project === project.id).length
  const moving = inside === 0 ? "It moves" : `It and its ${many(inside, "thread")} move`
  return (
    <DialogForm
      title={`Archive “${project.name}”?`}
      description={`${moving} out of the sidebar to Archived. You can bring ${inside === 0 ? "it" : "them"} back at any time.`}
      action="Archive"
      submit={() => archiveProject(project)}
      close={close}
    >
      {left === 0 ? null : (
        <p>
          Its {left === 1 ? "reminder" : many(left, "reminder")} will still go off, outside the project. Cancel{" "}
          {left === 1 ? "it" : "them"} first if you don’t want that.
        </p>
      )}
    </DialogForm>
  )
}

function NameForm({
  title,
  description,
  action,
  initial = "",
  submit,
  close,
}: {
  title: string
  description?: string
  action: string
  initial?: string
  submit: (name: string) => Promise<unknown>
  close: () => void
}) {
  const id = useId()
  const [name, setName] = useState(initial)
  const wanted = name.trim()
  return (
    <DialogForm
      title={title}
      description={description}
      action={action}
      disabled={wanted === "" || wanted === initial}
      submit={() => submit(wanted)}
      close={close}
    >
      <Field>
        <FieldLabel htmlFor={id}>Name</FieldLabel>
        <Input
          id={id}
          autoFocus
          value={name}
          onFocus={(event) => event.target.select()}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
    </DialogForm>
  )
}

export function ProjectDialogs() {
  return (
    <>
      <PayloadDialog handle={asks.create} className="sm:max-w-lg">
        {({ folder }, close) => <ProjectForm folder={folder} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.edit} className="sm:max-w-lg">
        {(project, close) => <ProjectForm key={project.id} project={project} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.archive}>
        {(project, close) => <ArchiveForm project={project} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.newFolder}>
        {(project, close) => (
          <NameForm
            title={`Put “${project.name}” in a new folder`}
            action="Move"
            submit={(name) => fileProject(project, name)}
            close={close}
          />
        )}
      </PayloadDialog>
      <PayloadDialog handle={asks.renameFolder}>
        {(folder, close) => (
          <NameForm
            key={folder}
            title="Rename folder"
            description="Use another folder’s name to put the two together."
            action="Rename"
            initial={folder}
            submit={(name) => renameFolder(folder, name)}
            close={close}
          />
        )}
      </PayloadDialog>
    </>
  )
}
