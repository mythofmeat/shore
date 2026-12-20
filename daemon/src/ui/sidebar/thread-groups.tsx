import { Link, useParams } from "@tanstack/react-router"
import { FolderIcon } from "lucide-react"
import { Mark } from "@/components/mark"
import { WithMenu } from "@/components/options"
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar"
import { useCharacter, useLive, useLooking } from "@/data/live"
import { setPreference, toggleNamed, usePreferences } from "@/data/preferences"
import { groupName, oneList, projectGroups } from "@/data/threads"
import type { ProjectView, ThreadView } from "@/data/types"
import { ProjectMenu } from "@/projects/menu"
import { useThreadMarks } from "@/threads/marks"
import { Group } from "./group"
import { ThreadRow } from "./thread-row"

const none: string[] = []

function PinnedProject({ project }: { project: ProjectView }) {
  const character = useCharacter()
  const open = useParams({ strict: false }).project === project.id
  const { setOpenMobile } = useSidebar()
  return (
    <WithMenu name={project.name} menu={<ProjectMenu project={project} />} render={<SidebarMenuItem />}>
      <SidebarMenuButton
        isActive={open}
        data-row
        render={
          <Link
            to="/c/$character/projects/$project"
            params={{ character, project: project.id }}
            onClick={() => setOpenMobile(false)}
          />
        }
      >
        <FolderIcon className="text-muted-foreground" />
        <span>{project.name}</span>
      </SidebarMenuButton>
    </WithMenu>
  )
}

export function ThreadGroups() {
  const character = useCharacter()
  const { threads, projects } = useLive((live) => ({ threads: live.threads, projects: live.projects }))
  const { thread: addressed } = useParams({ strict: false })
  const { byProject, waitingFolded, recentFolded, pinnedProjects, foldedProjects } = usePreferences()
  const looking = useLooking(addressed)
  const { markOf, isWaiting, foremost } = useThreadMarks(looking)

  const rows = (list: ThreadView[], { inProject = false, amongWaiting = false } = {}) =>
    list.map((thread) => (
      <ThreadRow
        key={thread.id}
        thread={thread}
        open={thread.id === addressed}
        waiting={isWaiting(thread)}
        mark={markOf(thread, amongWaiting)}
        inProject={inProject}
      />
    ))

  if (byProject) {
    const folded = foldedProjects[character] ?? none
    return projectGroups(threads, projects, pinnedProjects[character] ?? none, looking).map((group) => (
      <Group
        key={group.id}
        title={groupName(group)}
        folded={folded.includes(group.id)}
        fold={() => toggleNamed("foldedProjects", character, group.id)}
        mark={<Mark is={foremost(group.threads)} />}
        menu={group.project ? <ProjectMenu project={group.project} on="heading" /> : undefined}
      >
        {rows(group.threads, { inProject: true })}
      </Group>
    ))
  }

  const list = oneList(threads, looking)
  const pinned = projects.filter(
    ({ id, archived }) => archived === undefined && pinnedProjects[character]?.includes(id) === true,
  )
  return (
    <>
      {pinned.length + list.pinned.length > 0 ? (
        <Group title="Pinned">
          {pinned.map((project) => (
            <PinnedProject key={project.id} project={project} />
          ))}
          {rows(list.pinned)}
        </Group>
      ) : null}
      {list.waiting.length > 0 ? (
        <Group
          title="Waiting for you"
          folded={waitingFolded}
          fold={(folded) => setPreference("waitingFolded", folded)}
          mark={<Mark is={foremost(list.waiting, true)} />}
        >
          {rows(list.waiting, { amongWaiting: true })}
        </Group>
      ) : null}
      {list.recent.length > 0 ? (
        <Group
          title="Recent"
          folded={recentFolded}
          fold={(folded) => setPreference("recentFolded", folded)}
          mark={<Mark is={foremost(list.recent)} />}
        >
          {rows(list.recent)}
        </Group>
      ) : null}
    </>
  )
}
