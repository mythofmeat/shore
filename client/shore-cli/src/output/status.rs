use std::io::Write;

use serde_json::Value;

use super::vocab::{Rows, Tone, blank, count, empty, note, section, warning};

fn text<'value>(data: &'value Value, key: &str) -> &'value str {
    data.get(key).and_then(Value::as_str).unwrap_or("")
}

fn number(data: &Value, key: &str) -> u64 {
    data.get(key).and_then(Value::as_u64).unwrap_or(0)
}

fn session_line(data: &Value) -> String {
    let turns = number(data, "turn_count");
    let context = data
        .get("context_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let turn_word = if turns == 1 { "turn" } else { "turns" };
    if context == 0 {
        format!("{turns} {turn_word} in history")
    } else {
        format!(
            "{turns} {turn_word} \u{00b7} {} tokens in history",
            count(context)
        )
    }
}

pub(crate) fn write_status<W: Write>(out: &mut W, data: &Value, character: &str) {
    let name = if character.is_empty() {
        text(data, "character")
    } else {
        character
    };
    section(out, name, None);

    let mut rows = Rows::new();
    if let Some(since) = data.get("halted_since").and_then(Value::as_str) {
        rows.add_toned(
            "stopped",
            &format!(
                "since {}: no model calls, wakes or trigger checks until `shore resume`",
                super::autonomy::format_local_timestamp(since)
            ),
            Tone::Bad,
        );
    }
    let model = text(data, "active_model");
    rows.add_toned(
        "model",
        if model.is_empty() {
            "(none set)"
        } else {
            model
        },
        if model.is_empty() {
            Tone::Warn
        } else {
            Tone::Plain
        },
    );
    rows.add("session", &session_line(data));
    if let Some(autonomy) = data.get("autonomy").filter(|value| !value.is_null()) {
        super::autonomy::add_autonomy_rows(&mut rows, autonomy);
    }
    if let Some(triggers) = data.get("triggers") {
        let (line, tone) = super::triggers::status_row(triggers, name, chrono::Local::now());
        rows.add_toned("triggers", &line, tone);
    }

    let pending = number(data, "pending_deferred_edit_count");
    if pending > 0 {
        rows.add_toned("pending edits", &pending.to_string(), Tone::Warn);
    }
    if let Some(running) = data.get("running").filter(|value| !value.is_null()) {
        let (line, tone) = super::running::status_row(running);
        rows.add_toned("running", &line, tone);
    }
    if let Some(mcp) = data.get("mcp") {
        let configured = number(mcp, "configured");
        let connected = number(mcp, "connected");
        let unavailable = number(mcp, "unavailable");
        if configured > 0 {
            let summary = if unavailable == 0 {
                format!("{connected}/{configured} servers connected")
            } else {
                format!("{connected}/{configured} connected · {unavailable} unavailable")
            };
            rows.add_toned(
                "mcp",
                &summary,
                if unavailable == 0 {
                    Tone::Plain
                } else {
                    Tone::Warn
                },
            );
        }
    }
    rows.write(out);

    let halts = data
        .get("keepalive_halts")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    if !halts.is_empty() {
        blank(out);
    }
    for halt in halts {
        let reason = text(halt, "reason");
        warning(
            out,
            &format!(
                "keepalive halted for {}{}",
                match text(halt, "model") {
                    "" => text(halt, "character").to_owned(),
                    halted => format!("{halted} on {}", text(halt, "character")),
                },
                if reason.is_empty() {
                    String::new()
                } else {
                    format!(": {reason}")
                }
            ),
        );
    }

    if let Some(autonomy) = data.get("autonomy").filter(|value| !value.is_null())
        && super::autonomy::has_recent_events(autonomy)
    {
        blank(out);
        super::autonomy::write_autonomy_events(out, autonomy);
    }

    if let Some(index) = data.get("history_index").filter(|value| !value.is_null()) {
        blank(out);
        super::history::write_history_section(out, index);
    }
}

pub(crate) fn sections_of(data: &Value) -> Vec<String> {
    data.get("sections")
        .and_then(Value::as_array)
        .map(|names| {
            names
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn all_zero(map: &serde_json::Map<String, Value>) -> bool {
    !map.is_empty() && map.values().all(|v| v.as_u64().is_some_and(|n| n == 0))
}

fn not_started(name: &str) -> &'static str {
    match name {
        "autonomy" => "not started \u{00b7} triggers start with your first message",
        "activity" => "nothing recorded yet \u{00b7} activity is learned from your messages",
        "history_index" => "no history index for this character",
        "mcp" => "no MCP servers configured",
        _ => "not started",
    }
}

fn write_mcp_section<W: Write>(out: &mut W, value: &Value) {
    section(out, "mcp", None);
    let Some(servers) = value.get("servers").and_then(Value::as_array) else {
        empty(out, "no MCP servers configured");
        return;
    };
    if servers.is_empty() {
        empty(out, "no MCP servers configured");
        return;
    }
    let mut rows = Rows::new();
    for server in servers {
        let name = text(server, "name");
        let state = text(server, "state");
        let transport = text(server, "transport");
        let tools = number(server, "connected_tools");
        let mut detail = if transport.is_empty() {
            state.to_owned()
        } else {
            format!("{state} · {transport}")
        };
        if state == "connected" {
            detail.push_str(&format!(" · {tools} tools"));
        }
        if let Some(next) = server.get("next_retry_at").and_then(Value::as_str) {
            detail.push_str(&format!(" · retry {next}"));
        }
        if let Some(error) = server.get("last_error").and_then(Value::as_str) {
            detail.push_str(&format!(" · {error}"));
        }
        rows.add_toned(
            name,
            &detail,
            if state == "connected" {
                Tone::Plain
            } else {
                Tone::Warn
            },
        );
    }
    rows.write(out);
}

pub(crate) fn write_section<W: Write>(out: &mut W, data: &Value, name: &str) -> bool {
    let Some(raw) = data.get(name) else {
        return false;
    };
    if raw.is_null() {
        section(out, name, None);
        empty(out, not_started(name));
        return true;
    }
    let value = raw;
    if name == "activity" {
        super::autonomy::write_activity_section(out, value, super::term_width());
        return true;
    }
    if name == "autonomy" {
        super::autonomy::write_autonomy_section(out, value, super::term_width());
        return true;
    }
    if name == "history_index" {
        super::history::write_history_section(out, value);
        return true;
    }
    if name == "mcp" {
        write_mcp_section(out, value);
        return true;
    }
    if name == "running" {
        super::running::write_status_section(out, value);
        return true;
    }
    if name == "triggers" {
        let dormant = data
            .get("autonomy")
            .and_then(|autonomy| autonomy.get("state"))
            .and_then(Value::as_str)
            == Some("Dormant");
        super::triggers::write_status_section(out, value, text(data, "character"), dormant);
        return true;
    }
    section(out, name, None);
    let Some(map) = value.as_object() else {
        empty(out, "nothing recorded");
        return true;
    };
    if all_zero(map) {
        note(out, "0");
        return true;
    }
    let mut rows = Rows::new();
    for (key, entry) in map {
        let display = match entry {
            Value::Null => "(none)".to_owned(),
            Value::Bool(b) => b.to_string(),
            Value::Number(n) => n.to_string(),
            Value::String(s) => s.clone(),
            Value::Array(items) => format!("{} entries", items.len()),
            Value::Object(_) => "(table)".to_owned(),
        };
        rows.add(&key.replace('_', " "), &display);
    }
    if rows.is_empty() {
        empty(out, "nothing recorded");
    } else {
        rows.write(out);
    }
    true
}

pub(crate) fn print(data: &Value, character: &str) {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_status(&mut out, data, character);
}

pub(crate) fn print_section(data: &Value, name: &str) -> bool {
    let stdout = crate::output::stdout();
    let mut out = stdout.lock();
    write_section(&mut out, data, name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn section_shown(name: &str) -> Vec<String> {
        crate::output::set_color_enabled(false);
        let mut out = Vec::new();
        let data = json!({ "autonomy": null, "activity": null, "history_index": null, "mcp": null, "keepalive": null });
        assert!(write_section(&mut out, &data, name));
        String::from_utf8(out)
            .unwrap_or_default()
            .lines()
            .skip(1)
            .map(|line| line.trim().to_owned())
            .collect()
    }

    #[test]
    fn a_section_that_has_not_started_says_what_it_waits_on() {
        assert_eq!(
            section_shown("autonomy"),
            ["(not started \u{00b7} triggers start with your first message)"]
        );
        assert_eq!(
            section_shown("activity"),
            ["(nothing recorded yet \u{00b7} activity is learned from your messages)"]
        );
        assert_eq!(
            section_shown("history_index"),
            ["(no history index for this character)"]
        );
        assert_eq!(section_shown("mcp"), ["(no MCP servers configured)"]);
        assert_eq!(section_shown("keepalive"), ["(not started)"]);
    }

    fn shown<F: FnOnce(&mut Vec<u8>)>(write: F) -> Vec<String> {
        crate::output::set_color_enabled(false);
        let mut out = Vec::new();
        write(&mut out);
        String::from_utf8(out)
            .unwrap_or_default()
            .lines()
            .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
            .collect()
    }

    fn painted(tone: Tone, text: &str) -> String {
        let mut out = Vec::new();
        super::super::vocab::paint(&mut out, tone, text);
        String::from_utf8(out).unwrap_or_default()
    }

    fn status_shown(data: &Value, character: &str) -> Vec<String> {
        shown(|out| write_status(out, data, character))
    }

    fn written_section(data: &Value, name: &str) -> Vec<String> {
        shown(|out| assert!(write_section(out, data, name)))
    }

    #[test]
    fn status_says_first_when_shore_is_stopped_and_how_to_start_it_again() {
        assert_eq!(
            status_shown(
                &json!({ "character": "ada", "turn_count": 1, "halted_since": "this morning" }),
                ""
            )
            .get(1..3)
            .unwrap_or_default(),
            [
                "stopped since this morning: no model calls, wakes or trigger checks until `shore resume`",
                "model (none set)",
            ]
        );
    }

    #[test]
    fn status_names_the_character_and_says_what_it_runs_and_how_much_history_it_holds() {
        assert_eq!(
            status_shown(&json!({ "character": "ada", "turn_count": 1 }), "")
                .get(..3)
                .unwrap_or_default(),
            [
                format!("\u{2500}\u{2500} ada {}", "\u{2500}".repeat(73)),
                "model (none set)".to_owned(),
                "session 1 turn in history".to_owned(),
            ]
        );
        assert_eq!(
            status_shown(
                &json!({ "character": "ada", "active_model": "opus", "turn_count": 3, "context_tokens": 12_500, "pending_deferred_edit_count": 0, "autonomy": null, "running": null, "keepalive_halts": [], "history_index": null }),
                "bo"
            ),
            [
                format!("\u{2500}\u{2500} bo {}", "\u{2500}".repeat(74)),
                "model opus".to_owned(),
                "session 3 turns \u{00b7} 12.5K tokens in history".to_owned(),
            ]
        );
    }

    #[test]
    fn status_adds_what_is_pending_running_halted_and_indexed_when_there_is_any() {
        let data = json!({
            "character": "ada", "active_model": "opus", "turn_count": 0,
            "pending_deferred_edit_count": 2,
            "mcp": { "configured": 3, "connected": 2, "unavailable": 1 },
            "running": { "work": [{ "kind": "wake", "character": "ada", "running_secs": 75 }], "shutdown": { "deadline": "soon" } },
            "keepalive_halts": [{ "character": "ada", "model": "opus", "reason": "cache cold" }, { "character": "bo" }],
            "autonomy": { "state": "Active", "wakes_without_user": 1, "dormant_after_wakes": 3, "recent_events": [{ "timestamp": "earlier", "kind": "wake", "detail": "woke up" }] },
            "history_index": { "messages": 40 },
        });
        assert_eq!(
            status_shown(&data, "").get(1..).unwrap_or_default(),
            [
                "model opus",
                "session 0 turns in history",
                "wakes 2 of 3 left before going dormant",
                "pending edits 2",
                "running wake for ada \u{00b7} 1m \u{00b7} stopping once this finishes, by soon at the latest",
                "mcp 2/3 connected \u{00b7} 1 unavailable",
                "",
                "! keepalive halted for opus on ada: cache cold",
                "! keepalive halted for bo",
                "",
                "Recent events:",
                "earlier wake woke up",
                "",
                &format!("\u{2500}\u{2500} chat logs {}", "\u{2500}".repeat(67)),
                "messages 40",
            ]
        );
    }

    #[test]
    fn status_sums_up_mcp_servers_only_when_some_are_configured_and_warns_when_one_is_down() {
        let mcp_row = |mcp: Value| {
            status_shown(&json!({ "character": "ada", "mcp": mcp }), "")
                .into_iter()
                .find(|line| line.starts_with("mcp "))
        };
        assert_eq!(
            mcp_row(json!({ "configured": 2, "connected": 2, "unavailable": 0 })).as_deref(),
            Some("mcp 2/2 servers connected")
        );
        assert_eq!(
            mcp_row(json!({ "configured": 0, "connected": 0, "unavailable": 0 })),
            None
        );
        crate::output::set_color_enabled(true);
        let toned = |mcp: Value| {
            let mut out = Vec::new();
            write_status(&mut out, &json!({ "character": "ada", "mcp": mcp }), "");
            String::from_utf8(out).unwrap_or_default()
        };
        assert!(
            toned(json!({ "configured": 2, "connected": 2, "unavailable": 0 }))
                .contains(&painted(Tone::Plain, "2/2 servers connected"))
        );
        assert!(
            toned(json!({ "configured": 2, "connected": 1, "unavailable": 1 }))
                .contains(&painted(Tone::Warn, "1/2 connected \u{00b7} 1 unavailable"))
        );
    }

    #[test]
    fn the_running_section_lists_each_piece_of_work_and_when_the_daemon_will_stop() {
        assert_eq!(
            written_section(
                &json!({ "running": { "work": [
                    { "kind": "wake", "character": "ada", "running_secs": 75, "thread": "main", "started_at": "earlier" },
                    { "kind": "recap", "character": "bo", "running_secs": 5, "thread": "", "started_at": "just now" },
                ], "shutdown": { "deadline": "soon" } } }),
                "running"
            )
            .get(1..)
            .unwrap_or_default(),
            [
                "wake ada \u{00b7} 1m \u{00b7} thread main \u{00b7} since earlier",
                "recap bo \u{00b7} 5s \u{00b7} since just now",
                "shutdown stopping once this finishes, by soon at the latest",
            ]
        );
        assert_eq!(
            written_section(
                &json!({ "running": { "work": [], "shutdown": { "deadline": "soon" } } }),
                "running"
            )
            .get(1..)
            .unwrap_or_default(),
            ["shutdown stopping once this finishes, by soon at the latest"]
        );
        assert_eq!(
            written_section(
                &json!({ "running": { "work": [], "shutdown": null } }),
                "running"
            )
            .get(1..)
            .unwrap_or_default(),
            ["(nothing running; safe to restart)"]
        );
    }

    #[test]
    fn the_status_row_for_running_work_says_whether_it_is_safe_to_restart() {
        let row = |running: Value| {
            status_shown(&json!({ "character": "ada", "running": running }), "")
                .into_iter()
                .find(|line| line.starts_with("running "))
                .unwrap_or_default()
        };
        assert_eq!(
            row(json!({ "work": [] })),
            "running nothing \u{00b7} safe to restart"
        );
        assert_eq!(
            row(json!({ "work": [], "shutdown": { "deadline": "soon" } })),
            "running nothing \u{00b7} stopping"
        );
        assert_eq!(
            row(
                json!({ "work": [{ "kind": "wake", "character": "ada", "running_secs": 75 }, { "kind": "recap", "character": "bo", "running_secs": 5 }], "shutdown": null })
            ),
            "running wake for ada \u{00b7} 1m, recap for bo \u{00b7} 5s"
        );
    }

    #[test]
    fn the_chat_log_section_says_how_many_messages_are_indexed_and_why_indexing_fails() {
        let index = |history: Value| {
            written_section(&json!({ "history_index": history }), "history_index")
                .get(1..)
                .unwrap_or_default()
                .to_vec()
        };
        assert_eq!(
            index(json!({ "messages": 0 })),
            ["(no messages indexed yet)"]
        );
        assert_eq!(index(json!({ "messages": 12 })), ["messages 12"]);
        assert_eq!(
            index(json!({ "error": "locked" })),
            ["! the chat log index could not be read: locked"]
        );
        assert_eq!(
            index(
                json!({ "messages": 12, "background": { "last_error": "disk full", "failures": 2, "retry_in_secs": 30 } })
            ),
            [
                "messages 12",
                "indexing failing",
                "last error disk full",
                "failures 2",
                "retrying in 30s",
            ]
        );
        assert_eq!(
            index(json!({ "messages": 12, "background": { "last_error": "disk full" } })),
            [
                "messages 12",
                "indexing failing",
                "last error disk full",
                "failures 0"
            ]
        );
    }

    #[test]
    fn the_mcp_section_lists_each_server_with_its_state_transport_tools_and_last_error() {
        assert_eq!(
            written_section(&json!({ "mcp": { "servers": [] } }), "mcp")
                .get(1..)
                .unwrap_or_default(),
            ["(no MCP servers configured)"]
        );
        assert_eq!(
            written_section(&json!({ "mcp": {} }), "mcp")
                .get(1..)
                .unwrap_or_default(),
            ["(no MCP servers configured)"]
        );
        let servers = json!({ "mcp": { "servers": [
            { "name": "files", "state": "connected", "transport": "stdio", "connected_tools": 4 },
            { "name": "web", "state": "failed", "transport": "", "connected_tools": 0, "next_retry_at": "12:00", "last_error": "refused" },
        ] } });
        assert_eq!(
            written_section(&servers, "mcp")
                .get(1..)
                .unwrap_or_default(),
            [
                "files connected \u{00b7} stdio \u{00b7} 4 tools",
                "web failed \u{00b7} retry 12:00 \u{00b7} refused",
            ]
        );
        crate::output::set_color_enabled(true);
        let mut written = Vec::new();
        assert!(write_section(&mut written, &servers, "mcp"));
        let text = String::from_utf8(written).unwrap_or_default();
        assert!(text.contains(&painted(
            Tone::Plain,
            "connected \u{00b7} stdio \u{00b7} 4 tools"
        )));
        assert!(text.contains(&painted(
            Tone::Warn,
            "failed \u{00b7} retry 12:00 \u{00b7} refused"
        )));
        assert!(!text.contains(&painted(
            Tone::Warn,
            "connected \u{00b7} stdio \u{00b7} 4 tools"
        )));
    }

    #[test]
    fn any_other_section_lists_its_fields_or_says_0_when_every_count_is_zero() {
        let other = |value: Value| {
            written_section(&json!({ "keepalive": value }), "keepalive")
                .get(1..)
                .unwrap_or_default()
                .to_vec()
        };
        assert_eq!(other(json!({ "pings": 0, "misses": 0 })), ["0"]);
        assert_eq!(
            other(json!({ "pings": 3, "misses": 0 })),
            ["pings 3", "misses 0"]
        );
        assert_eq!(other(json!({ "pings": -1 })), ["pings -1"]);
        assert_eq!(other(json!({})), ["(nothing recorded)"]);
        assert_eq!(other(json!("on")), ["(nothing recorded)"]);
        assert_eq!(
            other(
                json!({ "last_ping": null, "enabled": true, "model": "opus", "targets": [1, 2], "window": {} })
            ),
            [
                "last ping (none)",
                "enabled true",
                "model opus",
                "targets 2 entries",
                "window (table)",
            ]
        );
    }

    #[test]
    fn a_section_the_daemon_did_not_send_is_not_written() {
        let mut out = Vec::new();
        assert!(!write_section(&mut out, &json!({}), "autonomy"));
        assert!(out.is_empty());
    }
}
