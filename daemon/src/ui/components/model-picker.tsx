import { useRef, type ComponentProps, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { effortName, modelGroups, shortModel, useModels, type ModelChoice } from "@/data/models"
import { providerName } from "@/data/providers"

function Models({ choice: { model, usual, chooseModel }, close }: { choice: ModelChoice; close: () => void }) {
  const listing = useModels()
  const choose = (chosen: string | null) => {
    chooseModel(chosen)
    close()
  }
  return (
    <Command className="h-auto rounded-none bg-transparent" defaultValue={model ?? ""}>
      <CommandInput placeholder="Search models" />
      <CommandList className="max-h-72">
        <CommandEmpty>No model matches.</CommandEmpty>
        {usual ? (
          <CommandGroup>
            <CommandItem value="usual" onSelect={() => choose(null)}>
              Use {usual}
            </CommandItem>
          </CommandGroup>
        ) : null}
        {(listing ? modelGroups(listing) : []).map(({ name, models }) => (
          <CommandGroup key={name} heading={providerName(name)}>
            {models.map(({ qualified_name: id, name: title }) => (
              <CommandItem
                key={id}
                value={id}
                keywords={[title]}
                data-checked={id === model}
                onSelect={() => choose(id)}
              >
                <span className="truncate">{shortModel(id)}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
    </Command>
  )
}

function Effort({ choice: { effort, levels, usualEffort, chooseEffort } }: { choice: ModelChoice }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex h-6 items-center justify-between text-sm text-muted-foreground">
        <span id="effort">Effort</span>
        {usualEffort ? (
          effort === undefined && "Up to the model"
        ) : (
          <Button variant="ghost" size="xs" onClick={() => chooseEffort(null)}>
            Back to the usual
          </Button>
        )}
      </div>
      <ToggleGroup
        aria-labelledby="effort"
        size="sm"
        spacing={1}
        className="flex-wrap"
        value={effort === undefined ? [] : [effort]}
        onValueChange={([level]) => {
          if (level !== undefined) chooseEffort(level)
        }}
      >
        {levels.map((level) => (
          <ToggleGroupItem key={level} value={level}>
            {effortName(level)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  )
}

export function ModelPicker({
  choice,
  open,
  setOpen,
  atEffort = false,
  placeholder = "Choose a model",
  children,
  ...props
}: {
  choice: ModelChoice
  open: boolean
  setOpen: (open: boolean) => void
  atEffort?: boolean
  placeholder?: string
  children?: ReactNode
} & ComponentProps<typeof Button>) {
  const { model, effort, levels, saving } = choice
  const below = useRef<HTMLDivElement>(null)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button aria-busy={saving} {...props} />}>
        {saving ? <Spinner className="size-3" /> : null}
        <span className="truncate">{model === undefined ? placeholder : shortModel(model)}</span>
        {levels.length > 0 && effort !== undefined ? <span>· {effortName(effort)}</span> : null}
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        className="w-80 gap-0 divide-y overflow-hidden p-0"
        aria-label="Model"
        initialFocus={() =>
          (atEffort &&
            (below.current?.querySelector<HTMLElement>("button[aria-pressed=true]") ??
              below.current?.querySelector<HTMLElement>("button[aria-pressed]"))) ||
          true
        }
      >
        <Models choice={choice} close={() => setOpen(false)} />
        {levels.length > 0 || children ? (
          <div ref={below} className="flex flex-col gap-2 p-3">
            {levels.length > 0 ? <Effort choice={choice} /> : null}
            {children}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
