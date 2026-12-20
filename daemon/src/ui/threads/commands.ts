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
import type { Command } from "@/components/commands"
import { liveProjects, readOnlyThread } from "@/data/threads"
import type { ProjectView, ThreadView } from "@/data/types"
import { hideThread, markDone, markWaiting, moveThread, pinThread, unarchiveThread } from "./actions"
import { asks } from "./asks"

const pin = (thread: ThreadView): Command => ({
  id: "pin",
  keys: "pin",
  words: "favourite",
  ...(thread.pinned === undefined
    ? { name: "Pin", icon: PinIcon, run: () => pinThread(thread, true) }
    : { name: "Unpin", icon: PinOffIcon, run: () => pinThread(thread, false) }),
})

const wait = (thread: ThreadView, waiting: boolean): Command => ({
  id: "waiting",
  keys: "waiting",
  words: "waiting later todo read finish",
  ...(waiting
    ? { name: "Done", icon: CheckIcon, run: () => markDone(thread) }
    : { name: "Mark as waiting", icon: ClockIcon, run: () => markWaiting(thread) }),
})

const hide = (thread: ThreadView): Command => ({
  id: "hide",
  words: "hidden",
  ...(thread.hidden === undefined
    ? { name: "Hide from sidebar", icon: EyeOffIcon, run: () => hideThread(thread, true) }
    : { name: "Show in sidebar", icon: EyeIcon, run: () => hideThread(thread, false) }),
})

export function threadCommands(thread: ThreadView, waiting: boolean): { first: Command[]; last: Command[] } {
  const rename: Command = {
    id: "rename",
    name: "Rename…",
    words: "name title edit",
    icon: PencilIcon,
    keys: "edit-thread",
    run: () => asks.rename.openWithPayload(thread),
  }
  if (readOnlyThread(thread)) {
    const bringBack: Command = {
      id: "bring-back",
      name: "Bring back from the archive",
      words: "unarchive restore",
      icon: ArchiveRestoreIcon,
      keys: "archive",
      run: () => unarchiveThread(thread),
    }
    return { first: [rename, bringBack], last: [] }
  }
  const archive: Command = {
    id: "archive",
    name: "Archive…",
    words: "delete remove close",
    icon: ArchiveIcon,
    keys: "archive",
    run: () => asks.archive.openWithPayload([thread]),
  }
  return { first: [rename, pin(thread), wait(thread, waiting)], last: [hide(thread), archive] }
}

export function moveCommands(thread: ThreadView, projects: ProjectView[]): Command[] {
  if (readOnlyThread(thread)) return []
  const moves = liveProjects(projects)
    .filter(({ id }) => id !== thread.project)
    .map(({ id, name }) => ({
      id: `move to ${id}`,
      name: `Move to ${name}`,
      words: "project",
      icon: FolderIcon,
      run: () => moveThread(thread, id),
    }))
  if (thread.project === undefined) return moves
  return [
    ...moves,
    { id: "move out", name: "Move out of its project", icon: FolderIcon, run: () => moveThread(thread, null) },
  ]
}
