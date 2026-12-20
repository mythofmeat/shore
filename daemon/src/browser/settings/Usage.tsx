import { useState, type ReactNode } from "react";
import type { ClaudeAccountReport, ClaudePlanLimitsReport, UsageArgs, UsageBudget, UsageDimension, UsageResult, UsageSummaryRow } from "../../protocol/operations.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { budgetFocus, VIEW_CONTROLS } from "../preferences.ts";
import { agyPlanLimits, claudePlanLimits, planLimitName, type NamedPlanLimit } from "../budget_display.ts";
import { toasts } from "../ui/toast.tsx";
import { display, useDisplay, workspace } from "../app/state.ts";
import { SettingRow, SettingsSection } from "./layout.tsx";
import { downloadText, formatCost, formatNumber, formatTime, Loading, useAction, useOperation } from "./shared.tsx";
import { callTypeLabel, costSourceLabel } from "./format.ts";

const PERIODS = [["today", "Today"], ["week", "This week"], ["month", "This month"], ["7d", "Last 7 days"], ["30d", "Last 30 days"], ["all", "All time"]] as const;
const DIMENSIONS: readonly [UsageDimension, string, string][] = [
  ["model", "Model", "By model"], ["provider", "Provider", "By provider"], ["call_type", "Type", "By call type"], ["kind", "Kind", "By call kind"],
  ["api_key", "API key", "By API key"], ["cost_source", "Pricing source", "By pricing source"],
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

const PLAN_ACTIONS = { warn: "warns only", block: "blocks", pause_background: "pauses background work", pause_wakes: "pauses wakes" } as const;

function PlanLimitBar({ name, limit, plan }: NamedPlanLimit & { plan: string }) {
  const used = limit.percent_used * 100;
  const percent = Math.min(100, Math.max(0, used));
  const action = limit.action === "block" ? `blocks ${plan} calls` : PLAN_ACTIONS[limit.action];
  const past = limit.over_limit ? ` · exceeded ${String(Math.round(limit.limit_at * 100))}% threshold (${action})` : "";
  return <div className="budget">
    <div className="budget-head"><span className="setting-label">{name}</span><span className="mono">{Math.round(used)}% used</span></div>
    <div className={`budget-track ${limit.status}`} role="progressbar" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}><span style={{ width: `${String(percent)}%` }} /></div>
    <div className="setting-description">{limit.resets_at === null ? "no reset reported" : `resets ${formatTime(limit.resets_at)}`}{past}</div>
  </div>;
}

const ACCOUNT_STATES = { ok: "available", limited: "at limit", out: "unavailable", unknown: "unchecked" } as const;

