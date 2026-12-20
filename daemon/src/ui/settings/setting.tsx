import { useId, type ReactNode } from "react"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

export function Setting({
  id,
  name,
  note,
  children,
}: {
  id?: string
  name: string
  note?: string | undefined
  children: ReactNode
}) {
  return (
    <div className="flex min-h-14 items-center justify-between gap-6 py-2.5">
      <div className="min-w-0">
        {id === undefined ? <span>{name}</span> : <label htmlFor={id}>{name}</label>}
        {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

export function SwitchSetting({
  name,
  note,
  on,
  change,
}: {
  name: string
  note?: string
  on: boolean
  change: (on: boolean) => void
}) {
  const id = useId()
  return (
    <Setting id={id} name={name} note={note}>
      <Switch id={id} checked={on} onCheckedChange={change} />
    </Setting>
  )
}

type Option<Value extends string> = { value: Value; label: string }

export function SelectSetting<Value extends string>({
  name,
  note,
  value,
  options,
  change,
}: {
  name: string
  note?: string
  value: Value
  options: Option<Value>[]
  change: (value: Value) => void
}) {
  const id = useId()
  return (
    <Setting id={id} name={name} note={note}>
      <Select
        items={options}
        value={value}
        onValueChange={(next) => {
          if (next !== null) change(next)
        }}
      >
        <SelectTrigger id={id} className="w-44">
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
    </Setting>
  )
}

export function ChoiceSetting<Value extends string>({
  name,
  note,
  value,
  options,
  change,
}: {
  name: string
  note?: string
  value: Value
  options: Option<Value>[]
  change: (value: Value) => void
}) {
  const id = useId()
  return (
    <Setting id={id} name={name} note={note}>
      <ToggleGroup
        id={id}
        aria-label={name}
        variant="outline"
        spacing={0}
        value={[value]}
        onValueChange={([next]) => {
          if (next !== undefined) change(next as Value)
        }}
      >
        {options.map((option) => (
          <ToggleGroupItem
            key={option.value}
            value={option.value}
            className="px-3 font-normal text-muted-foreground aria-pressed:text-foreground"
          >
            {option.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </Setting>
  )
}
