import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CheckIcon,
  ClockIcon,
  EyeIcon,
  EyeOffIcon,
  FolderIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
} from "lucide-react"
import { Shortcut } from "@/components/shortcut"
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu"
import { useLive } from "@/data/live"
import { liveProjects, readOnlyThread } from "@/data/threads"
import type { ThreadView } from "@/data/types"
import { hideThread, markDone, markWaiting, moveThread, pinThread, unarchiveThread } from "./actions"
import { asks } from "./asks"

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
  const pinned = thread.pinned !== undefined
  const hidden = thread.hidden !== undefined
  const rename = (
    <DropdownMenuItem onClick={() => asks.rename.openWithPayload(thread)}>
      <PencilIcon />
      Rename…
      <Shortcut id="edit-thread" />
    </DropdownMenuItem>
  )

  if (readOnlyThread(thread)) {
    return (
      <DropdownMenuGroup>
        {rename}
        <DropdownMenuItem onClick={() => unarchiveThread(thread)}>
          <ArchiveRestoreIcon />
          Bring back from the archive
          <Shortcut id="archive" />
        </DropdownMenuItem>
      </DropdownMenuGroup>
    )
  }

  return (
    <>
      <DropdownMenuGroup>
        {rename}
        <DropdownMenuItem onClick={() => pinThread(thread, !pinned)}>
          {pinned ? <PinOffIcon /> : <PinIcon />}
          {pinned ? "Unpin" : "Pin"}
          <Shortcut id="pin" />
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => (waiting ? markDone(thread) : markWaiting(thread))}>
          {waiting ? <CheckIcon /> : <ClockIcon />}
          {waiting ? "Done" : "Mark as waiting"}
          <Shortcut id="waiting" />
        </DropdownMenuItem>
        <MoveMenu thread={thread} />
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuItem onClick={() => hideThread(thread, !hidden)}>
          {hidden ? <EyeIcon /> : <EyeOffIcon />}
          {hidden ? "Show in sidebar" : "Hide from sidebar"}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => asks.archive.openWithPayload([thread])}>
          <ArchiveIcon />
          Archive…
          <Shortcut id="archive" />
        </DropdownMenuItem>
      </DropdownMenuGroup>
    </>
  )
}
