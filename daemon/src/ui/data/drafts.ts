import { useEffect, useState } from "react"
import { browserDraft, unsentConversations, watchUnsent, type DraftContent } from "../../browser/drafts.ts"
import { restoredDraft } from "../../browser/request_forms.ts"
import { perform } from "./shore"

export type { DraftContent }

const empty: DraftContent = { text: "", images: [] }

export const threadDraft = (character: string, thread: string) => JSON.stringify([character, thread])

export const newThreadDraft = (character: string, project: string | undefined) =>
  JSON.stringify(project === undefined ? [character, null, "new"] : [character, null, "new", project])

export function useDraft(conversation: string) {
  const [store] = useState(() => browserDraft(conversation))
  const [draft, setDraft] = useState(store.current)
  const [unsaved, setUnsaved] = useState(false)

  useEffect(() => {
    let shown = true
    const loaded = (content: DraftContent) => shown && setDraft(store.current ?? content)
    const unsubscribe = store.subscribe((content) => {
      setDraft(content)
      setUnsaved(store.unsaved && !store.saving)
    })
    store.load().then(loaded, () => {
      loaded(empty)
      setUnsaved(true)
    })
    return () => {
      shown = false
      unsubscribe()
    }
  }, [store])

  return {
    draft: draft ?? empty,
    loaded: draft !== undefined,
    unsaved,
    edit: (change: (draft: DraftContent) => Partial<DraftContent>) =>
      perform(async () => {
        const now = store.current ?? draft ?? empty
        await store.save({ ...now, ...change(now) })
      }),
  }
}

export function useUnsentDrafts(): ReadonlySet<string> {
  const [unsent, setUnsent] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const refresh = () => void unsentConversations().then(setUnsent, () => undefined)
    refresh()
    return watchUnsent(refresh)
  }, [])
  return unsent
}

export async function moveDraft(from: string, to: string) {
  const [here, there] = [browserDraft(from), browserDraft(to)]
  const [typed, kept] = await Promise.all([here.load(), there.load()])
  if (typed.text === "" && typed.images.length === 0) return
  await there.save(restoredDraft(typed, kept).content)
  await here.save(empty)
}
