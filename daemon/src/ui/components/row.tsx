import type { ReactNode } from "react"
import { Options, WithMenu } from "@/components/options"
import { cn } from "@/lib/utils"

export const rowTarget =
  "flex min-h-11 min-w-0 flex-1 gap-3 rounded-md px-2 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"

interface RowMenu {
  name: string
  items: ReactNode
}

const onHover =
  "has-aria-expanded:opacity-100 pointer-fine:absolute pointer-fine:right-0 pointer-fine:opacity-0 pointer-fine:group-hover/row:opacity-100 pointer-fine:group-has-focus-visible/row:opacity-100"

export function Row({
  menu,
  action = menu ? <Options name={menu.name} menu={menu.items} /> : undefined,
  steady = false,
  children,
  below,
  ...data
}: {
  menu?: RowMenu | undefined
  action?: ReactNode
  steady?: boolean
  children: ReactNode
  below?: ReactNode
  "data-thread"?: string | undefined
}) {
  const row = (
    <>
      <div className="flex items-start">
        {children}
        {action ? <div className={cn("flex h-11 items-center pr-1", !steady && onHover)}>{action}</div> : null}
      </div>
      {below}
    </>
  )
  const place = { "data-slot": "row", className: "group/row relative -mx-2 rounded-md hover:bg-muted", ...data }
  return menu ? (
    <WithMenu name={menu.name} menu={menu.items} render={<div {...place} />}>
      {row}
    </WithMenu>
  ) : (
    <div {...place}>{row}</div>
  )
}

export function RowWords({
  name,
  facts,
  quiet = false,
  tall = false,
}: {
  name: string
  facts?: ReactNode
  quiet?: boolean
  tall?: boolean
}) {
  return (
    <span className="min-w-0 flex-1">
      <span className={cn("block", tall ? "line-clamp-2 wrap-anywhere" : "truncate", quiet && "text-muted-foreground")}>
        {name}
      </span>
      {facts ? <span className="block truncate text-sm text-muted-foreground">{facts}</span> : null}
    </span>
  )
}

export function RowAside({ covered, children }: { covered: boolean; children: ReactNode }) {
  return (
    <span
      className={cn(
        "flex h-6 shrink-0 items-center gap-2 text-sm text-muted-foreground tabular-nums",
        covered &&
          "pointer-fine:group-hover/row:invisible pointer-fine:group-has-focus-visible/row:invisible pointer-fine:group-has-aria-expanded/row:invisible",
      )}
    >
      {children}
    </span>
  )
}
