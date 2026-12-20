import { Gauge } from "@/components/gauge"
import { Nothing, Section } from "@/components/page"
import { TextLink } from "@/components/text-link"
import { limitsOf, type UsageSummary } from "@/data/usage"
import { useDates } from "@/hooks/use-dates"

function WhoseLimits({ plan, login, provider }: { plan: string; login: string | undefined; provider: string }) {
  return (
    <p className="pt-1 text-sm text-muted-foreground">
      {plan}’s limits are for {login === undefined ? "the login in use" : `the login “${login}”`}.{" "}
      <TextLink to="/settings/providers/$provider" params={{ provider }}>
        See every login’s
      </TextLink>
    </p>
  )
}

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
        <WhoseLimits plan="Claude" login={claude.account} provider="claude_agent" />
      ) : null}
      {agy?.account === undefined ? null : <WhoseLimits plan="agy" login={agy.account} provider="agy" />}
    </Section>
  )
}
