import { useId, useState } from "react"
import { PlusIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { useOperation } from "@/data/operations"
import { lines } from "@/data/words"

const SHOWN = 100

function Files({ added, add }: { added: string[]; add: (file: string) => void }) {
  const [query, setQuery] = useState("")
  const { data, error } = useOperation("workspace_files", {}, { saysItself: true })
  const wanted = query.trim().toLowerCase()
  const found = (data?.files ?? []).filter((file) => file.toLowerCase().includes(wanted) && !added.includes(file))
  return (
    <Command shouldFilter={false} className="h-auto bg-transparent">
      <CommandInput placeholder="Search the workspace" value={query} onValueChange={setQuery} />
      <CommandList className="max-h-60">
        {data === undefined && error === null ? <Spinner className="mx-auto my-4" /> : null}
        {error ? <p className="p-3 text-sm text-destructive">{error.message}</p> : null}
        {data ? <CommandEmpty>No file matches.</CommandEmpty> : null}
        {found.slice(0, SHOWN).map((file) => (
          <CommandItem key={file} value={file} onSelect={() => add(file)}>
            <span className="truncate font-mono text-xs">{file}</span>
          </CommandItem>
        ))}
        {found.length > SHOWN ? (
          <p className="p-2 text-center text-sm text-muted-foreground">
            {found.length - SHOWN} more. Type to narrow it down.
          </p>
        ) : null}
      </CommandList>
    </Command>
  )
}

export function FilesField({ files, change }: { files: string; change: (files: string) => void }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  return (
    <Field>
      <div className="flex items-center justify-between">
        <FieldLabel htmlFor={id}>Files (optional)</FieldLabel>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger render={<Button variant="ghost" size="xs" className="text-muted-foreground" />}>
            <PlusIcon />
            Add a file
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80 p-0" aria-label="Files in the workspace">
            <Files
              added={lines(files)}
              add={(file) => {
                change([...lines(files), file].join("\n"))
                setOpen(false)
              }}
            />
          </PopoverContent>
        </Popover>
      </div>
      <Textarea
        id={id}
        className="max-h-40 font-mono"
        wrap="off"
        placeholder={"notes/plan.md\n[[linked note]]\n!git log --oneline -5"}
        value={files}
        onChange={(event) => change(event.target.value)}
      />
      <FieldDescription>
        One per line: a path, a [[link]], or a !command whose output is added. Every thread here gets them.
      </FieldDescription>
    </Field>
  )
}
