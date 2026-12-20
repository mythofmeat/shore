import { useId, useState } from "react"
import { CopyButton } from "@/components/copy-button"
import { Code } from "@/components/facts"
import { DialogForm } from "@/components/form-dialog"
import { Button } from "@/components/ui/button"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { keyExample, makeKey, useOperations } from "@/data/devices"
import type { WebNewDevice } from "@/data/types"

function Made({ made: { device, token } }: { made: WebNewDevice }) {
  const example = keyExample(token, device.operations?.[0])
  return (
    <>
      <DialogHeader>
        <DialogTitle>The key for {device.name}</DialogTitle>
        <DialogDescription>Copy it now. It isn’t shown again.</DialogDescription>
      </DialogHeader>
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <Code>{token}</Code>
        </div>
        <CopyButton text={token} label="Copy the key" />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex items-center justify-between text-muted-foreground">
          How to use it
          <CopyButton text={example} label="Copy the example" />
        </div>
        <pre className="scrollbar-thin overflow-x-auto rounded-lg bg-muted p-3 font-mono text-xs">{example}</pre>
      </div>
      <DialogFooter>
        <DialogClose render={<Button />}>Done</DialogClose>
      </DialogFooter>
    </>
  )
}

export function NewKey() {
  const id = useId()
  const operations = useOperations()
  const [name, setName] = useState("")
  const [chosen, setChosen] = useState<string[]>([])
  const [made, setMade] = useState<WebNewDevice>()
  if (made !== undefined) return <Made made={made} />

  const categories = [...new Set(operations.map(({ category }) => category))]
  const toggle = (operation: string) =>
    setChosen(chosen.includes(operation) ? chosen.filter((each) => each !== operation) : [...chosen, operation])
  return (
    <DialogForm
      title="New key"
      description="For a script, a phone shortcut or Home Assistant. It can do only what you choose here."
      action="Make the key"
      disabled={name.trim() === "" || chosen.length === 0}
      close={() => undefined}
      submit={async () => setMade(await makeKey(name.trim(), chosen))}
    >
      <Field>
        <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
        <Input
          id={`${id}-name`}
          autoFocus
          placeholder="Phone shortcuts"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <div className="flex min-w-0 flex-col gap-2">
        <p className="flex justify-between">
          <span className="font-medium">What it may do</span>
          <span className="text-muted-foreground">{chosen.length === 0 ? "" : `${chosen.length} chosen`}</span>
        </p>
        <Command className="h-auto rounded-lg border bg-transparent">
          <CommandInput placeholder="Search" />
          <CommandList className="max-h-60">
            <CommandEmpty>Nothing matches.</CommandEmpty>
            {categories.map((category) => (
              <CommandGroup key={category} heading={category}>
                {operations
                  .filter((operation) => operation.category === category)
                  .map((operation) => (
                    <CommandItem
                      key={operation.name}
                      value={operation.name}
                      keywords={[operation.label]}
                      data-checked={chosen.includes(operation.name)}
                      onSelect={() => toggle(operation.name)}
                    >
                      {operation.label}
                    </CommandItem>
                  ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </div>
    </DialogForm>
  )
}
