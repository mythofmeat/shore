import type { ComponentProps } from "react"
import { createLink } from "@tanstack/react-router"
import { cn } from "@/lib/utils"

function Anchor({ quiet = false, className, children, ...props }: ComponentProps<"a"> & { quiet?: boolean }) {
  return (
    <a
      className={cn(
        "hover:text-foreground",
        quiet ? "text-muted-foreground" : "underline underline-offset-4",
        className,
      )}
      {...props}
    >
      {children}
    </a>
  )
}

export const TextLink = createLink(Anchor)
