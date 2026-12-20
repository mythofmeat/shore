import { useState } from "react"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useIsMobile } from "@/hooks/use-mobile"
import { cn } from "@/lib/utils"

export type Option<Value extends string> = { value: Value; label: string; disabled?: boolean }

type ChoiceProps<Value extends string> = {
  id?: string
  label?: string
  value: Value
  options: Option<Value>[]
  change: (value: Value) => void
  disabled?: boolean
  className?: string
}

export function Choice<Value extends string>({
  id,
  label,
  value,
  options,
  change,
  disabled = false,
  className,
}: ChoiceProps<Value>) {
  return (
    <Select
      items={options}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) change(next)
      }}
    >
      <SelectTrigger id={id} aria-label={label} className={cn("w-44 data-placeholder:text-foreground", className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} disabled={option.disabled ?? false}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function Choices({
  id,
  value,
  options,
  change,
  disabled = false,
  className,
}: Pick<ChoiceProps<string>, "id" | "disabled" | "className"> & {
  value: string[]
  options: string[]
  change: (value: string[]) => void
}) {
  const [picked, setPicked] = useState<string[]>()
  return (
    <Select
      multiple
      value={picked ?? value}
      disabled={disabled}
      onValueChange={setPicked}
      onOpenChange={(open) => {
        if (open) return
        if (picked !== undefined) change(options.filter((option) => picked.includes(option)))
        setPicked(undefined)
      }}
    >
      <SelectTrigger id={id} className={cn("w-44", className)}>
        <SelectValue>
          {(chosen: string[]) => <span className="truncate">{chosen.length === 0 ? "None" : chosen.join(", ")}</span>}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option} value={option}>
            {option}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function Toggles<Value extends string>({
  id,
  label,
  value,
  options,
  change,
  disabled = false,
  size = "default",
}: Omit<ChoiceProps<Value>, "className"> & { label: string; size?: "default" | "sm" }) {
  const isMobile = useIsMobile()
  return (
    <ToggleGroup
      id={id}
      aria-label={label}
      variant="outline"
      size={size}
      spacing={isMobile ? 1 : 0}
      className="flex-wrap"
      disabled={disabled}
      value={[value]}
      onValueChange={([next]) => {
        if (next !== undefined) change(next as Value)
      }}
    >
      {options.map((option) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          disabled={option.disabled ?? false}
          className="px-3 font-normal text-muted-foreground aria-pressed:text-foreground"
        >
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
