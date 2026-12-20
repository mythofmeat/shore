import { Fact, Facts } from "@/components/facts"
import { LinkRow } from "@/components/link-row"
import { Loading } from "@/components/loading"
import { Nothing, Page, Section } from "@/components/page"
import {
  activeHours,
  callFacts,
  searchable,
  serversInUse,
  troublesOf,
  useCalls,
  useErrors,
  useRequestsLeft,
  useStatus,
  useThreadTitles,
  workWords,
} from "@/data/diagnostics"
import { useCharacter, useLive } from "@/data/live"
import { shortModel } from "@/data/models"
import { compact } from "@/data/spending"
import type { StatusReport } from "@/data/types"
import { callName } from "@/data/usage"
import { many } from "@/data/words"
import { useDates } from "@/hooks/use-dates"
import { time } from "@/lib/dates"
import { SentRequests } from "./sent"

function Now({ status }: { status: StatusReport | undefined }) {
  const running = useLive((live) => live.running)
  const titles = useThreadTitles()
  const closing = status?.running?.shutdown ?? null
  return (
    <Section title="Right now">
      {closing === null ? null : <p>Shore is shutting down. It waits for this until {time(closing.deadline)}.</p>}
      {running.length === 0 ? <Nothing>Nobody is replying, awake or summing up.</Nothing> : null}
      <div>
        {running.map((work) => {
          const { character, thread, started_at } = work
          const row = { name: workWords(work), when: `since ${time(started_at)}` }
          const key = `${character} ${thread} ${started_at}`
          return thread === null ? (
            <LinkRow key={key} {...row} to="/c/$character" params={{ character }} />
          ) : (
            <LinkRow
              key={key}
              {...row}
              facts={titles(character, thread)}
              to="/c/$character/t/$thread"
              params={{ character, thread }}
            />
          )
        })}
      </div>
    </Section>
  )
}

function Troubles({ status }: { status: StatusReport | undefined }) {
  const { shortDay, when } = useDates()
  const errors = useErrors()
  if (status === undefined || errors === undefined) return null
  const troubles = troublesOf(status, errors, when)
  return (
    <Section title="What went wrong">
      {troubles.length === 0 ? <Nothing>Nothing lately.</Nothing> : null}
      <ul className="divide-y">
        {troubles.map(({ text, at }) => (
          <li key={`${at} ${text}`} className="flex gap-4 py-2.5">
            <p className="min-w-0 flex-1 text-pretty wrap-anywhere">{text}</p>
            <span className="text-sm leading-6 text-muted-foreground tabular-nums">
              {at === null ? "Now" : shortDay(at)}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  )
}

function Calls() {
  const { shortDay } = useDates()
  const { log, error } = useCalls()
  return (
    <Section title="Latest model calls">
      {error ? <p className="text-destructive">{error.message}</p> : null}
      {log === undefined && !error ? <Loading /> : null}
      {log?.entries.length === 0 ? (
        <Nothing>{log.enabled ? "None yet." : "Shore isn’t keeping a log of them."}</Nothing>
      ) : null}
      <ul className="divide-y">
        {log?.entries.map((call) => (
          <li key={call.id} className="flex gap-4 py-2.5">
            <div className="min-w-0 flex-1">
              <p>{callName(call.call_type)}</p>
              <p className="text-sm text-pretty wrap-anywhere text-muted-foreground">{callFacts(call)}</p>
              {call.error === null ? null : (
                <p className="text-sm text-pretty wrap-anywhere text-destructive">{call.error}</p>
              )}
            </div>
            <span className="text-sm leading-6 text-muted-foreground tabular-nums">{shortDay(call.ts)}</span>
          </li>
        ))}
      </ul>
    </Section>
  )
}

function About({ status }: { status: StatusReport }) {
  const { when } = useDates()
  const left = useRequestsLeft()
  const { tokens, active_model: model, turn_count: turns, context_tokens: context } = status
  return (
    <Section title={`About ${status.character}`}>
      <Facts>
        <Fact name="Model">{model === null ? null : shortModel(model)}</Fact>
        <Fact name="Open thread">
          {many(turns, "turn")}
          {context === undefined ? "" : `, ${compact(context)} tokens to read`}
        </Fact>
        <Fact name="Tokens so far">
          {`${compact(tokens.input)} in, ${compact(tokens.output)} out, ${compact(tokens.cache_read)} from the cache, ${compact(tokens.cache_write)} into it`}
        </Fact>
        <Fact name="When you write">{activeHours(status)}</Fact>
        <Fact name="Search covers">{searchable(status)}</Fact>
        <Fact name="MCP servers">{serversInUse(status)}</Fact>
        {left.map(({ host, left: requests, until }) => (
          <Fact key={host} name={`Requests left at ${host}`}>
            {requests}
            {until === undefined ? "" : `, starts over ${when(until)}`}
          </Fact>
        ))}
      </Facts>
    </Section>
  )
}

export function DiagnosticsPage() {
  const character = useCharacter()
  const { data: status, error } = useStatus()
  return (
    <Page title="Diagnostics">
      {error ? <p className="text-destructive">{error.message}</p> : null}
      <Now status={status} />
      {character === "" ? null : (
        <>
          <Troubles status={status} />
          <Calls />
        </>
      )}
      <SentRequests />
      {status === undefined ? null : <About status={status} />}
    </Page>
  )
}
