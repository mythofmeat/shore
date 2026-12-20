import { useId } from "react"
import { Toggles } from "@/components/choice"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import type { NewKey } from "@/data/providers"

export const noKey: NewKey = { from: "key", text: "", unchecked: false }

export function KeyFields({
  value,
  change,
  refused,
  variable,
  label = "Key",
}: {
  value: NewKey
  change: (key: NewKey) => void
  refused: boolean
  variable?: string | undefined
  label?: string
}) {
  const id = useId()
  const pasted = value.from === "key"
  return (
    <>
      <Field>
        <div className="flex items-center justify-between gap-2">
          <FieldLabel htmlFor={`${id}-key`}>{pasted ? label : "Variable"}</FieldLabel>
          {variable === undefined ? null : (
            <Toggles
              label="Where the key comes from"
              size="sm"
              value={value.from}
              change={(from) => change({ from, text: from === "key" ? "" : variable, unchecked: false })}
              options={[
                { value: "key", label: "Paste it" },
                { value: "variable", label: "From a variable" },
              ]}
            />
          )}
        </div>
        <Input
          id={`${id}-key`}
          type={pasted ? "password" : "text"}
          autoComplete={pasted ? "new-password" : "off"}
          spellCheck={false}
          className="font-mono"
          value={value.text}
          onChange={(event) => change({ ...value, text: event.target.value })}
        />
        <FieldDescription>
          {pasted
            ? "It’s stored on the machine Shore runs on, and isn’t shown again."
            : "An environment variable on the machine Shore runs on."}
        </FieldDescription>
      </Field>
      {refused ? (
        <Field orientation="horizontal">
          <Checkbox
            id={`${id}-unchecked`}
            checked={value.unchecked}
            onCheckedChange={(unchecked) => change({ ...value, unchecked })}
          />
          <FieldLabel htmlFor={`${id}-unchecked`}>Save it without checking that it works</FieldLabel>
        </Field>
      ) : null}
    </>
  )
}
