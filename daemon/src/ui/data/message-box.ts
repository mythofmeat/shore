import { useEffect, type RefObject } from "react"
import { QUOTE_READY_EVENT, QUOTE_SELECTION_EVENT, withQuote } from "../../browser/chat/quote.ts"
import { browserDraft } from "../../browser/drafts.ts"
import { perform } from "./shore"

export { QUOTE_SELECTION_EVENT }

export interface MessageBox {
  focus: () => void
  write: () => void
  toEnd: () => void
}

let open: { conversation: string; box: RefObject<MessageBox | null> } | undefined

export const focusBox = () => open?.box.current?.focus()

export const writeInBox = () => open?.box.current?.write()

export function quote(text: string) {
  if (open === undefined) return
  const { conversation, box } = open
  perform(async () => {
    const store = browserDraft(conversation)
    const draft = store.current ?? (await store.load())
    await store.save({ ...draft, text: withQuote(draft.text, text) })
    requestAnimationFrame(() => box.current?.toEnd())
  })
}

export function useMessageBox(conversation: string, box: RefObject<MessageBox | null>) {
  useEffect(() => {
    const mine = { conversation, box }
    open = mine
    dispatchEvent(new Event(QUOTE_READY_EVENT))
    return () => {
      if (open !== mine) return
      open = undefined
      dispatchEvent(new Event("shore:quote-unready"))
    }
  }, [conversation, box])
}
