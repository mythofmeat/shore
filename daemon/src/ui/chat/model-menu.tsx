import { Link } from "@tanstack/react-router"
import { Button } from "@/components/ui/button"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { modelGroups, shortModel, useModels, type ModelChoice } from "@/data/models"
import { openMenu, useMenu } from "@/data/open"

function Models({ choice: { model, usual, chooseModel } }: { choice: ModelChoice }) {
  const listing = useModels()
  const choose = (chosen: string | null) => {
    chooseModel(chosen)
    openMenu(undefined)
  }
  return (
    <Command className="h-auto bg-transparent" defaultValue={model ?? ""}>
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
          <CommandGroup key={name} heading={name}>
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
        {usualEffort ? null : (
          <Button variant="ghost" size="xs" onClick={() => chooseEffort(null)}>
            Back to the usual
          </Button>
        )}
      </div>
      <ToggleGroup
        aria-labelledby="effort"
        size="sm"
        spacing={1}
        value={effort === undefined ? [] : [effort]}
        onValueChange={([level]) => {
          if (level !== undefined) chooseEffort(level)
        }}
      >
        {levels.map((level) => (
          <ToggleGroupItem key={level} value={level} className="capitalize">
            {level}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  )
}

export function ModelMenu({ choice }: { choice: ModelChoice }) {
  const { open, setOpen } = useMenu("model")
  const { model, effort, levels, saving } = choice
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto min-w-0 shrink font-normal text-muted-foreground"
            aria-busy={saving}
          />
        }
      >
        {saving ? <Spinner className="size-3" /> : null}
        <span className="truncate">{model === undefined ? "Choose a model" : shortModel(model)}</span>
        {levels.length > 0 && effort !== undefined ? <span className="capitalize">· {effort}</span> : null}
      </PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-80 gap-0 divide-y overflow-hidden p-0" aria-label="Model">
        <Models choice={choice} />
        <div className="flex flex-col gap-2 p-3">
          {levels.length > 0 ? <Effort choice={choice} /> : null}
          <Link
            to="/settings/$page"
            params={{ page: "models" }}
            className="self-start text-sm text-muted-foreground hover:text-foreground"
            onClick={() => setOpen(false)}
          >
            Manage models
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  )
}
