import { useState, type KeyboardEvent, type SubmitEvent } from "react"
import {
  Autocomplete,
  AutocompleteContent,
  AutocompleteInput,
  AutocompleteInputGroup,
  AutocompleteItem,
  AutocompleteList,
} from "@/components/ui/autocomplete"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupTextarea,
} from "@/components/ui/input-group"
import { useAction } from "@/data/operations"
import { cn } from "@/lib/utils"

const FEW = 10
const FEWEST_LINES = 2
const MOST_LINES = 10

export function ValueInput({
  id,
  value,
  placeholder,
  suggestions = [],
  numeric = false,
  multiline = false,
  secret = false,
  disabled = false,
  unit,
  className,
  save,
}: {
  id: string
  value: string
  placeholder?: string
  suggestions?: string[]
  numeric?: boolean
  multiline?: boolean
  secret?: boolean
  disabled?: boolean
  unit?: string
  className?: string
  save: (text: string) => Promise<unknown>
}) {
  const [typed, setTyped] = useState<string>()
  const saving = useAction(async (text: string) => {
    await save(text.trim())
    setTyped(undefined)
  })
  const text = typed ?? value
  const changed = typed !== undefined && typed.trim() !== value

  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    if (changed) saving.mutate(text)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !changed) return
    event.preventDefault()
    setTyped(undefined)
  }
  const field = {
    id,
    placeholder,
    disabled,
    readOnly: saving.isPending,
    onKeyDown,
    autoComplete: "off",
    spellCheck: false,
  }
  const action = changed ? (
    <InputGroupAddon align={multiline ? "block-end" : "inline-end"} className={cn(multiline && "justify-end")}>
      <InputGroupButton type="submit" variant="secondary" disabled={saving.isPending}>
        Save
      </InputGroupButton>
    </InputGroupAddon>
  ) : unit ? (
    <InputGroupAddon align="inline-end">{unit}</InputGroupAddon>
  ) : null

  if (multiline) {
    return (
      <form onSubmit={submit} className={className}>
        <InputGroup>
          <InputGroupTextarea
            {...field}
            className="min-h-0 scrollbar-thin font-mono"
            rows={Math.min(MOST_LINES, Math.max(FEWEST_LINES, text.split("\n").length))}
            value={text}
            onChange={(event) => setTyped(event.target.value)}
          />
          {action}
        </InputGroup>
      </form>
    )
  }
  if (suggestions.length === 0) {
    return (
      <form onSubmit={submit} className={className}>
        <InputGroup>
          <InputGroupInput
            {...field}
            type={secret ? "password" : "text"}
            inputMode={numeric ? "decimal" : undefined}
            value={text}
            onChange={(event) => setTyped(event.target.value)}
          />
          {action}
        </InputGroup>
      </form>
    )
  }
  return (
    <form onSubmit={submit} className={className}>
      <Autocomplete
        items={suggestions}
        mode={suggestions.length > FEW ? "list" : "none"}
        openOnInputClick
        value={text}
        onValueChange={(next, { reason }) => {
          setTyped(reason === "escape-key" ? undefined : next)
          if (reason === "item-press" && next !== value) saving.mutate(next)
        }}
      >
        <AutocompleteInputGroup>
          <AutocompleteInput {...field} inputMode={numeric ? "decimal" : undefined} />
          {action}
        </AutocompleteInputGroup>
        <AutocompleteContent>
          <AutocompleteList>
            {(item: string) => (
              <AutocompleteItem key={item} value={item}>
                {item}
              </AutocompleteItem>
            )}
          </AutocompleteList>
        </AutocompleteContent>
      </Autocomplete>
    </form>
  )
}
