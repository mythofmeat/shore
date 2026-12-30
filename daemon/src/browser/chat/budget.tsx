import { useEffect, useState } from "react";
import type { UsageBudget, UsageResult } from "../../protocol/operations.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { agyPlanLimits, claudePlanLimits, focusedBudget, PLAN_WINDOWS, planLimitStatus, showPlanLimit, showUsage, type NamedPlanLimit } from "../budget_display.ts";
import { configAt } from "../settings_forms.ts";
import { navigate } from "../app/route.ts";
import { useDisplay, workspace } from "../app/state.ts";

interface ChipPlan {
  account: string | undefined;
  limits: NamedPlanLimit[];
}

function chipPlan(result: Extract<UsageResult, { mode: "budget" }>): ChipPlan | undefined {
  if (result.claude_plan_limits !== undefined) return { account: result.claude_plan_limits.account, limits: claudePlanLimits(result.claude_plan_limits) };
  return result.agy_plan_limits === undefined ? undefined : { account: result.agy_plan_limits.account, limits: agyPlanLimits(result.agy_plan_limits) };
}

function PlanChip({ plan, mode }: { plan: ChipPlan; mode: string }) {
  const shown = plan.limits.filter(({ limit }) => showPlanLimit(mode, limit));
  if (shown.length === 0) return null;
  const percentOf = (fraction: number) => Math.round(fraction * 100);
  return <button type="button" className="budget-chip" title={`${plan.account === undefined ? "" : `${plan.account}: `}${shown.map(({ name, limit }) => `${name}: ${String(percentOf(limit.percent_used))}% used`).join(" · ")}`} onClick={() => navigate({ view: "settings", page: "usage" })}>
    {shown.map(({ name, limit }) => <span key={name} className={`budget-chip-window ${planLimitStatus(limit) === "ok" ? "" : "warning"}`}>
      <span className="budget-chip-bar"><span style={{ width: `${String(Math.min(100, percentOf(limit.percent_used)))}%` }} /></span>
      <span>{PLAN_WINDOWS[limit.window].short} {percentOf(limit.percent_used)}%</span>
    </span>)}
  </button>;
}

export function BudgetChip({ state }: { state: ChromeSnapshot }) {
  const values = useDisplay();
  const [budgets, setBudgets] = useState<UsageBudget[]>([]);
  const [plan, setPlan] = useState<ChipPlan | undefined>(undefined);
  useEffect(() => {
    if (values.usage === "off" || state.status !== "ready") return;
    let alive = true;
    workspace.actions.run("usage", { budget: true }).then((result) => { if (alive && result.mode === "budget") { setBudgets(result.budgets); setPlan(chipPlan(result)); } }).catch(() => { if (alive) { setBudgets([]); setPlan(undefined); } });
    return () => { alive = false; };
  }, [values.usage, state.status, state.character, state.thread, configAt(state.config, "active_model"), state.spendingRequestsFinished]);
  if (plan !== undefined) return <PlanChip plan={plan} mode={values.usage} />;
  const focused = focusedBudget(budgets, values.budget);
  if (focused === undefined || !showUsage(values.usage, focused.budget)) return null;
  const budget = budgets.find((item) => item.name === focused.budget.name);
  const percent = Math.round(focused.level.percent_used * 100);
  const warning = focused.level.over_limit || focused.level.crossed_warn_at.length > 0;
  return <button type="button" className={`budget-chip ${warning ? "warning" : ""}`} title={`${focused.budget.name}: ${String(percent)}% of ${focused.scope === "pace" ? "pace" : "cap"} used`} onClick={() => navigate({ view: "settings", page: "usage" })}>
    <span className="budget-chip-bar"><span style={{ width: `${String(Math.min(100, percent))}%` }} /></span>
    <span>{focused.budget.name} {percent}%{budget === undefined ? "" : ` · $${budget.current_cost.toFixed(2)}`}</span>
  </button>;
}
