import { FolderIcon } from "lucide-react"
import { MenuCommands } from "@/components/commands"
import {
  DropdownMenuGroup,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu"
import { useLive } from "@/data/live"
import { liveProjects } from "@/data/threads"
import type { ThreadView } from "@/data/types"
import { moveThread } from "./actions"
import { threadCommands } from "./commands"

const NO_PROJECT = ""

function MoveMenu({ thread }: { thread: ThreadView }) {
  const projects = useLive((live) => live.projects)
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <FolderIcon />
        Move to project
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup
          value={thread.project ?? NO_PROJECT}
          onValueChange={(project: string) => moveThread(thread, project === NO_PROJECT ? null : project)}
        >
          <DropdownMenuRadioItem value={NO_PROJECT}>No project</DropdownMenuRadioItem>
          {liveProjects(projects).map((project) => (
            <DropdownMenuRadioItem key={project.id} value={project.id}>
              {project.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

export function ThreadMenu({ thread, waiting }: { thread: ThreadView; waiting: boolean }) {
  const { first, last } = threadCommands(thread, waiting)
  if (last.length === 0) {
    return (
      <DropdownMenuGroup>
        <MenuCommands commands={first} />
      </DropdownMenuGroup>
    )
  }
  return (
    <>
      <DropdownMenuGroup>
        <MenuCommands commands={first} />
        <MoveMenu thread={thread} />
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <MenuCommands commands={last} />
      </DropdownMenuGroup>
    </>
  )
}
