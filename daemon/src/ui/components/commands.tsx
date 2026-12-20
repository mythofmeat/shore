import type { LucideIcon } from "lucide-react"
import { Shortcut } from "@/components/shortcut"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import type { ShortcutId } from "@/data/shortcuts"

export interface Command {
  id: string
  name: string
  icon: LucideIcon
  words?: string
  keys?: ShortcutId
  disabled?: boolean
  run: () => unknown
}

export function MenuCommands({ commands }: { commands: Command[] }) {
  return commands.map(({ id, name, icon: Icon, keys, disabled = false, run }) => (
    <DropdownMenuItem key={id} disabled={disabled} onClick={() => void run()}>
      <Icon />
      {name}
      {keys ? <Shortcut id={keys} /> : null}
    </DropdownMenuItem>
  ))
}
