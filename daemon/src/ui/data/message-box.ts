import { withQuote } from "../../browser/chat/quote.ts"
import { browserDraft } from "../../browser/drafts.ts"
import { perform } from "./shore"

export const BOX = "message-box"

export const focusBox = () => document.getElementById(BOX)?.focus()

export function quoteInto(conversation: string, text: string) {
  perform(async () => {
    const store = browserDraft(conversation)
    const draft = store.current ?? (await store.load())
    await store.save({ ...draft, text: withQuote(draft.text, text) })
    focusBox()
  })
}
