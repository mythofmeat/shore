import { useState } from "react"
import { ChevronRightIcon } from "lucide-react"
import { Loading } from "@/components/loading"
import { Section } from "@/components/page"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { compact } from "@/data/spending"
import { anomalyWords, purposeName, unusualOf, useUnusualCalls, type UsageSummary } from "@/data/usage"
import { useDates } from "@/hooks/use-dates"

function UnusualCalls({ open }: { open: boolean }) {
  const { shortDay } = useDates()
  const { calls, error } = useUnusualCalls(open)
  if (error) return <p className="text-destructive">{error.message}</p>
  if (calls === undefined) return <Loading />
  return (
    <ul className="flex flex-col divide-y">
      {calls.map((call) => (
        <li key={`${call.ts} ${call.character} ${call.call_type}`} className="flex gap-4 py-2.5">
          <div className="min-w-0 flex-1">
            <p>
              {call.character} {anomalyWords(call.anomaly)}
            </p>
            <p className="text-sm text-muted-foreground">
              {[
                purposeName(call.call_type),
                call.model,
                `${compact(call.cache_read_tokens)} tokens from the cache, ${compact(call.cache_write_tokens)} into it`,
              ].join(" · ")}
            </p>
          </div>
          <span className="text-sm text-muted-foreground">{shortDay(call.ts)}</span>
        </li>
      ))}
    </ul>
  )
}

export function Unusual({ summary }: { summary: UsageSummary }) {
  const [open, setOpen] = useState(false)
  const unusual = unusualOf(summary)
  if (unusual.length === 0) return null
  return (
    <Section title="Unusual">
      <ul className="flex flex-col gap-1">
        {unusual.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {summary.anomaly_count_7d === 0 ? null : (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger
            render={<Button variant="ghost" size="sm" className="group -ml-2 font-normal text-muted-foreground" />}
          >
            <ChevronRightIcon className="transition-transform group-data-panel-open:rotate-90" />
            The calls that missed the cache
          </CollapsibleTrigger>
          <CollapsibleContent>
            <UnusualCalls open={open} />
          </CollapsibleContent>
        </Collapsible>
      )}
    </Section>
  )
}
