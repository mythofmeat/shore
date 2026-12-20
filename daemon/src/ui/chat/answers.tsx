import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import { IconButton } from "@/components/icon-button"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import { answersOf, showAnswer } from "@/data/messages"
import { useAction } from "@/data/operations"
import type { Message } from "@/data/types"
import { asks } from "./asks"

export function Answers({ message, busy }: { message: Message; busy: boolean }) {
  const { position, count } = answersOf(message)
  const show = useAction(async (to: number) => {
    const { note } = await showAnswer(message, to)
    if (note !== undefined) toast.add({ title: note })
  })
  if (count === 1) return null
  const disabled = busy || show.isPending
  return (
    <div role="group" aria-label="Answers" className="flex items-center">
      <IconButton
        label="Previous answer"
        disabled={disabled || position === 1}
        onClick={() => show.mutate(position - 1)}
      >
        <ChevronLeftIcon />
      </IconButton>
      <Button
        variant="ghost"
        size="xs"
        className="px-1 font-normal tabular-nums"
        onClick={() => asks.answers.openWithPayload(message)}
      >
        {position} of {count}
      </Button>
      <IconButton
        label="Next answer"
        disabled={disabled || position === count}
        onClick={() => show.mutate(position + 1)}
      >
        <ChevronRightIcon />
      </IconButton>
    </div>
  )
}
