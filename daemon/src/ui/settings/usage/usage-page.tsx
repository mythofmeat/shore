import { Loading } from "@/components/loading"
import { Page } from "@/components/page"
import { useUsageSummary } from "@/data/usage"
import { InChats } from "./in-chats"
import { Limits } from "./limits"
import { Spending } from "./spending"
import { Unusual } from "./unusual"

export function UsagePage() {
  const { summary, error } = useUsageSummary()
  return (
    <Page title="Usage">
      {error ? <p className="text-destructive">{error.message}</p> : null}
      {summary === undefined && !error ? <Loading /> : null}
      {summary === undefined ? null : <Limits summary={summary} />}
      <Spending />
      {summary === undefined ? null : (
        <>
          <Unusual summary={summary} />
          <InChats summary={summary} />
        </>
      )}
    </Page>
  )
}
