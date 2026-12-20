import { useId, useState } from "react"
import { DialogForm } from "@/components/form-dialog"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import { savePassword } from "@/data/devices"

export function Password({ set, close }: { set: boolean; close: () => void }) {
  const id = useId()
  const [current, setCurrent] = useState("")
  const [next, setNext] = useState("")
  const [again, setAgain] = useState("")
  const differ = again !== "" && again !== next
  return (
    <DialogForm
      title={set ? "Change the password" : "Choose a password"}
      description={
        set
          ? "Devices that are signed in stay signed in."
          : "Browsers, the desktop app and the command line will sign in with it."
      }
      action={set ? "Change" : "Save"}
      disabled={next === "" || again !== next || (set && current === "")}
      close={close}
      submit={async () => {
        await savePassword(next, set ? current : undefined)
        toast.add({ title: set ? "Password changed" : "Password saved" })
      }}
    >
      {set ? (
        <Field>
          <FieldLabel htmlFor={`${id}-current`}>The one you have now</FieldLabel>
          <Input
            id={`${id}-current`}
            type="password"
            autoComplete="current-password"
            autoFocus
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
          />
        </Field>
      ) : null}
      <Field>
        <FieldLabel htmlFor={`${id}-next`}>New password</FieldLabel>
        <Input
          id={`${id}-next`}
          type="password"
          autoComplete="new-password"
          value={next}
          onChange={(event) => setNext(event.target.value)}
        />
      </Field>
      <Field data-invalid={differ}>
        <FieldLabel htmlFor={`${id}-again`}>New password again</FieldLabel>
        <Input
          id={`${id}-again`}
          type="password"
          autoComplete="new-password"
          aria-invalid={differ}
          value={again}
          onChange={(event) => setAgain(event.target.value)}
        />
        {differ ? <FieldError>The passwords are different.</FieldError> : null}
      </Field>
    </DialogForm>
  )
}
