import { ClockIcon, PencilIcon } from "lucide-react"
import { Spinner } from "@/components/ui/spinner"

export type Marked = "working" | "unread" | "waiting" | "draft"

const names = { working: "Working", unread: "New", waiting: "Waiting for you", draft: "Unsent draft" }

const icons = { waiting: ClockIcon, draft: PencilIcon }

export function Mark({ is }: { is: Marked | undefined }) {
  if (is === undefined) return null
  if (is === "working") return <Spinner aria-label={names.working} className="size-3.5 text-muted-foreground" />
  if (is === "unread")
    return <span role="img" aria-label={names.unread} className="mx-1 size-1.5 rounded-full bg-signal" />
  const Icon = icons[is]
  return <Icon role="img" aria-label={names[is]} className="size-3 text-muted-foreground" />
}
