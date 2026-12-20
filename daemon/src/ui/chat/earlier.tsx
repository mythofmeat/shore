import { PencilIcon, Trash2Icon } from "lucide-react"
import { IconButton } from "@/components/icon-button"
import { Markdown } from "@/components/markdown"
import { Mark } from "@/components/mark"
import { Button } from "@/components/ui/button"
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"
import { backToNow, loadEarlier, openPart, usePart } from "@/data/earlier"
import { useAction } from "@/data/operations"
import type { SegmentSummary } from "@/data/types"
import { many } from "@/data/words"
import { useDates } from "@/hooks/use-dates"
import { asks as threadAsks } from "@/threads/asks"
import { asks } from "./asks"

function Days({ part: { first_message_at: first, last_message_at: last } }: { part: SegmentSummary }) {
  const { dayName } = useDates()
  const days = [first, last].flatMap((at) => (at === null ? [] : [dayName(at)]))
  return <span className="text-muted-foreground"> · {[...new Set(days)].join(" to ")}</span>
}

function Handover({ title, text, editable }: { title: string; text: string; editable: boolean }) {
  return (
    <TraceCollapsible>
      <div className="flex items-center gap-1">
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceTitle>{title}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        {editable ? (
          <IconButton
            label="Edit the summary"
            className="text-muted-foreground"
            onClick={() => asks.handover.openWithPayload({ text })}
          >
            <PencilIcon />
          </IconButton>
        ) : null}
      </div>
      <TraceCollapsibleContent>
        <Markdown text={text} className="typeset-aside" />
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

function Open({ part, children }: { part: SegmentSummary; children: string }) {
  const open = useAction(() => openPart(part))
  return (
    <Button
      variant="ghost"
      size="sm"
      className="-ml-2.5 self-start font-normal text-muted-foreground"
      disabled={open.isPending}
      onClick={() => open.mutate()}
    >
      {children}
    </Button>
  )
}

export function PartStart({ readOnly }: { readOnly: boolean }) {
  const { part, before, more, opening } = usePart()
  const earlier = useAction(loadEarlier)
  if (more) {
    return (
      <Button variant="outline" size="sm" disabled={earlier.isPending} onClick={() => earlier.mutate()}>
        Show earlier messages
      </Button>
    )
  }
  if (!before && opening === null) return null
  return (
    <div className="flex flex-col gap-1 pb-4">
      {before ? <Open part={before}>{`Read what came before, ${many(before.turn_count, "turn")}`}</Open> : null}
      {opening === null ? (
        readOnly || part ? null : (
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2.5 self-start font-normal text-muted-foreground"
            onClick={() => asks.handover.openWithPayload({ text: "" })}
          >
            Write a summary of it
          </Button>
        )
      ) : (
        <Handover title="Carries on from a summary" text={opening} editable={!readOnly && !part} />
      )}
    </div>
  )
}

export function PartEnd() {
  const { part, after, closing } = usePart()
  if (!part) return null
  return (
    <div className="flex flex-col gap-1 pt-4">
      {closing === null ? null : <Handover title="Summed up here" text={closing} editable={false} />}
      {after ? (
        <Open part={after}>Read what came next</Open>
      ) : (
        <Button variant="outline" size="sm" className="self-start" onClick={backToNow}>
          Back to now
        </Button>
      )}
    </div>
  )
}

export function PartBar({ thread }: { thread: string }) {
  const { part, news } = usePart()
  if (!part) return null
  const { index: segment } = part
  return (
    <div
      role="status"
      className="flex shrink-0 items-center justify-center gap-3 border-b bg-muted px-4 py-1.5 text-sm"
    >
      <span className="truncate">
        Earlier in this thread{part.label === null ? "" : `: ${part.label}`}
        <Days part={part} />
      </span>
      <Mark is={news ? "unread" : undefined} />
      <Button variant="outline" size="sm" onClick={backToNow}>
        Back to now
      </Button>
      <IconButton
        label="Purge this part…"
        className="-ml-2 text-muted-foreground"
        onClick={() => threadAsks.purge.openWithPayload({ name: "this part of the thread", what: { segment, thread } })}
      >
        <Trash2Icon />
      </IconButton>
    </div>
  )
}
