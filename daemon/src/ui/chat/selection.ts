import { useEffect } from "react"
import { useMessageScroller } from "@/components/ui/message-scroller"
import { focusBox } from "@/data/message-box"

const MESSAGES = "[data-message]"
const SELECTED = `${MESSAGES}:focus-visible`

let bringIntoView: ReturnType<typeof useMessageScroller>["scrollToMessage"] | undefined

const transcript = () => document.querySelector("[data-slot=message-scroller-viewport]")

export function useSelection() {
  const { scrollToMessage } = useMessageScroller()
  useEffect(() => {
    bringIntoView = scrollToMessage
    return () => {
      if (bringIntoView === scrollToMessage) bringIntoView = undefined
    }
  }, [scrollToMessage])
}

export function selectedMessage() {
  const { activeElement } = document
  return activeElement instanceof HTMLElement && activeElement.matches(SELECTED) ? activeElement : undefined
}

function select(message: HTMLElement) {
  message.focus({ preventScroll: true })
  const view = transcript()?.getBoundingClientRect()
  const at = message.getBoundingClientRect()
  if (view === undefined || (at.top >= view.top && at.bottom <= view.bottom)) return
  const align = at.height > view.height ? "start" : "nearest"
  bringIntoView?.(message.dataset["message"] ?? "", { align, behavior: "auto" })
}

function messages() {
  const box = transcript()
  const every = [...(box?.querySelectorAll<HTMLElement>(MESSAGES) ?? [])]
  const { top = 0, bottom = 0 } = box?.getBoundingClientRect() ?? {}
  const seen = every.filter((message) => {
    const at = message.getBoundingClientRect()
    return at.bottom > top && at.top < bottom
  })
  return { every, seen }
}

export function selectLatest() {
  const { every, seen } = messages()
  const latest = seen.at(-1) ?? every.at(-1)
  if (latest) select(latest)
}

export function stepMessage(step: 1 | -1) {
  const from = selectedMessage()
  if (from === undefined) {
    selectLatest()
    return
  }
  const { every, seen } = messages()
  const next = seen.includes(from) ? every[every.indexOf(from) + step] : seen.at(step === 1 ? 0 : -1)
  if (next) select(next)
  else if (step === 1) focusBox()
}

export const selectMessage = (id: string) =>
  requestAnimationFrame(() => {
    const message = document.querySelector<HTMLElement>(`[data-message="${id}"]`)
    const { activeElement, body } = document
    if (activeElement === body || message?.contains(activeElement)) message?.focus({ preventScroll: true })
  })
