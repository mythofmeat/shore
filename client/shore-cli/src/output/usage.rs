use std::io::Write;

use serde_json::Value;

use super::vocab::{
    Align, Mark, Meter, Rows, Table, Tone, blank, count, empty, money, note, section,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum View {
    Summary,
    By,
    Budgets,
    Cache,
    Anomalies,
    Limits,
}

impl View {
    fn title(self) -> &'static str {
        match self {
            Self::Summary => "usage",
            Self::By => "usage by",
            Self::Budgets => "budgets",
            Self::Cache => "cache",
            Self::Anomalies => "cache anomalies",
            Self::Limits => "provider limits",
        }
    }
}

fn dimension_of(data: &Value) -> String {
    text(data, "dimension").replace('_', " ")
}

fn text<'value>(row: &'value Value, key: &str) -> &'value str {
    row.get(key).and_then(Value::as_str).unwrap_or("")
}

fn number(row: &Value, key: &str) -> u64 {
    row.get(key).and_then(Value::as_u64).unwrap_or(0)
}

fn decimal(row: &Value, key: &str) -> f64 {
    row.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn rows_of<'data>(data: &'data Value, key: &str) -> &'data [Value] {
    data.get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn period_of(data: &Value) -> Option<String> {
    let period = data.get("period").and_then(Value::as_str)?;
    if period != "budget" {
        return Some(period.to_owned());
    }
    let since = data.get("period_since").and_then(Value::as_str)?;
    Some(format!("since {}", short_when(since)))
}

fn spend_label(row: &Value, view: View) -> String {
    match view {
        View::By => text(row, "group").to_owned(),
        View::Summary | View::Budgets | View::Cache | View::Anomalies | View::Limits => {
            format!("{} {}", text(row, "provider"), text(row, "model"))
        }
    }
}

#[expect(
    clippy::float_arithmetic,
    reason = "the total is the sum of the per-row costs the ledger reported"
)]
fn write_spend_table<W: Write>(out: &mut W, data: &Value, view: View, label: &str) {
    let summary = rows_of(data, "summary");
    if summary.is_empty() {
        empty(out, "nothing recorded in this period");
        return;
    }
    let mut table = Table::new(
        &[label, "calls", "in", "out", "cache r", "cache w", "cost"],
        &[
            Align::Left,
            Align::Right,
            Align::Right,
            Align::Right,
            Align::Right,
            Align::Right,
            Align::Right,
        ],
    );
    let mut total = 0.0_f64;
    let mut calls = 0_u64;
    let mut input = 0_u64;
    let mut output = 0_u64;
    let mut cache_read = 0_u64;
    let mut cache_write = 0_u64;
    for row in summary {
        let cost = decimal(row, "total_cost");
        let row_calls = number(row, "call_count");
        let row_input = number(row, "total_input");
        let row_output = number(row, "total_output");
        let row_cache_read = number(row, "total_cache_read");
        let row_cache_write = number(row, "total_cache_write");
        total += cost;
        calls = calls.saturating_add(row_calls);
        input = input.saturating_add(row_input);
        output = output.saturating_add(row_output);
        cache_read = cache_read.saturating_add(row_cache_read);
        cache_write = cache_write.saturating_add(row_cache_write);
        table.row(&[
            spend_label(row, view),
            count(row_calls),
            count(row_input),
            count(row_output),
            count(row_cache_read),
            count(row_cache_write),
            money(cost),
        ]);
    }
    table.total(&[
        "total".to_owned(),
        count(calls),
        count(input),
        count(output),
        count(cache_read),
        count(cache_write),
        money(total),
    ]);
    table.write(out);
}

fn add_cache_rows(rows: &mut Rows, data: &Value) {
    let health = rows_of(data, "cache_health");
    if !health.is_empty() {
        let states: Vec<String> = health
            .iter()
            .map(|row| format!("{} {}", text(row, "character"), text(row, "state")))
            .collect();
        let cold = health.iter().any(|row| text(row, "state") == "cold");
        let tone = if cold { Tone::Warn } else { Tone::Good };
        rows.add_toned("cache", &states.join(" \u{00b7} "), tone);
    }
    let anomalies = number(data, "anomaly_count_7d");
    if anomalies > 0 {
        rows.add_toned(
            "anomalies",
            &format!("{anomalies} in the last 7d"),
            Tone::Warn,
        );
    }
}

