import type { ReactNode } from "react"
import { format } from "date-fns"
import { Button } from "@/components/ui/button"
import { useLive } from "@/data/live"
import { useAction } from "@/data/operations"
import { connection, workspace } from "@/data/shore"
import { cn } from "@/lib/utils"

function Banner({
  children,
  className,
  ...action
}: {
  children: ReactNode
  className?: string
  name: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <div
      role="status"
      className={cn("flex shrink-0 items-center justify-center gap-3 border-b bg-muted px-4 py-1.5 text-sm", className)}
    >
      <span className="text-balance">{children}</span>
      <Button variant="outline" size="sm" disabled={action.disabled} onClick={action.onClick}>
        {action.name}
      </Button>
    </div>
  )
}

function ConnectionBanner() {
  const { status, detail } = useLive((live) => ({ status: live.status, detail: live.detail }))
  if (status === "ready" || status === "idle" || status === "connecting") return null
  if (status === "reload_required") {
    return (
      <Banner name="Reload" onClick={() => location.reload()}>
        Shore was updated.
      </Banner>
    )
  }
  return (
    <Banner
      name="Try now"
      onClick={() => connection.reconnect()}
      className="animate-in delay-1000 fill-mode-both fade-in"
    >
      {status === "error" ? detail || "Can’t reach Shore." : "Reconnecting…"}
    </Banner>
  )
}

function PausedBanner() {
  const { halt, ready } = useLive((live) => ({ halt: live.halt, ready: live.status === "ready" }))
  const resume = useAction(() => workspace.setHalted(false))
  if (halt?.halted !== true) return null
  const since = halt.since === undefined ? "" : ` since ${format(new Date(halt.since), "d MMMM, HH:mm")}`
  return (
    <Banner name="Resume" disabled={!ready || resume.isPending} onClick={() => resume.mutate()}>
      Shore has been paused{since}. Nobody replies and no reminder goes off until you resume.
    </Banner>
  )
}

export function Banners() {
  return (
    <>
      <ConnectionBanner />
      <PausedBanner />
    </>
  )
}
