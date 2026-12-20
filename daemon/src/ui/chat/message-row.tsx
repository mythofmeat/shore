import { memo } from "react"
import { INTERRUPTED_REPLY_NOTE } from "@/data/transcript"
import type { Message } from "@/data/types"
import { CharacterMessage } from "./character-message"
import { OwnMessage } from "./own-message"
import { SystemNote } from "./system-note"
import { WakeNote } from "./wake-note"

export const MessageRow = memo(function MessageRow({
  message,
  latest,
  busy,
  readOnly,
}: {
  message: Message
  latest: boolean
  busy: boolean
  readOnly: boolean
}) {
  if (message.role === "assistant") {
    return <CharacterMessage message={message} latest={latest} busy={busy} readOnly={readOnly} />
  }
  if (message.origin === "autonomous") return <WakeNote message={message} />
  if (message.role === "system") {
    const interrupted = latest && !readOnly && message.content === INTERRUPTED_REPLY_NOTE
    return <SystemNote message={message} interrupted={interrupted} busy={busy} />
  }
  return <OwnMessage message={message} unanswered={latest} busy={busy} readOnly={readOnly} />
})
