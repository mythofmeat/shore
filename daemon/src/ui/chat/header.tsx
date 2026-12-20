import { useState } from "react"
import { Link } from "@tanstack/react-router"
import { EllipsisIcon } from "lucide-react"
import { MenuCommands } from "@/components/commands"
import { IconButton } from "@/components/icon-button"
import { PageHeader } from "@/components/page"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { percentFull, useContextUse, useSummingUp } from "@/data/context"
import { useCharacter, useProject } from "@/data/live"
import { readOnlyThread, threadLabel, waitingOf } from "@/data/threads"
import type { ThreadView } from "@/data/types"
import { ThreadMenu } from "@/threads/menu"
import { asks } from "./asks"
import { useChatCommands } from "./commands"
import { Limits } from "./limits"

const NEARLY_FULL = 75

function Fullness() {
  const use = useContextUse()
  const summing = useSummingUp()
  if (use === undefined || summing || percentFull(use) < NEARLY_FULL) return null
  return (
    <Button
      variant="ghost"
      size="sm"
      className="font-normal text-muted-foreground"
      onClick={() => asks.sumUp.openWithPayload({})}
    >
      {percentFull(use)}% full
    </Button>
  )
}

export function ThreadHeader({ thread }: { thread: ThreadView }) {
  const character = useCharacter()
  const project = useProject(thread.project)
  const readOnly = readOnlyThread(thread)
  const [menu, setMenu] = useState(false)
  const { look, change } = useChatCommands()(thread)

  return (
    <PageHeader
      actions={
        <>
          <Limits />
          {readOnly ? null : <Fullness />}
          <DropdownMenu open={menu} onOpenChange={setMenu}>
            <DropdownMenuTrigger render={<IconButton label="Thread options" className="text-muted-foreground" />}>
              <EllipsisIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <ThreadMenu thread={thread} waiting={waitingOf([thread], thread.id, true).length > 0} />
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <MenuCommands commands={look} />
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <MenuCommands commands={change} />
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
    >
      {project ? (
        <Link
          to="/c/$character/projects/$project"
          params={{ character, project: project.id }}
          className="shrink-0 text-muted-foreground after:ml-1.5 after:content-['/'] hover:text-foreground max-sm:hidden"
        >
          {project.name}
        </Link>
      ) : null}
      <h1 className="truncate font-medium">{threadLabel(thread)}</h1>
    </PageHeader>
  )
}
