import { Link } from "@tanstack/react-router"
import { Markdown } from "@/components/markdown"
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"
import { useLive, useThread } from "@/data/live"
import { threadLabel } from "@/data/threads"
import type { Message, ThreadWakeView } from "@/data/types"
import { everyWords } from "@/data/words"
import { dayName, time } from "@/lib/dates"
import { MessageNotes } from "./message-notes"

const opener = /^\[(?:wake|heartbeat)(?: in "([^"\n]+)")?\]\s*/

function SetIn({ wake }: { wake: ThreadWakeView }) {
  const character = useLive((live) => live.character ?? "")
  const from = useThread(wake.from)
  if (wake.set === undefined) return null
  return (
    <p className="text-sm">
      Set {dayName(wake.set)}
      {from ? (
        <>
          {" in "}
          <Link
            to="/c/$character/t/$thread"
            params={{ character, thread: from.id }}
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
  const text = message.content.replace(opener, "")
  const about = wake?.note ?? text.split("\n", 1)[0] ?? ""
  const when = wake
    ? [time(wake.at), ...(wake.every ? [everyWords(wake.every)] : [])].join(", ")
    : time(message.timestamp)

  return (
    <div className="flex flex-col gap-2">
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceTitle>
              Reminder, {when}: {about}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="flex flex-col gap-3">
          <Markdown text={text} className="typeset-aside" />
          {wake ? <SetIn wake={wake} /> : null}
        </TraceCollapsibleContent>
      </TraceCollapsible>
      <MessageNotes notes={message.notes} />
    </div>
  )
}