pub(crate) fn write_summary<W: Write>(out: &mut W, data: &Value) {
    section(out, View::Summary.title(), period_of(data).as_deref());
    write_spend_table(out, data, View::Summary, "model");
    let budgets = rows_of(data, "budgets");
    if !budgets.is_empty() {
        blank(out);
        for budget in budgets {
            write_budget_meters(out, budget);
        }
    }

    if let Some(subscription) = data
        .get("nanogpt_subscription")
        .filter(|value| value.is_object() && text(value, "state") != "inactive")
    {
        blank(out);
        write_nanogpt_subscription(out, subscription);
    }

    if let Some(plan) = claude_plan_of(data) {
        blank(out);
        write_claude_plan(out, plan);
    }

    let mut headline = Rows::new();
    add_cache_rows(&mut headline, data);
    if !headline.is_empty() {
        blank(out);
        headline.write(out);
    }
}

fn write_nanogpt_subscription<W: Write>(out: &mut W, subscription: &Value) {
    let state = text(subscription, "state");
    let tone = match state {
        "active" => Tone::Good,
        "grace" => Tone::Warn,
        _ => Tone::Muted,
    };
    let weekly = subscription.get("weeklyInputTokens");
    let reset = weekly.map_or("", |value| text(value, "resetAt"));
    let value = if reset.is_empty() {
        state.to_owned()
    } else {
        format!("{state} · resets {}", short_when(reset))
    };
    let mut header = Rows::new();
    header.add_toned("NanoGPT subscription", &value, tone);
    header.write(out);
    if let Some(row) = weekly {
        let mut rows = Rows::new();
        quota(&mut rows, row, "weekly input", "remaining", "limit");
        rows.write(out);
    }
}

fn claude_plan_of(data: &Value) -> Option<&Value> {
    data.get("claude_plan_limits")
        .filter(|value| value.is_object())
}

fn plan_window_label(window: &str) -> &str {
    match window {
        "five_hour" => "5-hour",
        "seven_day" => "weekly",
        other => other,
    }
}

#[expect(
    clippy::float_arithmetic,
    reason = "a plan limit is a fraction shown as a whole percentage"
)]
fn whole_percent(fraction: f64) -> f64 {
    (fraction * 100.0).round()
}

fn plan_window_meters<W: Write>(out: &mut W, windows: &[Value]) {
    let width = windows
        .iter()
        .map(|window| plan_window_label(text(window, "window")).chars().count())
        .max()
        .unwrap_or(0);
    for window in windows {
        let label = plan_window_label(text(window, "window"));
        let reset = text(window, "resets_at");
        let detail = if reset.is_empty() {
            String::new()
        } else {
            format!("resets {}", short_when(reset))
        };
        Meter::new(decimal(window, "percent_used"), 1.0).write_row(out, label, width, &detail);
    }
}

pub(crate) fn write_login_windows<W: Write>(out: &mut W, windows: &[Value]) {
    let width = windows
        .iter()
        .map(|window| text(window, "label").chars().count())
        .max()
        .unwrap_or(0);
    for window in windows {
        let mut detail = Vec::new();
        let reset = text(window, "resets_at");
        if !reset.is_empty() {
            detail.push(format!("resets {}", short_when(reset)));
        }
        let own = window
            .get("limit_set")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let at_limit = window
            .get("at_limit")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        match (own, at_limit) {
            (true, reached) => detail.push(format!(
                "limit {}%{}",
                whole_percent(decimal(window, "limit")),
                if reached { ", reached" } else { "" }
            )),
            (false, true) => detail.push("moves on when another login has room".to_owned()),
            (false, false) => {}
        }
        Meter::new(decimal(window, "percent_used"), 1.0).write_row(
            out,
            text(window, "label"),
            width,
            &detail.join(" \u{00b7} "),
        );
    }
}

fn account_tone(state: &str) -> Tone {
    match state {
        "ok" => Tone::Good,
        "limited" => Tone::Warn,
        "out" => Tone::Bad,
        _ => Tone::Muted,
    }
}

fn account_standing(account: &Value) -> String {
    let detail = text(account, "detail");
    match text(account, "state") {
        "ok" => "has room".to_owned(),
        "limited" => format!("at a limit: {detail}"),
        _ => detail.to_owned(),
    }
}

