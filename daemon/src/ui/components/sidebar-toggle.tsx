import { PanelLeftIcon } from "lucide-react"
import { IconButton } from "@/components/icon-button"
import { Mark } from "@/components/mark"
import { useSidebar } from "@/components/ui/sidebar"
import { useLive, useWindowFocused } from "@/data/live"
import { unreadEverywhere } from "@/data/threads"

export function SidebarToggle() {
  const { isMobile, open, openMobile, toggleSidebar } = useSidebar()
  const shown = isMobile ? openMobile : open
  const focused = useWindowFocused()
  const unread = useLive((live) => unreadEverywhere(live, focused) > 0)
  return (
    <IconButton
      label={shown ? "Hide the sidebar" : "Show the sidebar"}
      shortcut="sidebar"
      className="relative text-muted-foreground"
      onClick={toggleSidebar}
    >
      <PanelLeftIcon />
      {unread && !shown ? (
        <span className="absolute top-0.5 right-0 flex">
          <Mark is="unread" />
        </span>
      ) : null}
    </IconButton>
  )
}
