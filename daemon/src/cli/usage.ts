import type { UsageDimension } from "../protocol/operations.ts";
import { charCount, screenOf, type Screen } from "./drawing.ts";
import { decimal, field, isRecord, listed, present, text, whole } from "./fields.ts";
import { shortWhen } from "./providers.ts";
import { connect } from "./session.ts";
import { flag, optional, text as given, type CommandSpec, type Invocation, type OptionSpec } from "./spec.ts";
import { printJson } from "./terminal.ts";
import { count, empty, Meter, money, note, Rows, section, Table, type RowExtra, type Tint } from "./vocab.ts";

const DOT = " · ";
const SPEND_COUNTS = ["call_count", "total_input", "total_output", "total_cache_read", "total_cache_write"] as const;
const DIMENSIONS: readonly UsageDimension[] = ["model", "provider", "call_type", "kind", "api_key", "cost_source", "schedule"];

const BUDGET_ACTIONS: ReadonlyMap<string, string> = new Map([
  ["block", "blocks"],
  ["warn", "warns"],
  ["pause_wakes", "pauses wakes"],
  ["pause_background", "pauses background work"],
]);

const PLAN_ACTIONS: ReadonlyMap<string, string> = new Map([
  ["warn", "only warns"],
  ["pause_wakes", "pauses wakes"],
  ["pause_background", "pauses background work"],
]);

const PLAN_WINDOWS: ReadonlyMap<string, string> = new Map([
  ["five_hour", "5-hour"],
  ["seven_day", "weekly"],
]);

const ACCOUNT_TONES: ReadonlyMap<string, Tint> = new Map([
  ["ok", "good"],
  ["limited", "warn"],
  ["out", "bad"],
]);

export type UsageView = "summary" | "by" | "budgets" | "cache" | "anomalies" | "limits";

function spaced(value: string): string {
  return value.replaceAll("_", " ");
}

function single(screen: Screen, label: string, value: string, extra: RowExtra = {}): string {
  const rows = new Rows();
  rows.add(label, value, extra);
  return rows.drawn(screen);
}

function periodOf(data: unknown): string | undefined {
  const period = field(data, "period");
  if (typeof period !== "string") return undefined;
  if (period !== "budget") return period;
  const since = field(data, "period_since");
  return typeof since === "string" ? `since ${shortWhen(since)}` : undefined;
}

function spendTable(screen: Screen, data: unknown, label: string, labelOf: (row: unknown) => string): string {
  const summary = listed(data, "summary");
  if (summary.length === 0) return empty(screen, "nothing recorded in this period");
  const table = new Table([label, "calls", "in", "out", "cache r", "cache w", "cost"], ["left", "right", "right", "right", "right", "right", "right"]);
  for (const row of summary) table.row([labelOf(row), ...SPEND_COUNTS.map((key) => count(whole(row, key))), money(decimal(row, "total_cost"))]);
  const sum = (read: (row: unknown) => number): number => summary.reduce((all: number, row) => all + read(row), 0);
  table.total(["total", ...SPEND_COUNTS.map((key) => count(sum((row) => whole(row, key)))), money(sum((row) => decimal(row, "total_cost")))]);
  return table.drawn(screen);
}

function cacheRows(rows: Rows, data: unknown): void {
  const health = listed(data, "cache_health");
  if (health.length > 0) {
    const cold = health.some((row) => text(row, "state") === "cold");
    rows.add("cache", health.map((row) => `${text(row, "character")} ${text(row, "state")}`).join(DOT), { tone: cold ? "warn" : "good" });
  }
  const anomalies = whole(data, "anomaly_count_7d");
  if (anomalies > 0) rows.add("anomalies", `${String(anomalies)} in the last 7d`, { tone: "warn" });
}

function quota(rows: Rows, row: unknown, label: string, remaining: string, limit: string): void {
  const left = whole(row, remaining);
  const total = whole(row, limit);
  if (total === 0) return;
  rows.add(label, `${count(left)} left of ${count(total)}`, { tone: new Meter(total - left, total).tone });
}

function nanoGpt(screen: Screen, subscription: unknown): string {
  const state = text(subscription, "state");
  const weekly = field(subscription, "weeklyInputTokens");
  const reset = text(weekly, "resetAt");
  const rows = new Rows();
  quota(rows, weekly, "weekly input", "remaining", "limit");
  const tone = state === "active" ? "good" : state === "grace" ? "warn" : "muted";
  return single(screen, "NanoGPT subscription", reset === "" ? state : `${state}${DOT}resets ${shortWhen(reset)}`, { tone }) + rows.drawn(screen);
}