function ClaudeAccount({ account }: { account: ClaudeAccountReport }) {
  const who = [account.email, account.subscription_type].filter((part) => part !== null && part !== account.name).join(" · ");
  return <div className="budget">
    <div className="budget-head"><span className="setting-label">{account.name}{account.in_use ? " (in use)" : ""}</span><span className="mono">{who}</span></div>
    {account.windows.map((window) => {
      const percent = Math.min(100, Math.max(0, window.percent_used * 100));
      const name = planLimitName("Claude", window.window);
      return <div key={window.window} className={`budget-track ${account.state === "limited" ? "over_limit" : "ok"}`} role="progressbar" aria-label={`${account.name} ${name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)} title={`${name}: ${String(Math.round(percent))}%${window.resets_at === null ? "" : `, resets ${formatTime(window.resets_at)}`}`}><span style={{ width: `${String(percent)}%` }} /></div>;
    })}
    <div className="setting-description">{ACCOUNT_STATES[account.state]}: {account.detail}</div>
    {account.login_command === undefined ? null : <div className="setting-description">Sign in with <code>{account.login_command}</code></div>}
  </div>;
}

function PlanLimits({ report }: { report: ClaudePlanLimitsReport }) {
  return <div className="budgets">
    {claudePlanLimits(report).map((limit) => <PlanLimitBar key={limit.name} {...limit} plan="Claude" />)}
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
  const agy = result.agy_plan_limits;
  return <SettingsSection title="Limits" description="Current usage against configured limits. Each limit uses its own rolling window regardless of the period selected below.">
    {result.budgets.length === 0 && plan === null && agy === null ? <p className="settings-empty">No spending limits configured. Add a <code>[[budgets]]</code> section in configuration to cap spending.</p> : null}
    {plan === null ? null : <PlanLimits report={plan} />}
    {agy === null ? null : <div className="budgets">
      {agyPlanLimits(agy).map((limit) => <PlanLimitBar key={limit.name} {...limit} plan="agy" />)}
      {agy.account === undefined ? null : <p className="setting-description">agy login in use: {agy.account}</p>}
    </div>}
    {result.budgets.length === 0 ? null : <div className="budgets">{result.budgets.map((budget) => <BudgetBar key={budget.name} budget={budget} />)}</div>}
  </SettingsSection>;
}

const ANOMALIES: Readonly<Record<string, string>> = {
  unexpected_write: "rewrote the prompt cache instead of reading it",
  keepalive_miss: "cache expired during keepalive",
  cold_keepalive: "keepalive ran on a cold cache",
  keepalive_rewrote: "keepalive rewrote most of the cache",
  keepalive_double_miss: "keepalive missed the cache twice consecutively",
};

const FILTERS = [["provider", "Provider"], ["model", "Model"], ["api_key", "API key"], ["call_type", "Type"], ["character", "Character"]] as const;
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
  return <details className="disclosure usage-filters" onToggle={(event) => setOpen(event.currentTarget.open)}><summary>Filters</summary>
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
    ...result.anomaly_counts_7d.map((item) => ({ key: `a:${item.anomaly}`, text: `${calls(item.calls)} in the last 7 days: ${ANOMALIES[item.anomaly] ?? item.anomaly}.` })),
    ...(unsettled === 0 ? [] : [{ key: "attempts", text: `${unsettled === 1 ? "1 unresolved call" : `${calls(unsettled)} unresolved`} (up to ${formatCost(attempts.estimated_cost_at_risk)} may be missing from totals).` }]),
    ...result.cost_sources.filter((source) => source.unpriced_calls > 0).map((source) => ({ key: `p:${source.cost_source}`, text: source.unpriced_calls === 1 ? "1 unpriced call (counted as $0)." : `${calls(source.unpriced_calls)} unpriced (counted as $0).` })),
    ...result.cache_health.filter((item) => item.state === "cold" && item.streak > 1).map((item) => ({ key: `c:${item.character}`, text: `${item.character}’s prompt cache has been cold for ${formatNumber(item.streak)} consecutive calls.` })),
  ];
  return <SettingsSection title="Anomalies & warnings" description="Unexpected cache misses, unresolved calls, and unpriced usage.">
    <div className="rows padded diagnosis">
      {lines.length === 0 ? <p>No anomalies detected.</p> : lines.map((line) => <p key={line.key}>{line.text}</p>)}
      {result.rate_limits.map((limit) => <p key={limit.host}>{limit.host}: {limit.requests_remaining === undefined ? "unknown" : `${formatNumber(limit.requests_remaining)} / ${formatNumber(limit.requests_limit)}`} requests remaining{limit.resets_at === undefined ? "" : ` (resets ${formatTime(limit.resets_at)})`}.</p>)}
    </div>
    {result.anomaly_count_7d === 0 ? null : <details className="disclosure usage-anomalies" onToggle={(event) => setOpen(event.currentTarget.open)}><summary>Anomalous calls</summary>
      <Loading error={listing.error} ready={listing.data !== undefined}>
        {listing.data?.mode === "anomalies" ? <Table head={["Time", "Character", "Model", "Type", "Anomaly", ["Cache read", "number"], ["Cache write", "number"]]} rows={listing.data.anomalies.map((item) => [formatTime(item.ts), item.character, <span className="mono">{item.model}</span>, callTypeLabel(item.call_type), item.anomaly === null ? "—" : ANOMALIES[item.anomaly] ?? item.anomaly, formatNumber(item.cache_read_tokens), formatNumber(item.cache_write_tokens)])} /> : null}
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
    <p className="settings-description">Model spending and limit status recorded by the daemon.</p>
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
        <select className="select" aria-label="Group by" value={dimension} onChange={(event) => setDimension(event.target.value as UsageDimension)}>{DIMENSIONS.map(([id, , choice]) => <option key={id} value={id}>{choice}</option>)}</select>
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
    <SettingsSection title="Chat header">
      <div className="rows">
        <SettingRow label={VIEW_CONTROLS.usage.label} description="Show a budget chip in the top bar.">
          <select className="select" aria-label={VIEW_CONTROLS.usage.label} value={values.usage} onChange={(event) => display.change("usage", event.target.value)}>
            <option value="off">Never</option><option value="warn">Only near a limit</option><option value="always">Always</option>
          </select>
        </SettingRow>
        <SettingRow label={VIEW_CONTROLS.budget.label} description="Which budget the chip tracks and whether it follows the cap or pace.">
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
