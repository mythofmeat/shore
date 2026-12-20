import { Button } from "@/components/ui/button"
import { useReady } from "@/data/live"

export function RowButton({ label, onClick, children }: { label: string; onClick: () => void; children: string }) {
  const ready = useReady()
  return (
    <Button variant="outline" size="sm" className="mr-1" aria-label={label} disabled={!ready} onClick={onClick}>
      {children}
    </Button>
  )
}
