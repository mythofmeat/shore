import type { ComponentProps } from "react"
import { createLink } from "@tanstack/react-router"
import type { VariantProps } from "class-variance-authority"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export function AnchorButton({
  variant,
  size,
  className,
  children,
  ...props
}: ComponentProps<"a"> & VariantProps<typeof buttonVariants>) {
  return (
    <a data-slot="button" className={cn(buttonVariants({ variant, size }), className)} {...props}>
      {children}
    </a>
  )
}

export const LinkButton = createLink(AnchorButton)
