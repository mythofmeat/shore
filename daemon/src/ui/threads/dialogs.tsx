import { useId, useState } from "react"
import { DialogForm, PayloadDialog } from "@/components/form-dialog"
import { Button } from "@/components/ui/button"
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { useCharacter } from "@/data/live"
import { useAction } from "@/data/operations"
import { threadLabel } from "@/data/threads"
import type { ThreadView } from "@/data/types"
import { archiveThreads, forkThread, renameThread, suggestTitle } from "./actions"
import { asks } from "./asks"
import { Leftovers, Purge, RollBack } from "./purge"

function RenameForm({ thread, close }: { thread: ThreadView; close: () => void }) {
  const id = useId()
  const [title, setTitle] = useState(thread.label ?? "")
  const suggestion = useAction(() => suggestTitle(thread), { saysItself: true })
  return (
    <DialogForm title="Rename thread" action="Save" submit={() => renameThread(thread, title.trim())} close={close}>
      <Field>
        <FieldLabel htmlFor={id}>Title</FieldLabel>
        <Input
          id={id}
          autoFocus
          value={title}
          placeholder={threadLabel({ ...thread, label: "" })}
          onFocus={(event) => event.target.select()}
          onChange={(event) => setTitle(event.target.value)}
        />
      </Field>
      <Button
        variant="outline"
        className="self-start"
        disabled={suggestion.isPending}
        onClick={() => suggestion.mutate(undefined, { onSuccess: close })}
      >
        Write one for me
      </Button>
      <FieldError>{suggestion.error?.message}</FieldError>
    </DialogForm>
  )
}

function ArchiveForm({ threads, close }: { threads: ThreadView[]; close: () => void }) {
  const id = useId()
  const character = useCharacter()
  const [exclude, setExclude] = useState(false)
  const [first] = threads
  const one = threads.length === 1 && first !== undefined
  return (
    <DialogForm
      title={one ? `Archive “${threadLabel(first)}”?` : `Archive ${threads.length} threads?`}
      description={`${one ? "It moves" : "They move"} out of the sidebar to Archived. You can bring ${one ? "it" : "them"} back at any time.`}
      action="Archive"
      submit={() => archiveThreads(threads, exclude)}
      close={close}
    >
      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor={id}>Leave out of {character}’s search</FieldLabel>
          <FieldDescription>Otherwise {character} can still look up the messages.</FieldDescription>
        </FieldContent>
        <Switch id={id} checked={exclude} onCheckedChange={setExclude} />
      </Field>
    </DialogForm>
  )
}

function ForkForm({ thread, close }: { thread: ThreadView; close: () => void }) {
  const id = useId()
  const [title, setTitle] = useState("")
  const [turns, setTurns] = useState("")
  return (
    <DialogForm
      title={`Fork “${threadLabel(thread)}”`}
      description="Makes a new thread with the same messages. This one stays as it is."
      action="Fork"
      disabled={title.trim() === "" || turns === "0"}
      submit={() => forkThread(thread, title, turns === "" ? undefined : Number(turns))}
      close={close}
    >
      <Field>
        <FieldLabel htmlFor={`${id}-title`}>Title</FieldLabel>
        <Input id={`${id}-title`} autoFocus value={title} onChange={(event) => setTitle(event.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-turns`}>How many of the latest turns to keep</FieldLabel>
        <Input
          id={`${id}-turns`}
          inputMode="numeric"
          placeholder="All of them"
          value={turns}
          onChange={(event) => setTurns(event.target.value.replace(/\D/g, ""))}
        />
      </Field>
    </DialogForm>
  )
}

export function ThreadDialogs() {
  return (
    <>
      <PayloadDialog handle={asks.rename}>
        {(thread, close) => <RenameForm key={thread.id} thread={thread} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.archive}>
        {(threads, close) => <ArchiveForm threads={threads} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.fork}>
        {(thread, close) => <ForkForm key={thread.id} thread={thread} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.purge}>
        {({ name, what }, close) => <Purge name={name} what={what} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.rollBack}>
        {(character, close) => <RollBack character={character} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.purged} className="sm:max-w-2xl">
        {(purged, close) => <Leftovers purged={purged} close={close} />}
      </PayloadDialog>
    </>
  )
}