type PlanRow = readonly [label: string, window: unknown];

function planOf(data: unknown, key: "claude_plan_limits" | "agy_plan_limits"): unknown {
  const plan = present(data, key);
  return isRecord(plan) ? plan : undefined;
}

function planWindow(window: string): string {
  return PLAN_WINDOWS.get(window) ?? window;
}

function wholePercent(fraction: number): string {
  return String(Math.round(fraction * 100));
}

function windowRows(windows: readonly unknown[], prefix = ""): PlanRow[] {
  return windows.map((window) => [`${prefix}${planWindow(text(window, "window"))}`, window]);
}

function planWindowMeters(screen: Screen, rows: readonly PlanRow[]): string {
  const width = Math.max(...rows.map(([label]) => charCount(label)));
  return rows.map(([label, window]) => {
    const reset = text(window, "resets_at");
    return new Meter(decimal(window, "percent_used"), 1).row(screen, label, width, reset === "" ? "" : `resets ${shortWhen(reset)}`);
  }).join("");
}

function accountStanding(account: unknown): string {
  const detail = text(account, "detail");
  const state = text(account, "state");
  if (state === "ok") return "has room";
  return state === "limited" ? `at a limit: ${detail}` : detail;
}

function claudeAccounts(screen: Screen, accounts: readonly unknown[]): string {
  return accounts.map((account) => {
    const name = text(account, "name");
    const who = [text(account, "email"), text(account, "subscription_type")].filter((part) => part !== "" && part !== name).join(DOT);
    const login = text(account, "login_command");
    const tone = ACCOUNT_TONES.get(text(account, "state")) ?? "muted";
    return single(screen, name, accountStanding(account), { mark: field(account, "in_use") === true ? "active" : "none", note: who, tone })
      + planWindowMeters(screen, windowRows(listed(account, "windows")))
      + (login === "" ? "" : note(screen, `sign in with: ${login}`));
  }).join("");
}

function planLimitNotes(screen: Screen, rows: readonly PlanRow[], plan: string): string {
  return rows.filter(([, window]) => field(window, "over_limit") === true).map(([label, window]) => {
    const action = text(window, "action");
    const does = action === "block" ? `blocks ${plan} calls` : PLAN_ACTIONS.get(action) ?? spaced(action);
    return note(screen, `${label} is past its ${wholePercent(decimal(window, "limit_at"))}% limit and ${does}`);
  }).join("");
}

function claudePlan(screen: Screen, plan: unknown): string {
  const accounts = listed(plan, "accounts");
  const rows = windowRows(listed(plan, "windows"));
  if (accounts.length > 0) return single(screen, "Claude accounts", `using ${text(plan, "account")}`) + claudeAccounts(screen, accounts) + planLimitNotes(screen, rows, "Claude");
  const subscription = text(plan, "subscription_type");
  return single(screen, "Claude plan", subscription === "" ? "subscription" : subscription) + planWindowMeters(screen, rows) + planLimitNotes(screen, rows, "Claude");
}

function agyPlan(screen: Screen, plan: unknown): string {
  const rows = listed(plan, "groups").flatMap((group) => windowRows(listed(group, "windows"), `${text(group, "name")} `));
  return single(screen, "agy plan", `checked ${shortWhen(text(plan, "updated_at"))}`) + planWindowMeters(screen, rows) + planLimitNotes(screen, rows, "agy");
}

function plans(screen: Screen, data: unknown): string[] {
  const claude = planOf(data, "claude_plan_limits");
  const agy = planOf(data, "agy_plan_limits");
  return [...(claude === undefined ? [] : [claudePlan(screen, claude)]), ...(agy === undefined ? [] : [agyPlan(screen, agy)])];
}

function meterRow(screen: Screen, label: string, width: number, current: number, limit: number): string {
  return new Meter(current, limit).row(screen, label, width, `${money(current)} / ${money(limit)}`);
}

function budgetMeters(screen: Screen, budget: unknown): string {
  const period = text(budget, "period");
  const pace = field(budget, "pace");
  const pacePeriod = text(pace, "period");
  const width = Math.max(charCount(period), charCount(pacePeriod));
  const meters = meterRow(screen, period, width, decimal(budget, "current_cost"), decimal(budget, "cost_limit"));
  return pace === undefined ? meters : meters + meterRow(screen, pacePeriod, width, decimal(pace, "current_cost"), decimal(pace, "allowance"));
}

