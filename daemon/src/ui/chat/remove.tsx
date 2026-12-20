import { useId, useState } from "react"
import { DialogForm } from "@/components/form-dialog"
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { deleteMessage } from "@/data/messages"
import type { Message } from "@/data/types"
import { purgeAndTell } from "@/threads/purge"

export function Remove({ message, close }: { message: Message; close: () => void }) {
  const id = useId()
  const [everywhere, setEverywhere] = useState(false)
  const reply = message.role === "assistant"
  return (
    <DialogForm
      title="Delete this message?"
      description="It leaves the thread, and the character no longer sees it."
      action={everywhere ? "Purge" : "Delete"}
      destructive
      close={close}
      submit={async () => {
        if (everywhere) return purgeAndTell({ refs: [message.msg_id] })
        const { note } = await deleteMessage(message)
        if (note !== undefined) toast.add({ title: note })
      }}
    >
      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor={id}>Purge it everywhere</FieldLabel>
          <FieldDescription>
            {reply
              ? "Also wipes its tool calls, pictures and stored copies. This can’t be undone."
              : "Also wipes every reply up to your next message, with their tool calls, pictures and stored copies. This can’t be undone."}
          </FieldDescription>
        </FieldContent>
        <Switch id={id} checked={everywhere} onCheckedChange={setEverywhere} />
      </Field>
    </DialogForm>
  )
}
