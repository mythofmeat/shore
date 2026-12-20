import { useId } from "react"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { Repeat } from "./repeats"

const units = [
  { value: "m", label: "minutes" },
  { value: "h", label: "hours" },
  { value: "d", label: "days" },
  { value: "w", label: "weeks" },
]

const choices = [
  { value: "never", label: "Never" },
  { value: "1h", label: "Every hour" },
  { value: "1d", label: "Every day" },
  { value: "1w", label: "Every week" },
  { value: "other", label: "Every so often" },
]

function Choose({
  id,
  label,
  value,
  options,
  change,
}: {
  id?: string
  label?: string
  value: string
  options: { value: string; label: string }[]
  change: (value: string) => void
}) {
  return (
    <Select items={options} value={value} onValueChange={(next) => change(next ?? value)}>
      <SelectTrigger id={id} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function RepeatField({ repeat, change }: { repeat: Repeat; change: (repeat: Repeat) => void }) {
  const id = useId()
  return (
    <Field>
      <FieldLabel htmlFor={id}>Repeat</FieldLabel>
      <div className="flex flex-wrap items-center gap-2">
        <Choose id={id} value={repeat.choice} options={choices} change={(choice) => change({ ...repeat, choice })} />
        {repeat.choice === "other" ? (
          <>
            <Input
              aria-label="How many"
              inputMode="numeric"
              className="w-16"
              value={repeat.count}
              onChange={(event) => change({ ...repeat, count: event.target.value.replace(/\D/g, "") })}
            />
            <Choose
              label="Minutes, hours, days or weeks"
              value={repeat.unit}
              options={units}
              change={(unit) => change({ ...repeat, unit })}
            />
          </>
        ) : null}
      </div>
    </Field>
  )
}
