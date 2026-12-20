import type { ComponentProps } from "react"
import { Button } from "@/components/ui/button"

export function LinkButton({
  href,
  download,
  children,
  ...props
}: { href: string; download?: string } & ComponentProps<typeof Button>) {
  return (
    <Button
      nativeButton={false}
      render={
        <a href={href} download={download}>
          {children}
        </a>
      }
      {...props}
    />
  )
}
