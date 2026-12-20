import { Fragment, startTransition, useEffect, useState } from "react"
import { LinkButton } from "@/components/link-button"
import { Button } from "@/components/ui/button"
import { messageList } from "@/components/rows"
import { Marker, MarkerContent } from "@/components/ui/marker"
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { useCharacter, useLive } from "@/data/live"
import { workspace } from "@/data/shore"
import { useWantedMarks } from "@/data/marks"
import { speakerOf } from "@/data/messages"
import { lastTurnIndex, useReplying, useTranscript } from "@/data/transcript"
import { useDates } from "@/hooks/use-dates"
import { PartEnd, PartStart } from "./earlier"
import { useFind, usePointedOut } from "./find"
import { pressedOnRow } from "./keys"
import { MessageRow } from "./message-row"
import { ReplyInProgress } from "./reply-in-progress"
import { useSelection } from "./selection"

const FIRST = 30
const MORE = 40

function useLatest<Item>(items: Item[]) {
  const [limit, setLimit] = useState(FIRST)
  const missing = items.length > limit
  useEffect(() => {
    if (missing) startTransition(() => setLimit((shown) => shown + MORE))
  }, [missing, limit])
  return items.slice(-limit)
}

function Interrupted() {
  const uncertain = useLive((live) => live.uncertain)
  return uncertain
    .filter(({ phase }) => phase !== "checking")
    .map(({ rid, phase }) => (
      <div key={rid} role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm">
        <span className="grow basis-60 text-balance">
          {phase === "lost"
            ? "The connection dropped, and Shore can’t tell whether your last request went through."
            : "The connection dropped. Shore is still working on your last request."}
        </span>
        <LinkButton variant="outline" size="sm" to="/settings/$page" params={{ page: "diagnostics" }}>
          Details
        </LinkButton>
        <Button variant="ghost" size="sm" onClick={() => workspace.acknowledge(rid)}>
          Dismiss
        </Button>
      </div>
    ))
}

export function Transcript({ readOnly }: { readOnly: boolean }) {
  const { dayName } = useDates()
  const name = useCharacter()
  const { past, opening } = useLive((live) => ({ past: live.segmentView !== null, opening: live.opening !== null }))
  const { messages, replies } = useTranscript()
  const busy = useReplying()
  const shown = useLatest(messages)
  const first = messages.length - shown.length
  const latest = shown[lastTurnIndex(shown)]
  const found = usePointedOut((state) => state.message)
  useFind(messages, shown.length)
  useSelection()
  useWantedMarks(messages)

  return (
    <MessageScroller className="flex-1 transition-opacity aria-busy:opacity-50 aria-busy:delay-300" aria-busy={opening}>
      <MessageScrollerViewport role="log" aria-label={`Messages with ${name}`} aria-live="off" {...messageList}>
        <MessageScrollerContent className="mx-auto w-full max-w-chat gap-3 px-4 pt-6 pb-10">
          {first === 0 ? <PartStart readOnly={readOnly} /> : null}
          {shown.map((message, index) => {
            const day = dayName(message.timestamp)
            const before = messages[first + index - 1]
            return (
              <Fragment key={message.msg_id}>
                {before !== undefined && dayName(before.timestamp) === day ? null : (
                  <MessageScrollerItem messageId={`${message.msg_id}-day`}>
                    <Marker role="separator" className="justify-center py-3">
                      <MarkerContent>{day}</MarkerContent>
                    </Marker>
                  </MessageScrollerItem>
                )}
                <MessageScrollerItem
                  messageId={message.msg_id}
                  role="article"
                  aria-label={speakerOf(message, name)}
                  scrollAnchor={message.role === "user"}
                  data-message={message.msg_id}
                  data-found={found === message.msg_id || undefined}
                  className="rounded-sm outline-offset-8 outline-ring/60 transition-colors focus-visible:outline-2 data-found:outline-2"
                  tabIndex={-1}
                  onKeyDown={(event) => pressedOnRow(event, message, { readOnly: readOnly || past, busy })}
                >
                  <MessageRow
                    message={message}
                    latest={!past && replies.length === 0 && (message === latest || index === shown.length - 1)}
                    busy={busy}
                    readOnly={readOnly || past}
                  />
                </MessageScrollerItem>
              </Fragment>
            )
          })}
          {replies.map((reply) => (
            <MessageScrollerItem key={reply.id} messageId={reply.id} role="article" aria-label={name} aria-busy>
              <ReplyInProgress reply={reply} />
            </MessageScrollerItem>
          ))}
          {past ? <PartEnd /> : <Interrupted />}
        </MessageScrollerContent>
      </MessageScrollerViewport>
      <MessageScrollerButton aria-label="Latest messages" />
    </MessageScroller>
  )
}
