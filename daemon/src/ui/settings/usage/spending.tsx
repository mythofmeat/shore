import { useState } from "react"
import { DownloadIcon, XIcon } from "lucide-react"
import { Choice } from "@/components/choice"
import { Loading } from "@/components/loading"
import { Nothing, Section } from "@/components/page"
import { Row, rowTarget } from "@/components/row"
import { ShareBar } from "@/components/share-bar"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { download } from "@/data/download"
import { useLive, useReady } from "@/data/live"
import { useAction } from "@/data/operations"
import { providerName } from "@/data/providers"
import { compact, dollars } from "@/data/spending"
import type { GroupedUsageRow, UsageArgs, UsageDimension } from "@/data/types"
import {
  callsAndTokens,
  dimensions,
  downloadUsage,
  groupOf,
  periods,
  purposeName,
  sumOf,
  tokensOf,
  useSpending,
  within,
  type Only,
  type Period,
} from "@/data/usage"
import { cn } from "@/lib/utils"

const EVERYONE = ""

const figure = (amount: number, inDollars: boolean) => (inDollars ? dollars(amount) : `${compact(amount)} tokens`)

function Spent({
  row,
  by,
  total,
  inDollars,
  narrow,
}: {
  row: GroupedUsageRow
  by: UsageDimension
  total: number
  inDollars: boolean
  narrow: (only: Only) => void
}) {
  const { name, only } = groupOf(by, row.group)
  const amount = inDollars ? row.total_cost : tokensOf(row)
  const words = (
    <span className="flex min-w-0 flex-1 flex-col gap-1.5">
      <span className="flex justify-between gap-4">
        <span className="truncate">{name}</span>
        <span className="shrink-0 tabular-nums">{figure(amount, inDollars)}</span>
      </span>
      <ShareBar share={total === 0 ? 0 : amount / total} />
      <span className="text-sm text-pretty text-muted-foreground tabular-nums">{callsAndTokens(row)}</span>
    </span>
  )
  if (only === undefined) return <div className="flex py-2.5">{words}</div>
  return (
    <Row>
      <button type="button" data-row className={rowTarget} title="See what’s in it" onClick={() => narrow(only)}>
        {words}
      </button>
    </Row>
  )
}

const chosen = ({ provider, model, api_key: key, call_type: purpose }: Only) =>
  [
    provider ? providerName(provider) : "",
    model ?? "",
    key ? `key ${key}` : "",
    purpose ? purposeName(purpose) : "",
  ].filter(Boolean)

function Download({ args }: { args: UsageArgs }) {
  const ready = useReady()
  const save = useAction(async (format: "csv" | "tsv") =>
    download(`shore-usage.${format}`, await downloadUsage(format, args), format === "csv" ? "text/csv" : "text/plain"),
  )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={!ready || save.isPending}
        render={<Button variant="ghost" size="sm" className="font-normal text-muted-foreground" />}
      >
        <DownloadIcon />
        Download
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto">
        <DropdownMenuItem onClick={() => save.mutate("csv")}>Every call, as CSV</DropdownMenuItem>
        <DropdownMenuItem onClick={() => save.mutate("tsv")}>Every call, as TSV</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function Spending() {
  const characters = useLive((live) => live.characters.map(({ name }) => name))
  const [period, setPeriod] = useState<Period>("month")
  const [by, setBy] = useState<UsageDimension>("model")
  const [character, setCharacter] = useState(EVERYONE)
  const [only, setOnly] = useState<Only>({})
  const args = { last: period, ...only, ...(character === EVERYONE ? {} : { character }) }
  const { spending, error, isFetching } = useSpending(by, args)
  const total = sumOf(spending?.summary ?? [])
  const inDollars = total.total_cost > 0
  const amount = (totals: typeof total) => (inDollars ? totals.total_cost : tokensOf(totals))
  const narrowed = chosen(only)

  return (
    <Section title="Spending" actions={<Download args={args} />}>
      <div className="flex flex-wrap gap-2">
        <Choice label="Period" className="w-auto" value={period} change={setPeriod} options={periods} />
        <Choice label="Group by" className="w-auto" value={by} change={setBy} options={dimensions} />
        {characters.length > 1 ? (
          <Choice
            label="Character"
            className="w-auto"
            value={character}
            change={setCharacter}
            options={[
              { value: EVERYONE, label: "Every character" },
              ...characters.map((name) => ({ value: name, label: name })),
            ]}
          />
        ) : null}
        {narrowed.length > 0 ? (
          <Button variant="secondary" className="max-w-full" title="Show everything again" onClick={() => setOnly({})}>
            <span className="truncate">Only {narrowed.join(", ")}</span>
            <XIcon />
          </Button>
        ) : null}
      </div>
      {error ? <p className="text-destructive">{error.message}</p> : null}
      {spending === undefined && !error ? <Loading /> : null}
      {spending === undefined ? null : (
        <div className={cn("flex flex-col", isFetching && "opacity-60")} aria-busy={isFetching}>
          {spending.summary.length === 0 ? (
            <Nothing>Nothing was used.</Nothing>
          ) : (
            <p className="flex flex-wrap items-baseline gap-x-3 py-3">
              <span className="text-2xl font-medium">{figure(amount(total), inDollars)}</span>
              <span className="text-sm text-muted-foreground">{callsAndTokens(total)}</span>
            </p>
          )}
          {spending.summary
            .toSorted((one, other) => amount(other) - amount(one) || tokensOf(other) - tokensOf(one))
            .map((row) => (
              <Spent
                key={row.group}
                row={row}
                by={spending.dimension}
                total={amount(total)}
                inDollars={inDollars}
                narrow={(next) => {
                  setOnly({ ...only, ...next })
                  setBy(within(by))
                }}
              />
            ))}
        </div>
      )}
    </Section>
  )
}
