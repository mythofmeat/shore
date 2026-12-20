import { Link, useMatchRoute } from "@tanstack/react-router"
import { ArrowLeftIcon, PauseIcon, PlayIcon } from "lucide-react"
import { LinkButton } from "@/components/link-button"
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { usePause } from "@/data/pause"
import { settingsPages, type SettingsPageId } from "@/data/settings-pages"

const groups: SettingsPageId[][] = [
  ["characters", "models", "appearance", "notifications", "keyboard"],
  ["providers", "usage", "devices"],
  ["configuration", "export", "diagnostics"],
]

function Pause() {
  const { paused, disabled, pause, resume } = usePause()
  const Icon = paused ? PlayIcon : PauseIcon
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        data-row
        disabled={disabled}
        title={paused ? undefined : "Nobody replies and no reminder goes off until you resume"}
        onClick={paused ? resume : pause}
      >
        <Icon className="text-muted-foreground" />
        {paused ? "Resume Shore" : "Pause Shore"}
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}

export function SettingsSidebar() {
  const matches = useMatchRoute()
  const { setOpenMobile } = useSidebar()

  return (
    <>
      <SidebarHeader className="h-12 flex-row items-center px-2">
        <LinkButton variant="ghost" className="gap-2 px-1.5 text-base" aria-label="Back from settings" to="/">
          <ArrowLeftIcon className="text-muted-foreground" />
          Settings
        </LinkButton>
      </SidebarHeader>
      <SidebarContent>
        {groups.map((pages) => (
          <SidebarGroup key={pages[0]} className="py-1.5">
            <SidebarMenu>
              {pages.map((page) => (
                <SidebarMenuItem key={page}>
                  <SidebarMenuButton
                    data-row
                    isActive={matches({ to: "/settings/$page", params: { page }, fuzzy: true }) !== false}
                    render={<Link to="/settings/$page" params={{ page }} onClick={() => setOpenMobile(false)} />}
                  >
                    {settingsPages[page].name}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <Pause />
        </SidebarMenu>
      </SidebarFooter>
    </>
  )
}
