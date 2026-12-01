import { useState, type ReactNode } from "react";
import type { ClaudeAccountReport } from "../../protocol/ClaudeAccountReport.ts";
import type { ClaudePlanLimit } from "../../protocol/ClaudePlanLimit.ts";
import type { ClaudePlanLimitsReport } from "../../protocol/ClaudePlanLimitsReport.ts";
import type { UsageArgs } from "../../protocol/UsageArgs.ts";
import type { UsageBudget } from "../../protocol/UsageBudget.ts";
import type { UsageDimension } from "../../protocol/UsageDimension.ts";
import type { UsageResult } from "../../protocol/UsageResult.ts";
import type { UsageSummaryRow } from "../../protocol/UsageSummaryRow.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { budgetFocus, VIEW_CONTROLS } from "../preferences.ts";
import { PLAN_WINDOWS } from "../budget_display.ts";
import { toasts } from "../ui/toast.tsx";
import { display, useDisplay, workspace } from "../app/state.ts";
import { SettingRow, SettingsSection } from "./layout.tsx";
import { downloadText, formatCost, formatNumber, formatTime, Loading, useAction, useOperation } from "./shared.tsx";
import { callTypeLabel, costSourceLabel } from "./format.ts";

const PERIODS = [["today", "Today"], ["week", "This week"], ["month", "This month"], ["7d", "Last 7 days"], ["30d", "Last 30 days"], ["all", "All time"]] as const;
const DIMENSIONS: readonly [UsageDimension, string, string][] = [
  ["model", "Model", "By model"], ["provider", "Provider", "By provider"], ["call_type", "For", "By what it was for"], ["kind", "Kind of call", "By kind of call"],
  ["api_key", "API key", "By API key"], ["trigger", "Wake trigger", "By wake trigger"], ["cost_source", "Price from", "By where the price came from"],
];

function BudgetBar({ budget }: { budget: UsageBudget }) {
  const used = budget.percent_used * 100;
  const percent = Math.min(100, Math.max(0, used));
  return <div className="budget">
    <div className="budget-head"><span className="setting-label">{budget.name}</span><span className="mono">{formatCost(budget.current_cost)} of {formatCost(budget.cost_limit)}</span></div>
    <div className={`budget-track ${budget.status}`} role="progressbar" aria-label={`${budget.name} budget`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}><span style={{ width: `${String(percent)}%` }} /></div>
    <div className="setting-description">{Math.round(used)}% used · {budget.period} · resets {formatTime(budget.reset_at)}{budget.over_limit ? ` · over limit (${budget.effective_action})` : ""}{budget.pace === undefined ? "" : ` · pace ${String(Math.round(budget.pace.percent_used * 100))}%`}</div>
  </div>;
}

const PLAN_ACTIONS = { warn: "warns only", block: "blocks Claude calls", pause_background: "pauses background work", pause_wakes: "pauses wakes" } as const;

function PlanLimitBar({ limit }: { limit: ClaudePlanLimit }) {
  const used = limit.percent_used * 100;
  const percent = Math.min(100, Math.max(0, used));
  const name = PLAN_WINDOWS[limit.window].name;
  const past = limit.over_limit ? ` · past its ${String(Math.round(limit.limit_at * 100))}% limit, so it ${PLAN_ACTIONS[limit.action]}` : "";
  return <div className="budget">
    <div className="budget-head"><span className="setting-label">{name}</span><span className="mono">{Math.round(used)}% of the plan</span></div>
    <div className={`budget-track ${limit.status}`} role="progressbar" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}><span style={{ width: `${String(percent)}%` }} /></div>
    <div className="setting-description">{limit.resets_at === null ? "no reset reported" : `resets ${formatTime(limit.resets_at)}`}{past}</div>
  </div>;
}

const ACCOUNT_STATES = { ok: "has room", limited: "at a limit", out: "can't be used", unknown: "not checked" } as const;

