import { useId, useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import { DialogForm, PayloadDialog } from "@/components/form-dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { createCharacter, deleteCharacter } from "@/data/characters"
import { asks } from "./asks"

function Create({ close }: { close: () => void }) {
  const id = useId()
  const navigate = useNavigate()
  const [name, setName] = useState("")
  const [prompt, setPrompt] = useState("")
  return (
    <DialogForm
      title="New character"
      action="Create"
      disabled={name.trim() === ""}
      close={close}
      submit={async () => {
        await createCharacter(name.trim(), prompt.trim())
        await navigate({ to: "/c/$character", params: { character: name.trim() } })
      }}
    >
      <Field>
        <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
        <Input id={`${id}-name`} autoFocus value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-prompt`}>Who are they? (optional)</FieldLabel>
        <Textarea
          id={`${id}-prompt`}
          className="max-h-72 min-h-28"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
        />
        <FieldDescription>
          Their personality, and what they should know about you. You can change it later.
        </FieldDescription>
      </Field>
    </DialogForm>
  )
}

function Remove({ name, close }: { name: string; close: () => void }) {
  const id = useId()
  const navigate = useNavigate()
  const [typed, setTyped] = useState("")
  const [archive, setArchive] = useState("")
  return (
    <DialogForm
      title={`Delete ${name}?`}
      description={`This deletes ${name}’s settings, threads, memory and workspace from the machine Shore runs on. It can’t be undone.`}
      action={`Delete ${name}`}
      destructive
      disabled={typed.trim() !== name}
      close={close}
      submit={async () => {
        const kept = await deleteCharacter(name, archive.trim())
        toast.add({ title: kept === null ? `Deleted ${name}` : `Deleted ${name}. The export is at ${kept}.` })
        await navigate({ to: "/settings/$page", params: { page: "characters" } })
      }}
    >
      <Field>
        <FieldLabel htmlFor={`${id}-archive`}>Export to this path first (optional)</FieldLabel>
        <Input
          id={`${id}-archive`}
          className="font-mono"
          spellCheck={false}
          placeholder={`~/backups/${name.toLowerCase()}.shore`}
          value={archive}
          onChange={(event) => setArchive(event.target.value)}
        />
        <FieldDescription>On the machine Shore runs on. You can import it again later.</FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-name`}>Type “{name}” to confirm</FieldLabel>
        <Input id={`${id}-name`} autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} />
      </Field>
    </DialogForm>
  )
}

export function CharacterDialogs() {
  return (
    <>
      <PayloadDialog handle={asks.create}>{(_, close) => <Create close={close} />}</PayloadDialog>
      <PayloadDialog handle={asks.remove}>
        {(name, close) => <Remove key={name} name={name} close={close} />}
      </PayloadDialog>
    </>
  )
}
