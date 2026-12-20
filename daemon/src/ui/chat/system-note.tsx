import { Markdown } from "@/components/markdown"
import { Button } from "@/components/ui/button"
import { carryOn } from "@/data/sending"
import type { Message } from "@/data/types"
import { MessageNotes } from "./message-notes"

export function SystemNote({ message, interrupted, busy }: { message: Message; interrupted: boolean; busy: boolean }) {
  return (
    <div className="flex flex-col items-start gap-2 py-1 text-muted-foreground">
      <Markdown text={message.content} className="typeset-aside" />
      <MessageNotes notes={message.notes} />
      {interrupted ? (
        <Button variant="outline" size="sm" disabled={busy} onClick={carryOn}>
          Carry on with the reply
        </Button>
      ) : null}
    </div>
  )
}
