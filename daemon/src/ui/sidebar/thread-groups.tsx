import { Link, useParams } from "@tanstack/react-router"
import { FolderIcon } from "lucide-react"
import { Mark, type Marked } from "@/components/mark"
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar"
import { threadDraft, useUnsentDrafts } from "@/data/drafts"
import { useDoing, useLive, useWindowFocused } from "@/data/live"
import { setPreference, toggleNamed, usePreferences } from "@/data/preferences"
import { groupName, oneList, projectGroups, unreadIn, waitingOf, type Looking } from "@/data/threads"
import type { ProjectView, ThreadView } from "@/data/types"
import { Group } from "./group"
import { ThreadRow } from "./thread-row"

const none: string[] = []

function useMarks(looking: Looking) {
  const character = useLive((live) => live.character ?? "")
  const opening = useLive((live) => live.opening?.thread)
  const doing = useDoing()
  const drafts = useUnsentDrafts()
  const markOf = (thread: ThreadView): Marked | undefined => {
    if (opening === thread.id || doing(thread)) return "working"
    if (unreadIn([thread], looking.open, looking.focused) > 0) return "unread"
    return drafts.has(threadDraft(character, thread.id)) && thread.id !== looking.shown ? "draft" : undefined
  }
  const foremost = (threads: ThreadView[]) => {
    const marks = threads.map(markOf)
    return (["working", "unread"] as const).find((each) => marks.includes(each))
  }
  return { markOf, foremost }
}

function PinnedProject({ project: { id, name } }: { project: ProjectView }) {
  const character = useLive((live) => live.character ?? "")
  const open = useParams({ strict: false }).project === id
  const { setOpenMobile } = useSidebar()
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={open}
        render={
          <Link
            to="/c/$character/projects/$project"
            params={{ character, project: id }}
            onClick={() => setOpenMobile(false)}
          />
        }
      >
        <FolderIcon className="text-muted-foreground" />
        <span>{name}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}

export function ThreadGroups() {
  const { character, threads, projects, open } = useLive((live) => ({
    character: live.character ?? "",
    threads: live.threads,
    projects: live.projects,
    open: live.thread,
  }))
  const { thread: addressed } = useParams({ strict: false })
  const { byProject, waitingFolded, recentFolded, pinnedProjects, foldedProjects } = usePreferences()
  const looking = { open, shown: addressed ?? open, focused: useWindowFocused() }
  const { markOf, foremost } = useMarks(looking)
  const isWaiting = (thread: ThreadView) => waitingOf([thread], open, looking.focused).length > 0

  const rows = (list: ThreadView[], inProject = false) =>
    list.map((thread) => (
      <ThreadRow
        key={thread.id}
        thread={thread}
        open={thread.id === addressed}
        waiting={isWaiting(thread)}
        mark={markOf(thread)}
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
      >
        {rows(group.threads, true)}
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
          mark={<Mark is={foremost(list.waiting)} />}
        >
          {rows(list.waiting)}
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
