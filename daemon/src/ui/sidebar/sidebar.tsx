import type { ReactNode } from "react"
import { Link, useMatchRoute } from "@tanstack/react-router"
import {
  ActivityIcon,
  ArchiveIcon,
  EyeOffIcon,
  FolderIcon,
  SearchIcon,
  SettingsIcon,
  SquarePenIcon,
  type LucideIcon,
} from "lucide-react"
import { Hint, IconButton } from "@/components/icon-button"
import { LinkButton } from "@/components/link-button"
import { Mark } from "@/components/mark"
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { useCharacter, useLive, useLooking } from "@/data/live"
import { openMenu } from "@/data/open"
import { archivedAlone, hiddenOf } from "@/data/threads"
import { useThreadMarks } from "@/threads/marks"
import { CharacterMenu } from "./character-menu"
import { ThreadGroups } from "./thread-groups"

type Place = "projects" | "activity" | "archived" | "hidden"

function PlaceLink({
  place,
  name,
  icon: Icon,
  badge,
}: {
  place: Place
  name: string
  icon: LucideIcon
  badge?: ReactNode
}) {
  const character = useCharacter()
  const matches = useMatchRoute()
  const { setOpenMobile } = useSidebar()
  const to = `/c/$character/${place}` as const
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        data-row
        isActive={matches({ to, fuzzy: true }) !== false}
        render={<Link to={to} params={{ character }} onClick={() => setOpenMobile(false)} />}
      >
        <Icon className="text-muted-foreground" />
        {name}
      </SidebarMenuButton>
      {badge ? <SidebarMenuBadge className="font-normal text-muted-foreground">{badge}</SidebarMenuBadge> : null}
    </SidebarMenuItem>
  )
}

function PutAway() {
  const { threads, projects } = useLive((live) => ({ threads: live.threads, projects: live.projects }))
  const { foremost } = useThreadMarks(useLooking())
  const hidden = hiddenOf(threads)
  const archived =
    archivedAlone(threads, projects).length + projects.filter((project) => project.archived !== undefined).length
  if (hidden.length + archived === 0) return null
  return (
    <SidebarGroup className="py-1">
      <SidebarMenu>
        {hidden.length > 0 ? (
          <PlaceLink
            place="hidden"
            name="Hidden"
            icon={EyeOffIcon}
            badge={
              <>
                <Mark is={foremost(hidden)} />
                {hidden.length}
              </>
            }
          />
        ) : null}
        {archived > 0 ? <PlaceLink place="archived" name="Archived" icon={ArchiveIcon} badge={archived} /> : null}
      </SidebarMenu>
    </SidebarGroup>
  )
}

function Places() {
  const waking = useLive((live) =>
    live.running.some((work) => work.kind === "wake" && work.character === live.character),
  )
  return (
    <>
      <PlaceLink place="projects" name="Projects" icon={FolderIcon} />
      <PlaceLink
        place="activity"
        name="Activity"
        icon={ActivityIcon}
        badge={waking ? <Mark is="working" /> : undefined}
      />
    </>
  )
}

function TopButtons() {
  const character = useCharacter()
  const { setOpenMobile } = useSidebar()
  return (
    <div className="flex items-center text-muted-foreground">
      <IconButton
        label="Search"
        shortcut="palette"
        onClick={() => {
          setOpenMobile(false)
          openMenu("search")
        }}
      >
        <SearchIcon />
      </IconButton>
      <Hint label="New thread" shortcut="new-thread">
        <LinkButton
          variant="ghost"
          size="icon-sm"
          aria-label="New thread"
          to="/c/$character/new"
          params={{ character }}
          onClick={() => setOpenMobile(false)}
        >
          <SquarePenIcon />
        </LinkButton>
      </Hint>
    </div>
  )
}

export function ThreadSidebar() {
  const chosen = useCharacter() !== ""
  return (
    <>
      <SidebarHeader className="h-12 flex-row items-center justify-between gap-1 px-2">
        {chosen ? (
          <>
            <CharacterMenu />
            <TopButtons />
          </>
        ) : null}
      </SidebarHeader>
      <SidebarContent className="gap-0">
        {chosen ? (
          <>
            <ThreadGroups />
            <PutAway />
          </>
        ) : null}
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          {chosen ? <Places /> : null}
          <SidebarMenuItem>
            <SidebarMenuButton data-row render={<Link to="/settings/$page" params={{ page: "characters" }} />}>
              <SettingsIcon className="text-muted-foreground" />
              Settings
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </>
  )
}
