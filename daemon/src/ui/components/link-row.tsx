import type { ReactNode } from "react"
import { Link, type LinkProps } from "@tanstack/react-router"

export function LinkRow({
  name,
  when,
  ...props
}: { name: ReactNode; when?: ReactNode } & Pick<LinkProps, "to" | "params">) {
  return (
    <Link
      {...props}
      className="-mx-2 flex min-h-11 items-center justify-between gap-4 rounded-md px-2 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="min-w-0 truncate">{name}</span>
      {when ? <span className="shrink-0 text-sm text-muted-foreground tabular-nums">{when}</span> : null}
    </Link>
  )
}
