import { useEffect, useState } from "react"
import { QuoteIcon, ThumbsDownIcon, ThumbsUpIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent } from "@/components/ui/popover"
import { useLive } from "@/data/live"
import { ratePhrase } from "@/data/marks"
import { quote, QUOTE_SELECTION_EVENT } from "@/data/message-box"
import { perform } from "@/data/shore"
import type { MarkKind } from "@/data/types"

const WORDS = "[data-words]"
const BAR = "[data-selected-text]"

interface Selected {
  range: Range
  message: string | undefined
}

const elementAt = (node: Node) => (node instanceof Element ? node : node.parentElement)

const wordsAt = (node: Node) => elementAt(node)?.closest(WORDS) ?? null

function selectedText(): Selected | undefined {
  const selection = getSelection()
  if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return undefined
  const range = selection.getRangeAt(0).cloneRange()
  const [first, last] = [wordsAt(range.startContainer), wordsAt(range.endContainer)]
  const words = first ?? last
  if (words === null || (first !== null && last !== null && first !== last)) return undefined
  if (first === null) range.setStart(words, 0)
  if (last === null) range.setEnd(words, words.childNodes.length)
  if (range.toString().trim() === "") return undefined
  return { range, message: words.closest<HTMLElement>("[data-message]")?.dataset["message"] }
}

function takeText(range: Range | undefined) {
  const selection = getSelection()
  if (selection === null) return ""
  if (range !== undefined) {
    selection.removeAllRanges()
    selection.addRange(range)
  }
  const text = selection.toString().trim()
  selection.removeAllRanges()
  return text
}

function useSelected() {
  const [selected, setSelected] = useState<Selected>()
  useEffect(() => {
    let pressed = false
    const update = () => setSelected(pressed ? undefined : selectedText())
    const leaving = new AbortController()
    const { signal } = leaving
    document.addEventListener("selectionchange", update, { signal })
    document.addEventListener(
      "pointerdown",
      ({ target }) => {
        if (target instanceof Element && target.closest(BAR)) return
        pressed = true
        setSelected(undefined)
      },
      { capture: true, signal },
    )
    document.addEventListener(
      "pointerup",
      () => {
        pressed = false
        update()
      },
      { capture: true, signal },
    )
    return () => leaving.abort()
  }, [])
  return [selected, () => setSelected(undefined)] as const
}

export function SelectedText({ readOnly }: { readOnly: boolean }) {
  const [selected, clear] = useSelected()
  const reply = useLive((live) =>
    [...(live.segmentView?.messages ?? []), ...live.messages].find(
      ({ msg_id: id, role }) => id === selected?.message && role === "assistant",
    ),
  )

  useEffect(() => {
    if (readOnly) return
    const quoteIt = () => quote(takeText(selectedText()?.range))
    addEventListener(QUOTE_SELECTION_EVENT, quoteIt)
    return () => removeEventListener(QUOTE_SELECTION_EVENT, quoteIt)
  }, [readOnly])

  if (selected === undefined || (readOnly && reply === undefined)) return null

  const { range } = selected
  const take = () => {
    const text = takeText(range)
    clear()
    return text
  }
  const mark = (kind: MarkKind) => {
    const text = take()
    if (reply) perform(() => ratePhrase(reply, kind, text))
  }

  return (
    <Popover open onOpenChange={(open) => (open ? undefined : clear())}>
      <PopoverContent
        anchor={{
          getBoundingClientRect: () => range.getBoundingClientRect(),
          contextElement: elementAt(range.startContainer) ?? document.body,
        }}
        role="toolbar"
        aria-label="Selected text"
        className="w-auto flex-row gap-0 p-1"
        initialFocus={false}
        finalFocus={false}
        onPointerDown={(event) => event.preventDefault()}
        data-selected-text
      >
        {readOnly ? null : (
          <Button variant="ghost" size="sm" onClick={() => quote(take())}>
            <QuoteIcon />
            Quote
          </Button>
        )}
        {reply ? (
          <>
            <Button variant="ghost" size="sm" onClick={() => mark("like")}>
              <ThumbsUpIcon />
              Like
            </Button>
            <Button variant="ghost" size="sm" onClick={() => mark("dislike")}>
              <ThumbsDownIcon />
              Dislike
            </Button>
          </>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
