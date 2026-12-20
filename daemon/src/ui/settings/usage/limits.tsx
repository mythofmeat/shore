import { Gauge } from "@/components/gauge"
import { Nothing, Section } from "@/components/page"
import { TextLink } from "@/components/text-link"
import { limitsOf, type UsageSummary } from "@/data/usage"
import { useDates } from "@/hooks/use-dates"

export function Limits({ summary }: { summary: UsageSummary }) {
  const { when } = useDates()
  const limits = limitsOf(summary)
  const { claude_plan_limits: claude, agy_plan_limits: agy } = summary
  return (
    <Section
      title="Limits"
      actions={
        claude === null && agy === null ? null : (
          <TextLink quiet className="text-sm" to="/settings/configuration/$group" params={{ group: "plan_limits" }}>
            When a plan runs out
          </TextLink>
        )
      }
    >
      {limits.length === 0 ? (
        <Nothing>There are none. A spending limit is a [[budgets]] entry in Shore’s configuration file.</Nothing>
      ) : null}
      <div className="flex flex-col gap-3">
        {limits.map(({ name, used, amount, resets, near, over }) => (
          <div key={name}>
            <Gauge
              name={name}
              used={used}
              near={near}
              note={[amount, resets === null ? "" : `starts over ${when(resets)}`].filter(Boolean).join(" · ")}
            />
            {over === undefined ? null : <p className="text-sm text-destructive">{over}</p>}
          </div>
        ))}
      </div>
      {claude !== null && claude.accounts.length > 1 ? (
        <p className="pt-1 text-sm text-muted-foreground">
          Claude’s limits are for {claude.account === undefined ? "the login in use" : `the login “${claude.account}”`}.{" "}
          <TextLink to="/settings/providers/$provider" params={{ provider: "claude_agent" }}>
            See every login’s
          </TextLink>
        </p>
      ) : null}
    </Section>
  )
}