fn write_claude_accounts<W: Write>(out: &mut W, accounts: &[Value]) {
    for account in accounts {
        let in_use = account
            .get("in_use")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let name = text(account, "name");
        let who = [text(account, "email"), text(account, "subscription_type")]
            .into_iter()
            .filter(|part| !part.is_empty() && *part != name)
            .collect::<Vec<_>>()
            .join(" \u{00b7} ");
        let mut header = Rows::new();
        header.add_marked_noted(
            if in_use { Mark::Active } else { Mark::None },
            name,
            &account_standing(account),
            &who,
            account_tone(text(account, "state")),
        );
        header.write(out);
        plan_window_meters(out, rows_of(account, "windows"));
        let login = text(account, "login_command");
        if !login.is_empty() {
            note(out, &format!("sign in with: {login}"));
        }
    }
}

fn write_claude_plan<W: Write>(out: &mut W, plan: &Value) {
    let accounts = rows_of(plan, "accounts");
    if !accounts.is_empty() {
        let mut header = Rows::new();
        header.add(
            "Claude accounts",
            &format!("using {}", text(plan, "account")),
        );
        header.write(out);
        write_claude_accounts(out, accounts);
        write_plan_limit_notes(out, rows_of(plan, "windows"));
        return;
    }
    let subscription = text(plan, "subscription_type");
    let mut header = Rows::new();
    header.add(
        "Claude plan",
        if subscription.is_empty() {
            "subscription"
        } else {
            subscription
        },
    );
    header.write(out);

    let windows = rows_of(plan, "windows");
    plan_window_meters(out, windows);
    write_plan_limit_notes(out, windows);
}

fn write_plan_limit_notes<W: Write>(out: &mut W, windows: &[Value]) {
    for window in windows.iter().filter(|window| {
        window
            .get("over_limit")
            .and_then(Value::as_bool)
            .unwrap_or(false)
    }) {
        note(
            out,
            &format!(
                "{} is past its {}% limit and {}",
                plan_window_label(text(window, "window")),
                whole_percent(decimal(window, "limit_at")),
                plan_action_phrase(text(window, "action"))
            ),
        );
    }
}

fn plan_action_phrase(action: &str) -> String {
    match action {
        "block" => "blocks Claude calls".to_owned(),
        "warn" => "only warns".to_owned(),
        "pause_wakes" => "pauses wakes".to_owned(),
        "pause_background" => "pauses background work".to_owned(),
        other => other.replace('_', " "),
    }
}

pub(crate) fn write_breakdown<W: Write>(out: &mut W, data: &Value) {
    section(
        out,
        &format!("usage by {}", dimension_of(data)),
        period_of(data).as_deref(),
    );
    write_spend_table(out, data, View::By, &dimension_of(data));
}

fn acting_now(scope: &Value) -> &str {
    let effective = text(scope, "effective_action");
    if effective.is_empty() {
        text(scope, "action")
    } else {
        effective
    }
}

fn action_phrase(action: &str) -> String {
    match action {
        "block" => "blocks at limit".to_owned(),
        "warn" => "warns at limit".to_owned(),
        "pause_wakes" => "pauses wakes at limit".to_owned(),
        "pause_background" => "pauses background work at limit".to_owned(),
        other => format!("{} at limit", other.replace('_', " ")),
    }
}

fn write_meter_row<W: Write>(
    out: &mut W,
    label: &str,
    width: usize,
    meter: Meter,
    current: f64,
    limit: f64,
) {
    meter.write_row(
        out,
        label,
        width,
        &format!("{} / {}", money(current), money(limit)),
    );
}

fn write_budget_meters<W: Write>(out: &mut W, budget: &Value) {
    let period = text(budget, "period");
    let pace_period = budget.get("pace").map_or("", |pace| text(pace, "period"));
    let width = period.chars().count().max(pace_period.chars().count());

    let current = decimal(budget, "current_cost");
    let limit = decimal(budget, "cost_limit");
    write_meter_row(
        out,
        period,
        width,
        Meter::new(current, limit),
        current,
        limit,
    );

    if let Some(pace) = budget.get("pace") {
        let spent = decimal(pace, "current_cost");
        let allowance = decimal(pace, "allowance");
        write_meter_row(
            out,
            pace_period,
            width,
            Meter::new(spent, allowance),
            spent,
            allowance,
        );
    }
}

