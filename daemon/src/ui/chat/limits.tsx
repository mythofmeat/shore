import { LinkButton } from "@/components/link-button"
import { useLimits } from "@/data/limits"
import { cn } from "@/lib/utils"

export function Limits() {
  const limits = useLimits()
  if (limits.length === 0) return null
  return (
    <LinkButton
      variant="ghost"
      size="sm"
      className="gap-2 font-normal text-muted-foreground tabular-nums max-sm:hidden"
      to="/settings/$page"
      params={{ page: "usage" }}
      aria-label={`Used: ${limits.map(({ name, percent }) => `${name}, ${percent}%`).join("; ")}`}
    >
      {limits.map(({ name, short, percent, near }) => (
        <span key={name} className={cn(near && "text-destructive")}>
          {short} {percent}%
        </span>
      ))}
    </LinkButton>
  )
}
