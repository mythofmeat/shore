import { Markdown } from "@/components/markdown"
import { Button } from "@/components/ui/button"
import { DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { useMarks } from "@/data/marks"
import { showAnswer } from "@/data/messages"
import { useAction, useOperation } from "@/data/operations"
import { useReplying } from "@/data/transcript"
import type { AlternativeView, Message } from "@/data/types"
import { time } from "@/lib/dates"
import { PhraseMarks, Thumbs } from "./rating"

function Answer({ message, answer, close }: { message: Message; answer: AlternativeView; close: () => void }) {
  const { position, active, content, timestamp, failed } = answer
  const attempt = useMarks(message, position)
  const rated = { message, position, place: "dialog" as const }
  const busy = useReplying()
  const show = useAction(async () => {
    const { note } = await showAnswer(message, position)
    if (note !== undefined) toast.add({ title: note })
    close()
  })
  return (
    <li className="flex flex-col gap-2 py-4">
      <div className="flex items-center gap-1">
        <h3 className="font-medium">Answer {position}</h3>
        <span className="mr-auto pl-1 text-muted-foreground">{time(timestamp)}</span>
        <Thumbs rated={rated} attempt={attempt} />
        <Button
          variant="outline"
          size="sm"
          className="ml-1"
          disabled={active || busy || show.isPending}
          onClick={() => show.mutate()}
        >
          {active ? "Shown" : "Show this one"}
        </Button>
      </div>
      <Markdown text={content} />
      {failed === undefined ? null : <p className="text-destructive">The reply broke off: {failed}</p>}
      <PhraseMarks rated={rated} attempt={attempt} />
    </li>
  )
}

export function AllAnswers({ message, close }: { message: Message; close: () => void }) {
  const { data } = useOperation("list_alternatives", { ref: message.msg_id })
  return (
    <>
      <DialogHeader>
        <DialogTitle>Answers</DialogTitle>
      </DialogHeader>
      {data === undefined ? (
        <Spinner />
      ) : (
        <ol className="-mr-2 max-h-dialog scrollbar-thin divide-y overflow-y-auto pr-2">
          {data.alternatives.map((answer) => (
            <Answer key={answer.index} message={message} answer={answer} close={close} />
          ))}
        </ol>
      )}
    </>
  )
}
