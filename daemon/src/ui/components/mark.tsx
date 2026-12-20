import { PencilIcon } from "lucide-react"
import { Spinner } from "@/components/ui/spinner"

export type Marked = "working" | "unread" | "draft"

const names = { working: "Working", unread: "New", draft: "Unsent draft" }

export function Mark({ is }: { is: Marked | undefined }) {
  if (is === undefined) return null
  if (is === "working") return <Spinner aria-label={names.working} className="size-3.5 text-muted-foreground" />
  if (is === "draft") return <PencilIcon role="img" aria-label={names.draft} className="size-3 text-muted-foreground" />
  return <span role="img" aria-label={names.unread} className="mx-1 size-1.5 rounded-full bg-signal" />
}
