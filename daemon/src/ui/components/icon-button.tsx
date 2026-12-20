import type { ComponentProps, ReactElement } from "react"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useKeys, type ShortcutId } from "@/data/shortcuts"

type Hinted = { label: string; shortcut?: ShortcutId | undefined }

export function Hint({ label, shortcut, children }: Hinted & { children: ReactElement }) {
  const keys = useKeys(shortcut)
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>
        {label}
        {keys ? <Kbd>{keys}</Kbd> : null}
      </TooltipContent>
    </Tooltip>
  )
}

export function IconButton({ label, shortcut, ...props }: Hinted & ComponentProps<typeof Button>) {
  return (
    <Hint label={label} shortcut={shortcut}>
      <Button variant="ghost" size="icon-sm" aria-label={label} {...props} />
    </Hint>
  )
}
