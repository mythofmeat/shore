import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { changeText, storedText } from "@/data/messages"
import { useAction } from "@/data/operations"
import type { Message } from "@/data/types"
import { selectMessage } from "./selection"

export function EditMessage({ message, close: end }: { message: Message; close: () => void }) {
  const stored = useQuery({
    queryKey: ["stored text", message.msg_id, message.content],
    queryFn: () => storedText(message),
    staleTime: 0,
  })
  const [typed, setTyped] = useState<string>()
  const original = stored.data ?? message.content
  const text = typed ?? original
  const save = useAction(async () => {
    if (text !== original) await changeText(message, text)
  })
  const close = () => {
    end()
    selectMessage(message.msg_id)
  }
  const submit = () => save.mutate(undefined, { onSuccess: close })

  return (
    <form
      className="flex w-full flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <Textarea
        aria-label="Edit message"
        className="max-h-96 text-base"
        value={text}
        readOnly={stored.isPending}
        onChange={(event) => setTyped(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") close()
          else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) submit()
          else return
          event.preventDefault()
          event.stopPropagation()
        }}
        onFocus={(event) => event.target.setSelectionRange(text.length, text.length)}
        autoFocus
      />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" disabled={save.isPending || text.trim() === ""}>
          Save
        </Button>
      </div>
    </form>
  )
}
