import { useState } from "react"
import { Link } from "@tanstack/react-router"
import { EllipsisIcon, ImagesIcon, ScissorsIcon } from "lucide-react"
import { IconButton } from "@/components/icon-button"
import { PageHeader } from "@/components/page"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { percentFull, useContextUse, useSummingUp } from "@/data/context"
import { useCharacter, useProject, useReady } from "@/data/live"
import { readOnlyThread, threadLabel, waitingOf } from "@/data/threads"
import { useReplying } from "@/data/transcript"
import type { ThreadView } from "@/data/types"
import { ThreadMenu } from "@/threads/menu"
import { asks } from "./asks"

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

export function ThreadHeader({ thread, openPictures }: { thread: ThreadView; openPictures: () => void }) {
  const character = useCharacter()
  const project = useProject(thread.project)
  const ready = useReady()
  const busy = useReplying()
  const readOnly = readOnlyThread(thread)
  const [menu, setMenu] = useState(false)

  return (
    <PageHeader
      actions={
        <>
          {readOnly ? null : <Fullness />}
          <DropdownMenu open={menu} onOpenChange={setMenu}>
            <DropdownMenuTrigger render={<IconButton label="Thread options" className="text-muted-foreground" />}>
              <EllipsisIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <ThreadMenu thread={thread} waiting={waitingOf([thread], thread.id, true).length > 0} />
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem onClick={openPictures}>
                  <ImagesIcon />
                  Pictures…
                </DropdownMenuItem>
                {readOnly ? null : (
                  <DropdownMenuItem disabled={!ready || busy} onClick={() => asks.sumUp.openWithPayload({})}>
                    <ScissorsIcon />
                    Sum up…
                  </DropdownMenuItem>
                )}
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
