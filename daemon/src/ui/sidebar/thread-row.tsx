import { Link } from "@tanstack/react-router"
import { CheckIcon, EllipsisIcon, FolderIcon } from "lucide-react"
import { IconButton } from "@/components/icon-button"
import { Mark, type Marked } from "@/components/mark"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu"
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar"
import { useCharacter, useProject } from "@/data/live"
import { threadLabel } from "@/data/threads"
import type { ThreadView } from "@/data/types"
import { since } from "@/lib/dates"
import { cn } from "@/lib/utils"
import { markDone } from "@/threads/actions"
import { ThreadMenu } from "@/threads/menu"

export function ThreadRow({
  thread,
  open,
  waiting,
  mark,
  inProject = false,
}: {
  thread: ThreadView
  open: boolean
  waiting: boolean
  mark: Marked | undefined
  inProject?: boolean
}) {
  const character = useCharacter()
  const project = useProject(inProject ? undefined : thread.project)
  const { setOpenMobile } = useSidebar()
  const name = threadLabel(thread)

  return (
    <ContextMenu>
      <ContextMenuTrigger render={<SidebarMenuItem className="flex items-center" data-thread={thread.id} />}>
        <SidebarMenuButton
          isActive={open}
          className={cn("gap-2", project && "h-12")}
          render={
            <Link
              to="/c/$character/t/$thread"
              params={{ character, thread: thread.id }}
              aria-current={open ? "page" : undefined}
              title={`${name}\n${thread.last_active ? `Last message ${since(thread.last_active)}` : "No messages yet"}`}
              onClick={() => setOpenMobile(false)}
            />
          }
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className={cn("truncate", mark === "unread" && "font-medium text-sidebar-accent-foreground")}>
              {name}
            </span>
            {project ? (
              <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                <FolderIcon className="size-3! shrink-0" />
                <span className="truncate">{project.name}</span>
              </span>
            ) : null}
          </span>
          <span className="flex shrink-0 items-center md:group-focus-within/menu-item:invisible md:group-hover/menu-item:invisible">
            <Mark is={mark} />
          </span>
        </SidebarMenuButton>
        <div className="absolute right-1 flex text-muted-foreground opacity-0 group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 has-aria-expanded:opacity-100 max-md:hidden">
          {waiting ? (
            <IconButton label="Done" shortcut="waiting" size="icon-xs" onClick={() => markDone(thread)}>
              <CheckIcon />
            </IconButton>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger render={<IconButton label={`Options for ${name}`} size="icon-xs" />}>
              <EllipsisIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="right" align="start" className="w-60">
              <ThreadMenu thread={thread} waiting={waiting} />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-60">
        <ThreadMenu thread={thread} waiting={waiting} />
      </ContextMenuContent>
    </ContextMenu>
  )
}
