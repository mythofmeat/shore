import { Link } from "@tanstack/react-router"
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  FolderIcon,
  FolderInputIcon,
  FolderPlusIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  SquarePenIcon,
} from "lucide-react"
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
import { useSidebar } from "@/components/ui/sidebar"
import { useCharacter, useLive, useReady } from "@/data/live"
import { usePreferences } from "@/data/preferences"
import { perform } from "@/data/shore"
import { folderNames } from "@/data/threads"
import type { ProjectView } from "@/data/types"
import { bringBackProject, fileProject, pinProject } from "./actions"
import { asks } from "./asks"

const NO_FOLDER = ""

export function useProjectPinned(id: string) {
  const character = useCharacter()
  return usePreferences(({ pinnedProjects }) => pinnedProjects[character]?.includes(id) === true)
}

function FolderMenu({ project }: { project: ProjectView }) {
  const folders = folderNames(useLive((live) => live.projects))
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <FolderInputIcon />
        Move to folder
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup
          value={project.folder ?? NO_FOLDER}
          onValueChange={(folder: string) => perform(() => fileProject(project, folder === NO_FOLDER ? null : folder))}
        >
          <DropdownMenuRadioItem value={NO_FOLDER}>No folder</DropdownMenuRadioItem>
          {folders.map((folder) => (
            <DropdownMenuRadioItem key={folder} value={folder}>
              {folder}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => asks.newFolder.openWithPayload(project)}>
          <FolderPlusIcon />
          New folder…
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

export function ProjectMenu({ project, on = "row" }: { project: ProjectView; on?: "row" | "heading" | "page" }) {
  const character = useCharacter()
  const ready = useReady()
  const pinned = useProjectPinned(project.id)
  const { setOpenMobile } = useSidebar()
  const leave = () => setOpenMobile(false)

  if (project.archived !== undefined) {
    return (
      <DropdownMenuItem disabled={!ready} onClick={() => bringBackProject(project)}>
        <ArchiveRestoreIcon />
        Bring back from the archive
      </DropdownMenuItem>
    )
  }

  return (
    <>
      {on === "page" ? null : (
        <>
          <DropdownMenuGroup>
            {on === "heading" ? (
              <DropdownMenuItem
                onClick={leave}
                render={<Link to="/c/$character/projects/$project" params={{ character, project: project.id }} />}
              >
                <FolderIcon />
                Open project
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              onClick={leave}
              render={<Link to="/c/$character/new" params={{ character }} search={{ project: project.id }} />}
            >
              <SquarePenIcon />
              New thread
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuGroup>
        <DropdownMenuItem disabled={!ready} onClick={() => asks.edit.openWithPayload(project)}>
          <PencilIcon />
          Edit…
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => pinProject(project)}>
          {pinned ? <PinOffIcon /> : <PinIcon />}
          {pinned ? "Unpin from sidebar" : "Pin to sidebar"}
        </DropdownMenuItem>
        <FolderMenu project={project} />
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={!ready} onClick={() => asks.archive.openWithPayload(project)}>
        <ArchiveIcon />
        Archive…
      </DropdownMenuItem>
    </>
  )
}
