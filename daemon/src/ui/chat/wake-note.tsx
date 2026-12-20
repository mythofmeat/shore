import { Link } from "@tanstack/react-router"
import { Markdown } from "@/components/markdown"
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"
import { useCharacter, useLive, useThread } from "@/data/live"
import { threadLabel } from "@/data/threads"
import type { Message } from "@/data/types"
import { everyWords } from "@/data/words"
import { useDates } from "@/hooks/use-dates"
import { time } from "@/lib/dates"
import { MessageNotes } from "./message-notes"

const opener = /^\[(?:wake|heartbeat)(?: in "([^"\n]+)")?\]\s*/

function SetIn({ at, thread: id }: { at: string; thread: string | undefined }) {
  const character = useCharacter()
  const from = useThread(id)
  const { onDay } = useDates()
  return (
    <p className="text-sm">
      Set {onDay(at)}
      {from ? (
        <>
          {" in "}
          <Link
            to="/c/$character/t/$thread"
            params={{ character, thread: from.id }}
            search={{ asked: at }}
            className="underline underline-offset-3 hover:text-foreground"
          >
            {threadLabel(from)}
          </Link>
        </>
      ) : null}
    </p>
  )
}

export function WakeNote({ message }: { message: Message }) {
  const thread = useLive((live) => live.thread ?? undefined)
  const wake = useThread(thread)?.wake
  const asked = message.wake?.asked
  const set = wake?.set === undefined ? asked : { at: wake.set, thread: wake.from }
  const text = message.content.replace(opener, "")
  const about = wake?.note ?? text.split("\n", 1)[0] ?? ""
  const when = wake
    ? [time(wake.at), ...(wake.every ? [everyWords(wake.every)] : [])].join(", ")
    : time(message.timestamp)
  const line = (
    <TraceLine>
      <TraceTitle>
        Reminder, {when}: {about}
      </TraceTitle>
    </TraceLine>
  )

  return (
    <div className="flex flex-col gap-2">
      {set === undefined && text.trim() === about ? (
        line
      ) : (
        <TraceCollapsible>
          <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="flex flex-col gap-3">
            <Markdown text={text} className="typeset-aside" />
            {set === undefined ? null : <SetIn at={set.at} thread={set.thread} />}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      )}
      <MessageNotes notes={message.notes} />
    </div>
  )
}