function budgetAction(budget: unknown): string {
  const effective = text(budget, "effective_action");
  const action = effective === "" ? text(budget, "action") : effective;
  return `${BUDGET_ACTIONS.get(action) ?? spaced(action)} at limit`;
}

export function summaryView(screen: Screen, data: unknown): string {
  let drawn = section(screen, "usage", periodOf(data)) + spendTable(screen, data, "model", (row) => `${text(row, "provider")}:${text(row, "model")}`);
  const budgets = listed(data, "budgets");
  if (budgets.length > 0) drawn += `\n${budgets.map((budget) => budgetMeters(screen, budget)).join("")}`;
  const subscription = present(data, "nanogpt_subscription");
  if (isRecord(subscription) && text(subscription, "state") !== "inactive") drawn += `\n${nanoGpt(screen, subscription)}`;
  for (const plan of plans(screen, data)) drawn += `\n${plan}`;
  const headline = new Rows();
  cacheRows(headline, data);
  return headline.empty ? drawn : `${drawn}\n${headline.drawn(screen)}`;
}

export function breakdownView(screen: Screen, data: unknown): string {
  const dimension = spaced(text(data, "dimension"));
  return section(screen, `usage by ${dimension}`, periodOf(data)) + spendTable(screen, data, dimension, (row) => text(row, "group"));
}

export function budgetsView(screen: Screen, data: unknown): string {
  const drawnPlans = plans(screen, data);
  let drawn = section(screen, "budgets", periodOf(data)) + drawnPlans.map((plan) => `${plan}\n`).join("");
  const budgets = listed(data, "budgets");
  if (budgets.length === 0) return drawnPlans.length === 0 ? drawn + empty(screen, "no budgets configured") : drawn;
  return drawn + budgets.map((budget) => {
    const reset = text(budget, "reset_at");
    const pace = field(budget, "pace");
    const meters = single(screen, text(budget, "name"), reset === "" ? budgetAction(budget) : `${budgetAction(budget)}${DOT}resets ${shortWhen(reset)}`) + budgetMeters(screen, budget);
    return pace === undefined ? meters : meters + note(screen, `allowance ${money(decimal(pace, "base_allowance"))} + ${money(decimal(pace, "rollover"))} rollover - ${money(Math.abs(decimal(pace, "debt_adjustment")))} debt`);
  }).join("\n");
}

export function cacheView(screen: Screen, data: unknown): string {
  let drawn = section(screen, "cache", periodOf(data));
  const coverage = listed(data, "cache_coverage");
  if (coverage.length === 0) drawn += empty(screen, "no calls in this period");
  else {
    const table = new Table(["served", "why", "calls", "read", "write"], ["left", "left", "right", "right", "right"]);
    for (const row of coverage) table.row([text(row, "state"), spaced(text(row, "reason")), count(whole(row, "calls")), count(whole(row, "cache_read_tokens")), count(whole(row, "cache_write_tokens"))]);
    drawn += table.drawn(screen);
  }
  const health = listed(data, "cache_health");
  if (health.length > 0) {
    const rows = new Rows();
    for (const row of health) {
      const state = text(row, "state");
      const streak = whole(row, "streak");
      rows.add(text(row, "character"), streak > 0 ? `${state}${DOT}${String(streak)} in a row` : state, { tone: state === "cold" ? "warn" : "good" });
    }
    drawn += `\n${note(screen, "keepalive, per character")}${rows.drawn(screen)}`;
  }
  const anomalies = whole(data, "anomaly_count_7d");
  return anomalies > 0 ? `${drawn}\n${note(screen, `${String(anomalies)} anomalies in the last 7d`)}` : drawn;
}

export function anomaliesView(screen: Screen, data: unknown): string {
  const heading = section(screen, "cache anomalies", periodOf(data));
  const anomalies = listed(data, "anomalies");
  if (anomalies.length === 0) return heading + empty(screen, "no anomalies in this period");
  const table = new Table(["when", "character", "model", "anomaly", "read", "write"], ["left", "left", "left", "left", "right", "right"]);
  for (const row of anomalies) table.row([shortWhen(text(row, "ts")), text(row, "character"), text(row, "model"), spaced(text(row, "anomaly")), count(whole(row, "cache_read_tokens")), count(whole(row, "cache_write_tokens"))]);
  return heading + table.drawn(screen);
}

