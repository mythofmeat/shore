import type { ComponentProps, ReactElement, ReactNode } from "react"
import { EllipsisIcon } from "lucide-react"
import { IconButton } from "@/components/icon-button"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu"
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"

const labelled = (name: string) => `Options for ${name}`

export function Options({
  name,
  menu,
  size = "icon-sm",
  ...place
}: { name: string; menu: ReactNode; size?: "icon-sm" | "icon-xs" } & Pick<
  ComponentProps<typeof DropdownMenuContent>,
  "side" | "align"
>) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<IconButton label={labelled(name)} size={size} className="text-muted-foreground" />}>
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60" {...place}>
        {menu}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function WithMenu({
  name,
  menu,
  render,
  children,
}: {
  name: string
  menu: ReactNode
  render: ReactElement
  children: ReactNode
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger render={render}>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-60" aria-label={labelled(name)}>
        {menu}
      </ContextMenuContent>
    </ContextMenu>
  )
}
