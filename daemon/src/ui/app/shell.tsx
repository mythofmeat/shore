import { useEffect } from "react"
import { Outlet, useMatchRoute } from "@tanstack/react-router"
import { Loading } from "@/components/loading"
import { rowList } from "@/components/rows"
import { Sidebar, SidebarInset, SidebarProvider, useSidebar } from "@/components/ui/sidebar"
import { toast, Toaster } from "@/components/ui/toast"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ChatDialogs } from "@/chat/dialogs"
import { useLive } from "@/data/live"
import { setPreference, usePreferences } from "@/data/preferences"
import { workspace } from "@/data/shore"
import { ProjectDialogs } from "@/projects/dialogs"
import { ReminderDialogs } from "@/reminders/dialogs"
import { Search } from "@/search/search"
import { CharacterDialogs } from "@/settings/characters/dialogs"
import { ProviderDialogs } from "@/settings/providers/dialogs"
import { SettingsSidebar } from "@/settings/sidebar"
import { ThreadSidebar } from "@/sidebar/sidebar"
import { ThreadDialogs } from "@/threads/dialogs"
import { useAddress } from "./address"
import { Banners } from "./banners"
import { useCommands } from "./commands"
import { useShortcuts } from "./keys"
import { SidebarEdge, useSidebarStyle } from "./sidebar-edge"
import { SignIn } from "./sign-in"
import { useTheme } from "./theme"

function useErrors() {
  const error = useLive((live) => live.error)
  useEffect(() => {
    if (error === "") return
    toast.add({ title: error, type: "error" })
    workspace.dismissError()
  }, [error])
}

function Frame() {
  const inSettings = useMatchRoute()({ to: "/settings", fuzzy: true }) !== false
  const { open, isMobile } = useSidebar()
  useAddress()
  const commands = useCommands(useShortcuts())

  return (
    <>
      <Sidebar className="border-none">
        <nav
          aria-label={inSettings ? "Settings" : "Threads"}
          className="flex min-h-0 flex-1 flex-col"
          inert={!open && !isMobile}
          {...rowList}
        >
          {inSettings ? <SettingsSidebar /> : <ThreadSidebar />}
        </nav>
        {open ? <SidebarEdge /> : null}
      </Sidebar>
      <SidebarInset className="min-w-0 overflow-hidden">
        <Banners />
        <Outlet />
      </SidebarInset>
      <Search {...commands} />
      <ThreadDialogs />
      <ProjectDialogs />
      <ReminderDialogs />
      <ChatDialogs />
      <CharacterDialogs />
      <ProviderDialogs />
    </>
  )
}

function App() {
  const { signedOut, started } = useLive(({ status, characters }) => ({
    signedOut: status === "signed_out" || status === "stopped",
    started: status === "ready" || characters.length > 0,
  }))
  const sidebarOpen = usePreferences((preferences) => preferences.sidebarOpen)
  const sidebarStyle = useSidebarStyle()
  if (signedOut) return <SignIn />
  if (!started) {
    return (
      <div className="flex h-dvh flex-col">
        <Banners />
        <Loading />
      </div>
    )
  }
  return (
    <SidebarProvider
      className="h-dvh min-h-0"
      style={sidebarStyle}
      open={sidebarOpen}
      onOpenChange={(open) => setPreference("sidebarOpen", open)}
    >
      <Frame />
    </SidebarProvider>
  )
}

export function Shell() {
  useTheme()
  useErrors()
  return (
    <TooltipProvider delay={400}>
      <Toaster>
        <App />
      </Toaster>
    </TooltipProvider>
  )
}