export function limitsView(screen: Screen, data: unknown): string {
  const heading = section(screen, "provider limits");
  const limits = listed(data, "rate_limits");
  if (limits.length === 0) return heading + empty(screen, "no provider has reported a rate limit yet");
  return heading + limits.map((row) => {
    const rows = new Rows();
    quota(rows, row, "requests", "requests_remaining", "requests_limit");
    quota(rows, row, "input", "input_tokens_remaining", "input_tokens_limit");
    quota(rows, row, "output", "output_tokens_remaining", "output_tokens_limit");
    return `${single(screen, text(row, "host"), `resets ${shortWhen(text(row, "resets_at"))}`)}${rows.drawn(screen)}`;
  }).join("\n");
}

const VIEWS: Readonly<Record<UsageView, (screen: Screen, data: unknown) => string>> = {
  summary: summaryView,
  by: breakdownView,
  budgets: budgetsView,
  cache: cacheView,
  anomalies: anomaliesView,
  limits: limitsView,
};

export function usageText(screen: Screen, data: unknown, view: UsageView): string {
  const mode = text(data, "mode");
  if (mode === "csv" || mode === "tsv") return text(data, "data");
  return VIEWS[view](screen, data);
}

function kebab(value: string): string {
  return value.replaceAll("_", "-");
}

function showUsage(view: UsageView, choose: (invocation: Invocation) => { readonly groupBy?: UsageDimension; readonly tsv?: boolean } = () => ({})): (invocation: Invocation) => Promise<void> {
  return async (invocation) => {
    const { terminal } = invocation;
    const { connection } = await connect(invocation);
    const { groupBy, tsv } = choose(invocation);
    const data = await connection.operation("usage", {
      last: given(invocation, "last") ?? null,
      character: invocation.leading.character ?? null,
      provider: given(invocation, "provider") ?? null,
      api_key: given(invocation, "api-key") ?? null,
      model: given(invocation, "model") ?? null,
      call_type: given(invocation, "call-type") ?? null,
      group_by: groupBy ?? null,
      budget: view === "budgets",
      anomalies: view === "anomalies",
      export_csv: tsv === false,
      export_tsv: tsv === true,
    }, terminal);
    if (flag(invocation, "json")) printJson(terminal, data);
    else terminal.out(usageText(screenOf(terminal), data, view));
  };
}

const FILTERS: readonly OptionSpec[] = [
  { long: "last", value: "PERIOD", suggests: ["today", "week", "month", "all"], help: "Period to count: today, week, month, all, or a span back such as 4h, 7d, 2w or 1M; defaults to the budget window if a budget is set, otherwise today" },
  { long: "provider", value: "PROVIDER", completes: "usage-providers", help: "Only this provider" },
  { long: "api-key", value: "NAME", completes: "usage-api-keys", help: "Only calls made with this key; \"unknown\" matches calls from before keys were recorded" },
  { long: "model", value: "MODEL", completes: "usage-models", help: "Only this model" },
  { long: "call-type", value: "CALL_TYPE", completes: "call-types", help: "Only calls made for this, such as message, wake or compaction" },
];
const JSON_OPTION: OptionSpec = { long: "json", help: "Output raw JSON" };
const FILTERED: readonly OptionSpec[] = [...FILTERS, JSON_OPTION];

export const USAGE: CommandSpec = {
  name: "usage",
  about: "Show token usage and costs",
  examples: ["shore usage", "shore usage by model --last 7d", "shore usage cache --provider anthropic"],
  options: FILTERED,
  run: showUsage("summary"),
  commands: [
    {
      name: "by",
      about: "Split usage by model, provider, key, or what the calls were for",
      args: [{ name: "DIMENSION", help: "What to split by; call-type is what each call was for", choices: DIMENSIONS.map(kebab) }],
      options: FILTERED,
      run: showUsage("by", (invocation) => optional("groupBy", DIMENSIONS.find((dimension) => kebab(dimension) === given(invocation, "dimension")))),
    },
    { name: "budgets", about: "Show budgets: how much is spent, what they cover, and when they reset", options: [JSON_OPTION], run: showUsage("budgets") },
    { name: "cache", about: "Show how much of each call the prompt cache served", options: FILTERED, run: showUsage("cache") },
    { name: "anomalies", about: "List the calls the cache unexpectedly missed", options: FILTERED, run: showUsage("anomalies") },
    { name: "limits", about: "Show providers' rate limits, as of their last response", options: [JSON_OPTION], run: showUsage("limits") },
    {
      name: "export",
      about: "Print the recorded calls as CSV",
      options: [...FILTERS, { long: "tsv", help: "Separate with tabs instead of commas" }],
      run: showUsage("summary", (invocation) => ({ tsv: flag(invocation, "tsv") })),
    },
  ],
};