pub(crate) fn write_budgets<W: Write>(out: &mut W, data: &Value) {
    let budgets = rows_of(data, "budgets");
    section(out, View::Budgets.title(), period_of(data).as_deref());
    let plan = claude_plan_of(data);
    if let Some(claude) = plan {
        write_claude_plan(out, claude);
        blank(out);
    }
    if budgets.is_empty() {
        if plan.is_none() {
            empty(out, "no budgets configured");
        }
        return;
    }
    for budget in budgets {
        let reset = text(budget, "reset_at");
        let summary = if reset.is_empty() {
            action_phrase(acting_now(budget))
        } else {
            format!(
                "{} \u{00b7} resets {}",
                action_phrase(acting_now(budget)),
                short_when(reset)
            )
        };
        let mut header = Rows::new();
        header.add(text(budget, "name"), &summary);
        header.write(out);

        write_budget_meters(out, budget);

        if let Some(pace) = budget.get("pace") {
            let base = decimal(pace, "base_allowance");
            let rollover = decimal(pace, "rollover");
            let debt = decimal(pace, "debt_adjustment");
            note(
                out,
                &format!(
                    "allowance {} + {} rollover - {} debt",
                    money(base),
                    money(rollover),
                    money(debt.abs())
                ),
            );
        }
        blank(out);
    }
}

pub(crate) fn write_cache<W: Write>(out: &mut W, data: &Value) {
    section(out, View::Cache.title(), period_of(data).as_deref());

    let coverage = rows_of(data, "cache_coverage");
    if coverage.is_empty() {
        empty(out, "no calls in this period");
    } else {
        let mut table = Table::new(
            &["served", "why", "calls", "read", "write"],
            &[
                Align::Left,
                Align::Left,
                Align::Right,
                Align::Right,
                Align::Right,
            ],
        );
        for row in coverage {
            table.row(&[
                text(row, "state").to_owned(),
                text(row, "reason").replace('_', " "),
                count(number(row, "calls")),
                count(number(row, "cache_read_tokens")),
                count(number(row, "cache_write_tokens")),
            ]);
        }
        table.write(out);
    }

    let health = rows_of(data, "cache_health");
    if !health.is_empty() {
        blank(out);
        note(out, "keepalive, per character");
        let mut rows = Rows::new();
        for row in health {
            let state = text(row, "state");
            let tone = if state == "cold" {
                Tone::Warn
            } else {
                Tone::Good
            };
            let streak = number(row, "streak");
            let value = if streak > 0 {
                format!("{state} \u{00b7} {streak} in a row")
            } else {
                state.to_owned()
            };
            rows.add_toned(text(row, "character"), &value, tone);
        }
        rows.write(out);
    }

    let anomalies = number(data, "anomaly_count_7d");
    if anomalies > 0 {
        blank(out);
        note(out, &format!("{anomalies} anomalies in the last 7d"));
    }
}

fn short_when(ts: &str) -> String {
    super::parse_timestamp(ts)
        .map_or_else(|| ts.to_owned(), |dt| dt.format("%a %-I:%M %p").to_string())
}

pub(crate) fn write_anomalies<W: Write>(out: &mut W, data: &Value) {
    section(out, View::Anomalies.title(), period_of(data).as_deref());
    let anomalies = rows_of(data, "anomalies");
    if anomalies.is_empty() {
        empty(out, "no anomalies in this period");
        return;
    }
    let mut table = Table::new(
        &["when", "character", "model", "anomaly", "read", "write"],
        &[
            Align::Left,
            Align::Left,
            Align::Left,
            Align::Left,
            Align::Right,
            Align::Right,
        ],
    );
    for row in anomalies {
        table.row_toned(
            &[
                short_when(text(row, "ts")),
                text(row, "character").to_owned(),
                text(row, "model").to_owned(),
                text(row, "anomaly").replace('_', " "),
                count(number(row, "cache_read_tokens")),
                count(number(row, "cache_write_tokens")),
            ],
            Tone::Plain,
        );
    }
    table.write(out);
}

fn quota(rows: &mut Rows, row: &Value, label: &str, remaining: &str, limit: &str) {
    let left = number(row, remaining);
    let total = number(row, limit);
    if total == 0 {
        return;
    }
    let meter = Meter::new(
        f64::from(u32::try_from(total.saturating_sub(left)).unwrap_or(u32::MAX)),
        f64::from(u32::try_from(total).unwrap_or(u32::MAX)),
    );
    rows.add_toned(
        label,
        &format!("{} left of {}", count(left), count(total)),
        meter.tone(),
    );
}

