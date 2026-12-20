import { DropdownMenuShortcut } from "@/components/ui/dropdown-menu"
import { useKeys, type ShortcutId } from "@/data/shortcuts"

export function Shortcut({ id }: { id: ShortcutId }) {
  const keys = useKeys(id)
  return keys ? <DropdownMenuShortcut className="pointer-coarse:hidden">{keys}</DropdownMenuShortcut> : null
}
