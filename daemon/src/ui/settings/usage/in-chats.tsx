import { Rows, Section } from "@/components/page"
import { useShownBudget } from "@/data/limits"
import { setPreference, usePreferences } from "@/data/preferences"
import type { UsageSummary } from "@/data/usage"
import { ChoiceSetting, SelectSetting } from "../setting"

const FULLEST = ""

function WhichBudget({ budgets }: Pick<UsageSummary, "budgets">) {
  const { name, scope, change } = useShownBudget()
  return (
    <>
      <SelectSetting
        name="Which limit"
        value={name ?? FULLEST}
        change={(chosen) => change({ name: chosen === FULLEST ? null : chosen })}
        options={[
          { value: FULLEST, label: "The fullest" },
          ...budgets.map((budget) => ({ value: budget.name, label: budget.name })),
        ]}
      />
      {budgets.some(({ pace }) => pace !== undefined) ? (
        <SelectSetting
          name="Measured by"
          note="A limit with a pace also has a share for each day or week."
          value={scope}
          change={(chosen) => change({ scope: chosen })}
          options={[
            { value: "auto", label: "Whichever is fuller" },
            { value: "cap", label: "The whole limit" },
            { value: "pace", label: "Its share" },
          ]}
        />
      ) : null}
    </>
  )
}

export function InChats({
  summary: { budgets, claude_plan_limits: claude, agy_plan_limits: agy },
}: {
  summary: UsageSummary
}) {
  const showUsage = usePreferences((preferences) => preferences.showUsage)
  return (
    <Section title="In chats">
      <Rows>
        <ChoiceSetting
          name="Show limits at the top"
          value={showUsage}
          change={(when) => setPreference("showUsage", when)}
          options={[
            { value: "off", label: "Never" },
            { value: "warn", label: "Near a limit" },
            { value: "always", label: "Always" },
          ]}
        />
        {showUsage !== "off" && budgets.length > 0 && claude === null && agy === null ? (
          <WhichBudget budgets={budgets} />
        ) : null}
      </Rows>
    </Section>
  )
}
