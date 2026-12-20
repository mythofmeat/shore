import { useRef, type CSSProperties, type PointerEvent } from "react"
import { setPreference, usePreferences } from "@/data/preferences"

const USUAL = 280
const NARROWEST = 240
const WIDEST = 480
const ROOM_FOR_THE_PAGE = 560
const STEP = 20

const choose = (width: number | undefined) => setPreference("sidebarWidth", width === undefined ? "" : String(width))

const within = (width: number) => Math.round(Math.min(WIDEST, Math.max(NARROWEST, width)))

const widthOf = (width: number) => `min(${width}px, max(${NARROWEST}px, 100vw - ${ROOM_FOR_THE_PAGE}px))`

function useChosenWidth() {
  const width = Number.parseInt(
    usePreferences((preferences) => preferences.sidebarWidth),
    10,
  )
  return Number.isNaN(width) ? undefined : within(width)
}

export function useSidebarStyle() {
  const chosen = useChosenWidth()
  return chosen === undefined ? undefined : ({ "--sidebar-width": widthOf(chosen) } as CSSProperties)
}

const frameOf = (edge: HTMLElement) => edge.closest<HTMLElement>("[data-slot=sidebar-wrapper]")

const widthNow = (edge: HTMLElement) =>
  edge.closest("[data-slot=sidebar-container]")?.getBoundingClientRect().width ?? USUAL

export function SidebarEdge() {
  const chosen = useChosenWidth()
  const grabbed = useRef<{ x: number; width: number; now?: number }>(undefined)

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const edge = event.currentTarget
    edge.setPointerCapture(event.pointerId)
    grabbed.current = { x: event.clientX, width: widthNow(edge) }
    frameOf(edge)?.setAttribute("data-resizing", "")
  }

  const onPointerMove = ({ currentTarget, clientX }: PointerEvent<HTMLDivElement>) => {
    if (grabbed.current === undefined) return
    const now = within(grabbed.current.width + clientX - grabbed.current.x)
    grabbed.current.now = now
    frameOf(currentTarget)?.style.setProperty("--sidebar-width", widthOf(now))
  }

  const letGo = ({ currentTarget }: PointerEvent<HTMLDivElement>) => {
    const now = grabbed.current?.now
    grabbed.current = undefined
    frameOf(currentTarget)?.removeAttribute("data-resizing")
    if (now !== undefined) choose(now)
  }

  return (
    <div
      title="Drag to change the width. Double-click for the usual one."
      className="absolute inset-y-0 -right-1 z-20 w-2 cursor-col-resize touch-none after:absolute after:inset-y-0 after:left-1/2 after:w-px hover:after:bg-border has-focus-visible:after:w-0.5 has-focus-visible:after:bg-ring max-md:hidden"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      onDoubleClick={() => choose(undefined)}
    >
      <input
        type="range"
        aria-label="Sidebar width"
        className="sr-only"
        min={NARROWEST}
        max={WIDEST}
        step={STEP}
        value={chosen ?? USUAL}
        onChange={({ target }) => choose(target.valueAsNumber)}
      />
    </div>
  )
}
