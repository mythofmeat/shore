import type { ComponentProps } from "react"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useKeys, type ShortcutId } from "@/data/shortcuts"

export function IconButton({
  label,
  shortcut,
  ...props
}: { label: string; shortcut?: ShortcutId } & ComponentProps<typeof Button>) {
  const keys = useKeys(shortcut)
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} {...props} />} />
      <TooltipContent>
        {label}
        {keys ? <Kbd>{keys}</Kbd> : null}
      </TooltipContent>
    </Tooltip>
  )
}
