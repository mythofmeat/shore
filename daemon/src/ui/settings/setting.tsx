import { useId, type ReactNode } from "react"
import { Choice, Toggles, type Option } from "@/components/choice"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"

export function Setting({
  id,
  name,
  note,
  wide = false,
  code = false,
  children,
}: {
  id?: string
  name: string
  note?: ReactNode
  wide?: boolean
  code?: boolean
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        "flex min-h-14 gap-x-6 gap-y-2 py-2.5",
        wide ? "flex-col sm:flex-row sm:justify-between" : "items-center justify-between",
      )}
    >
      <div className={cn("min-w-0", wide && "sm:self-center")}>
        <span className={cn(code && "font-mono text-sm wrap-anywhere")}>
          {id === undefined ? name : <label htmlFor={id}>{name}</label>}
        </span>
        {note ? <p className="text-sm text-pretty text-muted-foreground">{note}</p> : null}
      </div>
      <div className={cn("flex shrink-0 items-center", wide && "sm:self-center")}>{children}</div>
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

type ChoiceSettingProps<Value extends string> = {
  name: string
  note?: string | undefined
  value: Value
  options: Option<Value>[]
  change: (value: Value) => void
  disabled?: boolean
}

export function SelectSetting<Value extends string>({ name, note, ...choice }: ChoiceSettingProps<Value>) {
  const id = useId()
  return (
    <Setting id={id} name={name} note={note}>
      <Choice id={id} {...choice} />
    </Setting>
  )
}

export function ChoiceSetting<Value extends string>({ name, note, ...choice }: ChoiceSettingProps<Value>) {
  const id = useId()
  return (
    <Setting id={id} name={name} note={note} wide>
      <Toggles id={id} label={name} {...choice} />
    </Setting>
  )
}
