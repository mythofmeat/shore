import { useCallback, useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export function Clamped({ children, className }: { children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false)
  const [cut, setCut] = useState(false)
  const measure = useCallback((box: HTMLElement | null) => {
    if (box === null) return
    const watcher = new ResizeObserver(() => setCut((was) => was || box.scrollHeight > box.clientHeight))
    watcher.observe(box)
    return () => watcher.disconnect()
  }, [])

  return (
    <div className="flex flex-col items-start gap-1">
      <div ref={measure} className={cn("w-full", className, !open && "line-clamp-4")}>
        {children}
      </div>
      {cut ? (
        <Button
          variant="link"
          size="sm"
          className="px-0 font-normal text-muted-foreground"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Show less" : "Show all"}
        </Button>
      ) : null}
    </div>
  )
}
