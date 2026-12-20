import { XIcon } from "lucide-react"
import { Few } from "@/components/few"
import { IconButton } from "@/components/icon-button"
import { Nothing, Section } from "@/components/page"
import { Row, RowAside } from "@/components/row"
import { forgetRequest, outcomeOf, useSentRequests, useThreadTitles, wentWrong } from "@/data/diagnostics"
import { useAction } from "@/data/operations"
import type { WebRequestInfo } from "@/data/types"
import { many } from "@/data/words"
import { useDates } from "@/hooks/use-dates"
import { cn } from "@/lib/utils"

const MOST = 5

function Sent({ request }: { request: WebRequestInfo }) {
  const { shortDay } = useDates()
  const titles = useThreadTitles()
  const { label, phase, character, thread, started_at } = request
  const forget = useAction(() => forgetRequest(request))
  const place = character === null ? [] : [character, ...(thread === null ? [] : [titles(character, thread) ?? thread])]
  return (
    <Row
      action={
        phase === "running" ? null : (
          <IconButton label={`Forget ${label}`} disabled={forget.isPending} onClick={() => forget.mutate()}>
            <XIcon />
          </IconButton>
        )
      }
    >
      <div className="min-w-0 flex-1 px-2 py-2.5">
        <p className="truncate">{[label, ...place].join(" · ")}</p>
        <p className={cn("text-sm text-pretty", wentWrong(request) ? "text-destructive" : "text-muted-foreground")}>
          {outcomeOf(request)}
        </p>
      </div>
      <div className="px-2 py-2.5">
        <RowAside covered={phase !== "running"}>{shortDay(new Date(started_at).toISOString())}</RowAside>
      </div>
    </Row>
  )
}

export function SentRequests() {
  const { sent, error } = useSentRequests()
  return (
    <Section title="Sent from this browser">
      {error ? <p className="text-destructive">{error.message}</p> : null}
      {sent?.length === 0 ? <Nothing>Nothing lately.</Nothing> : null}
      <Few items={sent ?? []} most={MOST} more={(rest) => many(rest, "more", "more")}>
        {(request) => <Sent key={request.id} request={request} />}
      </Few>
    </Section>
  )
}
