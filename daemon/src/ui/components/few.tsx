import { useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"

export function Few<Item>({
  items,
  most,
  every = false,
  more,
  children,
}: {
  items: Item[]
  most: number
  every?: boolean
  more: (rest: number) => string
  children: (item: Item) => ReactNode
}) {
  const [all, setAll] = useState(false)
  const whole = all || every || items.length <= most + 1
  return (
    <>
      <div>{(whole ? items : items.slice(0, most)).map(children)}</div>
      {whole ? null : (
        <Button
          variant="ghost"
          size="sm"
          className="self-start font-normal text-muted-foreground"
          onClick={() => setAll(true)}
        >
          {more(items.length - most)}
        </Button>
      )}
    </>
  )
}
