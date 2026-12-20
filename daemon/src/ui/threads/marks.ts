import type { Marked } from "@/components/mark"
import { threadDraft, useUnsentDrafts } from "@/data/drafts"
import { useCharacter, useDoing, useLive } from "@/data/live"
import { unreadIn, type Looking } from "@/data/threads"
import type { ThreadView } from "@/data/types"

export function useThreadMarks(looking: Looking) {
  const character = useCharacter()
  const opening = useLive((live) => live.opening?.thread)
  const doing = useDoing()
  const drafts = useUnsentDrafts()

  const markOf = (thread: ThreadView): Marked | undefined => {
    if (opening === thread.id || doing(thread)) return "working"
    if (unreadIn([thread], looking.open, looking.focused) > 0) return "unread"
    return drafts.has(threadDraft(character, thread.id)) && thread.id !== looking.shown ? "draft" : undefined
  }

  const foremost = (threads: ThreadView[]) => {
    const marks = threads.map(markOf)
    return (["working", "unread"] as const).find((each) => marks.includes(each))
  }

  return { markOf, foremost }
}