pub(crate) fn write_limits<W: Write>(out: &mut W, data: &Value) {
    section(out, View::Limits.title(), None);
    let limits = rows_of(data, "rate_limits");
    if limits.is_empty() {
        empty(out, "no provider has reported a rate limit yet");
        return;
    }
    for row in limits {
        let mut header = Rows::new();
        header.add(
            text(row, "host"),
            &format!("resets {}", short_when(text(row, "resets_at"))),
        );
        header.write(out);
        let mut rows = Rows::new();
        quota(
            &mut rows,
            row,
            "requests",
            "requests_remaining",
            "requests_limit",
        );
        quota(
            &mut rows,
            row,
            "input",
            "input_tokens_remaining",
            "input_tokens_limit",
        );
        quota(
            &mut rows,
            row,
            "output",
            "output_tokens_remaining",
            "output_tokens_limit",
        );
        rows.write(out);
        blank(out);
    }
}

pub(crate) fn print(data: &Value, view: View) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    match data.get("mode").and_then(Value::as_str).unwrap_or("") {
        "csv" | "tsv" => {
            if let Some(body) = data.get("data").and_then(Value::as_str) {
                let _ignored = write!(out, "{body}");
            }
        }
        _ => match view {
            View::Summary => write_summary(&mut out, data),
            View::By => write_breakdown(&mut out, data),
            View::Budgets => write_budgets(&mut out, data),
            View::Cache => write_cache(&mut out, data),
            View::Anomalies => write_anomalies(&mut out, data),
            View::Limits => write_limits(&mut out, data),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::output::set_color_enabled;
    use serde_json::json;

    fn summary_with_state(state: &str) -> String {
        set_color_enabled(false);
        let mut buf = Vec::new();
        write_summary(
            &mut buf,
            &json!({"nanogpt_subscription": {
                "state": state,
                "weeklyInputTokens": {"remaining": 60_000_000, "limit": 60_000_000},
            }}),
        );
        String::from_utf8(buf).unwrap_or_default()
    }

    fn budgets_shown(data: &Value) -> Vec<String> {
        set_color_enabled(false);
        let mut buf = Vec::new();
        write_budgets(&mut buf, data);
        String::from_utf8(buf)
            .unwrap_or_default()
            .lines()
            .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|line| !line.is_empty())
            .collect()
    }

    fn budget_line(action: &str) -> String {
        let budget = json!({ "name": "beats", "period": "month", "current_cost": 1.0, "cost_limit": 4.0, "action": action });
        budgets_shown(&json!({ "budgets": [budget] }))
            .get(1)
            .cloned()
            .unwrap_or_default()
    }

    fn plan_note(action: &str) -> String {
        let window = json!({ "window": "five_hour", "utilization": 0.9, "limit_at": 0.8, "over_limit": true, "action": action });
        budgets_shown(&json!({
            "budgets": [],
            "claude_plan_limits": { "subscription_type": "max", "windows": [window] },
        }))
        .last()
        .cloned()
        .unwrap_or_default()
    }

    #[test]
    fn a_budget_says_what_it_does_at_its_limit() {
        assert_eq!(budget_line("pause_wakes"), "beats pauses wakes at limit");
        assert_eq!(budget_line("block"), "beats blocks at limit");
        assert_eq!(budget_line("warn"), "beats warns at limit");
        assert_eq!(
            budget_line("pause_background"),
            "beats pauses background work at limit"
        );
        assert_eq!(budget_line("stop_all"), "beats stop all at limit");
    }

    #[test]
    fn a_claude_plan_window_past_its_limit_says_what_that_stops() {
        assert_eq!(
            plan_note("pause_wakes"),
            "5-hour is past its 80% limit and pauses wakes"
        );
        assert_eq!(
            plan_note("block"),
            "5-hour is past its 80% limit and blocks Claude calls"
        );
        assert_eq!(
            plan_note("warn"),
            "5-hour is past its 80% limit and only warns"
        );
        assert_eq!(
            plan_note("pause_background"),
            "5-hour is past its 80% limit and pauses background work"
        );
        assert_eq!(
            plan_note("stop_all"),
            "5-hour is past its 80% limit and stop all"
        );
    }

    #[test]
    fn a_subscription_in_force_is_shown() {
        assert!(summary_with_state("active").contains("NanoGPT subscription  active"));
        assert!(summary_with_state("grace").contains("NanoGPT subscription  grace"));
    }

    #[test]
    fn an_inactive_subscription_is_not_shown_even_if_an_older_daemon_sends_one() {
        let printed = summary_with_state("inactive");
        assert!(!printed.contains("NanoGPT"), "{printed}");
        assert!(!printed.contains("weekly input"), "{printed}");
    }

    fn shown<F: FnOnce(&mut Vec<u8>)>(write: F) -> Vec<String> {
        set_color_enabled(false);
        let mut out = Vec::new();
        write(&mut out);
        String::from_utf8(out)
            .unwrap_or_default()
            .lines()
            .map(|line| {
                line.split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .trim_end_matches('\u{2500}')
                    .trim_end()
                    .to_owned()
            })
            .collect()
    }

    fn coloured<F: FnOnce(&mut Vec<u8>)>(write: F) -> String {
        set_color_enabled(true);
        let mut out = Vec::new();
        write(&mut out);
        String::from_utf8(out).unwrap_or_default()
    }

    fn painted(tone: Tone, text: &str) -> String {
        set_color_enabled(true);
        let mut out = Vec::new();
        crate::output::vocab::paint(&mut out, tone, text);
        String::from_utf8(out).unwrap_or_default()
    }

    fn spend(provider: &str, model: &str, calls: u64, cost: f64) -> Value {
        json!({
            "provider": provider, "model": model, "group": format!("{provider}/{model}"), "call_count": calls,
            "total_input": 1500, "total_output": 300, "total_cache_read": 0, "total_cache_write": 1_000_000, "total_cost": cost,
        })
    }

    #[test]
    fn the_summary_totals_the_spend_and_says_how_the_cache_is_doing() {
        let data = json!({
            "period": "7d",
            "summary": [spend("anthropic", "opus", 12, 1.25), spend("openrouter", "llama", 3, 0.5)],
            "budgets": [], "nanogpt_subscription": null, "claude_plan_limits": null,
            "cache_health": [{ "character": "ada", "state": "warm" }, { "character": "bo", "state": "cold" }],
            "anomaly_count_7d": 3,
        });
        assert_eq!(
            shown(|out| write_summary(out, &data)),
            [
                "\u{2500}\u{2500} usage \u{00b7} 7d",
                "MODEL CALLS IN OUT CACHE R CACHE W COST",
                "anthropic opus 12 1.5K 300 \u{2014} 1.0M $1.25",
                "openrouter llama 3 1.5K 300 \u{2014} 1.0M $0.50",
                "total 15 3.0K 600 \u{2014} 2.0M $1.75",
                "",
                "cache ada warm \u{00b7} bo cold",
                "anomalies 3 in the last 7d",
            ]
        );
    }

    #[test]
    fn an_empty_summary_since_a_budget_began_says_nothing_was_recorded_and_nothing_more() {
        let data = json!({
            "period": "budget", "period_since": "last monday", "summary": [], "budgets": [],
            "cache_health": [], "anomaly_count_7d": 0,
        });
        assert_eq!(
            shown(|out| write_summary(out, &data)),
            [
                "\u{2500}\u{2500} usage \u{00b7} since last monday",
                "(nothing recorded in this period)",
            ]
        );
        assert_eq!(
            shown(|out| write_summary(out, &json!({ "period": "budget", "summary": [] }))),
            [
                "\u{2500}\u{2500} usage",
                "(nothing recorded in this period)"
            ]
        );
    }

    #[test]
    fn the_cache_line_is_a_warning_only_when_a_character_has_gone_cold() {
        let warm = coloured(|out| {
            write_summary(
                out,
                &json!({ "summary": [], "cache_health": [{ "character": "ada", "state": "warm" }] }),
            );
        });
        assert!(warm.contains(&painted(Tone::Good, "ada warm")), "{warm:?}");
        let cold = coloured(|out| {
            write_summary(
                out,
                &json!({ "summary": [], "cache_health": [{ "character": "ada", "state": "cold" }] }),
            );
        });
        assert!(cold.contains(&painted(Tone::Warn, "ada cold")), "{cold:?}");
    }

    #[test]
    fn a_subscription_in_grace_is_a_warning() {
        let state = |state: &str| {
            coloured(|out| {
                write_summary(
                    out,
                    &json!({ "summary": [], "nanogpt_subscription": { "state": state } }),
                );
            })
        };
        assert!(
            state("active").contains(&painted(Tone::Good, "active")),
            "{:?}",
            state("active")
        );
        assert!(
            state("grace").contains(&painted(Tone::Warn, "grace")),
            "{:?}",
            state("grace")
        );
    }

    #[test]
    fn usage_by_a_dimension_heads_the_table_with_it() {
        let data = json!({
            "dimension": "api_key", "period": "30d",
            "summary": [spend("anthropic", "work", 2, 0.25)],
        });
        assert_eq!(
            shown(|out| write_breakdown(out, &data)),
            [
                "\u{2500}\u{2500} usage by api key \u{00b7} 30d",
                "API KEY CALLS IN OUT CACHE R CACHE W COST",
                "anthropic/work 2 1.5K 300 \u{2014} 1.0M $0.25",
                "total 2 1.5K 300 \u{2014} 1.0M $0.25",
            ]
        );
    }

    #[test]
    fn a_budget_shows_how_much_of_its_limit_and_its_pace_is_spent() {
        let budget = json!({
            "name": "beats", "period": "month", "current_cost": 1.0, "cost_limit": 4.0, "action": "warn", "reset_at": "the 1st",
            "pace": { "period": "week", "current_cost": 0.5, "allowance": 1.0, "base_allowance": 0.8, "rollover": 0.3, "debt_adjustment": -0.1 },
        });
        assert_eq!(
            budgets_shown(&json!({ "budgets": [budget] })).get(1..),
            Some(
                &[
                    "beats warns at limit \u{00b7} resets the 1st".to_owned(),
                    format!(
                        "month {}{} $1.00 / $4.00 25%",
                        "\u{2588}".repeat(5),
                        "\u{2591}".repeat(15)
                    ),
                    format!(
                        "week {}{} $0.50 / $1.00 50%",
                        "\u{2588}".repeat(10),
                        "\u{2591}".repeat(10)
                    ),
                    "allowance $0.80 + $0.30 rollover - $0.10 debt".to_owned(),
                ][..]
            )
        );
    }

    fn account(name: &str, state: &str, more: &Value) -> Value {
        let mut base = json!({
            "name": name, "in_use": false, "state": state, "detail": "", "email": null, "subscription_type": null,
            "windows": [], "login_command": "",
        });
        if let (Some(fields), Some(extra)) = (base.as_object_mut(), more.as_object()) {
            for (key, value) in extra {
                let _set = fields.insert(key.clone(), value.clone());
            }
        }
        base
    }

    fn accounts() -> Value {
        json!({ "summary": [], "claude_plan_limits": {
            "account": "max",
            "accounts": [
                account("max", "ok", &json!({
                    "in_use": true, "email": "ada@example.com", "subscription_type": "max",
                    "windows": [{ "window": "five_hour", "percent_used": 0.5, "resets_at": "soon" }],
                })),
                account("pro", "limited", &json!({ "detail": "weekly window", "subscription_type": "pro", "login_command": "claude login --pro" })),
                account("old", "out", &json!({ "detail": "signed out" })),
                account("new", "unknown", &json!({ "detail": "not checked" })),
            ],
            "windows": [{ "window": "seven_day", "over_limit": true, "limit_at": 0.9, "action": "block" }],
        } })
    }

    #[test]
    fn each_claude_account_says_whether_it_has_room_with_its_windows_and_how_to_sign_in() {
        assert_eq!(
            shown(|out| write_summary(out, &accounts())).get(2..),
            Some(
                &[
                    String::new(),
                    "Claude accounts using max".to_owned(),
                    "* max has room ada@example.com".to_owned(),
                    format!(
                        "5-hour {}{} resets soon 50%",
                        "\u{2588}".repeat(10),
                        "\u{2591}".repeat(10)
                    ),
                    "pro at a limit: weekly window".to_owned(),
                    "sign in with: claude login --pro".to_owned(),
                    "old signed out".to_owned(),
                    "new not checked".to_owned(),
                    "weekly is past its 90% limit and blocks Claude calls".to_owned(),
                ][..]
            )
        );
    }

    #[test]
    fn a_claude_account_is_coloured_by_whether_it_has_room() {
        let shown = coloured(|out| write_summary(out, &accounts()));
        for (tone, standing) in [
            (Tone::Good, "has room"),
            (Tone::Warn, "at a limit: weekly window"),
            (Tone::Bad, "signed out"),
            (Tone::Muted, "not checked"),
        ] {
            assert!(
                shown.contains(&painted(tone, standing)),
                "{standing} in {shown:?}"
            );
        }
    }

    #[test]
    fn a_claude_plan_without_accounts_shows_its_windows() {
        let data = json!({ "summary": [], "claude_plan_limits": {
            "subscription_type": "",
            "windows": [
                { "window": "five_hour", "percent_used": 0.25, "resets_at": null, "over_limit": false },
                { "window": "seven_day", "percent_used": 0.75, "resets_at": "friday", "over_limit": false },
            ],
        } });
        assert_eq!(
            shown(|out| write_summary(out, &data)).get(2..),
            Some(
                &[
                    String::new(),
                    "Claude plan subscription".to_owned(),
                    format!(
                        "5-hour {}{} 25%",
                        "\u{2588}".repeat(5),
                        "\u{2591}".repeat(15)
                    ),
                    format!(
                        "weekly {}{} resets friday 75%",
                        "\u{2588}".repeat(15),
                        "\u{2591}".repeat(5)
                    ),
                ][..]
            )
        );
    }

    #[test]
    fn a_login_s_windows_say_when_they_reset_and_what_limit_was_set_on_them() {
        let windows = [
            json!({ "label": "5-hour", "percent_used": 0.85, "resets_at": "soon", "limit": 0.8, "limit_set": true, "at_limit": true }),
            json!({ "label": "weekly", "percent_used": 0.2, "resets_at": null, "limit": 0.0, "limit_set": false, "at_limit": false }),
        ];
        assert_eq!(
            shown(|out| write_login_windows(out, &windows)),
            [
                format!(
                    "5-hour {}{} resets soon \u{00b7} limit 80%, reached 85%",
                    "\u{2588}".repeat(17),
                    "\u{2591}".repeat(3)
                ),
                format!(
                    "weekly {}{} 20%",
                    "\u{2588}".repeat(4),
                    "\u{2591}".repeat(16)
                ),
            ]
        );
    }

    #[test]
    fn the_cache_view_shows_coverage_each_character_s_keepalive_and_the_anomalies() {
        let data = json!({
            "period": "7d",
            "cache_coverage": [{ "state": "hit", "reason": "warm_cache", "calls": 4, "cache_read_tokens": 12_000, "cache_write_tokens": 0 }],
            "cache_health": [{ "character": "ada", "state": "warm", "streak": 3 }, { "character": "bo", "state": "cold", "streak": 0 }],
            "anomaly_count_7d": 2,
        });
        assert_eq!(
            shown(|out| write_cache(out, &data)),
            [
                "\u{2500}\u{2500} cache \u{00b7} 7d",
                "SERVED WHY CALLS READ WRITE",
                "hit warm cache 4 12.0K \u{2014}",
                "",
                "keepalive, per character",
                "ada warm \u{00b7} 3 in a row",
                "bo cold",
                "",
                "2 anomalies in the last 7d",
            ]
        );
        assert_eq!(
            shown(|out| write_cache(
                out,
                &json!({ "cache_coverage": [], "cache_health": [], "anomaly_count_7d": 0 })
            )),
            ["\u{2500}\u{2500} cache", "(no calls in this period)"]
        );
        let tones = coloured(|out| write_cache(out, &data));
        assert!(
            tones.contains(&painted(Tone::Good, "warm \u{00b7} 3 in a row"))
                && tones.contains(&painted(Tone::Warn, "cold")),
            "{tones:?}"
        );
    }

    #[test]
    fn the_anomalies_view_lists_each_one_or_says_there_are_none() {
        let data = json!({ "period": "7d", "anomalies": [{
            "ts": "yesterday", "character": "ada", "model": "opus", "anomaly": "cache_miss", "cache_read_tokens": 0, "cache_write_tokens": 9000,
        }] });
        assert_eq!(
            shown(|out| write_anomalies(out, &data)),
            [
                "\u{2500}\u{2500} cache anomalies \u{00b7} 7d",
                "WHEN CHARACTER MODEL ANOMALY READ WRITE",
                "yesterday ada opus cache miss \u{2014} 9.0K",
            ]
        );
        assert_eq!(
            shown(|out| write_anomalies(out, &json!({ "anomalies": [] }))),
            [
                "\u{2500}\u{2500} cache anomalies",
                "(no anomalies in this period)"
            ]
        );
    }

    #[test]
    fn provider_limits_show_what_is_left_of_each_limit_the_provider_reported() {
        let data = json!({ "rate_limits": [{
            "host": "api.anthropic.com", "resets_at": "soon",
            "requests_remaining": 40, "requests_limit": 50,
            "input_tokens_remaining": 0, "input_tokens_limit": 0,
            "output_tokens_remaining": 1000, "output_tokens_limit": 8000,
        }] });
        assert_eq!(
            shown(|out| write_limits(out, &data)),
            [
                "\u{2500}\u{2500} provider limits",
                "api.anthropic.com resets soon",
                "requests 40 left of 50",
                "output 1.0K left of 8.0K",
                "",
            ]
        );
        assert_eq!(
            shown(|out| write_limits(out, &json!({ "rate_limits": [] }))),
            [
                "\u{2500}\u{2500} provider limits",
                "(no provider has reported a rate limit yet)"
            ]
        );
    }
}