function ClaudeAccount({ account }: { account: ClaudeAccountReport }) {
  const who = [account.email, account.subscription_type].filter((part) => part !== null && part !== account.name).join(" · ");
  return <div className="budget">
    <div className="budget-head"><span className="setting-label">{account.name}{account.in_use ? " (in use)" : ""}</span><span className="mono">{who}</span></div>
    {account.windows.map((window) => {
      const percent = Math.min(100, Math.max(0, window.percent_used * 100));
      const name = PLAN_WINDOWS[window.window].name;
      return <div key={window.window} className={`budget-track ${account.state === "limited" ? "over_limit" : "ok"}`} role="progressbar" aria-label={`${account.name} ${name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)} title={`${name}: ${String(Math.round(percent))}%${window.resets_at === null ? "" : `, resets ${formatTime(window.resets_at)}`}`}><span style={{ width: `${String(percent)}%` }} /></div>;
    })}
    <div className="setting-description">{ACCOUNT_STATES[account.state]}: {account.detail}</div>
    {account.login_command === undefined ? null : <div className="setting-description">Sign in with <code>{account.login_command}</code></div>}
  </div>;
}

function PlanLimits({ report }: { report: ClaudePlanLimitsReport }) {
  return <div className="budgets">
    {report.windows.map((limit) => <PlanLimitBar key={limit.window} limit={limit} />)}
    {report.accounts.map((account) => <ClaudeAccount key={account.name} account={account} />)}
  </div>;
}

function Table({ head, rows }: { head: (string | [string, "number"])[]; rows: ReactNode[][] }) {
  return <div className="table-wrap"><table className="data-table">
    <thead><tr>{head.map((cell, index) => typeof cell === "string" ? <th key={index}>{cell}</th> : <th key={index} className="number">{cell[0]}</th>)}</tr></thead>
    <tbody>{rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column} className={typeof head[column] === "string" ? "" : "number"}>{cell}</td>)}</tr>)}</tbody>
  </table>{rows.length === 0 ? <p className="settings-empty">No usage recorded for this period.</p> : null}</div>;
}

const TOTAL_HEAD: [string, "number"][] = [["Calls", "number"], ["Cost", "number"], ["Input", "number"], ["Output", "number"], ["Cache read", "number"], ["Cache write", "number"]];
const totals = (row: { call_count: number; total_input: number; total_output: number; total_cache_read: number; total_cache_write: number; total_cost: number }) =>
  [formatNumber(row.call_count), formatCost(row.total_cost), formatNumber(row.total_input), formatNumber(row.total_output), formatNumber(row.total_cache_read), formatNumber(row.total_cache_write)];

function Limits({ result }: { result: Extract<UsageResult, { mode: "summary" }> }) {
  const plan = result.claude_plan_limits;
  return <SettingsSection title="Limits" description="How much of each limit is used. Each has its own window, whatever the period below.">
    {result.budgets.length === 0 && plan === null ? <p className="settings-empty">No spending limits are set. Add a <code>[[budgets]]</code> section to the configuration to cap what is spent.</p> : null}
    {plan === null ? null : <PlanLimits report={plan} />}
    {result.budgets.length === 0 ? null : <div className="budgets">{result.budgets.map((budget) => <BudgetBar key={budget.name} budget={budget} />)}</div>}
  </SettingsSection>;
}

const ANOMALIES: Readonly<Record<string, string>> = {
  unexpected_write: "wrote the prompt cache again instead of reading it",
  keepalive_miss: "found the cache expired while it was being kept warm",
  cold_keepalive: "kept the cache warm after it had already gone cold",
  keepalive_rewrote: "kept the cache warm by writing much of it again",
  keepalive_double_miss: "kept the cache warm and missed it twice in a row",
};

const FILTERS = [["provider", "Provider"], ["model", "Model"], ["api_key", "API key"], ["call_type", "For"], ["character", "Character"]] as const;
type FilterKey = (typeof FILTERS)[number][0];

function groupLabel(dimension: UsageDimension, value: string): ReactNode {
  if (dimension === "call_type" || dimension === "kind") return callTypeLabel(value);
  if (dimension === "cost_source") return costSourceLabel(value);
  if (dimension === "api_key" && value === "unknown") return "Not recorded";
  return <span className="mono">{value}</span>;
}

function filterLabel(key: FilterKey, value: string): string {
  if (key === "call_type") return callTypeLabel(value);
  return key === "api_key" && value === "unknown" ? "Not recorded" : value;
}

function groups(result: UsageResult | undefined): readonly string[] {
  return result?.mode === "summary_by" ? result.summary.map((row) => row.group) : [];
}

function useFilterChoices(state: ChromeSnapshot, open: boolean): Record<FilterKey, readonly string[]> {
  const provider = useOperation(state, "usage", { last: "all", group_by: "provider" }, [], open).data;
  const model = useOperation(state, "usage", { last: "all", group_by: "model" }, [], open).data;
  const key = useOperation(state, "usage", { last: "all", group_by: "api_key" }, [], open).data;
  const purpose = useOperation(state, "usage", { last: "all", group_by: "call_type" }, [], open).data;
  return { provider: groups(provider), model: groups(model), api_key: groups(key), call_type: groups(purpose), character: state.characters.map((item) => item.name) };
}

function Filters({ state, filters, change }: { state: ChromeSnapshot; filters: Record<FilterKey, string>; change: (filters: Record<FilterKey, string>) => void }) {
  const [open, setOpen] = useState(false);
  const choices = useFilterChoices(state, open);
  return <details className="disclosure usage-filters" onToggle={(event) => setOpen(event.currentTarget.open)}><summary>Only calls that match</summary>
    <div className="filter-grid">
      {FILTERS.map(([key, label]) => {
        const values = choices[key].includes(filters[key]) || filters[key] === "" ? choices[key] : [filters[key], ...choices[key]];
        return <label key={key} className="field"><span>{label}</span><select className="select" value={filters[key]} onChange={(event) => change({ ...filters, [key]: event.target.value })}>
          <option value="">Any</option>{values.map((value) => <option key={value} value={value}>{filterLabel(key, value)}</option>)}
        </select></label>;
      })}
    </div>
  </details>;
}

const calls = (count: number): string => `${formatNumber(count)} ${count === 1 ? "call" : "calls"}`;

function Problems({ state, result, args }: { state: ChromeSnapshot; result: Extract<UsageResult, { mode: "summary" }>; args: UsageArgs }) {
  const [open, setOpen] = useState(false);
  const listing = useOperation(state, "usage", { ...args, anomalies: true }, [], open);
  const attempts = result.call_attempts;
  const unsettled = attempts.pending + attempts.unresolved;
  const lines = [
    ...result.anomaly_counts_7d.map((item) => ({ key: `a:${item.anomaly}`, text: `${calls(item.calls)} in the last 7 days ${ANOMALIES[item.anomaly] ?? `had “${item.anomaly}”`}.` })),
    ...(unsettled === 0 ? [] : [{ key: "attempts", text: `${unsettled === 1 ? "1 call hasn’t said how it" : `${calls(unsettled)} haven’t said how they`} ended, so up to ${formatCost(attempts.estimated_cost_at_risk)} may be missing from these costs.` }]),
    ...result.cost_sources.filter((source) => source.unpriced_calls > 0).map((source) => ({ key: `p:${source.cost_source}`, text: source.unpriced_calls === 1 ? "1 call had no price, so it counts as nothing here." : `${calls(source.unpriced_calls)} had no price, so they count as nothing here.` })),
    ...result.cache_health.filter((item) => item.state === "cold" && item.streak > 1).map((item) => ({ key: `c:${item.character}`, text: `${item.character}’s prompt cache has been cold for ${formatNumber(item.streak)} calls in a row.` })),
  ];
  return <SettingsSection title="Worth a look" description="Calls that cost more than they should have, or that these costs may not show.">
    <div className="rows padded diagnosis">
      {lines.length === 0 ? <p>Nothing unusual.</p> : lines.map((line) => <p key={line.key}>{line.text}</p>)}
      {result.rate_limits.map((limit) => <p key={limit.host}>{limit.host} allows {limit.requests_remaining === undefined ? "an unknown number of" : `${formatNumber(limit.requests_remaining)} of ${formatNumber(limit.requests_limit)}`} requests now{limit.resets_at === undefined ? "" : `, until ${formatTime(limit.resets_at)}`}.</p>)}
    </div>
    {result.anomaly_count_7d === 0 ? null : <details className="disclosure usage-anomalies" onToggle={(event) => setOpen(event.currentTarget.open)}><summary>The calls that cost more</summary>
      <Loading error={listing.error} ready={listing.data !== undefined}>
        {listing.data?.mode === "anomalies" ? <Table head={["When", "Character", "Model", "For", "What happened", ["Cache read", "number"], ["Cache write", "number"]]} rows={listing.data.anomalies.map((item) => [formatTime(item.ts), item.character, <span className="mono">{item.model}</span>, callTypeLabel(item.call_type), item.anomaly === null ? "—" : ANOMALIES[item.anomaly] ?? item.anomaly, formatNumber(item.cache_read_tokens), formatNumber(item.cache_write_tokens)])} /> : null}
      </Loading>
    </details>}
  </SettingsSection>;
}

function Totals({ result }: { result: Extract<UsageResult, { mode: "summary" }> }) {
  const sum = (pick: (row: UsageSummaryRow) => number) => result.summary.reduce((total, row) => total + pick(row), 0);
  return <div className="stat-grid usage-totals">
    <div className="stat"><div className="stat-label">Spent</div><div className="stat-value">{formatCost(sum((row) => row.total_cost))}</div></div>
    <div className="stat"><div className="stat-label">Calls</div><div className="stat-value">{formatNumber(sum((row) => row.call_count))}</div></div>
  </div>;
}

export function UsagePage({ state }: { state: ChromeSnapshot }) {
  const values = useDisplay();
  const [period, setPeriod] = useState("");
  const [dimension, setDimension] = useState<UsageDimension>("model");
  const [filters, setFilters] = useState<Record<FilterKey, string>>({ provider: "", model: "", api_key: "", call_type: "", character: "" });
  const args: UsageArgs = {
    ...(period === "" ? {} : { last: period }),
    ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== "")),
  };
  const report = useOperation(state, "usage", args, []);
  const grouped = useOperation(state, "usage", { ...args, group_by: dimension }, []);
  const { busy, run } = useAction();
  const exportAs = (format: "csv" | "tsv") => void run(async () => {
    const result = await workspace.actions.run("usage", { ...args, ...(format === "csv" ? { export_csv: true } : { export_tsv: true }) });
    if (result.mode !== "csv" && result.mode !== "tsv") throw new Error("The daemon didn’t return an export");
    downloadText(`shore-usage.${format}`, result.data, format === "csv" ? "text/csv" : "text/tab-separated-values");
    return undefined;
  });
  const summary = report.data?.mode === "summary" ? report.data : undefined;
  const breakdown = grouped.data?.mode === "summary_by" ? grouped.data : undefined;
  const windowed = summary?.period === "budget";
  const budgetNames = summary?.budgets.map((budget) => budget.name) ?? [];
  const focus = budgetFocus(values.budget);
  return <>
    <p className="settings-description">What the daemon has spent on models, and how close it is to each limit. The costs come from the daemon’s record of every call.</p>
    <Loading error={report.error} ready={summary !== undefined}>{summary === undefined ? null : <Limits result={summary} />}</Loading>
    <SettingsSection title="Spending" actions={<div className="actions-row tight">
      <button type="button" className="button" disabled={busy} onClick={() => exportAs("csv")}>Export CSV</button>
      <button type="button" className="button" disabled={busy} onClick={() => exportAs("tsv")}>Export TSV</button>
    </div>}>
      <div className="usage-controls">
        <select className="select" aria-label="Period" value={period} onChange={(event) => setPeriod(event.target.value)}>
          <option value="">{windowed ? "This budget window" : "Today"}</option>
          {PERIODS.filter(([id]) => windowed || id !== "today").map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        <select className="select" aria-label="Split by" value={dimension} onChange={(event) => setDimension(event.target.value as UsageDimension)}>{DIMENSIONS.map(([id, , choice]) => <option key={id} value={id}>{choice}</option>)}</select>
      </div>
      <Filters state={state} filters={filters} change={setFilters} />
      {summary === undefined ? null : <>
        {summary.period_since === undefined ? null : <p className="settings-description">Since {formatTime(summary.period_since)} ({summary.timezone} time).</p>}
        <Totals result={summary} />
      </>}
      <Loading error={grouped.error} ready={breakdown !== undefined}>
        {breakdown === undefined ? null : <Table head={[DIMENSIONS.find(([key]) => key === breakdown.dimension)?.[1] ?? breakdown.dimension, ...TOTAL_HEAD]} rows={breakdown.summary.map((row) => [groupLabel(breakdown.dimension, row.group), ...totals(row)])} />}
      </Loading>
    </SettingsSection>
    {summary === undefined ? null : <Problems state={state} result={summary} args={args} />}
    <SettingsSection title="In the chat">
      <div className="rows">
        <SettingRow label={VIEW_CONTROLS.usage.label} description="Show a budget chip in the top bar.">
          <select className="select" aria-label={VIEW_CONTROLS.usage.label} value={values.usage} onChange={(event) => display.change("usage", event.target.value)}>
            <option value="off">Never</option><option value="warn">Only near a limit</option><option value="always">Always</option>
          </select>
        </SettingRow>
        <SettingRow label={VIEW_CONTROLS.budget.label} description="Which budget the chip follows, and whether it tracks the cap or the pace.">
          <select className="select" aria-label="Budget" value={focus.name ?? ""} onChange={(event) => { try { display.change("budget", event.target.value === "" ? focus.scope : focus.scope === "auto" ? event.target.value : `${event.target.value}:${focus.scope}`); } catch (error) { toasts.show(String(error), "error"); } }}>
            <option value="">Most used</option>{budgetNames.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
          <select className="select" aria-label="Budget measure" value={focus.scope} onChange={(event) => display.change("budget", focus.name === null ? event.target.value : event.target.value === "auto" ? focus.name : `${focus.name}:${event.target.value}`)}>
            <option value="auto">Whichever is higher</option><option value="cap">Spending cap</option><option value="pace">Pace</option>
          </select>
        </SettingRow>
      </div>
    </SettingsSection>
  </>;
}
