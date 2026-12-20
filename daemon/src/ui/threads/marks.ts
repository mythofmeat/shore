import type { Marked } from "@/components/mark"
import { threadDraft, useUnsentDrafts } from "@/data/drafts"
import { useCharacter, useDoing, useLive } from "@/data/live"
import { unreadIn, waitingOf, type Looking } from "@/data/threads"
import type { ThreadView } from "@/data/types"

export function useThreadMarks(looking: Looking) {
  const character = useCharacter()
  const opening = useLive((live) => live.opening?.thread)
  const doing = useDoing()
  const drafts = useUnsentDrafts()

  const isWaiting = (thread: ThreadView) => waitingOf([thread], looking.open, looking.focused).length > 0

  const markOf = (thread: ThreadView, amongWaiting = false): Marked | undefined => {
    if (opening === thread.id || doing(thread)) return "working"
    if (unreadIn([thread], looking.open, looking.focused) > 0) return "unread"
    if (!amongWaiting && isWaiting(thread)) return "waiting"
    return drafts.has(threadDraft(character, thread.id)) && thread.id !== looking.shown ? "draft" : undefined
  }

  const foremost = (threads: ThreadView[], amongWaiting = false) => {
    const marks = threads.map((thread) => markOf(thread, amongWaiting))
    return (["working", "unread", "waiting"] as const).find((each) => marks.includes(each))
  }

  return { markOf, isWaiting, foremost }
}
