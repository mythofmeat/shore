import { Link, useMatchRoute } from "@tanstack/react-router"
import { ArrowLeftIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  SidebarContent,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { settingsPages, type SettingsPageId } from "@/data/settings-pages"

const groups: SettingsPageId[][] = [
  ["characters", "models", "appearance", "keyboard"],
  ["providers", "usage", "devices"],
  ["configuration", "export", "diagnostics"],
]

export function SettingsSidebar() {
  const matches = useMatchRoute()
  const { setOpenMobile } = useSidebar()

  return (
    <>
      <SidebarHeader className="h-12 flex-row items-center px-2">
        <Button variant="ghost" className="gap-2 px-1.5 text-base" nativeButton={false} render={<Link to="/" />}>
          <ArrowLeftIcon className="text-muted-foreground" />
          Settings
        </Button>
      </SidebarHeader>
      <SidebarContent>
        {groups.map((pages) => (
          <SidebarGroup key={pages[0]} className="py-1.5">
            <SidebarMenu>
              {pages.map((page) => (
                <SidebarMenuItem key={page}>
                  <SidebarMenuButton
                    isActive={matches({ to: "/settings/$page", params: { page } }) !== false}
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
    </>
  )
}
