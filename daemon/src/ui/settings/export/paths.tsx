import { useId, useState } from "react"
import { DialogForm } from "@/components/form-dialog"
import { createDialogHandle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import { exportToPath, importFromPath } from "@/data/archives"

export const asks = {
  saveThere: createDialogHandle<{ character: string }>(),
  importThere: createDialogHandle<object>(),
}

const typing = { autoFocus: true, spellCheck: false, autoCapitalize: "off", autoCorrect: "off", className: "font-mono" }

export function SaveThere({ character, close }: { character: string; close: () => void }) {
  const id = useId()
  const [path, setPath] = useState("")
  return (
    <DialogForm
      title={`Export ${character}`}
      description="To the machine Shore runs on. There’s no limit on the size that way."
      action="Export"
      disabled={path.trim() === ""}
      close={close}
      submit={async () => {
        toast.add({ title: `Exported ${character} to ${await exportToPath(character, path.trim())}` })
      }}
    >
      <Field>
        <FieldLabel htmlFor={id}>New file</FieldLabel>
        <Input
          id={id}
          {...typing}
          placeholder={`/path/to/${character}.shore.tar`}
          value={path}
          onChange={(event) => setPath(event.target.value)}
        />
        <FieldDescription>Its whole path. The folder has to be there already.</FieldDescription>
      </Field>
    </DialogForm>
  )
}

export function ImportThere({ close }: { close: () => void }) {
  const id = useId()
  const [path, setPath] = useState("")
  return (
    <DialogForm
      title="Import a character"
      description="From a file on the machine Shore runs on."
      action="Import"
      disabled={path.trim() === ""}
      close={close}
      submit={async () => {
        toast.add({ title: `Imported ${await importFromPath(path.trim())}` })
      }}
    >
      <Field>
        <FieldLabel htmlFor={id}>File</FieldLabel>
        <Input
          id={id}
          {...typing}
          placeholder="/path/to/Name.shore.tar"
          value={path}
          onChange={(event) => setPath(event.target.value)}
        />
        <FieldDescription>Its whole path.</FieldDescription>
      </Field>
    </DialogForm>
  )
}
