import { useId, useState } from "react"
import { addMinutes, format, startOfHour } from "date-fns"
import { DialogForm, PayloadDialog } from "@/components/form-dialog"
import { TextLink } from "@/components/text-link"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { useCharacter, useLive, useThread } from "@/data/live"
import { liveProjects, NO_PROJECT, threadLabel } from "@/data/threads"
import type { ReminderView } from "@/data/types"
import { useDates } from "@/hooks/use-dates"
import { addReminder, changeReminder, type ReminderFields } from "./actions"
import { asks } from "./asks"
import { RepeatField } from "./repeat"
import { everyFrom, repeatFrom, unfinished } from "./repeats"

const local = (at: Date) => format(at, "yyyy-MM-dd'T'HH:mm")

function ProjectField({ project, change }: { project: string | undefined; change: (project?: string) => void }) {
  const id = useId()
  const projects = liveProjects(useLive((live) => live.projects))
  if (projects.length === 0) return null
  const options = [
    { value: NO_PROJECT, label: "No project" },
    ...projects.map(({ id: value, name: label }) => ({ value, label })),
  ]
  return (
    <Field>
      <FieldLabel htmlFor={id}>Project</FieldLabel>
      <Select
        items={options}
        value={project ?? NO_PROJECT}
        onValueChange={(chosen) => change(chosen === null || chosen === NO_PROJECT ? undefined : chosen)}
      >
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(({ value, label }) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}

function Origin({ reminder, close }: { reminder: ReminderView; close: () => void }) {
  const character = useCharacter()
  const thread = useThread(reminder.created_in)
  const { onDay } = useDates()
  const name = (by: ReminderView["created_by"]) => (by === "user" ? "you" : character)
  return (
    <>
      Set by {name(reminder.created_by)} {onDay(reminder.created_at)}
      {thread ? (
        <>
          {" in "}
          <TextLink to="/c/$character/t/$thread" params={{ character, thread: thread.id }} onClick={close}>
            {threadLabel(thread)}
          </TextLink>
        </>
      ) : null}
      {reminder.changed_at === undefined
        ? null
        : `, changed ${onDay(reminder.changed_at)} by ${name(reminder.changed_by ?? "user")}`}
      .
    </>
  )
}

function ReminderForm({
  reminder,
  project: startIn,
  close,
}: {
  reminder?: ReminderView
  project?: string | undefined
  close: () => void
}) {
  const id = useId()
  const character = useCharacter()
  const [initial] = useState(() => local(reminder ? new Date(reminder.at) : startOfHour(addMinutes(new Date(), 90))))
  const [when, setWhen] = useState(initial)
  const [note, setNote] = useState(reminder?.note ?? "")
  const [repeat, setRepeat] = useState(() => repeatFrom(reminder?.every))
  const [project, setProject] = useState(startIn)
  const [check, setCheck] = useState(reminder?.check ?? "")
  const [folder, setFolder] = useState(reminder?.cwd ?? "")

  const submit = () => {
    const at = reminder !== undefined && when === initial ? reminder.at : new Date(when).toISOString()
    const fields: ReminderFields = { note, when: at, every: everyFrom(repeat), project, check, folder }
    return reminder === undefined ? addReminder(fields) : changeReminder(reminder, fields)
  }

  return (
    <DialogForm
      title={reminder === undefined ? "New reminder" : "Edit reminder"}
      description={
        reminder === undefined ? (
          `${character} wakes then and gets your note.`
        ) : (
          <Origin reminder={reminder} close={close} />
        )
      }
      action={reminder === undefined ? "Set it" : "Save"}
      disabled={note.trim() === "" || when === "" || unfinished(repeat)}
      submit={submit}
      close={close}
    >
      <Field>
        <FieldLabel htmlFor={`${id}-note`}>Note</FieldLabel>
        <Textarea
          id={`${id}-note`}
          autoFocus
          className="max-h-60"
          placeholder={`What should ${character} do or look into?`}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-when`}>When</FieldLabel>
        <Input id={`${id}-when`} type="datetime-local" value={when} onChange={(event) => setWhen(event.target.value)} />
      </Field>
      <RepeatField repeat={repeat} change={setRepeat} />
      {reminder === undefined ? <ProjectField project={project} change={setProject} /> : null}
      <Field>
        <FieldLabel htmlFor={`${id}-check`}>Check first (optional)</FieldLabel>
        <Input
          id={`${id}-check`}
          className="font-mono"
          placeholder="git log --since=1.day --oneline"
          value={check}
          onChange={(event) => setCheck(event.target.value)}
        />
        <FieldDescription>
          A command that runs without the model. {character} only wakes if it prints something.
        </FieldDescription>
      </Field>
      {check.trim() === "" ? null : (
        <Field>
          <FieldLabel htmlFor={`${id}-folder`}>Folder to run it in</FieldLabel>
          <Input
            id={`${id}-folder`}
            className="font-mono"
            placeholder="The workspace"
            value={folder}
            onChange={(event) => setFolder(event.target.value)}
          />
        </Field>
      )}
    </DialogForm>
  )
}

export function ReminderDialogs() {
  return (
    <>
      <PayloadDialog handle={asks.create} className="sm:max-w-md">
        {({ project }, close) => <ReminderForm project={project} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.edit} className="sm:max-w-md">
        {(reminder, close) => <ReminderForm key={reminder.id} reminder={reminder} close={close} />}
      </PayloadDialog>
    </>
  )
}
